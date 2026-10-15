import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Only the runner may invoke this suite: it supplies a disposable PostgreSQL
// database, an unused loopback API port, and generated administrator credentials.
// Importing this module has no test or mutation side effects.
let restartState;
const financialKeys = /^(password|passwordHash|cardNumber|pan|cvv|cvc|iban|bankAccount|bankAccountNumber|bankDetails|paymentToken|cardholderName|guestOwnerHash|ownerHash|requestHash|payloadHash|idempotencyKey)$/i;
const receiptPrivateKeys = /^(firstName|lastName|phone|email|address|city|customerId|guestId|guestSessionId|sessionId|ownerId|createdByAdminId)$/i;

function assertSafe(value, receipt = false) {
  if (Array.isArray(value)) value.forEach(child => assertSafe(child, receipt));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!financialKeys.test(key), `Credential, financial or checkout secret exposed: ${key}`);
      if (receipt) assert.ok(!receiptPrivateKeys.test(key), `Private contact or identity exposed in receipt: ${key}`);
      assertSafe(child, receipt);
    }
  }
  if (typeof value === 'string') assert.ok(!value.includes('SENSITIVE_SYNTHETIC_CHECKOUT'), 'Untrusted financial payload was serialized.');
}

function noStore(result) {
  assert.ok(result.headers.get('cache-control')?.includes('no-store'), 'Checkout responses must prevent intermediary and browser caching.');
}

