import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { verifyRegisteredAccount } from './account-security-smoke.mjs';

// This module has no import-time mutations. Only the isolated integration runner
// supplies its disposable database, unused loopback port and generated staff login.
let restartState;
const secretKeys = /^(password|passwordHash|cardNumber|pan|cvv|cvc|iban|bankAccount|bankAccountNumber|bankDetails|paymentToken|cardholderName|guestOwnerHash|ownerHash|requestHash|payloadHash|idempotencyKey|authVersion)$/i;
const receiptPrivateKeys = /^(firstName|lastName|phone|email|address|city|customerId|guestId|guestSessionId|sessionId|ownerId|createdByAdminId)$/i;

function assertSafe(value, receipt = false) {
  if (Array.isArray(value)) value.forEach(child => assertSafe(child, receipt));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!secretKeys.test(key), `Credential, financial or ownership secret exposed: ${key}`);
      if (receipt) assert.ok(!receiptPrivateKeys.test(key), `Private contact or identity exposed in receipt: ${key}`);
      assertSafe(child, receipt);
    }
  }
  if (typeof value === 'string') assert.ok(!value.includes('SENSITIVE_SYNTHETIC_ACCOUNT'), 'Untrusted financial payload was serialized.');
}

function noStore(result) {
  assert.ok(result.headers.get('cache-control')?.includes('no-store'), 'Account and checkout responses must prevent caching.');
}

