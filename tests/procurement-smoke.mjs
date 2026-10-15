import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { verifyRegisteredAccount } from './account-security-smoke.mjs';

// Only the disposable integration runner may invoke these exports. Importing this
// module never reads credentials, sends requests, or changes the development shop.
let restartState;
const privateFields = /^(password|passwordHash|pan|cardNumber|cvv|cvc|iban|bankDetails|bankAccount|paymentToken|guestOwnerHash|requestFingerprint|authVersion)$/i;
const contactFields = /^(firstName|lastName|email|phone|address|city|customerId|guestId|supplierReference|externalReference|createdByAdminId)$/i;

function safe(value, receipt = false) {
  if (Array.isArray(value)) value.forEach(child => safe(child, receipt));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!privateFields.test(key), `Private financial or authentication field exposed: ${key}`);
      if (receipt) assert.ok(!contactFields.test(key), `Private contact, supplier, or refund proof exposed: ${key}`);
      safe(child, receipt);
    }
  }
}

class ProcurementClient {
  cookies = new Map();
  csrfToken;
  user;
  constructor(base) { this.base = base; }
  async request(method, path, body, { csrf = true, key, extraHeaders = {} } = {}) {
    const headers = { Accept: 'application/json', ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    if (csrf && method !== 'GET' && this.csrfToken) headers['X-CSRF-TOKEN'] = this.csrfToken;
    if (key !== undefined) headers['Idempotency-Key'] = key;
    else if (method === 'POST' && path.endsWith('/decision')) headers['Idempotency-Key'] = randomUUID();
    const response = await fetch(`${this.base}${path}`, { method, headers, redirect: 'manual',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0]; const separator = pair.indexOf('=');
      const name = pair.slice(0, separator); const value = pair.slice(separator + 1);
      if (!value || /max-age=0\b/i.test(header)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    const data = text && response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : undefined;
    if (data !== undefined) safe(data);
    if (path.startsWith('/api/admin/') || path.startsWith('/api/account/') || path.startsWith('/api/checkout/')) {
      assert.ok(response.headers.get('cache-control')?.includes('no-store'), 'Order operations and receipts must prevent caching.');
    }
    return { status: response.status, data, headers: response.headers };
  }
  async session(area) {
    const result = await this.request('GET', `/api/${area}/session`);
    assert.equal(result.status, 200);
    assert.ok(typeof result.data.csrfToken === 'string');
    this.csrfToken = result.data.csrfToken;
    if (area === 'account') this.user = result.data.user;
    return result.data;
  }
  async accountSession() { return this.session('account'); }
  async list(resource) {
    const result = await this.request('GET', `/api/admin/${resource}?includeArchived=true`);
    assert.equal(result.status, 200); return result.data;
  }
  async record(orderId) {
    const order = (await this.list('orders')).find(order => order.id === orderId);
    assert.ok(order, 'Expected synthetic order must be present.'); return order;
  }
  async view(orderId) {
    const result = await this.request('GET', `/api/admin/orders/${orderId}/fulfillment`);
    assert.equal(result.status, 200); return result.data;
  }
  async update(orderId, changes) {
    const order = await this.record(orderId);
    const result = await this.request('PUT', `/api/admin/orders/${orderId}`, { ...order, ...changes });
    assert.equal(result.status, 200); return result.data;
  }
  async wallet() {
    const result = await this.request('GET', '/api/account/wallet');
    assert.equal(result.status, 200); assert.ok(Number.isSafeInteger(result.data.balancePoints)); return result.data;
  }
}

const staffPath = orderId => `/api/admin/orders/${orderId}`;
const decisionPath = (client, orderId) => `/api/${client.user ? 'account' : 'checkout'}/orders/${orderId}/decision`;
function line(view, productId) {
  const result = view.lines.find(line => line.productId === productId);
  assert.ok(result, 'Expected immutable fulfillment line must be present.'); return result;
}
function rejected(result, statuses = [400, 404, 409, 422]) {
  assert.ok(statuses.includes(result.status), `Expected protected operation rejection, got ${result.status}.`);
  assert.ok(typeof result.data?.code === 'string', 'Rejected business operations must return a stable error code.');
}

async function source(admin, orderId, productId, state, changes = {}) {
  const view = await admin.view(orderId);
  const current = line(view, productId);
  const result = await admin.request('POST', `${staffPath(orderId)}/sourcing`, {
    expectedVersion: view.orderVersion, productId, state,
    securedQuantity: state === 'secured' ? current.remainingQuantity : 0,
    exactItemVerified: state === 'secured', supplierReference: 'SYNTHETIC_LOCAL_SUPPLIER', ...changes
  });
  assert.equal(result.status, 200); return result.data;
}
async function sourceAll(admin, orderId) {
  for (const current of (await admin.view(orderId)).lines.filter(line => line.remainingQuantity > 0)) {
    await source(admin, orderId, current.productId, 'secured');
  }
}
async function deliver(admin, orderId) {
  await sourceAll(admin, orderId);
  await admin.update(orderId, { status: 'packed', exactItemsSecured: true });
  await admin.update(orderId, { status: 'shipped' });
  return admin.update(orderId, { status: 'delivered', deliveryConfirmed: true, paymentConfirmed: true });
}
async function quote(client, items, activateReward = false) {
  const result = await client.request('POST', '/api/quotes', { items, activateReward });
  assert.equal(result.status, 200);
  return { ...result.data.quote, items: result.data.items };
}
async function purchase(client, items, activateReward = false) {
  const key = randomUUID();
  const body = { items, expectedQuote: await quote(client, items, activateReward), activateReward,
    expectedCustomerId: client.user?.id ?? null, firstName: 'Synthetic', lastName: 'Procurement Buyer',
    email: `procurement-delivery-${randomUUID()}@example.invalid`, phone: '22123456',
    address: 'Synthetic local integration delivery address', city: 'Tunis', language: 'fr' };
  const result = await client.request('POST', '/api/checkout/orders', body, { key });
  assert.equal(result.status, 201); safe(result.data, true);
  return { key, body, receipt: result.data, orderId: result.data.orderId };
}
async function cancel(admin, orderId, productId, quantity, options = {}) {
  const body = { expectedVersion: (await admin.view(orderId)).orderVersion,
    productId, quantity, reason: 'Synthetic exact item unavailable', ...options.body };
  const key = options.key ?? randomUUID();
  const result = await admin.request('POST', `${staffPath(orderId)}/cancellations`, body, { key });
  assert.equal(result.status, 200); return { view: result.data, key, body };
}
async function decide(client, orderId, expectedVersion, decision = 'accept_remaining') {
  const result = await client.request('POST', decisionPath(client, orderId), { expectedVersion, decision });
  assert.equal(result.status, 200); safe(result.data, true); return result.data;
}
async function requestRefund(admin, orderId, items, includeShipping = false, options = {}) {
  const body = { expectedVersion: (await admin.view(orderId)).orderVersion, items, includeShipping,
    reason: 'Synthetic refund for an eligible returned exact item', ...options.body };
  const key = options.key ?? randomUUID();
  const result = await admin.request('POST', `${staffPath(orderId)}/refunds`, body, { key });
  assert.equal(result.status, 200);
  return { view: result.data, key, body };
}
function newestRefund(view) {
  const refund = view.refunds.at(-1);
  assert.ok(refund?.id, 'Expected persisted refund request.'); return refund;
}
async function confirmRefund(admin, orderId, refundId, options = {}) {
  const body = { expectedVersion: (await admin.view(orderId)).orderVersion,
    externalReference: `SYNTHETIC-REFUND-${randomUUID()}`, ...options.body };
  const key = options.key ?? randomUUID();
  const result = await admin.request('POST', `${staffPath(orderId)}/refunds/${refundId}/confirm`, body, { key });
  assert.equal(result.status, 200); return { view: result.data, key, body };
}

export async function runProcurementSmoke({ expireSourcing, legacyFixtureOrderId } = {}) {
  const base = process.env.BASE_URL;
  const url = new URL(base);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Procurement tests require loopback.');
  assert.notEqual(url.port, '5080', 'Procurement tests must not mutate the development shop.');
  assert.match(process.env.ADMIN_EMAIL ?? '', /^admin-[a-f0-9]{32}@example\.invalid$/, 'Only the disposable runner may supply credentials.');
  assert.ok(process.env.ADMIN_PASSWORD?.length >= 14);
  assert.equal(typeof expireSourcing, 'function', 'The isolated runner must provide a restricted deadline fixture.');
  let passed = 0;
  async function check(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
  const admin = new ProcurementClient(base);
  const guest = new ProcurementClient(base);
  const foreignGuest = new ProcurementClient(base);
  const customer = new ProcurementClient(base);
  const other = new ProcurementClient(base);
  const anonymous = new ProcurementClient(base);
  await admin.session('admin');
  assert.equal((await admin.request('POST', '/api/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })).status, 200);
  assert.equal((await admin.session('admin')).authenticated, true);
  for (const client of [guest, foreignGuest]) await client.session('checkout');
  for (const client of [customer, other]) {
    await client.accountSession();
    const email = `procurement-account-${randomUUID()}@example.invalid`;
    assert.equal((await client.request('POST', '/api/account/register', {
      firstName: 'Synthetic', lastName: 'Procurement', email, password: `Synthetic-procurement-${randomUUID()}!`, language: 'fr'
    })).status, 200);
    await client.accountSession(); await verifyRegisteredAccount(client, email); await client.session('checkout');
  }
  async function product(price, name) {
    const result = await admin.request('POST', '/api/admin/products', {
      nameFr: `Approvisionnement ${name} ${randomUUID()}`, nameAr: 'منتج تجريبي', nameEn: `Synthetic sourcing ${name}`,
      brand: 'Synthetic procurement brand', area: 'Face', type: 'Cleanser', basePriceMillimes: price,
      availability: 'source_on_demand', leadTimeMinDays: 3, leadTimeMaxDays: 5, imagePath: '/assets/cleanser.png'
    });
    assert.equal(result.status, 201); return result.data;
  }
  const fractional = await product(10005, 'fractional');
  const small = await product(5000, 'small');
  const tiny = await product(1000, 'tiny');
  const ninetyNine = await product(99000, 'ninety-nine');
  const hundred = await product(100000, 'hundred');
  const basic = await purchase(guest, [{ productId: 'demo-cleanser', quantity: 2 }, { productId: 'demo-shampoo', quantity: 1 }]);
  let basicView = await admin.view(basic.orderId);

  await check('fulfillment views retain accepted prices and a 48-hour deadline without exposing contact or payment credentials', async () => {
    assert.equal(basicView.currentTotalMillimes, 67000); assert.equal(basicView.amountToCollectMillimes, 67000);
    assert.equal(new Date(basicView.sourceDeadline) - new Date(basicView.acceptedAt), 48 * 60 * 60 * 1000);
    assert.equal(basicView.isSourceOverdue, false); assert.equal(basicView.awaitingCustomerDecision, false);
    assert.equal(basicView.lines.length, 2);
    assert.equal(line(basicView, 'demo-cleanser').quantity, 2);
    assert.equal(line(basicView, 'demo-cleanser').unitPriceMillimes, 18500);
    const receipt = await guest.request('GET', `/api/checkout/orders/${basic.orderId}`);
    assert.equal(receipt.status, 200); safe(receipt.data, true);
    assert.deepEqual(receipt.data.quote, basic.receipt.quote);
  });
  await check('staff-only sourcing cancellation refund and operation views enforce authentication and role boundaries', async () => {
    for (const client of [anonymous, customer]) {
      const allowed = client === anonymous ? [401] : [401, 403];
      assert.ok(allowed.includes((await client.request('GET', `${staffPath(basic.orderId)}/fulfillment`)).status));
      for (const route of ['sourcing', 'cancellations', 'refunds', `refunds/${randomUUID()}/confirm`]) {
        assert.ok(allowed.includes((await client.request('POST', `${staffPath(basic.orderId)}/${route}`, {}, { key: randomUUID() })).status));
      }
      assert.ok(allowed.includes((await client.request('POST', `${staffPath(basic.orderId)}/operations/${randomUUID()}/resolve`)).status));
    }
  });
  await check('staff operations require CSRF proof and reject malformed unknown or excessive sourcing lines atomically', async () => {
    const before = await admin.view(basic.orderId);
    const sourceBody = { expectedVersion: before.orderVersion, productId: 'demo-cleanser', state: 'secured', securedQuantity: 2, exactItemVerified: true };
    assert.equal((await admin.request('POST', `${staffPath(basic.orderId)}/sourcing`, sourceBody, { csrf: false })).status, 400);
    for (const changes of [{ productId: randomUUID() }, { securedQuantity: 3 }, { securedQuantity: -1 },
      { state: 'unknown' }, { exactItemVerified: false }, { expectedVersion: before.orderVersion - 1 }]) {
      rejected(await admin.request('POST', `${staffPath(basic.orderId)}/sourcing`, { ...sourceBody, ...changes }));
    }
    assert.deepEqual(await admin.view(basic.orderId), before);
  });
  await check('a packed flag cannot bypass exact-item sourcing or manufacture fulfillment state through generic CRUD', async () => {
    const order = await admin.record(basic.orderId);
    rejected(await admin.request('PUT', staffPath(order.id), { ...order, status: 'packed', exactItemsSecured: true,
      fulfillment: { lines: basicView.lines.map(line => ({ ...line, sourceState: 'secured', securedQuantity: line.quantity })) } }));
    assert.equal((await admin.record(order.id)).status, 'confirmed');
    const rewrite = await admin.request('PUT', staffPath(order.id), { ...order, items: [{ productId: 'demo-shampoo', quantity: 3 }] });
    assert.equal(rewrite.status, 409); assert.equal(rewrite.data.code, 'fulfillment_order_items_locked');
  });
  await check('sourcing increments optimistic versions and rejects stale edits while retaining exact quantity evidence', async () => {
    const before = await admin.view(basic.orderId);
    const after = await source(admin, basic.orderId, 'demo-cleanser', 'secured');
    assert.equal(after.orderVersion, before.orderVersion + 1);
    assert.equal(line(after, 'demo-cleanser').securedQuantity, 2);
    rejected(await admin.request('POST', `${staffPath(basic.orderId)}/sourcing`, {
      expectedVersion: before.orderVersion, productId: 'demo-cleanser', state: 'searching', securedQuantity: 0, exactItemVerified: false
    }), [409]);
    assert.deepEqual(await admin.view(basic.orderId), after);
  });
  await check('the sourcing deadline raises an overdue flag without cancelling orders or silently changing totals', async () => {
    const before = await admin.record(basic.orderId);
    await expireSourcing(basic.orderId);
    const view = await admin.view(basic.orderId);
    assert.equal(view.isSourceOverdue, true); assert.equal(view.cancelledNetMillimes, 0);
    const after = await admin.record(basic.orderId);
    assert.equal(after.status, before.status); assert.equal(after.totalMillimes, before.totalMillimes);
    assert.equal(after.version, before.version);
  });
  await check('cancellation requires an unavailable line a valid quantity and an idempotency key', async () => {
    const before = await admin.view(basic.orderId);
    const body = { expectedVersion: before.orderVersion, productId: 'demo-shampoo', quantity: 1, reason: 'Synthetic unavailable item' };
    rejected(await admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, body, { key: randomUUID() }));
    assert.deepEqual(await admin.view(basic.orderId), before);
    await source(admin, basic.orderId, 'demo-shampoo', 'unavailable');
    const sourced = await admin.view(basic.orderId);
    for (const changes of [{ quantity: 0 }, { quantity: 2 }, { productId: randomUUID() }, { reason: '' }]) {
      rejected(await admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, { ...body, expectedVersion: sourced.orderVersion, ...changes }, { key: randomUUID() }));
    }
    rejected(await admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, { ...body, expectedVersion: sourced.orderVersion }));
    assert.deepEqual(await admin.view(basic.orderId), sourced);
  });
  let basicCancellation;
  await check('closing an absent staff operation prevents a late cancellation from committing', async () => {
    const before = await admin.view(basic.orderId), key = randomUUID();
    const resolved = await admin.request('POST', `${staffPath(basic.orderId)}/operations/${key}/resolve`);
    assert.equal(resolved.status, 200); assert.equal(resolved.data.state, 'closed');
    const late = await admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, { expectedVersion: before.orderVersion, productId: 'demo-shampoo', quantity: 1, reason: 'Synthetic late operation' }, { key });
    assert.equal(late.status, 409); assert.equal(late.data.code, 'attempt_closed');
    assert.deepEqual(await admin.view(basic.orderId), before);
  });
  await check('concurrent equivalent cancellations cancel one unit once and preserve the original delivery fee and quote', async () => {
    const before = await admin.view(basic.orderId);
    const body = { expectedVersion: before.orderVersion, productId: 'demo-shampoo', quantity: 1, reason: 'Synthetic unavailable item' };
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 4 }, () => admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, body, { key })));
    for (const response of responses) { assert.equal(response.status, 200); assert.deepEqual(response.data, responses[0].data); }
    basicCancellation = { body, key, view: responses[0].data };
    basicView = await admin.view(basic.orderId);
    assert.equal(basicView.cancelledNetMillimes, 22000); assert.equal(basicView.currentTotalMillimes, 45000);
    assert.equal(basicView.amountToCollectMillimes, 45000); assert.equal(basicView.awaitingCustomerDecision, true);
    assert.equal(line(basicView, 'demo-shampoo').remainingQuantity, 0);
    const changed = await admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, { ...body, quantity: 2 }, { key });
    assert.equal(changed.status, 409);
    const receipt = await guest.request('GET', `/api/checkout/orders/${basic.orderId}`);
    assert.equal(receipt.status, 200); assert.deepEqual(receipt.data.quote, basic.receipt.quote);
    assert.deepEqual(receipt.data.items, basic.receipt.items); safe(receipt.data, true);
    assert.equal(receipt.data.fulfillment.currentTotalMillimes, 45000);
    assert.deepEqual(await admin.view(basic.orderId), basicView, 'Reading or replaying must not add another cancellation.');
  });
  await check('customer acceptance is owner-protected CSRF-protected and required before packing the retained lines', async () => {
    const view = await admin.view(basic.orderId);
    const order = await admin.record(basic.orderId);
    rejected(await admin.request('PUT', staffPath(order.id), { ...order, status: 'packed', exactItemsSecured: true }));
    assert.equal((await foreignGuest.request('POST', decisionPath(foreignGuest, order.id), { expectedVersion: view.orderVersion, decision: 'accept_remaining' })).status, 404);
    assert.equal((await guest.request('POST', decisionPath(guest, order.id), { expectedVersion: view.orderVersion, decision: 'accept_remaining' }, { csrf: false })).status, 400);
    rejected(await guest.request('POST', decisionPath(guest, order.id), { expectedVersion: view.orderVersion - 1, decision: 'accept_remaining' }), [409]);
    const key = randomUUID(), body = { expectedVersion: view.orderVersion, decision: 'accept_remaining' };
    const absentKey = randomUUID();
    const closed = await guest.request('POST', `/api/checkout/orders/${order.id}/operations/${absentKey}/resolve`);
    assert.equal(closed.status, 200); assert.equal(closed.data.state, 'closed');
    const late = await guest.request('POST', decisionPath(guest, order.id), body, { key: absentKey });
    assert.equal(late.status, 409); assert.equal(late.data.code, 'attempt_closed');
    const decisionResult = await guest.request('POST', decisionPath(guest, order.id), body, { key });
    assert.equal(decisionResult.status, 200); safe(decisionResult.data, true);
    const repeated = await guest.request('POST', decisionPath(guest, order.id), body, { key });
    assert.equal(repeated.status, 200); assert.deepEqual(repeated.data, decisionResult.data);
    const applied = await guest.request('POST', `/api/checkout/orders/${order.id}/operations/${key}/resolve`);
    assert.equal(applied.status, 200); assert.equal(applied.data.state, 'applied'); safe(applied.data, true);
    assert.equal((await foreignGuest.request('POST', `/api/checkout/orders/${order.id}/operations/${key}/resolve`)).status, 404);
    assert.equal((await admin.request('POST', `${staffPath(order.id)}/operations/${key}/resolve`)).status, 404);
    const accepted = await admin.view(order.id);
    assert.equal(accepted.awaitingCustomerDecision, false);
    assert.equal(accepted.currentTotalMillimes, 45000);
  });
  await check('a partially cancelled COD order captures only the retained payable amount and disallows later unavailable-item cancellation', async () => {
    await deliver(admin, basic.orderId);
    const view = await admin.view(basic.orderId);
    assert.equal(view.currentTotalMillimes, 45000); assert.equal(view.amountToCollectMillimes, 0);
    const receipt = await guest.request('GET', `/api/checkout/orders/${basic.orderId}`);
    assert.equal(receipt.data.paymentStatus, 'paid'); assert.deepEqual(receipt.data.quote, basic.receipt.quote);
    rejected(await admin.request('POST', `${staffPath(basic.orderId)}/cancellations`, {
      expectedVersion: view.orderVersion, productId: 'demo-cleanser', quantity: 1, reason: 'Illegal cancellation after delivery'
    }, { key: randomUUID() }));
    rejected(await admin.request('POST', `${staffPath(basic.orderId)}/sourcing`, {
      expectedVersion: view.orderVersion, productId: 'demo-cleanser', state: 'unavailable', securedQuantity: 0, exactItemVerified: false
    }));
  });

  const free = await purchase(guest, [{ productId: tiny.id, quantity: 1 }, { productId: ninetyNine.id, quantity: 1 }]);
  await check('merchant unavailability retains free shipping and does not reapply the checkout minimum to accepted remaining items', async () => {
    assert.equal(free.receipt.quote.shippingMillimes, 0);
    await source(admin, free.orderId, ninetyNine.id, 'unavailable');
    const { view } = await cancel(admin, free.orderId, ninetyNine.id, 1);
    assert.equal(view.currentTotalMillimes, 1000); assert.equal(view.amountToCollectMillimes, 1000);
    await decide(guest, free.orderId, view.orderVersion); await deliver(admin, free.orderId);
    const current = (await guest.request('GET', `/api/checkout/orders/${free.orderId}`)).data;
    assert.equal(current.fulfillment.currentTotalMillimes, 1000);
    assert.equal(current.quote.totalMillimes, 100000); assert.equal(current.quote.shippingMillimes, 0);
  });

  const fund = await purchase(customer, [{ productId: hundred.id, quantity: 1 }]);
  await deliver(admin, fund.orderId);
  assert.equal((await customer.wallet()).balancePoints, 100);
  const rewarded = await purchase(customer, [{ productId: fractional.id, quantity: 3 }, { productId: small.id, quantity: 2 }], true);
  let rewardedView = await admin.view(rewarded.orderId);
  await check('reward discounts are allocated across immutable lines and quantities in whole millimes', async () => {
    assert.equal((await customer.wallet()).balancePoints, 0);
    assert.deepEqual(rewarded.receipt.quote, { subtotalMillimes: 40015, discountMillimes: 4002, shippingMillimes: 8000, totalMillimes: 44013 });
    assert.equal(rewardedView.lines.reduce((sum, line) => sum + line.discountMillimes, 0), 4002);
    assert.equal(rewardedView.lines.reduce((sum, line) => sum + line.netMillimes, 0), 36013);
    for (const current of rewardedView.lines) {
      assert.ok(Number.isSafeInteger(current.discountMillimes));
      assert.equal(current.netMillimes + current.discountMillimes, current.quantity * current.unitPriceMillimes);
    }
  });
  await check('verified account decisions cannot be made by another customer or by its old guest cookie after logout', async () => {
    await source(admin, rewarded.orderId, small.id, 'unavailable');
    const first = await cancel(admin, rewarded.orderId, small.id, 1);
    assert.equal((await other.request('POST', decisionPath(other, rewarded.orderId), { expectedVersion: first.view.orderVersion, decision: 'accept_remaining' })).status, 404);
    const copiedGuest = new ProcurementClient(base);
    copiedGuest.cookies = new Map([...customer.cookies].filter(([name]) => name !== 'SkinShop.Customer'));
    await copiedGuest.session('checkout');
    assert.equal((await copiedGuest.request('POST', decisionPath(copiedGuest, rewarded.orderId), { expectedVersion: first.view.orderVersion, decision: 'accept_remaining' })).status, 404);
    await decide(customer, rewarded.orderId, first.view.orderVersion);
    assert.equal((await customer.wallet()).balancePoints, 0, 'Partial cancellation keeps the redeemed 100 points reserved.');
  });
  await check('a new partial cancellation invalidates old customer acceptance and cumulative fractions conserve every millime', async () => {
    const accepted = await admin.view(rewarded.orderId);
    await source(admin, rewarded.orderId, fractional.id, 'unavailable');
    await cancel(admin, rewarded.orderId, fractional.id, 1);
    rejected(await customer.request('POST', decisionPath(customer, rewarded.orderId), { expectedVersion: accepted.orderVersion, decision: 'accept_remaining' }), [409]);
    const second = await cancel(admin, rewarded.orderId, fractional.id, 1);
    const final = await cancel(admin, rewarded.orderId, small.id, 1);
    rewardedView = final.view;
    const fraction = line(final.view, fractional.id);
    assert.equal(fraction.cancelledQuantity, 2); assert.equal(fraction.remainingQuantity, 1);
    assert.equal(fraction.cancelledNetMillimes, Math.floor(fraction.netMillimes * 2 / 3));
    assert.equal(final.view.currentTotalMillimes, fraction.netMillimes - fraction.cancelledNetMillimes + 8000);
    assert.equal(final.view.cancelledNetMillimes + final.view.currentTotalMillimes - 8000, 36013);
    assert.ok(final.view.currentTotalMillimes - 8000 < 10000, 'Fixture must retain less than the checkout minimum.');
    assert.equal(final.view.awaitingCustomerDecision, true);
    await decide(customer, rewarded.orderId, final.view.orderVersion);
    await deliver(admin, rewarded.orderId);
    const retained = fraction.netMillimes - fraction.cancelledNetMillimes;
    assert.equal((await customer.wallet()).balancePoints, Math.floor((retained + 500) / 1000));
    assert.ok(second.view.cancelledNetMillimes < final.view.cancelledNetMillimes);
  });

  let fractionalRefund;
  await check('refund requests cannot refund cancelled units or exceed delivered quantities and pending requests reserve quantities', async () => {
    const view = await admin.view(rewarded.orderId);
    for (const items of [[{ productId: fractional.id, quantity: 2 }], [{ productId: small.id, quantity: 1 }],
      [{ productId: fractional.id, quantity: 1 }, { productId: fractional.id, quantity: 1 }], [{ productId: randomUUID(), quantity: 1 }]]) {
      rejected(await admin.request('POST', `${staffPath(rewarded.orderId)}/refunds`, {
        expectedVersion: view.orderVersion, items, includeShipping: false, reason: 'Synthetic invalid refund quantity'
      }, { key: randomUUID() }));
    }
    const before = await customer.wallet();
    fractionalRefund = await requestRefund(admin, rewarded.orderId, [{ productId: fractional.id, quantity: 1 }]);
    const pending = newestRefund(fractionalRefund.view);
    assert.equal(pending.state, 'pending'); assert.equal(pending.totalMillimes, fractionalRefund.view.currentTotalMillimes - 8000);
    assert.equal(fractionalRefund.view.refundPendingMillimes, pending.totalMillimes);
    assert.deepEqual(await customer.wallet(), before, 'Pending requests cannot reverse earned points before money is confirmed refunded.');
    rejected(await admin.request('POST', `${staffPath(rewarded.orderId)}/refunds`, {
      expectedVersion: fractionalRefund.view.orderVersion, items: [{ productId: fractional.id, quantity: 1 }], includeShipping: false, reason: 'Duplicate reserved quantity'
    }, { key: randomUUID() }));
  });
  let fractionalConfirmation;
  await check('refund completion requires an opaque proof and concurrent equivalent confirmations reverse earned points once', async () => {
    const refund = newestRefund(fractionalRefund.view);
    const before = await admin.view(rewarded.orderId);
    const path = `${staffPath(rewarded.orderId)}/refunds/${refund.id}/confirm`;
    rejected(await admin.request('POST', path, { expectedVersion: before.orderVersion, externalReference: '' }, { key: randomUUID() }));
    assert.equal((await admin.request('POST', path, { expectedVersion: before.orderVersion, externalReference: 'SYNTHETIC-PROOF' }, { csrf: false, key: randomUUID() })).status, 400);
    const body = { expectedVersion: before.orderVersion, externalReference: 'SYNTHETIC-EXTERNAL-REFUND-PROOF' };
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 4 }, () => admin.request('POST', path, body, { key })));
    for (const result of responses) { assert.equal(result.status, 200); assert.deepEqual(result.data, responses[0].data); }
    fractionalConfirmation = { key, body, view: responses[0].data, refundId: refund.id };
    assert.equal(fractionalConfirmation.view.refundPendingMillimes, 0);
    assert.equal(fractionalConfirmation.view.refundCompletedMillimes, refund.totalMillimes);
    assert.equal((await customer.wallet()).balancePoints, 0);
    const changedProof = await admin.request('POST', path, { ...body, externalReference: 'CONFLICTING-PROOF' }, { key });
    assert.equal(changedProof.status, 409);
    const receipt = await customer.request('GET', `/api/account/orders/${rewarded.orderId}`);
    assert.equal(receipt.status, 200); safe(receipt.data, true);
    assert.equal(receipt.data.fulfillment.refundCompletedMillimes, refund.totalMillimes);
    assert.deepEqual(receipt.data.quote, rewarded.receipt.quote);
  });
  await check('new refund operations cannot reuse confirmed quantities or shipping allocations', async () => {
    const view = await admin.view(rewarded.orderId);
    rejected(await admin.request('POST', `${staffPath(rewarded.orderId)}/refunds`, {
      expectedVersion: view.orderVersion, items: [{ productId: fractional.id, quantity: 1 }], includeShipping: true, reason: 'Already returned item'
    }, { key: randomUUID() }));
    const shipmentOnly = await requestRefund(admin, rewarded.orderId, [], true);
    const refund = newestRefund(shipmentOnly.view);
    assert.equal(refund.totalMillimes, 8000); assert.equal(refund.netMerchandiseMillimes, 0);
    await confirmRefund(admin, rewarded.orderId, refund.id);
    assert.equal((await customer.wallet()).balancePoints, 0, 'Refunding delivery cannot remove merchandise-earned points twice.');
    const after = await admin.view(rewarded.orderId);
    rejected(await admin.request('POST', `${staffPath(rewarded.orderId)}/refunds`, {
      expectedVersion: after.orderVersion, items: [], includeShipping: true, reason: 'Second delivery refund'
    }, { key: randomUUID() }));
  });

  const otherFund = await purchase(other, [{ productId: hundred.id, quantity: 1 }]);
  await deliver(admin, otherFund.orderId);
  const otherSpend = await purchase(other, [{ productId: hundred.id, quantity: 1 }], true);
  await check('refund adjustments retain already-spent earned points as a signed balance without charging customer money', async () => {
    assert.equal((await other.wallet()).balancePoints, 0);
    const refundRequest = await requestRefund(admin, otherFund.orderId, [{ productId: hundred.id, quantity: 1 }]);
    const refund = newestRefund(refundRequest.view);
    assert.equal(refund.totalMillimes, 100000);
    await confirmRefund(admin, otherFund.orderId, refund.id);
    assert.equal((await other.wallet()).balancePoints, -100);
    const result = await other.request('POST', '/api/quotes', { items: [{ productId: hundred.id, quantity: 1 }], activateReward: true });
    assert.equal(result.status, 422); assert.equal(result.data.code, 'insufficient_points');
    const noReward = await quote(other, [{ productId: hundred.id, quantity: 1 }]);
    assert.equal(noReward.discountMillimes, 0, 'Point debt must not increase the payable price.');
  });
  await check('future earned points repay signed point debt and full unpaid cancellation restores the spent 100 once', async () => {
    const topup = await purchase(other, [{ productId: 'demo-lotion', quantity: 3 }]);
    await deliver(admin, topup.orderId);
    assert.equal((await other.wallet()).balancePoints, -71);
    await admin.update(otherSpend.orderId, { status: 'cancelled' });
    const wallet = await other.wallet();
    assert.equal(wallet.balancePoints, 29);
    assert.equal(wallet.entries.filter(entry => entry.orderId === otherSpend.orderId && entry.kind === 'redemption_restored').length, 1);
    await admin.update(otherSpend.orderId, {});
    assert.deepEqual(await other.wallet(), wallet);
    const view = await admin.view(otherSpend.orderId);
    assert.equal(view.currentTotalMillimes, 0); assert.equal(view.amountToCollectMillimes, 0);
    assert.ok(view.lines.every(line => line.remainingQuantity === 0));
  });

  const decline = await purchase(guest, [{ productId: 'demo-cleanser', quantity: 2 }, { productId: 'demo-shampoo', quantity: 1 }]);
  await check('the owning customer may cancel every remaining unit after a merchant partial cancellation with zero collection', async () => {
    await source(admin, decline.orderId, 'demo-shampoo', 'unavailable');
    const changed = await cancel(admin, decline.orderId, 'demo-shampoo', 1);
    const receipt = await decide(guest, decline.orderId, changed.view.orderVersion, 'cancel_remaining');
    assert.equal(receipt.status, 'cancelled'); assert.equal(receipt.fulfillment.currentTotalMillimes, 0);
    assert.equal(receipt.fulfillment.amountToCollectMillimes, 0);
    assert.deepEqual(receipt.quote, decline.receipt.quote);
    const view = await admin.view(decline.orderId);
    assert.equal(view.awaitingCustomerDecision, false);
  });
  await check('unpaid pending orders cannot create refunds and refund arithmetic never trusts supplied prices or totals', async () => {
    const pending = await purchase(guest, [{ productId: 'demo-cleanser', quantity: 1 }]);
    const view = await admin.view(pending.orderId);
    rejected(await admin.request('POST', `${staffPath(pending.orderId)}/refunds`, {
      expectedVersion: view.orderVersion, items: [{ productId: 'demo-cleanser', quantity: 1 }], includeShipping: false,
      reason: 'Unpaid order', totalMillimes: 999999, netMerchandiseMillimes: 999999
    }, { key: randomUUID() }));
    const before = await admin.view(basic.orderId);
    const request = await requestRefund(admin, basic.orderId, [{ productId: 'demo-cleanser', quantity: 1 }], false,
      { body: { totalMillimes: 999999, netMerchandiseMillimes: 999999, state: 'completed' } });
    assert.equal(newestRefund(request.view).totalMillimes, 18500);
    assert.equal(newestRefund(request.view).state, 'pending');
    assert.equal(request.view.refundCompletedMillimes, before.refundCompletedMillimes);
  });
  await check('original accepted receipt replay remains unchanged after sourcing cancellation delivery and refunds', async () => {
    for (const [client, attempt] of [[guest, basic], [customer, rewarded], [other, otherSpend]]) {
      const replay = await client.request('POST', '/api/checkout/orders', attempt.body, { key: attempt.key });
      assert.equal(replay.status, 200); assert.deepEqual(replay.data, attempt.receipt);
      const resolved = await client.request('POST', `/api/checkout/attempts/${attempt.key}/resolve`);
      assert.equal(resolved.status, 200); assert.deepEqual(resolved.data.receipt, attempt.receipt);
    }
  });
  if (legacyFixtureOrderId) {
    await check('reading a legacy fulfillment view does not mutate historical order versions prices or item snapshots', async () => {
      const before = await admin.record(legacyFixtureOrderId);
      const first = await admin.view(legacyFixtureOrderId);
      const second = await admin.view(legacyFixtureOrderId);
      assert.deepEqual(first, second); assert.deepEqual(await admin.record(legacyFixtureOrderId), before);
      assert.equal(first.currentTotalMillimes, before.totalMillimes);
      assert.equal(first.lines[0].unitPriceMillimes, before.items[0].unitPriceMillimes);
    });
  }
  const tracked = [basic, free, rewarded, otherFund, otherSpend, decline];
  const views = new Map();
  const receipts = new Map();
  for (const attempt of tracked) views.set(attempt.orderId, await admin.view(attempt.orderId));
  for (const [client, attempt] of [[guest, basic], [customer, rewarded], [other, otherSpend]]) {
    receipts.set(attempt.orderId, (await client.request('GET', `/api/${client.user ? 'account' : 'checkout'}/orders/${attempt.orderId}`)).data);
  }
  restartState = { admin, guest, customer, other, basic, rewarded, otherSpend, tracked, views, receipts,
    basicCancellation, fractionalRefund, fractionalConfirmation,
    customerWallet: await customer.wallet(), otherWallet: await other.wallet() };
  console.log(`${passed} sourcing, partial cancellation, COD collection, refund and reward adjustment integration checks passed.`);
  return { passed };
}