class CheckoutClient {
  cookies = new Map();
  cookieHeaders = [];
  csrfToken;
  constructor(base) { this.base = base; }
  async request(method, path, body, { csrf = true, token, key, extraHeaders = {} } = {}) {
    const headers = { Accept: 'application/json', ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    if (csrf && method !== 'GET' && (token ?? this.csrfToken)) headers['X-CSRF-TOKEN'] = token ?? this.csrfToken;
    if (key !== undefined) headers['Idempotency-Key'] = key;
    const response = await fetch(`${this.base}${path}`, {
      method, headers, redirect: 'manual',
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    for (const header of response.headers.getSetCookie()) {
      this.cookieHeaders.push(header);
      const pair = header.split(';', 1)[0];
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!value || /max-age=0\b/i.test(header)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    const data = text && response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : undefined;
    if (data !== undefined) assertSafe(data);
    return { status: response.status, data, headers: response.headers };
  }
  async checkoutSession() {
    const result = await this.request('GET', '/api/checkout/session');
    assert.equal(result.status, 200);
    noStore(result);
    assert.ok(typeof result.data.csrfToken === 'string' && result.data.csrfToken.length > 20);
    this.csrfToken = result.data.csrfToken;
    return result;
  }
  async adminSession() {
    const result = await this.request('GET', '/api/admin/session');
    assert.equal(result.status, 200);
    this.csrfToken = result.data.csrfToken;
    return result.data;
  }
  async list(resource) {
    const result = await this.request('GET', `/api/admin/${resource}?includeArchived=true`);
    assert.equal(result.status, 200);
    assert.ok(Array.isArray(result.data));
    return result.data;
  }
  async record(resource, id) {
    const record = (await this.list(resource)).find(item => item.id === id);
    assert.ok(record, `Expected persisted ${resource} record.`);
    return record;
  }
  async update(resource, record, changes) {
    const result = await this.request('PUT', `/api/admin/${resource}/${record.id}`, { ...record, ...changes });
    assert.equal(result.status, 200);
    assert.equal(result.data.version, record.version + 1);
    return result.data;
  }
}

function receiptPrice(receipt) {
  const { subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes } = receipt.quote;
  return { subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes };
}

async function sourceRemaining(admin, orderId) {
  let result = await admin.request('GET', `/api/admin/orders/${orderId}/fulfillment`);
  assert.equal(result.status, 200);
  let view = result.data;
  for (const line of view.lines.filter(line => line.remainingQuantity > 0)) {
    result = await admin.request('POST', `/api/admin/orders/${orderId}/sourcing`, {
      expectedVersion: view.orderVersion, productId: line.productId, state: 'secured',
      securedQuantity: line.remainingQuantity, exactItemVerified: true,
      supplierReference: 'SYNTHETIC_EXACT_ITEM_TEST'
    });
    assert.equal(result.status, 200);
    view = result.data;
  }
}

async function quoted(client, items) {
  const result = await client.request('POST', '/api/quotes', { items });
  assert.equal(result.status, 200);
  const { subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes } = result.data.quote;
  return { subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes, items: result.data.items };
}

function bodyFor(items, expectedQuote, suffix, changes = {}) {
  return {
    firstName: 'Synthetic', lastName: 'Checkout', phone: '22123456',
    email: `checkout-${suffix}@example.invalid`, address: 'Synthetic checkout delivery address',
    city: 'Tunis', language: 'fr', items, expectedQuote, ...changes
  };
}

export async function runCheckoutSmoke() {
  const base = process.env.BASE_URL;
  const url = new URL(base);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Checkout integration tests require a loopback service.');
  assert.notEqual(url.port, '5080', 'Checkout integration tests must not use the development shop port.');
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  assert.match(adminEmail ?? '', /^admin-[a-f0-9]{32}@example\.invalid$/, 'Only the disposable database runner may supply checkout test credentials.');
  assert.ok(adminPassword && adminPassword.length >= 14, 'The isolated runner must supply generated administrator credentials.');
  let passed = 0;
  async function check(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
  const admin = new CheckoutClient(base);
  const guest = new CheckoutClient(base);
  const otherGuest = new CheckoutClient(base);
  const unique = randomUUID();
  const checkoutPath = '/api/checkout/orders';
  const oneItems = [{ productId: 'demo-cleanser', quantity: 1 }];
  const oneQuote = await quoted(guest, oneItems);
  const validBody = bodyFor(oneItems, oneQuote, unique);

  await admin.adminSession();
  assert.equal((await admin.request('POST', '/api/admin/login', { email: adminEmail, password: adminPassword })).status, 200);
  assert.equal((await admin.adminSession()).authenticated, true);

  await check('guest checkout session issues HttpOnly Strict cookies and a no-store antiforgery token', async () => {
    await guest.checkoutSession();
    await otherGuest.checkoutSession();
    assert.ok(guest.cookies.size >= 2, 'Checkout ownership and antiforgery cookies are both required.');
    for (const header of guest.cookieHeaders) {
      assert.match(header, /HttpOnly/i);
      assert.match(header, /SameSite=Strict/i);
    }
    assert.ok(!guest.cookies.has('SkinShop.Admin'), 'Guest checkout must not grant an administrator identity.');
  });
  const ordersBeforeFailures = (await admin.list('orders')).length;
  async function rejected(client, body, status, code, options = {}) {
    const result = await client.request('POST', checkoutPath, body, { key: randomUUID(), ...options });
    assert.equal(result.status, status);
    if (code) assert.equal(result.data?.code, code);
    noStore(result);
    return result;
  }

  await check('order placement rejects missing and invalid antiforgery proof', async () => {
    await rejected(guest, validBody, 400, 'invalid_csrf', { csrf: false });
    await rejected(guest, validBody, 400, 'invalid_csrf', { token: 'SYNTHETIC_INVALID_CSRF' });
  });
  await check('missing and tampered guest ownership cookies cannot place an order', async () => {
    const anonymous = new CheckoutClient(base);
    anonymous.csrfToken = guest.csrfToken;
    const guestCookieNames = [...guest.cookies.keys()].filter(name => !/csrf/i.test(name));
    assert.equal(guestCookieNames.length, 1, 'Expected one protected checkout ownership cookie.');
    for (const [name, value] of guest.cookies) if (/csrf/i.test(name)) anonymous.cookies.set(name, value);
    await rejected(anonymous, validBody, 401, 'checkout_session_required');
    anonymous.cookies.set(guestCookieNames[0], 'SYNTHETIC_TAMPERED_COOKIE');
    await rejected(anonymous, validBody, 401, 'checkout_session_required');
  });
  await check('order placement requires a canonical UUID idempotency key', async () => {
    for (const key of [undefined, 'not-a-uuid', randomUUID().replaceAll('-', '')])
      await rejected(guest, validBody, 400, 'invalid_idempotency_key', { key });
  });
  await check('all required delivery contact fields are validated', async () => {
    for (const field of ['firstName', 'lastName', 'phone', 'email', 'address', 'city']) {
      const invalid = { ...validBody }; delete invalid[field];
      await rejected(guest, invalid, 400, 'invalid_checkout_field');
    }
    await rejected(guest, { ...validBody, firstName: ' '.repeat(2) }, 400, 'invalid_checkout_field');
    await rejected(guest, { ...validBody, address: 'a'.repeat(10000) }, 400, 'invalid_checkout_field');
  });
  await check('checkout rejects malformed email and Tunisian phone numbers', async () => {
    await rejected(guest, { ...validBody, email: 'not-an-email' }, 400, 'invalid_email');
    for (const phone of ['123', '+33123456789', '2212abcd'])
      await rejected(guest, { ...validBody, phone }, 400, 'invalid_phone');
  });
  await check('checkout language is restricted to the three storefront languages', async () => {
    await rejected(guest, { ...validBody, language: 'xx' }, 400, 'invalid_language');
  });
  await check('checkout rejects empty, missing, oversized and duplicated cart lines', async () => {
    for (const items of [null, [], Array.from({ length: 51 }, (_, i) => ({ productId: `missing-${i}`, quantity: 1 }))])
      await rejected(guest, { ...validBody, items }, 400, 'invalid_cart');
    await rejected(guest, { ...validBody, items: [...oneItems, ...oneItems] }, 400, 'duplicate_line');
  });
  await check('checkout bounds quantities and requires each product identity', async () => {
    for (const items of [[null], [{ productId: '', quantity: 1 }], [{ productId: 'demo-cleanser', quantity: 0 }], [{ productId: 'demo-cleanser', quantity: 101 }]])
      await rejected(guest, { ...validBody, items }, 400, 'invalid_line');
  });
  await check('delivery cannot lift merchandise below the 10 TND minimum', async () => {
    await rejected(guest, { ...validBody, items: [{ productId: 'demo-lotion', quantity: 1 }] }, 422, 'minimum_order');
  });
  await check('unknown products cannot be submitted with forged accepted prices', async () => {
    await rejected(guest, { ...validBody, items: [{ productId: randomUUID(), quantity: 1 }] }, 422, 'unknown_product');
  });
  await check('checkout requires a complete bounded expected price snapshot', async () => {
    for (const expectedQuote of [null, { ...oneQuote, items: [] }, { ...oneQuote, totalMillimes: -1 }])
      await rejected(guest, { ...validBody, expectedQuote }, 400, 'invalid_expected_quote');
  });
  await check('forged expected total and line price require a fresh quote instead of creating an order', async () => {
    await rejected(guest, { ...validBody, expectedQuote: { ...oneQuote, totalMillimes: oneQuote.totalMillimes + 1 } }, 409, 'price_changed');
    await rejected(guest, { ...validBody, expectedQuote: { ...oneQuote, items: [{ ...oneQuote.items[0], unitPriceMillimes: 1 }] } }, 409, 'price_changed');
    assert.equal((await admin.list('orders')).length, ordersBeforeFailures, 'Rejected checkouts must not insert orders.');
  });

  const concurrentKey = randomUUID();
  const forgedBody = {
    ...validBody, customerId: randomUUID(), status: 'delivered', paymentMethod: 'stripe', paymentStatus: 'paid',
    exactItemsSecured: true, deliveryConfirmed: true, paymentConfirmed: true,
    subtotalMillimes: 1, discountMillimes: 100000, shippingMillimes: 0, totalMillimes: 1,
    items: [{ ...oneItems[0], productName: 'FORGED_PRODUCT_NAME', unitPriceMillimes: 1 }],
    cardNumber: 'SENSITIVE_SYNTHETIC_CHECKOUT_CARD', cvv: 'SENSITIVE_SYNTHETIC_CHECKOUT_CVV',
    iban: 'SENSITIVE_SYNTHETIC_CHECKOUT_IBAN', bankAccount: 'SENSITIVE_SYNTHETIC_CHECKOUT_BANK'
  };
  let mainReceipt;
  let independentReceipt;
  await check('concurrent retries create exactly one cash-on-delivery order and one audit event', async () => {
    const auditBefore = (await admin.list('audit')).length;
    const results = await Promise.all(Array.from({ length: 8 }, () => guest.request('POST', checkoutPath, forgedBody, { key: concurrentKey })));
    assert.ok(results.every(result => [200, 201].includes(result.status)), 'Every equivalent concurrent checkout must succeed.');
    assert.equal(results.filter(result => result.status === 201).length, 1, 'Only the winning request may create an order.');
    mainReceipt = results[0].data;
    for (const result of results) { noStore(result); assert.deepEqual(result.data, mainReceipt); assertSafe(result.data, true); }
    assert.equal((await admin.list('orders')).length, ordersBeforeFailures + 1);
    assert.equal((await admin.list('audit')).length, auditBefore + 1, 'Idempotent replay must not append duplicate audit events.');
    assert.equal(mainReceipt.currency, 'TND');
    assert.equal(mainReceipt.status, 'confirmed');
    assert.equal(mainReceipt.paymentMethod, 'cash_on_delivery');
    assert.equal(mainReceipt.paymentStatus, 'pending');
    assert.deepEqual(receiptPrice(mainReceipt), { subtotalMillimes: 18500, discountMillimes: 0, shippingMillimes: 8000, totalMillimes: 26500 });
    assert.equal(mainReceipt.items[0].unitPriceMillimes, 18500);
    assert.notEqual(mainReceipt.items[0].productName, 'FORGED_PRODUCT_NAME');
  });
  await check('administration receives customer contacts and authoritative order snapshots without financial credentials', async () => {
    const order = await admin.record('orders', mainReceipt.orderId);
    for (const field of ['firstName', 'lastName', 'email', 'address', 'city']) assert.equal(order[field], validBody[field]);
    assert.equal(order.phone, '+21622123456', 'Local Tunisian phone numbers must be normalized for fulfillment.');
    assert.equal(order.customerId, null);
    assert.equal(order.status, 'confirmed'); assert.equal(order.paymentStatus, 'pending');
    assert.equal(order.paymentMethod, 'cash_on_delivery');
    assert.equal(order.totalMillimes, 26500); assert.equal(order.shippingMillimes, 8000);
    assert.equal(order.items[0].unitPriceMillimes, 18500);
    assert.equal(order.exactItemsSecured, false); assert.equal(order.deliveryConfirmed, false); assert.equal(order.paymentConfirmed, false);
    assertSafe(order);
  });
  await check('changed checkout details cannot reuse an accepted idempotency key', async () => {
    await rejected(guest, { ...forgedBody, address: 'Different synthetic address' }, 409, 'idempotency_conflict', { key: concurrentKey });
    await rejected(guest, { ...forgedBody, items: [{ productId: 'demo-cleanser', quantity: 2 }] }, 409, 'idempotency_conflict', { key: concurrentKey });
    assert.equal((await admin.list('orders')).length, ordersBeforeFailures + 1);
  });
  await check('guest sessions cannot inspect another receipt or enumerate orders', async () => {
    const owned = await guest.request('GET', `${checkoutPath}/${mainReceipt.orderId}`);
    assert.equal(owned.status, 200); noStore(owned); const { fulfillment, ...accepted } = owned.data;
    assert.deepEqual(accepted, mainReceipt); assert.equal(fulfillment.currentTotalMillimes, mainReceipt.quote.totalMillimes); assertSafe(owned.data, true);
    const strangers = [otherGuest, new CheckoutClient(base)];
    for (const client of strangers) {
      const result = await client.request('GET', `${checkoutPath}/${mainReceipt.orderId}`);
      assert.equal(result.status, 404); noStore(result);
      assert.equal(result.data?.code, 'not_found');
    }
    assert.equal((await guest.request('GET', `${checkoutPath}/${randomUUID()}`)).status, 404);
    assert.equal((await guest.request('GET', checkoutPath)).status, 405);
    assert.equal((await guest.request('GET', '/api/admin/orders')).status, 401);
    assert.equal((await guest.request('POST', '/api/admin/orders', validBody)).status, 401);
  });
  await check('the same retry key belongs independently to each guest session', async () => {
    const result = await otherGuest.request('POST', checkoutPath, validBody, { key: concurrentKey });
    assert.equal(result.status, 201); assert.notEqual(result.data.orderId, mainReceipt.orderId);
    independentReceipt = result.data;
    assert.equal((await guest.request('GET', `${checkoutPath}/${result.data.orderId}`)).status, 404);
    assert.equal((await otherGuest.request('GET', `${checkoutPath}/${result.data.orderId}`)).status, 200);
  });

  const thresholdItems = ['demo-cleanser', 'demo-shampoo', 'demo-lotion'].map(productId => ({ productId, quantity: 2 }));
  const thresholdQuote = await quoted(otherGuest, thresholdItems);
  const thresholdBody = bodyFor(thresholdItems, thresholdQuote, `${unique}-free`, { language: 'ar', phone: '+21622123456' });
  const thresholdKey = randomUUID();
  let thresholdReceipt;
  await check('a multi-item order at exactly 100 TND receives free delivery once for the whole order', async () => {
    const result = await otherGuest.request('POST', checkoutPath, thresholdBody, { key: thresholdKey });
    assert.equal(result.status, 201); noStore(result); thresholdReceipt = result.data;
    assertSafe(thresholdReceipt, true);
    assert.deepEqual(receiptPrice(thresholdReceipt), { subtotalMillimes: 100000, discountMillimes: 0, shippingMillimes: 0, totalMillimes: 100000 });
    assert.equal(thresholdReceipt.items.length, 3);
    assert.equal((await admin.record('orders', thresholdReceipt.orderId)).phone, thresholdBody.phone);
  });

  const createdProduct = await admin.request('POST', '/api/admin/products', {
    nameFr: `Produit checkout ${unique}`, nameAr: 'منتج تجريبي للدفع', nameEn: `Checkout product ${unique}`,
    brand: 'Synthetic checkout brand', area: 'Face', type: 'Cleanser', basePriceMillimes: 18500,
    availability: 'source_on_demand', leadTimeMinDays: 3, leadTimeMaxDays: 5, imagePath: '/assets/cleanser.png'
  });
  assert.equal(createdProduct.status, 201);
  let product = createdProduct.data;
  const pricedItems = [{ productId: product.id, quantity: 1 }];
  const acceptedPrice = await quoted(guest, pricedItems);
  const pricedBody = bodyFor(pricedItems, acceptedPrice, `${unique}-stale`, { language: 'en' });
  const pricedKey = randomUUID();
  let pricedReceipt;
  await check('catalog price changes invalidate fresh checkout but leave accepted retries at their original price', async () => {
    const first = await guest.request('POST', checkoutPath, pricedBody, { key: pricedKey });
    assert.equal(first.status, 201); pricedReceipt = first.data;
    product = await admin.update('products', product, { basePriceMillimes: 20000 });
    await rejected(guest, pricedBody, 409, 'price_changed');
    const replay = await guest.request('POST', checkoutPath, pricedBody, { key: pricedKey });
    assert.equal(replay.status, 200); assert.deepEqual(replay.data, pricedReceipt);
    const fresh = await quoted(guest, pricedItems);
    assert.equal(fresh.totalMillimes, 28000);
    assert.equal((await admin.record('orders', pricedReceipt.orderId)).totalMillimes, 26500);
    product = await admin.update('products', product, { basePriceMillimes: 18500 });
  });
  await check('unavailable and archived catalog items cannot create fresh checkouts', async () => {
    product = await admin.update('products', product, { availability: 'unavailable' });
    await rejected(guest, pricedBody, 422, 'unknown_product');
    product = await admin.update('products', product, { availability: 'source_on_demand' });
    const archived = await admin.request('DELETE', `/api/admin/products/${product.id}?version=${product.version}`);
    assert.equal(archived.status, 200);
    await rejected(guest, pricedBody, 422, 'unknown_product');
    const stored = await admin.record('products', product.id);
    const restored = await admin.request('POST', `/api/admin/products/${product.id}/restore`, { version: stored.version });
    assert.equal(restored.status, 200); product = restored.data;
  });

  let deliveredOrder = await admin.record('orders', mainReceipt.orderId);
  await check('a customer-created order is fulfilled through sourcing, secured packing and shipment', async () => {
    deliveredOrder = await admin.update('orders', deliveredOrder, { status: 'sourcing' });
    const prematurePack = await admin.request('PUT', `/api/admin/orders/${deliveredOrder.id}`, { ...deliveredOrder, status: 'packed', exactItemsSecured: false });
    assert.equal(prematurePack.status, 409); assert.equal(prematurePack.data.code, 'items_not_secured');
    await sourceRemaining(admin, deliveredOrder.id);
    deliveredOrder = await admin.record('orders', deliveredOrder.id);
    deliveredOrder = await admin.update('orders', deliveredOrder, { status: 'packed', exactItemsSecured: true });
    deliveredOrder = await admin.update('orders', deliveredOrder, { status: 'shipped' });
    deliveredOrder = await admin.update('orders', deliveredOrder, { status: 'out_for_delivery' });
    const receipt = await guest.request('GET', `${checkoutPath}/${deliveredOrder.id}`);
    assert.equal(receipt.status, 200); assert.equal(receipt.data.status, 'out_for_delivery');
    assert.deepEqual(receiptPrice(receipt.data), receiptPrice(mainReceipt));
  });
  await check('COD delivery requires both physical delivery and payment confirmation before the receipt becomes paid', async () => {
    for (const proof of [{ deliveryConfirmed: false, paymentConfirmed: true }, { deliveryConfirmed: true, paymentConfirmed: false }]) {
      const result = await admin.request('PUT', `/api/admin/orders/${deliveredOrder.id}`, { ...deliveredOrder, ...proof, status: 'delivered' });
      assert.equal(result.status, 400);
    }
    assert.equal((await guest.request('GET', `${checkoutPath}/${deliveredOrder.id}`)).data.paymentStatus, 'pending');
    deliveredOrder = await admin.update('orders', deliveredOrder, { status: 'delivered', deliveryConfirmed: true, paymentConfirmed: true });
    const result = await guest.request('GET', `${checkoutPath}/${deliveredOrder.id}`);
    assert.equal(result.status, 200); assert.equal(result.data.status, 'delivered'); assert.equal(result.data.paymentStatus, 'paid');
    assertSafe(result.data, true);
    assert.equal(result.data.quote.totalMillimes, 26500);
  });

  const resolvePath = key => `/api/checkout/attempts/${key}/resolve`;
  async function resolveAttempt(client, key) {
    const result = await client.request('POST', resolvePath(key));
    assert.equal(result.status, 200); noStore(result);
    if (result.data.state === 'accepted') assertSafe(result.data.receipt, true);
    return result.data;
  }
  await check('reload recovery returns the private original acceptance receipt despite later fulfillment changes', async () => {
    const result = await resolveAttempt(guest, concurrentKey);
    assert.equal(result.state, 'accepted');
    assert.deepEqual(result.receipt, mainReceipt);
    assert.equal(result.receipt.status, 'confirmed'); assert.equal(result.receipt.paymentStatus, 'pending');
    const other = await resolveAttempt(otherGuest, concurrentKey);
    assert.equal(other.state, 'accepted'); assert.deepEqual(other.receipt, independentReceipt);
    assert.notEqual(other.receipt.orderId, result.receipt.orderId, 'Resolving the same key in another guest session must not expose its receipt.');
    const noProof = await guest.request('POST', resolvePath(concurrentKey), undefined, { csrf: false });
    assert.equal(noProof.status, 400); assert.equal(noProof.data?.code, 'invalid_csrf');
  });
  const closedKey = randomUUID();
  await check('resolving an absent checkout durably closes its key and prevents a delayed submission', async () => {
    const orderCount = (await admin.list('orders')).length;
    assert.deepEqual(await resolveAttempt(guest, closedKey), { state: 'closed' });
    assert.deepEqual(await resolveAttempt(guest, closedKey), { state: 'closed' });
    await rejected(guest, validBody, 409, 'attempt_closed', { key: closedKey });
    assert.equal((await admin.list('orders')).length, orderCount, 'A late request with a durably closed key must not insert an order.');
  });
  await check('a guest checkout closure cannot close the same key for another guest', async () => {
    const accepted = await otherGuest.request('POST', checkoutPath, validBody, { key: closedKey });
    assert.equal(accepted.status, 201);
    const recovered = await resolveAttempt(otherGuest, closedKey);
    assert.equal(recovered.state, 'accepted'); assert.deepEqual(recovered.receipt, accepted.data);
    assert.deepEqual(await resolveAttempt(guest, closedKey), { state: 'closed' });
  });
  await check('concurrent recovery and submission yield one accepted order or a closed key with no late duplicate', async () => {
    const key = randomUUID();
    const orderCount = (await admin.list('orders')).length;
    const auditCount = (await admin.list('audit')).length;
    const [resolution, submission] = await Promise.all([
      guest.request('POST', resolvePath(key)),
      guest.request('POST', checkoutPath, validBody, { key })
    ]);
    assert.equal(resolution.status, 200); noStore(resolution);
    const replay = await guest.request('POST', checkoutPath, validBody, { key });
    if (resolution.data.state === 'accepted') {
      assert.equal(submission.status, 201);
      assert.deepEqual(resolution.data.receipt, submission.data); assertSafe(resolution.data.receipt, true);
      assert.equal(replay.status, 200); assert.deepEqual(replay.data, submission.data);
      assert.equal((await admin.list('orders')).length, orderCount + 1);
      assert.equal((await admin.list('audit')).length, auditCount + 1);
    } else {
      assert.deepEqual(resolution.data, { state: 'closed' });
      for (const result of [submission, replay]) { assert.equal(result.status, 409); assert.equal(result.data?.code, 'attempt_closed'); }
      assert.equal((await admin.list('orders')).length, orderCount);
      assert.equal((await admin.list('audit')).length, auditCount);
    }
  });

  // Retain cookies, antiforgery proof and an untouched accepted order in memory.
  // The root runner calls verifyCheckoutRestart after restarting the same API
  // with the same disposable database and persisted data-protection key folder.
  restartState = { base, admin, guest, otherGuest, thresholdKey, thresholdBody, thresholdReceipt, closedKey, validBody,
    deliveredId: deliveredOrder.id };
  await check('checkout rate limiting eventually rejects repeated submissions without inserting orders', async () => {
    const orderCount = (await admin.list('orders')).length;
    let limited = false;
    for (let attempt = 0; attempt < 125; attempt++) {
      const result = await guest.request('POST', checkoutPath, validBody, { key: 'SYNTHETIC_INVALID_RETRY_KEY' });
      if (result.status === 429) { limited = true; break; }
      assert.equal(result.status, 400); assert.equal(result.data?.code, 'invalid_idempotency_key');
    }
    assert.ok(limited, 'The checkout endpoint must rate-limit abusive repeated requests.');
    const bypass = await guest.request('POST', checkoutPath, validBody, {
      key: 'SYNTHETIC_INVALID_RETRY_KEY', extraHeaders: { 'X-Forwarded-For': '192.0.2.123' }
    });
    assert.equal(bypass.status, 429, 'An untrusted forwarded IP must not bypass the limiter.');
    assert.equal((await admin.list('orders')).length, orderCount);
  });
  console.log(`${passed} guest checkout integration checks passed.`);
  return { passed };
}

export async function verifyCheckoutRestart() {
  assert.ok(restartState, 'Run the isolated checkout suite before its restart verification.');
  const { admin, guest, otherGuest, thresholdKey, thresholdBody, thresholdReceipt, closedKey, validBody, deliveredId } = restartState;
  const checkoutPath = '/api/checkout/orders';
  const countBefore = (await admin.list('orders')).length;
  const auditBefore = (await admin.list('audit')).length;
  const owned = await otherGuest.request('GET', `${checkoutPath}/${thresholdReceipt.orderId}`);
  assert.equal(owned.status, 200); noStore(owned); const { fulfillment, ...accepted } = owned.data;
  assert.deepEqual(accepted, thresholdReceipt); assert.equal(fulfillment.currentTotalMillimes, thresholdReceipt.quote.totalMillimes); assertSafe(owned.data, true);
  const other = await guest.request('GET', `${checkoutPath}/${thresholdReceipt.orderId}`);
  assert.equal(other.status, 404); assert.equal(other.data?.code, 'not_found');
  const anonymous = await new CheckoutClient(restartState.base).request('GET', `${checkoutPath}/${thresholdReceipt.orderId}`);
  assert.equal(anonymous.status, 404);
  const replay = await otherGuest.request('POST', checkoutPath, thresholdBody, { key: thresholdKey });
  assert.equal(replay.status, 200); assert.deepEqual(replay.data, thresholdReceipt);
  const closed = await guest.request('POST', `/api/checkout/attempts/${closedKey}/resolve`);
  assert.equal(closed.status, 200); assert.deepEqual(closed.data, { state: 'closed' });
  const late = await guest.request('POST', checkoutPath, validBody, { key: closedKey });
  assert.equal(late.status, 409); assert.equal(late.data?.code, 'attempt_closed');
  assert.equal((await admin.list('orders')).length, countBefore, 'A replay after restart must not create a second order.');
  assert.equal((await admin.list('audit')).length, auditBefore, 'A replay after restart must not append duplicate audit events.');
  const delivered = await guest.request('GET', `${checkoutPath}/${deliveredId}`);
  assert.equal(delivered.status, 200); assert.equal(delivered.data.status, 'delivered'); assert.equal(delivered.data.paymentStatus, 'paid');
  assert.equal(delivered.data.quote.totalMillimes, 26500); assertSafe(delivered.data, true);
  console.log('PASS protected guest ownership, private receipts, accepted pricing, delivery status, checkout idempotency and recovery closures survive API restart');
}