class AccountClient {
  cookies = new Map();
  cookieHeaders = [];
  csrfToken;
  user;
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
  async accountSession() {
    const result = await this.request('GET', '/api/account/session');
    assert.equal(result.status, 200); noStore(result);
    assert.ok(typeof result.data.csrfToken === 'string' && result.data.csrfToken.length > 20);
    this.csrfToken = result.data.csrfToken;
    this.user = result.data.user;
    return result.data;
  }
  async checkoutSession() {
    const result = await this.request('GET', '/api/checkout/session');
    assert.equal(result.status, 200); noStore(result);
    this.csrfToken = result.data.csrfToken;
    return result.data;
  }
  async adminSession() {
    const result = await this.request('GET', '/api/admin/session');
    assert.equal(result.status, 200); noStore(result);
    this.csrfToken = result.data.csrfToken;
    return result.data;
  }
  async wallet() {
    const result = await this.request('GET', '/api/account/wallet');
    assert.equal(result.status, 200); noStore(result);
    assert.ok(Number.isSafeInteger(result.data.balancePoints));
    assert.ok(Array.isArray(result.data.entries));
    for (const entry of result.data.entries) {
      assert.ok(entry.id && entry.orderId && entry.createdAt);
      assert.ok(['earned', 'redeemed', 'redemption_restored'].includes(entry.kind));
      assert.ok(Number.isSafeInteger(entry.points));
    }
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

async function quoted(client, items, activateReward = false) {
  const result = await client.request('POST', '/api/quotes', { items, activateReward });
  assert.equal(result.status, 200);
  const { subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes } = result.data.quote;
  return { subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes, items: result.data.items };
}

function checkoutBody(client, items, expectedQuote, suffix, activateReward = false, changes = {}) {
  return {
    firstName: 'Synthetic', lastName: 'Account Buyer', phone: '22123457',
    email: `account-delivery-${suffix}@example.invalid`, address: 'Synthetic account delivery address',
    city: 'Tunis', language: 'fr', items, expectedQuote, activateReward,
    expectedCustomerId: client.user?.id ?? null, ...changes
  };
}

async function deliver(admin, orderId) {
  await sourceRemaining(admin, orderId);
  let order = await admin.record('orders', orderId);
  order = await admin.update('orders', order, { status: 'packed', exactItemsSecured: true });
  order = await admin.update('orders', order, { status: 'shipped' });
  return admin.update('orders', order, { status: 'delivered', paymentConfirmed: true, deliveryConfirmed: true });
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

function registration(suffix, changes = {}) {
  return {
    firstName: 'Synthetic', lastName: 'Account', email: `account-${suffix}@example.invalid`,
    password: `Synthetic-account-${randomUUID()}!`, ...changes
  };
}

export async function runAccountSmoke() {
  const base = process.env.BASE_URL;
  const url = new URL(base);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Account tests require a loopback service.');
  assert.notEqual(url.port, '5080', 'Account tests must not use the development shop port.');
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  assert.match(adminEmail ?? '', /^admin-[a-f0-9]{32}@example\.invalid$/, 'Only the disposable runner may supply test credentials.');
  assert.ok(adminPassword && adminPassword.length >= 14);
  let passed = 0;
  async function check(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
  const admin = new AccountClient(base);
  const customer = new AccountClient(base);
  const other = new AccountClient(base);
  const guest = new AccountClient(base);
  const revocable = new AccountClient(base);
  const secondDevice = new AccountClient(base);
  const unique = randomUUID();
  const customerInput = registration(`${unique}-main`, { email: `ACCOUNT-${unique}-MAIN@example.invalid` });
  const otherInput = registration(`${unique}-other`);
  const revocableInput = registration(`${unique}-revocable`);
  const checkoutPath = '/api/checkout/orders';
  const minimumItems = [{ productId: 'demo-cleanser', quantity: 1 }];
  const hundredItems = ['demo-cleanser', 'demo-shampoo', 'demo-lotion'].map(productId => ({ productId, quantity: 2 }));

  await admin.adminSession();
  assert.equal((await admin.request('POST', '/api/admin/login', { email: adminEmail, password: adminPassword })).status, 200);
  assert.equal((await admin.adminSession()).authenticated, true);
  await customer.accountSession();
  await other.accountSession();
  await guest.accountSession();
  await revocable.accountSession();

  await check('anonymous customer session exposes no account or wallet and private routes require authentication', async () => {
    const session = await guest.accountSession();
    assert.equal(session.authenticated, false); assert.equal(session.user, null); assert.equal(session.wallet, null);
    for (const path of ['/api/account/wallet', '/api/account/orders']) {
      const result = await guest.request('GET', path);
      assert.equal(result.status, 401); noStore(result);
    }
  });
  await check('registration and login reject missing antiforgery proof without creating accounts', async () => {
    const before = (await admin.list('users')).length;
    for (const [path, body] of [['/api/account/register', customerInput], ['/api/account/login', { email: customerInput.email, password: customerInput.password }]]) {
      const result = await customer.request('POST', path, body, { csrf: false });
      assert.equal(result.status, 400); assert.equal(result.data?.code, 'invalid_csrf'); noStore(result);
    }
    assert.equal((await admin.list('users')).length, before);
  });
  await check('registration validates names, email and password length', async () => {
    for (const [changes, code] of [[{ firstName: '  ' }, 'invalid_account_field'], [{ email: 'not-an-email' }, 'invalid_email'], [{ password: 'TooShort!1234' }, 'password_length']]) {
      const result = await customer.request('POST', '/api/account/register', { ...customerInput, ...changes });
      assert.equal(result.status, 400); assert.equal(result.data?.code, code); noStore(result);
    }
  });
  await check('self-registration creates an active customer and ignores forged staff roles, wallet and financial fields', async () => {
    const result = await customer.request('POST', '/api/account/register', {
      ...customerInput, id: 'SYNTHETIC_FORGED_ACCOUNT_ID', role: 'admin', isActive: false, points: 100000,
      balancePoints: 100000, emailVerified: true,
      cardNumber: 'SENSITIVE_SYNTHETIC_ACCOUNT_CARD', cvv: 'SENSITIVE_SYNTHETIC_ACCOUNT_CVV'
    });
    assert.ok([200, 201].includes(result.status)); noStore(result); assert.equal(result.data.authenticated, true);
    const pending = await customer.accountSession();
    assert.equal(pending.user.emailVerified, false); assert.equal(pending.wallet, null);
    await verifyRegisteredAccount(customer, customerInput.email);
    const session = await customer.accountSession();
    assert.equal(session.authenticated, true); assert.equal(session.user.email, customerInput.email.toLowerCase());
    assert.equal(session.user.emailVerified, true);
    assert.notEqual(session.user.id, 'SYNTHETIC_FORGED_ACCOUNT_ID'); assert.equal(session.wallet.balancePoints, 0);
    const stored = await admin.record('users', session.user.id);
    assert.equal(stored.role, 'customer'); assert.equal(stored.isActive, true);
    assert.deepEqual((await customer.wallet()).entries, []);
    assert.ok(customer.cookies.has('SkinShop.Customer')); assert.ok(!customer.cookies.has('SkinShop.Admin'));
    for (const header of customer.cookieHeaders.filter(header => header.startsWith('SkinShop.Customer='))) {
      assert.match(header, /HttpOnly/i); assert.match(header, /SameSite=Strict/i);
    }
  });
  await check('customer identities cannot read or mutate staff management resources', async () => {
    for (const [method, path, body] of [['GET', '/api/admin/orders'], ['GET', '/api/admin/users'], ['POST', '/api/admin/products', {}]]) {
      const result = await customer.request(method, path, body);
      assert.ok([401, 403].includes(result.status)); noStore(result);
    }
    const session = await customer.adminSession();
    assert.equal(session.authenticated, false);
    await customer.accountSession();
  });
  await check('email uniqueness is case-insensitive and repeated registration neither reveals nor overwrites the original account', async () => {
    const result = await guest.request('POST', '/api/account/register', { ...customerInput, email: customerInput.email.toLowerCase(), firstName: 'Forged replacement' });
    // The answer must match a genuine sign-up, so it cannot reveal which emails have accounts.
    assert.equal(result.status, 200); assert.deepEqual(result.data, { authenticated: true });
    assert.equal((await admin.record('users', customer.user.id)).firstName, customerInput.firstName);
    assert.equal((await guest.accountSession()).authenticated, false);
  });
  await check('incorrect credentials and administrator credentials cannot authenticate a customer account', async () => {
    for (const body of [{ email: customerInput.email, password: 'Incorrect synthetic password' }, { email: adminEmail, password: adminPassword }]) {
      const result = await guest.request('POST', '/api/account/login', body);
      assert.equal(result.status, 401); assert.equal(result.data?.code, 'invalid_credentials'); noStore(result);
    }
    assert.equal((await guest.accountSession()).authenticated, false);
    assert.ok(!guest.cookies.has('SkinShop.Admin') && !guest.cookies.has('SkinShop.Customer'));
  });
  await check('independent registered accounts begin with separate empty wallets and order history', async () => {
    for (const [client, input] of [[other, otherInput], [revocable, revocableInput]]) {
      const result = await client.request('POST', '/api/account/register', input);
      assert.ok([200, 201].includes(result.status));
      await client.accountSession();
      await verifyRegisteredAccount(client, input.email);
      assert.equal((await client.accountSession()).authenticated, true);
      assert.deepEqual(await client.wallet(), { balancePoints: 0, entries: [] });
      const orders = await client.request('GET', '/api/account/orders');
      assert.equal(orders.status, 200); assert.deepEqual(orders.data, []); noStore(orders);
    }
    assert.notEqual(customer.user.id, other.user.id);
  });
  await check('guest and customer quote rewards use the authenticated server wallet instead of supplied identity and balances', async () => {
    for (const [client, code] of [[guest, 'account_required'], [customer, 'insufficient_points']]) {
      const result = await client.request('POST', '/api/quotes', { items: minimumItems, activateReward: true,
        customerId: customer.user.id, availablePoints: 999999, balancePoints: 999999, isRegisteredCustomer: true });
      assert.equal(result.status, 422); assert.equal(result.data?.code, code);
    }
    assert.equal((await customer.wallet()).balancePoints, 0);
  });

  await customer.checkoutSession();
  await other.checkoutSession();
  await guest.checkoutSession();
  const roundedItems = [{ productId: 'demo-lotion', quantity: 3 }];
  const roundedQuote = await quoted(customer, roundedItems);
  const roundedKey = randomUUID();
  const roundedBody = checkoutBody(customer, roundedItems, roundedQuote, `${unique}-rounded`);
  let roundedReceipt;
  await check('signed-in checkout binds the order to the actual customer and never trusts supplied status, prices or identity', async () => {
    const result = await customer.request('POST', checkoutPath, { ...roundedBody, customerId: other.user.id,
      paymentStatus: 'paid', status: 'delivered', availablePoints: 100000, totalMillimes: 1 }, { key: roundedKey });
    assert.equal(result.status, 201); noStore(result); roundedReceipt = result.data; assertSafe(result.data, true);
    assert.deepEqual(result.data.quote, { subtotalMillimes: 28500, discountMillimes: 0, shippingMillimes: 8000, totalMillimes: 36500 });
    const order = await admin.record('orders', result.data.orderId);
    assert.equal(order.customerId, customer.user.id); assert.equal(order.status, 'confirmed'); assert.equal(order.paymentStatus, 'pending');
    assert.equal((await customer.wallet()).balancePoints, 0); assert.equal((await other.wallet()).balancePoints, 0);
  });
  await check('quotes, pending orders and shipping do not award points before delivery and confirmed payment', async () => {
    await quoted(customer, roundedItems);
    await sourceRemaining(admin, roundedReceipt.orderId);
    let order = await admin.record('orders', roundedReceipt.orderId);
    order = await admin.update('orders', order, { status: 'packed', exactItemsSecured: true });
    assert.deepEqual(await customer.wallet(), { balancePoints: 0, entries: [] });
    await admin.update('orders', order, { status: 'shipped' });
    assert.deepEqual(await customer.wallet(), { balancePoints: 0, entries: [] });
  });
  await check('delivered paid net merchandise of 28.500 TND earns 29 points once and excludes the delivery fee', async () => {
    let order = await admin.record('orders', roundedReceipt.orderId);
    order = await admin.update('orders', order, { status: 'delivered', paymentConfirmed: true, deliveryConfirmed: true });
    const wallet = await customer.wallet();
    assert.equal(wallet.balancePoints, 29); assert.equal(wallet.entries.length, 1);
    assert.equal(wallet.entries[0].kind, 'earned'); assert.equal(wallet.entries[0].points, 29);
    assert.equal(wallet.entries[0].orderId, roundedReceipt.orderId);
    await admin.update('orders', order, {});
    assert.deepEqual(await customer.wallet(), wallet, 'A repeated delivered update cannot credit the same spend again.');
  });
  await check('customer order lists and private receipts are scoped to the current account', async () => {
    const own = await customer.request('GET', '/api/account/orders');
    assert.equal(own.status, 200); noStore(own); assert.equal(own.data.length, 1); assertSafe(own.data, true);
    assert.equal(own.data[0].orderId, roundedReceipt.orderId); assert.equal(own.data[0].status, 'delivered');
    const receipt = await customer.request('GET', `/api/account/orders/${roundedReceipt.orderId}`);
    assert.equal(receipt.status, 200); assertSafe(receipt.data, true); assert.equal(receipt.data.paymentStatus, 'paid');
    for (const client of [other, guest]) {
      const foreign = await client.request('GET', `/api/account/orders/${roundedReceipt.orderId}`);
      assert.ok([401, 404].includes(foreign.status)); noStore(foreign);
      const checkoutReceipt = await client.request('GET', `${checkoutPath}/${roundedReceipt.orderId}`);
      assert.equal(checkoutReceipt.status, 404);
    }
    assert.equal((await other.wallet()).entries.length, 0);
  });

  const fixture = async (name, price) => {
    const result = await admin.request('POST', '/api/admin/products', {
      nameFr: `Produit compte ${name} ${unique}`, nameAr: 'منتج تجريبي للحساب', nameEn: `Account product ${name} ${unique}`,
      brand: 'Synthetic account brand', area: 'Face', type: 'Cleanser', basePriceMillimes: price,
      availability: 'source_on_demand', leadTimeMinDays: 3, leadTimeMaxDays: 5, imagePath: '/assets/cleanser.png'
    });
    assert.equal(result.status, 201); return result.data;
  };
  const ninetyFive = await fixture('95', 95000);
  const ten = await fixture('10', 10000);
  const topupItems = [{ productId: ninetyFive.id, quantity: 1 }];
  const topupBody = checkoutBody(customer, topupItems, await quoted(customer, topupItems), `${unique}-topup`);
  const topupResult = await customer.request('POST', checkoutPath, topupBody, { key: randomUUID() });
  assert.equal(topupResult.status, 201);
  await deliver(admin, topupResult.data.orderId);
  await check('points accumulate beyond 100 and the 10 percent reward remains optional', async () => {
    const before = await customer.wallet(); assert.equal(before.balancePoints, 124);
    const normal = await quoted(customer, hundredItems, false);
    assert.equal(normal.discountMillimes, 0); assert.equal(normal.totalMillimes, 100000); assert.equal(normal.shippingMillimes, 0);
    const reward = await quoted(customer, hundredItems, true);
    assert.deepEqual({ ...reward, items: undefined }, { subtotalMillimes: 100000, discountMillimes: 10000, shippingMillimes: 8000, totalMillimes: 98000, items: undefined });
    assert.deepEqual(await customer.wallet(), before, 'Merely quoting a reward must not reserve or spend points.');
  });
  await check('the minimum is enforced after the reward discount and failed orders cannot spend points or create history', async () => {
    const before = await customer.wallet();
    const orderCount = (await admin.list('orders')).length;
    const items = [{ productId: ten.id, quantity: 1 }];
    const quote = await customer.request('POST', '/api/quotes', { items, activateReward: true });
    assert.equal(quote.status, 422); assert.equal(quote.data?.code, 'minimum_order');
    const body = checkoutBody(customer, items, { subtotalMillimes: 10000, discountMillimes: 1000, shippingMillimes: 8000, totalMillimes: 17000,
      items: [{ productId: ten.id, quantity: 1, unitPriceMillimes: 10000 }] }, `${unique}-minimum`, true);
    const result = await customer.request('POST', checkoutPath, body, { key: randomUUID() });
    assert.equal(result.status, 422); assert.equal(result.data?.code, 'minimum_order');
    assert.deepEqual(await customer.wallet(), before); assert.equal((await admin.list('orders')).length, orderCount);
  });
  await check('stale prices, unknown products and changed checkout identities roll back without reward debits', async () => {
    const before = await customer.wallet();
    const orderCount = (await admin.list('orders')).length;
    const quote = await quoted(customer, hundredItems, true);
    const body = checkoutBody(customer, hundredItems, quote, `${unique}-invalid`, true);
    const probes = [
      [{ ...body, expectedQuote: { ...quote, totalMillimes: quote.totalMillimes + 1 } }, 409, 'price_changed'],
      [{ ...body, items: [{ productId: randomUUID(), quantity: 1 }] }, 422, 'unknown_product'],
      [{ ...body, expectedCustomerId: other.user.id }, 409, 'checkout_identity_changed'],
      [{ ...body, expectedCustomerId: null }, 409, 'checkout_identity_changed']
    ];
    for (const [input, status, code] of probes) {
      const result = await customer.request('POST', checkoutPath, input, { key: randomUUID() });
      assert.equal(result.status, status); assert.equal(result.data?.code, code);
    }
    assert.deepEqual(await customer.wallet(), before); assert.equal((await admin.list('orders')).length, orderCount);
  });
  const rewardKey = randomUUID();
  const rewardBody = checkoutBody(customer, hundredItems, await quoted(customer, hundredItems, true), `${unique}-reward`, true);
  let rewardReceipt;
  await check('concurrent equivalent rewarded submissions create one order and debit exactly 100 points so 124 becomes 24', async () => {
    const beforeCount = (await admin.list('orders')).length;
    const auditCount = (await admin.list('audit')).length;
    const results = await Promise.all(Array.from({ length: 6 }, () => customer.request('POST', checkoutPath, rewardBody, { key: rewardKey })));
    assert.ok(results.every(result => [200, 201].includes(result.status)));
    assert.equal(results.filter(result => result.status === 201).length, 1);
    rewardReceipt = results[0].data;
    for (const result of results) { noStore(result); assert.deepEqual(result.data, rewardReceipt); assertSafe(result.data, true); }
    assert.equal((await admin.list('orders')).length, beforeCount + 1);
    assert.equal((await admin.list('audit')).length, auditCount + 1);
    const wallet = await customer.wallet();
    assert.equal(wallet.balancePoints, 24);
    const debits = wallet.entries.filter(entry => entry.orderId === rewardReceipt.orderId && entry.kind === 'redeemed');
    assert.equal(debits.length, 1); assert.equal(debits[0].points, -100);
    assert.deepEqual(rewardReceipt.quote, { subtotalMillimes: 100000, discountMillimes: 10000, shippingMillimes: 8000, totalMillimes: 98000 });
  });
  await check('orders with a redeemed reward cannot be silently reassigned or repriced by staff', async () => {
    const order = await admin.record('orders', rewardReceipt.orderId);
    const wallet = await customer.wallet();
    for (const changes of [{ customerId: other.user.id }, { items: [{ productId: 'demo-cleanser', quantity: 1 }] }]) {
      const result = await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, ...changes });
      assert.equal(result.status, 409); assert.equal(result.data?.code, 'fulfillment_order_items_locked');
    }
    assert.deepEqual(await customer.wallet(), wallet);
    assert.equal((await admin.record('orders', order.id)).version, order.version);
  });
  await check('a rewarded order earns points on its discounted merchandise only after delivery and payment', async () => {
    await deliver(admin, rewardReceipt.orderId);
    const wallet = await customer.wallet();
    assert.equal(wallet.balancePoints, 114);
    const earned = wallet.entries.filter(entry => entry.orderId === rewardReceipt.orderId && entry.kind === 'earned');
    assert.equal(earned.length, 1); assert.equal(earned[0].points, 90);
    assert.ok(!wallet.entries.some(entry => entry.kind === 'redemption_restored'));
  });

  const otherTopupKey = randomUUID();
  const otherTopupBody = checkoutBody(other, hundredItems, await quoted(other, hundredItems), `${unique}-other-topup`);
  const otherTopup = await other.request('POST', checkoutPath, otherTopupBody, { key: otherTopupKey });
  assert.equal(otherTopup.status, 201); await deliver(admin, otherTopup.data.orderId);
  let cancelledReceipt;
  let cancelledKey;
  let cancelledBody;
  await check('two distinct concurrent reward orders cannot spend the same 100 points twice', async () => {
    assert.equal((await other.wallet()).balancePoints, 100);
    const quote = await quoted(other, hundredItems, true);
    const body = checkoutBody(other, hundredItems, quote, `${unique}-competing`, true);
    const keys = [randomUUID(), randomUUID()];
    const beforeCount = (await admin.list('orders')).length;
    const results = await Promise.all(keys.map(key => other.request('POST', checkoutPath, body, { key })));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 422]);
    const winner = results.findIndex(result => result.status === 201);
    const rejected = results.find(result => result.status === 422);
    assert.equal(rejected.data?.code, 'insufficient_points');
    cancelledReceipt = results[winner].data; cancelledKey = keys[winner]; cancelledBody = body;
    assert.equal((await admin.list('orders')).length, beforeCount + 1);
    const wallet = await other.wallet();
    assert.equal(wallet.balancePoints, 0);
    assert.equal(wallet.entries.filter(entry => entry.kind === 'redeemed').length, 1);
  });
  await check('whole unpaid cancellation restores the spent 100 points once and never awards unfulfilled spending', async () => {
    let order = await admin.record('orders', cancelledReceipt.orderId);
    order = await admin.update('orders', order, { status: 'cancelled' });
    const wallet = await other.wallet();
    assert.equal(wallet.balancePoints, 100);
    const related = wallet.entries.filter(entry => entry.orderId === order.id);
    assert.equal(related.length, 2);
    assert.equal(related.find(entry => entry.kind === 'redemption_restored').points, 100);
    assert.ok(!related.some(entry => entry.kind === 'earned'));
    await admin.update('orders', order, {});
    assert.deepEqual(await other.wallet(), wallet);
    const replay = await other.request('POST', checkoutPath, cancelledBody, { key: cancelledKey });
    assert.equal(replay.status, 200); assert.deepEqual(replay.data, cancelledReceipt);
    assert.deepEqual(await other.wallet(), wallet, 'A retry after cancellation cannot redeem the points again.');
  });
  await check('guests cannot activate rewards or attach a registered customer identity to an order', async () => {
    const quote = await quoted(guest, minimumItems);
    const before = await customer.wallet();
    const body = checkoutBody(guest, minimumItems, quote, `${unique}-guest`, true, {
      // Guest orders are capped per phone per day, so this guest needs a number no other test has used.
      phone: '22123460', customerId: customer.user.id, balancePoints: 100000
    });
    const result = await guest.request('POST', checkoutPath, body, { key: randomUUID() });
    assert.equal(result.status, 422); assert.equal(result.data?.code, 'account_required');
    const claimed = await guest.request('POST', checkoutPath, { ...body, activateReward: false, expectedCustomerId: customer.user.id }, { key: randomUUID() });
    assert.equal(claimed.status, 409); assert.equal(claimed.data?.code, 'checkout_identity_changed');
    assert.deepEqual(await customer.wallet(), before);
  });
  await check('logout requires antiforgery proof and ends private access without silently retrying a customer order as a guest', async () => {
    const missing = await customer.request('POST', '/api/account/logout', {}, { csrf: false });
    assert.equal(missing.status, 400); assert.equal(missing.data?.code, 'invalid_csrf');
    assert.equal((await customer.accountSession()).authenticated, true);
    const result = await customer.request('POST', '/api/account/logout', {});
    assert.equal(result.status, 200); noStore(result);
    assert.equal((await customer.accountSession()).authenticated, false);
    assert.equal((await customer.request('GET', '/api/account/wallet')).status, 401);
    assert.equal((await customer.request('GET', `${checkoutPath}/${rewardReceipt.orderId}`)).status, 404);
    const replay = await customer.request('POST', checkoutPath, rewardBody, { key: rewardKey });
    assert.equal(replay.status, 409); assert.equal(replay.data?.code, 'checkout_identity_changed');
    const resolve = await customer.request('POST', `/api/checkout/attempts/${rewardKey}/resolve`);
    assert.equal(resolve.status, 409); assert.equal(resolve.data?.code, 'checkout_identity_changed');
  });
  await check('the same customer can sign in again and recover the existing receipt and balance without another debit', async () => {
    const result = await customer.request('POST', '/api/account/login', { email: customerInput.email, password: customerInput.password });
    assert.equal(result.status, 200);
    assert.equal((await customer.accountSession()).authenticated, true);
    await customer.checkoutSession();
    const replay = await customer.request('POST', checkoutPath, rewardBody, { key: rewardKey });
    assert.equal(replay.status, 200); assert.deepEqual(replay.data, rewardReceipt);
    const resolve = await customer.request('POST', `/api/checkout/attempts/${rewardKey}/resolve`);
    assert.equal(resolve.status, 200); assert.equal(resolve.data.state, 'accepted'); assert.deepEqual(resolve.data.receipt, rewardReceipt);
    assert.equal((await customer.wallet()).balancePoints, 114);
  });
  await check('customer orders and wallets are account-owned across different devices rather than tied to one guest cookie', async () => {
    await secondDevice.accountSession();
    assert.equal((await secondDevice.request('POST', '/api/account/login', { email: customerInput.email, password: customerInput.password })).status, 200);
    assert.equal((await secondDevice.accountSession()).authenticated, true);
    assert.deepEqual(await secondDevice.wallet(), await customer.wallet());
    const receipt = await secondDevice.request('GET', `/api/account/orders/${rewardReceipt.orderId}`);
    assert.equal(receipt.status, 200); assert.equal(receipt.data.status, 'delivered'); assertSafe(receipt.data, true);
    const foreign = await secondDevice.request('GET', `/api/account/orders/${cancelledReceipt.orderId}`);
    assert.equal(foreign.status, 404); noStore(foreign);
  });
  await check('deactivating a customer invalidates its existing authentication cookie on the next request', async () => {
    let record = await admin.record('users', revocable.user.id);
    record = await admin.update('users', record, { isActive: false });
    assert.equal((await revocable.request('GET', '/api/account/wallet')).status, 401);
    assert.equal((await revocable.accountSession()).authenticated, false);
    await admin.update('users', record, { isActive: true });
    assert.equal((await revocable.request('POST', '/api/account/login', { email: revocableInput.email, password: revocableInput.password })).status, 200);
    assert.equal((await revocable.accountSession()).authenticated, true);
  });
  await check('archiving a customer revokes its session and restoration requires a fresh sign-in', async () => {
    const record = await admin.record('users', revocable.user.id);
    const archived = await admin.request('DELETE', `/api/admin/users/${record.id}?version=${record.version}`);
    assert.equal(archived.status, 200);
    assert.equal((await revocable.request('GET', '/api/account/orders')).status, 401);
    assert.equal((await revocable.accountSession()).authenticated, false);
    const current = await admin.record('users', record.id);
    const restored = await admin.request('POST', `/api/admin/users/${record.id}/restore`, { version: current.version });
    assert.equal(restored.status, 200);
    assert.equal((await revocable.accountSession()).authenticated, false);
    assert.equal((await revocable.request('POST', '/api/account/login', { email: revocableInput.email, password: revocableInput.password })).status, 200);
    assert.equal((await revocable.accountSession()).authenticated, true);
  });
  await check('a staff password change revokes customer sessions and the old password cannot be reused', async () => {
    const record = await admin.record('users', revocable.user.id);
    const replacement = `Synthetic-replacement-${randomUUID()}!`;
    await admin.update('users', record, { password: replacement });
    assert.equal((await revocable.request('GET', '/api/account/wallet')).status, 401);
    assert.equal((await revocable.accountSession()).authenticated, false);
    const old = await revocable.request('POST', '/api/account/login', { email: revocableInput.email, password: revocableInput.password });
    assert.equal(old.status, 401); assert.equal(old.data?.code, 'invalid_credentials');
    assert.equal((await revocable.request('POST', '/api/account/login', { email: revocableInput.email, password: replacement })).status, 200);
    assert.equal((await revocable.accountSession()).authenticated, true);
  });
  await check('tampered customer cookies do not authenticate or expose another account wallet', async () => {
    const tampered = new AccountClient(base);
    tampered.cookies.set('SkinShop.Customer', 'SYNTHETIC_TAMPERED_CUSTOMER_COOKIE');
    const result = await tampered.request('GET', '/api/account/wallet');
    assert.equal(result.status, 401); noStore(result);
    assert.equal((await tampered.accountSession()).authenticated, false);
  });