export async function verifyProcurementRestart() {
  assert.ok(restartState, 'Run the isolated procurement suite before restart verification.');
  const { admin, guest, customer, other, basic, rewarded, otherSpend, tracked, views, receipts,
    basicCancellation, fractionalRefund, fractionalConfirmation, customerWallet, otherWallet } = restartState;
  const before = (await admin.list('audit')).length;
  for (const attempt of tracked) assert.deepEqual(await admin.view(attempt.orderId), views.get(attempt.orderId));
  assert.deepEqual(await customer.wallet(), customerWallet); assert.deepEqual(await other.wallet(), otherWallet);
  for (const [client, attempt] of [[guest, basic], [customer, rewarded], [other, otherSpend]]) {
    const current = await client.request('GET', `/api/${client.user ? 'account' : 'checkout'}/orders/${attempt.orderId}`);
    assert.equal(current.status, 200); safe(current.data, true); assert.deepEqual(current.data, receipts.get(attempt.orderId));
    const replay = await client.request('POST', '/api/checkout/orders', attempt.body, { key: attempt.key });
    assert.equal(replay.status, 200); assert.deepEqual(replay.data, attempt.receipt);
  }
  for (const [path, operation] of [
    [`${staffPath(basic.orderId)}/cancellations`, basicCancellation],
    [`${staffPath(rewarded.orderId)}/refunds`, fractionalRefund],
    [`${staffPath(rewarded.orderId)}/refunds/${fractionalConfirmation.refundId}/confirm`, fractionalConfirmation]
  ]) {
    const replay = await admin.request('POST', path, operation.body, { key: operation.key });
    assert.equal(replay.status, 200);
    // Operation replay may expose the current state; it must not add another write.
    assert.ok(replay.data.orderVersion >= operation.view.orderVersion);
  }
  for (const attempt of tracked) assert.deepEqual(await admin.view(attempt.orderId), views.get(attempt.orderId));
  assert.deepEqual(await customer.wallet(), customerWallet); assert.deepEqual(await other.wallet(), otherWallet);
  assert.equal((await admin.list('audit')).length, before);
  console.log('PASS accepted sourcing snapshots, partial decisions, refund reservations/proofs, point debt and operation idempotency survive API restart without duplicate writes');
}
