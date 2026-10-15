import assert from 'node:assert/strict';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:5080';
let passed = 0;
async function check(name, action) {
  await action(); passed++; console.log(`PASS ${name}`);
}
async function get(path) {
  const response = await fetch(`${base}${path}`);
  assert.equal(response.status, 200);
  return response.json();
}
async function post(body, status) {
  const response = await fetch(`${base}/api/quotes`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  assert.equal(response.status, status);
  return response.json();
}
await check('health', async () => assert.equal((await get('/health/live')).status, 'ok'));
await check('catalog sample count', async () => assert.equal((await get('/api/catalog')).length, 3));
await check('catalog defaults to French names and labels', async () => {
  const catalog = await get('/api/catalog');
  assert.deepEqual(catalog.map(p => p.name), ['Nettoyant doux pour le visage', 'Shampooing quotidien', 'Lait pour le corps']);
  assert.equal(catalog[0].areaLabel, 'Visage'); assert.equal(catalog[0].typeLabel, 'Nettoyant');
});
await check('English catalog names and labels', async () => {
  const catalog = await get('/api/catalog?lang=en');
  assert.deepEqual(catalog.map(p => p.name), ['Gentle face cleanser', 'Everyday hair shampoo', 'Body lotion']);
  assert.equal(catalog[2].areaLabel, 'Skin'); assert.equal(catalog[2].typeLabel, 'Moisturizer');
});
await check('Arabic catalog names and labels', async () => {
  const catalog = await get('/api/catalog?lang=ar');
  assert.deepEqual(catalog.map(p => p.name), ['غسول لطيف للوجه', 'شامبو للاستخدام اليومي', 'لوشن للجسم']);
  assert.deepEqual(catalog.map(p => p.areaLabel), ['الوجه', 'الشعر', 'البشرة']);
  assert.deepEqual(catalog.map(p => p.typeLabel), ['غسول', 'شامبو', 'مرطب']);
});
await check('unsupported catalog language falls back to French', async () => {
  assert.deepEqual(await get('/api/catalog?lang=de'), await get('/api/catalog?lang=fr'));
});
await check('language changes preserve commerce data and filter codes', async () => {
  const commerceFields = ({ name, areaLabel, typeLabel, ...product }) => product;
  const french = (await get('/api/catalog?lang=fr')).map(commerceFields);
  assert.deepEqual((await get('/api/catalog?lang=ar')).map(commerceFields), french);
  assert.deepEqual((await get('/api/catalog?lang=en')).map(commerceFields), french);
});
await check('case-insensitive typed search', async () => assert.equal((await get('/api/catalog?q=SHAMPOO'))[0].id, 'demo-shampoo'));
await check('French product search works with English display language', async () => {
  assert.deepEqual((await get('/api/catalog?lang=en&q=nettoyant')).map(p => p.id), ['demo-cleanser']);
});
await check('Arabic product search works with French display language', async () => {
  assert.deepEqual((await get(`/api/catalog?lang=fr&q=${encodeURIComponent('غسول')}`)).map(p => p.id), ['demo-cleanser']);
});
await check('French category search ignores accents and case', async () => {
  assert.deepEqual((await get(`/api/catalog?q=${encodeURIComponent('VISÁGE')}`)).map(p => p.id), ['demo-cleanser']);
});
await check('translated type search', async () => {
  assert.deepEqual((await get('/api/catalog?q=hydratant')).map(p => p.id), ['demo-lotion']);
});
await check('Arabic search tolerates vowel marks', async () => {
  assert.deepEqual((await get(`/api/catalog?q=${encodeURIComponent('شَامْبُو')}`)).map(p => p.id), ['demo-shampoo']);
});
await check('combined brand, area and type filters', async () => assert.deepEqual((await get('/api/catalog?brand=Demo%20Care&area=Skin&type=Moisturizer')).map(p => p.id), ['demo-lotion']));
await check('translated search combines with stable filters', async () => {
  assert.deepEqual((await get(`/api/catalog?lang=ar&q=${encodeURIComponent('لوشن')}&brand=Demo%20Care&area=Skin&type=Moisturizer`)).map(p => p.id), ['demo-lotion']);
  assert.equal((await get(`/api/catalog?lang=ar&q=${encodeURIComponent('لوشن')}&brand=Demo%20Care&area=Hair&type=Moisturizer`)).length, 0);
});
await check('no search results', async () => assert.equal((await get('/api/catalog?q=nonexistent')).length, 0));
await check('catalog publishes product prices without an embedded delivery markup', async () => {
  const catalog = await get('/api/catalog');
  assert.deepEqual(catalog.map(p => p.priceMillimes), [18500, 22000, 9500]);
  assert.ok(catalog.every(p => !Object.hasOwn(p, 'basePriceMillimes')));
  assert.ok(catalog.every(p => !Object.hasOwn(p, 'includedDeliveryPerUnitMillimes')));
});
await check('single cleanser quote separately charges 8 TND for the order', async () => {
  const body = await post({ items: [{ productId: 'demo-cleanser', quantity: 1 }] }, 200);
  assert.equal(body.quote.subtotalMillimes, 18500); assert.equal(body.quote.totalMillimes, 26500);
  assert.equal(body.quote.shippingMillimes, 8000); assert.equal(body.quote.discountMillimes, 0);
  assert.equal(body.shippingConfigured, true); assert.equal(body.deliveryIncluded, false);
  assert.deepEqual(body.deliveryPolicy, { fixedFeeMillimes: 8000, freeShippingThresholdMillimes: 100000,
    thresholdBasis: 'net_merchandise_after_discount', pricingPolicyVersion: 'separate_delivery_v2' });
  assert.equal(body.currency, 'TND');
});
await check('two units pay the delivery fee once per order', async () => {
  const body = await post({ items: [{ productId: 'demo-cleanser', quantity: 2 }] }, 200);
  assert.equal(body.quote.subtotalMillimes, 37000); assert.equal(body.quote.totalMillimes, 45000);
  assert.equal(body.quote.shippingMillimes, 8000);
});
await check('server ignores client selling prices, base prices and delivery charges', async () => {
  const body = await post({
    items: [{ productId: 'demo-cleanser', quantity: 2, priceMillimes: 1, basePriceMillimes: 1, deliveryMillimes: 1 }],
    shippingMillimes: 0, deliveryMillimes: 0, shippingConfigured: false, deliveryIncluded: true,
    freeShippingThresholdMillimes: 1, discountMillimes: 99999
  }, 200);
  assert.equal(body.quote.subtotalMillimes, 37000); assert.equal(body.quote.totalMillimes, 45000);
  assert.equal(body.quote.shippingMillimes, 8000); assert.equal(body.shippingConfigured, true);
  assert.equal(body.quote.discountMillimes, 0); assert.equal(body.deliveryIncluded, false);
});
await check('delivery does not make a 9.500 TND product meet the minimum', async () => {
  const body = await post({ items: [{ productId: 'demo-lotion', quantity: 1 }] }, 422);
  assert.equal(body.code, 'minimum_order');
});
await check('two distinct products still pay only one delivery fee', async () => {
  const body = await post({ items: [{ productId: 'demo-cleanser', quantity: 1 }, { productId: 'demo-shampoo', quantity: 1 }] }, 200);
  assert.equal(body.quote.subtotalMillimes, 40500); assert.equal(body.quote.totalMillimes, 48500);
  assert.equal(body.quote.shippingMillimes, 8000);
});
await check('multi-item quantities quote', async () => {
  const body = await post({ items: [{ productId: 'demo-lotion', quantity: 2 }, { productId: 'demo-shampoo', quantity: 1 }] }, 200);
  assert.equal(body.quote.subtotalMillimes, 41000); assert.equal(body.quote.totalMillimes, 49000);
  assert.equal(body.quote.shippingMillimes, 8000);
});
await check('a total above 100 TND only after adding shipping still pays delivery', async () => {
  const body = await post({ items: [{ productId: 'demo-cleanser', quantity: 5 }] }, 200);
  assert.equal(body.quote.subtotalMillimes, 92500);
  assert.equal(body.quote.shippingMillimes, 8000); assert.equal(body.quote.totalMillimes, 100500);
});
await check('exactly 100 TND of products qualifies for free delivery', async () => {
  const body = await post({ items: ['demo-cleanser', 'demo-shampoo', 'demo-lotion'].map(productId => ({ productId, quantity: 2 })) }, 200);
  assert.equal(body.quote.subtotalMillimes, 100000);
  assert.equal(body.quote.shippingMillimes, 0); assert.equal(body.quote.totalMillimes, 100000);
  assert.equal(body.deliveryIncluded, false);
});
await check('more than 100 TND of products qualifies for free delivery', async () => {
  const body = await post({ items: [{ productId: 'demo-cleanser', quantity: 4 }, { productId: 'demo-shampoo', quantity: 1 }, { productId: 'demo-lotion', quantity: 1 }] }, 200);
  assert.equal(body.quote.subtotalMillimes, 105500);
  assert.equal(body.quote.shippingMillimes, 0); assert.equal(body.quote.totalMillimes, 105500);
});
await check('catalog and quote selling prices agree in all supported languages', async () => {
  for (const language of ['fr', 'ar', 'en']) {
    for (const product of await get(`/api/catalog?lang=${language}`)) {
      const quantity = product.priceMillimes < 10000 ? 2 : 1;
      const body = await post({ items: [{ productId: product.id, quantity }] }, 200);
      assert.equal(body.quote.subtotalMillimes, product.priceMillimes * quantity);
      assert.equal(body.quote.totalMillimes, product.priceMillimes * quantity + 8000);
      assert.equal(body.quote.shippingMillimes, 8000);
    }
  }
});
await check('unknown product fails closed', async () => assert.equal((await post({ items: [{ productId: 'missing', quantity: 1 }] }, 422)).code, 'unknown_product'));
await check('invalid quantity', async () => assert.equal((await post({ items: [{ productId: 'demo-cleanser', quantity: 0 }] }, 422)).code, 'invalid_line'));
await check('duplicate product rejected', async () => assert.equal((await post({ items: [{ productId: 'demo-cleanser', quantity: 1 }, { productId: 'demo-cleanser', quantity: 1 }] }, 400)).code, 'duplicate_line'));
await check('empty cart', async () => assert.equal((await post({ items: [] }, 400)).code, 'invalid_cart'));
await check('null cart line', async () => assert.equal((await post({ items: [null] }, 400)).code, 'invalid_line'));
await check('guest cannot claim reward or client-supplied points', async () => assert.equal((await post({ items: [{ productId: 'demo-cleanser', quantity: 1 }], activateReward: true, availablePoints: 1000 }, 422)).code, 'account_required'));
await check('web entry point', async () => {
  const response = await fetch(base); assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<html\b[^>]*\blang="fr"/);
  assert.match(html, /Parcourir le catalogue/);
});
await check('compiled TypeScript is served', async () => {
  const response = await fetch(`${base}/app.js`); assert.equal(response.status, 200);
  assert.match(await response.text(), /api\/quotes/);
});
await check('compiled localization module is served', async () => {
  const response = await fetch(`${base}/i18n.js`); assert.equal(response.status, 200);
  assert.match(await response.text(), /Parcourir le catalogue/);
});
await check('unprotected legacy order route is not exposed', async () => assert.equal((await fetch(`${base}/api/orders`, { method: 'POST' })).status, 404));
console.log(`${passed} API/static-file smoke checks passed.`);