  const customerWallet = await customer.wallet();
  const otherWallet = await other.wallet();
  const customerOrders = await customer.request('GET', '/api/account/orders');
  const otherOrders = await other.request('GET', '/api/account/orders');
  assert.equal(customerOrders.status, 200); assert.equal(otherOrders.status, 200);
  const closedKey = randomUUID();
  const closed = await customer.request('POST', `/api/checkout/attempts/${closedKey}/resolve`);
  assert.equal(closed.status, 200); assert.deepEqual(closed.data, { state: 'closed' });
  restartState = { base, admin, customer, other, secondDevice, customerWallet, otherWallet,
    customerOrders: customerOrders.data, otherOrders: otherOrders.data, rewardKey, rewardBody, rewardReceipt,
    cancelledKey, cancelledBody, cancelledReceipt, closedKey };

  await check('account authentication rate limiting rejects credential flooding and untrusted forwarded-IP bypasses', async () => {
    let limited = false;
    for (let attempt = 0; attempt < 25; attempt++) {
      const result = await guest.request('POST', '/api/account/login', { email: 'missing-account@example.invalid', password: 'Incorrect synthetic password' });
      if (result.status === 429) { limited = true; break; }
      assert.equal(result.status, 401); assert.equal(result.data?.code, 'invalid_credentials');
    }
    assert.ok(limited);
    const bypass = await guest.request('POST', '/api/account/login', { email: 'missing-account@example.invalid', password: 'Incorrect synthetic password' },
      { extraHeaders: { 'X-Forwarded-For': '192.0.2.124' } });
    assert.equal(bypass.status, 429);
    assert.equal((await guest.accountSession()).authenticated, false);
  });
  console.log(`${passed} customer account and rewards integration checks passed.`);
  return { passed };
}

