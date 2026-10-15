import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// The runner supplies a disposable PostgreSQL database and generated credentials.
// Never run this CRUD suite against a live shop; it creates synthetic test records.
const base = process.env.BASE_URL ?? 'http://127.0.0.1:5081';
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname), 'Admin smoke tests require a loopback service.');
const adminEmail = process.env.ADMIN_EMAIL;
const adminPassword = process.env.ADMIN_PASSWORD;
assert.ok(adminEmail && adminPassword, 'The isolated test runner must supply ADMIN_EMAIL and ADMIN_PASSWORD.');
let passed = 0;
async function check(name, action) {
  await action();
  passed++;
  console.log(`PASS ${name}`);
}

const forbiddenKeys = /^(password|passwordHash|cardNumber|pan|cvv|cvc|iban|bankAccount|bankAccountNumber|bankDetails|paymentToken|cardholderName)$/i;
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
function assertSafe(value) {
  if (Array.isArray(value)) {
    value.forEach(assertSafe);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!forbiddenKeys.test(key), `Private credential or financial field exposed: ${key}`);
      assertSafe(child);
    }
  }
  if (typeof value === 'string') assert.ok(!value.includes('SENSITIVE_SYNTHETIC_TEST'), 'Untrusted financial payload was serialized.');
}

export class Client {
  cookies = new Map();
  cookieHeaders = [];
  csrfToken;
  async request(method, path, body, { csrf = true } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    if (csrf && method !== 'GET' && this.csrfToken) headers['X-CSRF-TOKEN'] = this.csrfToken;
    const response = await fetch(`${base}${path}`, {
      method, headers, redirect: 'manual',
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const setCookies = response.headers.getSetCookie();
    for (const header of setCookies) {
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
  async session() {
    const result = await this.request('GET', '/api/admin/session');
    assert.equal(result.status, 200);
    assert.ok(typeof result.data.csrfToken === 'string' && result.data.csrfToken.length > 20, 'Session response must include an antiforgery token.');
    this.csrfToken = result.data.csrfToken;
    return result.data;
  }
  async list(resource, includeArchived = false) {
    const result = await this.request('GET', `/api/admin/${resource}${includeArchived ? '?includeArchived=true' : ''}`);
    assert.equal(result.status, 200);
    assert.ok(Array.isArray(result.data));
    return result.data;
  }
  async record(resource, id) {
    const record = (await this.list(resource, true)).find(item => item.id === id);
    assert.ok(record, `Expected ${resource} record to be persisted.`);
    return record;
  }
  async create(resource, body) {
    const result = await this.request('POST', `/api/admin/${resource}`, body);
    assert.equal(result.status, 201);
    assert.ok(result.data.id && Number.isInteger(result.data.version));
    return result.data;
  }
  async update(resource, record, changes) {
    const result = await this.request('PUT', `/api/admin/${resource}/${record.id}`, { ...record, ...changes });
    assert.equal(result.status, 200);
    assert.equal(result.data.id, record.id);
    assert.equal(result.data.version, record.version + 1);
    return result.data;
  }
  async archiveRestore(resource, record) {
    let result = await this.request('DELETE', `/api/admin/${resource}/${record.id}?version=${record.version}`);
    assert.ok([200, 204].includes(result.status), `Expected ${resource} archive to succeed.`);
    assert.ok(!(await this.list(resource)).some(item => item.id === record.id), 'Archived record must leave active results.');
    const archived = await this.record(resource, record.id);
    assert.ok(archived.archivedAt, 'Archive timestamp must be retained.');
    assert.equal(archived.version, record.version + 1);
    result = await this.request('POST', `/api/admin/${resource}/${record.id}/restore`, { version: archived.version });
    assert.equal(result.status, 200);
    const restored = await this.record(resource, record.id);
    assert.equal(restored.archivedAt, null);
    assert.equal(restored.version, archived.version + 1);
    assert.ok((await this.list(resource)).some(item => item.id === record.id), 'Restored record must return to active results.');
    return restored;
  }
}

const anonymous = new Client();
const admin = new Client();
const unique = randomUUID();
const missingId = randomUUID();
const financialProbe = {
  cardNumber: 'SENSITIVE_SYNTHETIC_TEST_CARD', cvv: 'SENSITIVE_SYNTHETIC_TEST_CVV',
  iban: 'SENSITIVE_SYNTHETIC_TEST_IBAN', bankAccount: 'SENSITIVE_SYNTHETIC_TEST_BANK'
};
const customerPassword = `Synthetic-${randomUUID()}!`;
const customerInput = {
  firstName: 'Synthetic', lastName: 'Customer', email: `smoke-${unique}@example.invalid`,
  phone: '22123456', address: 'Synthetic test address', city: 'Tunis', role: 'customer', isActive: true,
  password: customerPassword, ...financialProbe
};
const productInput = {
  nameFr: `Produit test ${unique}`, nameAr: 'منتج تجريبي', nameEn: `Test product ${unique}`,
  brand: 'Synthetic test brand', area: 'Face', type: 'Cleanser', basePriceMillimes: 18500,
  availability: 'source_on_demand', leadTimeMinDays: 3, leadTimeMaxDays: 5,
  imagePath: '/assets/cleanser.png', ...financialProbe
};
const orderInput = {
  firstName: 'Synthetic', lastName: 'Buyer', email: `buyer-${unique}@example.invalid`,
  phone: '22123456', address: 'Synthetic delivery address', city: 'Tunis',
  paymentMethod: 'cash_on_delivery', status: 'confirmed', paymentStatus: 'pending',
  items: [{ productId: 'demo-cleanser', quantity: 1 }], ...financialProbe
};
const reviewInput = { orderId: missingId, productId: 'demo-cleanser', rating: 5, text: 'Synthetic review', moderationStatus: 'pending' };
const resourceInputs = { users: customerInput, products: productInput, orders: orderInput, reviews: reviewInput };

await check('admin entry paths and required frontend assets are served without redirect loops', async () => {
  for (const path of ['/admin', '/admin/']) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type')?.includes('text/html'));
    const html = await response.text();
    assert.match(html, /id="admin-language"/);
    assert.match(html, /id="login-form"/);
  }
  for (const [path, mime] of [['/admin.js', 'javascript'], ['/admin-i18n.js', 'javascript'], ['/admin/admin.css', 'text/css']]) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type')?.includes(mime), 'Admin asset must be served with its correct MIME type.');
    assert.ok((await response.text()).length > 100, 'Admin asset must contain the built implementation.');
  }
});
await check('anonymous session has no customer or admin identity', async () => {
  const session = await anonymous.session();
  assert.equal(session.authenticated, false);
  assert.ok(!session.user);
});
for (const [resource, body] of Object.entries(resourceInputs)) {
  await check(`anonymous cannot read ${resource}`, async () => assert.equal((await anonymous.request('GET', `/api/admin/${resource}?includeArchived=true`)).status, 401));
  await check(`anonymous cannot create ${resource}`, async () => assert.equal((await anonymous.request('POST', `/api/admin/${resource}`, body)).status, 401));
  await check(`anonymous cannot update ${resource}`, async () => assert.equal((await anonymous.request('PUT', `/api/admin/${resource}/${missingId}`, { ...body, version: 1 })).status, 401));
  await check(`anonymous cannot archive ${resource}`, async () => assert.equal((await anonymous.request('DELETE', `/api/admin/${resource}/${missingId}?version=1`)).status, 401));
  await check(`anonymous cannot restore ${resource}`, async () => assert.equal((await anonymous.request('POST', `/api/admin/${resource}/${missingId}/restore`, { version: 1 })).status, 401));
}
await check('anonymous cannot inspect audit records', async () => assert.equal((await anonymous.request('GET', '/api/admin/audit')).status, 401));
await check('login without antiforgery proof is rejected', async () => assert.equal((await anonymous.request('POST', '/api/admin/login', { email: adminEmail, password: adminPassword }, { csrf: false })).status, 400));
await check('incorrect admin password is rejected', async () => assert.equal((await anonymous.request('POST', '/api/admin/login', { email: adminEmail, password: `Invalid-${randomUUID()}` })).status, 401));
await check('admin login creates a server-authenticated session', async () => {
  await admin.session();
  const login = await admin.request('POST', '/api/admin/login', { email: adminEmail, password: adminPassword });
  assert.equal(login.status, 200);
  const session = await admin.session();
  assert.equal(session.authenticated, true);
  assert.equal(session.user.role, 'admin');
  assert.equal(session.user.email, adminEmail);
});
await check('session cookies are HttpOnly and SameSite protected', async () => {
  assert.ok(admin.cookieHeaders.some(header => /HttpOnly/i.test(header) && /SameSite=(Strict|Lax)/i.test(header)), 'Expected protected session cookie.');
  for (const cookie of admin.cookieHeaders.filter(header => !/expires=Thu, 01 Jan 1970/i.test(header))) {
    assert.ok(/HttpOnly/i.test(cookie), 'Session cookie must be HttpOnly.');
    assert.ok(/SameSite=(Strict|Lax)/i.test(cookie), 'Session cookie must have SameSite protection.');
  }
});
await check('authorized mutation still requires antiforgery proof', async () => assert.equal((await admin.request('POST', '/api/admin/products', productInput, { csrf: false })).status, 400));

const auditBefore = (await admin.list('audit')).length;
let customer;
let product;
let order;
let cancelledOrder;
let review;
let customerClient;
await check('user creation persists contact data without password or financial fields', async () => {
  customer = await admin.create('users', customerInput);
  const saved = await admin.record('users', customer.id);
  assert.equal(saved.email, customerInput.email);
  assert.equal(saved.role, 'customer');
});
await check('customer credentials cannot enter the admin API', async () => {
  const client = customerClient = new Client();
  await client.session();
  const login = await client.request('POST', '/api/admin/login', { email: customerInput.email, password: customerPassword });
  assert.equal(login.status, 200);
  const session = await client.session();
  assert.equal(session.user.role, 'customer');
  for (const [resource, body] of Object.entries(resourceInputs)) {
    assert.equal((await client.request('GET', `/api/admin/${resource}`)).status, 403);
    assert.equal((await client.request('POST', `/api/admin/${resource}`, body)).status, 403);
    assert.equal((await client.request('PUT', `/api/admin/${resource}/${missingId}`, { ...body, version: 1 })).status, 403);
    assert.equal((await client.request('DELETE', `/api/admin/${resource}/${missingId}?version=1`)).status, 403);
    assert.equal((await client.request('POST', `/api/admin/${resource}/${missingId}/restore`, { version: 1 })).status, 403);
  }
  assert.equal((await client.request('GET', '/api/admin/audit')).status, 403);
});
await check('user edit and archive/restore persist with increasing versions', async () => {
  customer = await admin.update('users', customer, { firstName: 'Updated synthetic', password: '' });
  assert.equal((await admin.record('users', customer.id)).firstName, 'Updated synthetic');
  customer = await admin.archiveRestore('users', customer);
});
await check('archiving a user revokes their previously issued session', async () => {
  assert.equal((await customerClient.session()).authenticated, false);
});
await check('disabling a user revokes their active session', async () => {
  await customerClient.request('POST', '/api/admin/login', { email: customerInput.email, password: customerPassword });
  await customerClient.session();
  customer = await admin.update('users', customer, { isActive: false });
  assert.equal((await customerClient.session()).authenticated, false);
  customer = await admin.update('users', customer, { isActive: true });
});
await check('password changes revoke existing sessions', async () => {
  assert.equal((await customerClient.request('POST', '/api/admin/login', { email: customerInput.email, password: customerPassword })).status, 200);
  assert.equal((await customerClient.session()).authenticated, true);
  customer = await admin.update('users', customer, { password: `Replacement-${randomUUID()}!` });
  assert.equal((await customerClient.session()).authenticated, false);
});
await check('stale user edit cannot overwrite a newer record', async () => {
  const result = await admin.request('PUT', `/api/admin/users/${customer.id}`, { ...customer, version: customer.version - 1, firstName: 'Must not persist' });
  assert.equal(result.status, 409);
  assert.equal((await admin.record('users', customer.id)).firstName, 'Updated synthetic');
});
await check('invalid user input is rejected', async () => {
  const result = await admin.request('POST', '/api/admin/users', { ...customerInput, email: 'not-an-email' });
  assert.ok([400, 422].includes(result.status));
});
await check('customer-to-admin promotion requires a fresh strong password', async () => {
  const passwordless = await admin.create('users', { ...customerInput, email: `passwordless-${unique}@example.invalid`, password: '' });
  const result = await admin.request('PUT', `/api/admin/users/${passwordless.id}`, { ...passwordless, role: 'admin', password: '' });
  assert.equal(result.status, 400);
  assert.equal((await admin.record('users', passwordless.id)).role, 'customer');
});
await check('administrator cannot archive or disable their own access', async () => {
  const session = await admin.session();
  const current = await admin.record('users', session.user.id);
  assert.equal((await admin.request('DELETE', `/api/admin/users/${current.id}?version=${current.version}`)).status, 400);
  assert.equal((await admin.request('PUT', `/api/admin/users/${current.id}`, { ...current, isActive: false })).status, 400);
});
await check('management responses prohibit intermediary caching and embedding', async () => {
  const result = await admin.request('GET', '/api/admin/users');
  assert.equal(result.status, 200);
  assert.ok(result.headers.get('cache-control')?.includes('no-store'));
  assert.ok(result.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
});
await check('product creation is visible in all public catalog languages', async () => {
  product = await admin.create('products', productInput);
  for (const [language, name] of [['fr', productInput.nameFr], ['ar', productInput.nameAr], ['en', productInput.nameEn]]) {
    const response = await admin.request('GET', `/api/catalog?lang=${language}`);
    assert.equal(response.status, 200);
    const publicProduct = response.data.find(item => item.id === product.id);
    assert.ok(publicProduct);
    assert.equal(publicProduct.name, name);
    assert.equal(publicProduct.priceMillimes, 18500);
    assert.ok(!Object.hasOwn(publicProduct, 'basePriceMillimes'));
  }
});
await check('new product quote uses server-owned prices plus one delivery fee', async () => {
  const result = await anonymous.request('POST', '/api/quotes', {
    items: [{ productId: product.id, quantity: 2, priceMillimes: 1 }], shippingMillimes: 999999
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.quote.subtotalMillimes, 37000);
  assert.equal(result.data.quote.totalMillimes, 45000);
  assert.equal(result.data.quote.shippingMillimes, 8000);
  assert.deepEqual(result.data.items, [{ productId: product.id, quantity: 2, unitPriceMillimes: 18500 }]);
});
await check('product edits immediately affect catalog and fresh quotes', async () => {
  product = await admin.update('products', product, { basePriceMillimes: 20000 });
  const result = await anonymous.request('POST', '/api/quotes', { items: [{ productId: product.id, quantity: 1 }] });
  assert.equal(result.status, 200);
  assert.equal(result.data.quote.totalMillimes, 28000);
  assert.deepEqual(result.data.items, [{ productId: product.id, quantity: 1, unitPriceMillimes: 20000 }]);
});
await check('stale product mutations cannot overwrite or archive a newer record', async () => {
  assert.equal((await admin.request('PUT', `/api/admin/products/${product.id}`, { ...product, version: product.version - 1, basePriceMillimes: 1 })).status, 409);
  assert.equal((await admin.request('DELETE', `/api/admin/products/${product.id}?version=${product.version - 1}`)).status, 409);
  assert.equal((await admin.record('products', product.id)).basePriceMillimes, 20000);
});
await check('invalid product amount and unsafe image path are rejected', async () => {
  for (const changes of [{ basePriceMillimes: -1 }, { imagePath: 'https://example.invalid/tracker.png' }, { leadTimeMaxDays: 1 }]) {
    const result = await admin.request('POST', '/api/admin/products', { ...productInput, ...changes });
    assert.ok([400, 422].includes(result.status));
  }
});
await check('unavailable products are excluded from catalog and fresh quotes', async () => {
  product = await admin.update('products', product, { availability: 'unavailable' });
  assert.ok(!(await admin.request('GET', '/api/catalog')).data.some(item => item.id === product.id));
  assert.equal((await anonymous.request('POST', '/api/quotes', { items: [{ productId: product.id, quantity: 1 }] })).status, 422);
  product = await admin.update('products', product, { availability: 'source_on_demand' });
});
await check('product archive excludes it from the public catalog and quotes', async () => {
  const result = await admin.request('DELETE', `/api/admin/products/${product.id}?version=${product.version}`);
  assert.ok([200, 204].includes(result.status));
  assert.ok(!(await admin.request('GET', '/api/catalog')).data.some(item => item.id === product.id));
  assert.equal((await anonymous.request('POST', '/api/quotes', { items: [{ productId: product.id, quantity: 1 }] })).status, 422);
  product = await admin.record('products', product.id);
  assert.ok(product.archivedAt);
  const restore = await admin.request('POST', `/api/admin/products/${product.id}/restore`, { version: product.version });
  assert.equal(restore.status, 200);
  product = await admin.record('products', product.id);
  assert.equal(product.archivedAt, null);
});
await check('manual order creation captures authoritative price and customer contact snapshots', async () => {
  const prematurePayment = await admin.request('POST', '/api/admin/orders', { ...orderInput, paymentStatus: 'paid' });
  assert.equal(prematurePayment.status, 400);
  order = await admin.create('orders', {
    ...orderInput, customerId: customer.id,
    items: [{ productId: product.id, quantity: 2, unitPriceMillimes: 1, productName: 'Untrusted replacement' }],
    totalMillimes: 1, subtotalMillimes: 1, discountMillimes: 39999,
    shippingMillimes: 0, pricingPolicyVersion: 'legacy_included_delivery_v1'
  });
  assert.equal(order.subtotalMillimes, 40000);
  assert.equal(order.discountMillimes, 0);
  assert.equal(order.shippingMillimes, 8000);
  assert.equal(order.totalMillimes, 48000);
  assert.equal(order.pricingPolicyVersion, 'separate_delivery_v2');
  assert.equal(order.items[0].unitPriceMillimes, 20000);
  assert.notEqual(order.items[0].productName, 'Untrusted replacement');
  assert.equal(order.paymentStatus, 'pending');
  assert.equal(order.status, 'confirmed');
});
await check('reviews reject a purchase before delivery and confirmed payment', async () => {
  const result = await admin.request('POST', '/api/admin/reviews', { ...reviewInput, orderId: order.id, productId: product.id });
  assert.ok([400, 422].includes(result.status));
});
await check('manual order minimum excludes delivery and rejects under-minimum merchandise', async () => {
  const result = await admin.request('POST', '/api/admin/orders', {
    ...orderInput, items: [{ productId: 'demo-lotion', quantity: 1 }], totalMillimes: 17500, shippingMillimes: 8000
  });
  assert.equal(result.status, 422); assert.equal(result.data.code, 'minimum_order');
});
await check('manual orders receive free delivery at exactly 100 TND', async () => {
  let thresholdOrder = await admin.create('orders', { ...orderInput,
    items: ['demo-cleanser', 'demo-shampoo', 'demo-lotion'].map(productId => ({ productId, quantity: 2 })),
    shippingMillimes: 8000, totalMillimes: 108000
  });
  assert.equal(thresholdOrder.subtotalMillimes, 100000);
  assert.equal(thresholdOrder.shippingMillimes, 0); assert.equal(thresholdOrder.totalMillimes, 100000);
  const rewrite = await admin.request('PUT', `/api/admin/orders/${thresholdOrder.id}`, { ...thresholdOrder,
    items: [{ productId: 'demo-cleanser', quantity: 2 }], shippingMillimes: 0, totalMillimes: 1
  });
  assert.equal(rewrite.status, 409); assert.equal(rewrite.data.code, 'fulfillment_order_items_locked');
  thresholdOrder = await admin.record('orders', thresholdOrder.id);
  assert.equal(thresholdOrder.subtotalMillimes, 100000);
  assert.equal(thresholdOrder.shippingMillimes, 0); assert.equal(thresholdOrder.totalMillimes, 100000);
  await admin.update('orders', thresholdOrder, { status: 'cancelled' });
});
await check('order editing persists before packing and enforces optimistic concurrency', async () => {
  const originalVersion = order.version;
  order = await admin.update('orders', order, { address: 'Updated synthetic address', status: 'sourcing' });
  assert.equal((await admin.record('orders', order.id)).address, 'Updated synthetic address');
  const pricing = ({ subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes, pricingPolicyVersion }) =>
    ({ subtotalMillimes, discountMillimes, shippingMillimes, totalMillimes, pricingPolicyVersion });
  const originalPricing = pricing(order);
  order = await admin.update('orders', order, { subtotalMillimes: 1, discountMillimes: 1, shippingMillimes: 0,
    totalMillimes: 1, pricingPolicyVersion: 'legacy_included_delivery_v1' });
  assert.deepEqual(pricing(order), originalPricing, 'Changing status/contact must preserve server-owned pricing snapshots.');
  assert.equal((await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, version: originalVersion, address: 'Stale address' })).status, 409);
});
await check('packing requires evidence that the exact items were secured', async () => {
  const result = await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, status: 'packed', exactItemsSecured: false });
  assert.equal(result.status, 409); assert.equal(result.data.code, 'items_not_secured');
  await sourceRemaining(admin, order.id);
  order = await admin.record('orders', order.id);
  order = await admin.update('orders', order, { status: 'packed', exactItemsSecured: true });
});
await check('packed order preserves its item prices and customer snapshots', async () => {
  const originalTotal = order.totalMillimes;
  product = await admin.update('products', product, { basePriceMillimes: 21000 });
  const stored = await admin.record('orders', order.id);
  assert.equal(stored.totalMillimes, originalTotal);
  assert.equal(stored.items[0].unitPriceMillimes, 20000);
  assert.equal(stored.shippingMillimes, 8000);
  for (const changes of [{ address: 'Illegal packed edit' }, { items: [{ productId: product.id, quantity: 1 }] }]) {
    const result = await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, ...changes });
    assert.ok([400, 409, 422].includes(result.status));
  }
  assert.equal((await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, exactItemsSecured: false })).status, 400);
});
await check('archiving a customer preserves fulfillment of existing order snapshots', async () => {
  const archived = await admin.request('DELETE', `/api/admin/users/${customer.id}?version=${customer.version}`);
  assert.equal(archived.status, 200);
  customer = await admin.record('users', customer.id);
  assert.ok(customer.archivedAt);
  const before = await admin.record('orders', order.id);
  order = await admin.update('orders', order, { status: 'shipped' });
  assert.equal(order.customerId, before.customerId);
  assert.equal(order.address, before.address);
  assert.deepEqual(order.items, before.items);
  assert.equal((await admin.request('POST', '/api/admin/orders', { ...orderInput, customerId: customer.id })).status, 400);
  assert.equal((await admin.request('POST', `/api/admin/users/${customer.id}/restore`, { version: customer.version })).status, 200);
  customer = await admin.record('users', customer.id);
  assert.equal(customer.archivedAt, null);
});
await check('delivery requires both delivery confirmation and COD payment confirmation', async () => {
  order = await admin.update('orders', order, { status: 'shipped' });
  order = await admin.update('orders', order, { status: 'out_for_delivery' });
  for (const proof of [{ deliveryConfirmed: false, paymentConfirmed: true }, { deliveryConfirmed: true, paymentConfirmed: false }]) {
    const result = await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, ...proof, status: 'delivered' });
    assert.ok([400, 422].includes(result.status));
  }
  order = await admin.update('orders', order, { status: 'delivered', deliveryConfirmed: true, paymentConfirmed: true });
  assert.equal(order.paymentStatus, 'paid');
  assert.equal((await admin.record('orders', order.id)).status, 'delivered');
});
await check('delivered order cannot be archived or rewritten as cancelled', async () => {
  assert.ok([400, 409, 422].includes((await admin.request('DELETE', `/api/admin/orders/${order.id}?version=${order.version}`)).status));
  assert.ok([400, 409, 422].includes((await admin.request('PUT', `/api/admin/orders/${order.id}`, { ...order, status: 'cancelled' })).status));
});
await check('pending cancelled manual order supports archive and restore', async () => {
  cancelledOrder = await admin.create('orders', { ...orderInput, customerId: customer.id });
  cancelledOrder = await admin.update('orders', cancelledOrder, { status: 'cancelled' });
  cancelledOrder = await admin.archiveRestore('orders', cancelledOrder);
  assert.equal(cancelledOrder.status, 'cancelled');
  assert.equal(cancelledOrder.paymentStatus, 'pending');
});
await check('verified purchase review supports add edit archive and restore', async () => {
  const actor = (await admin.session()).user.id;
  review = await admin.create('reviews', { ...reviewInput, orderId: order.id, productId: product.id, source: 'customer', createdByAdminId: missingId });
  assert.equal(review.rating, 5);
  assert.equal(review.source, 'staff_entered');
  assert.equal(review.createdByAdminId, actor);
  review = await admin.update('reviews', review, { rating: 4, text: 'Updated synthetic review', moderationStatus: 'published', source: 'customer', createdByAdminId: missingId });
  assert.equal(review.source, 'staff_entered');
  assert.equal(review.createdByAdminId, actor);
  assert.equal((await admin.record('reviews', review.id)).rating, 4);
  review = await admin.archiveRestore('reviews', review);
});
await check('review cannot claim an unpurchased product or an invalid rating', async () => {
  for (const changes of [{ productId: 'demo-shampoo' }, { rating: 0 }, { rating: 6 }]) {
    const result = await admin.request('POST', '/api/admin/reviews', { ...reviewInput, orderId: order.id, productId: product.id, ...changes });
    assert.ok([400, 409, 422].includes(result.status));
  }
});
await check('stale review edit cannot overwrite the restored record', async () => {
  const result = await admin.request('PUT', `/api/admin/reviews/${review.id}`, { ...review, version: review.version - 1, text: 'Must not persist' });
  assert.equal(result.status, 409);
  assert.equal((await admin.record('reviews', review.id)).text, 'Updated synthetic review');
});
await check('audit retains successful mutations without contact or financial payloads', async () => {
  const audit = await admin.list('audit');
  assert.ok(audit.length > auditBefore);
  for (const [resource, id] of [['users', customer.id], ['products', product.id], ['orders', cancelledOrder.id], ['reviews', review.id]]) {
    const events = audit.filter(event => event.entityId === id);
    assert.ok(events.length >= 4, `Expected create/edit/archive/restore audit events for ${resource}.`);
    assert.ok(events.every(event => event.actorId && event.entityType && event.action && event.createdAt));
  }
  for (const event of audit) {
    assert.ok(!Object.hasOwn(event, 'email') && !Object.hasOwn(event, 'address') && !Object.hasOwn(event, 'payload'));
  }
});
await check('logout clears admin authorization', async () => {
  assert.equal((await admin.request('POST', '/api/admin/logout', {})).status, 200);
  assert.equal((await admin.request('GET', '/api/admin/users')).status, 401);
  assert.equal((await admin.session()).authenticated, false);
});
console.log(`${passed} admin security/CRUD integration checks passed.`);