export async function verifyAccountRestart() {
  assert.ok(restartState, 'Run the isolated account suite before verifying restart.');
  const { admin, customer, other, secondDevice, customerWallet, otherWallet, customerOrders, otherOrders,
    rewardKey, rewardBody, rewardReceipt, cancelledKey, cancelledBody, cancelledReceipt, closedKey } = restartState;
  const beforeCount = (await admin.list('orders')).length;
  const auditCount = (await admin.list('audit')).length;
  assert.equal((await customer.accountSession()).authenticated, true, 'Persisted protection keys must preserve valid customer sessions.');
  assert.equal((await other.accountSession()).authenticated, true);
  assert.equal((await secondDevice.accountSession()).authenticated, true);
  assert.deepEqual(await customer.wallet(), customerWallet);
  assert.deepEqual(await other.wallet(), otherWallet);
  assert.deepEqual(await secondDevice.wallet(), customerWallet);
  assert.deepEqual((await customer.request('GET', '/api/account/orders')).data, customerOrders);
  assert.deepEqual((await other.request('GET', '/api/account/orders')).data, otherOrders);
  for (const [client, key, body, receipt] of [[customer, rewardKey, rewardBody, rewardReceipt], [other, cancelledKey, cancelledBody, cancelledReceipt]]) {
    await client.checkoutSession();
    const replay = await client.request('POST', '/api/checkout/orders', body, { key });
    assert.equal(replay.status, 200); noStore(replay); assert.deepEqual(replay.data, receipt); assertSafe(replay.data, true);
    const resolution = await client.request('POST', `/api/checkout/attempts/${key}/resolve`);
    assert.equal(resolution.status, 200); assert.equal(resolution.data.state, 'accepted'); assert.deepEqual(resolution.data.receipt, receipt);
  }
  const closed = await customer.request('POST', `/api/checkout/attempts/${closedKey}/resolve`);
  assert.equal(closed.status, 200); assert.deepEqual(closed.data, { state: 'closed' });
  const late = await customer.request('POST', '/api/checkout/orders', rewardBody, { key: closedKey });
  assert.equal(late.status, 409); assert.equal(late.data?.code, 'attempt_closed');
  assert.equal((await other.request('GET', `/api/account/orders/${rewardReceipt.orderId}`)).status, 404);
  assert.equal((await customer.request('GET', `/api/account/orders/${cancelledReceipt.orderId}`)).status, 404);
  assert.equal((await new AccountClient(restartState.base).request('GET', '/api/account/wallet')).status, 401);
  assert.deepEqual(await customer.wallet(), customerWallet); assert.deepEqual(await other.wallet(), otherWallet);
  assert.equal((await admin.list('orders')).length, beforeCount);
  assert.equal((await admin.list('audit')).length, auditCount);
  console.log('PASS protected customer sessions, account-owned receipts, wallet ledger, earned and restored points, reward idempotency and recovery closures survive API restart');
}
