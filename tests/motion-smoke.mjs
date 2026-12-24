import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const load = async name => import(`data:text/javascript;base64,${Buffer.from(await readFile(new URL(`src/SkinShop.Api/wwwroot/${name}`, root), 'utf8')).toString('base64')}`);
// The motion module only registers a listener on load; the reduced-motion paths below need nothing else from a page.
globalThis.document = { addEventListener() {}, hidden: false };
globalThis.window = { matchMedia: query => ({ matches: query.includes('reduce') }) };
const { insertAt, isSortMode, moveTo, sortProducts, syncOrder } = await load('list-order.js');
const { countTo, flip } = await load('motion.js');
let passed = 0;
function check(name, action) { action(); passed++; console.log(`PASS ${name}`); }

const products = [{ id: 'b', name: 'Écran', priceMillimes: 20000 }, { id: 'a', name: 'Zinc', priceMillimes: 9500 }, { id: 'c', name: 'Eau', priceMillimes: 9500 }];
const ids = list => list.map(item => item.id).join('');
check('sorting orders by price or localized name, keeps ties stable and never edits the catalog', () => {
  const before = JSON.stringify(products);
  assert.equal(ids(sortProducts(products, 'price-asc', 'fr')), 'acb');
  assert.equal(ids(sortProducts(products, 'price-desc', 'fr')), 'bac');
  assert.equal(ids(sortProducts(products, 'name', 'fr')), 'cba');
  assert.equal(ids(sortProducts(products, 'catalog', 'fr')), 'bac');
  assert.equal(JSON.stringify(products), before);
  for (const invalid of ['', 'price', null]) assert.equal(isSortMode(invalid), false);
});
check('reordering moves one line, clamps the position and ignores unknown lines', () => {
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'a', 2), ['b', 'c', 'a']);
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveTo(['a', 'b', 'c'], 'b', 99), ['a', 'c', 'b']);
  assert.deepEqual(moveTo(['a', 'b'], 'x', 0), ['a', 'b']);
});
check('undo returns a moved or removed line to its exact place', () => {
  const order = ['a', 'b', 'c'];
  assert.deepEqual(moveTo(moveTo(order, 'c', 0), 'c', 2), order);
  for (const [index, id] of order.entries()) assert.deepEqual(insertAt(syncOrder(order, order.filter(value => value !== id)), id, index), order);
});
check('display order follows the bag content', () => {
  assert.deepEqual(syncOrder(['c', 'a'], ['a', 'b', 'c']), ['c', 'a', 'b']);
  assert.deepEqual(syncOrder(['c', 'a'], ['a']), ['a']);
  assert.deepEqual(syncOrder(['c'], []), []);
});
check('reduced motion shows the final figure at once and moves nothing', () => {
  const element = { textContent: '0', querySelector: () => null, getClientRects: () => [{}] };
  countTo('figure', element, 18000, value => `${value} TND`);
  assert.equal(element.textContent, '18000 TND');
  let changed = false;
  flip(() => { throw new Error('No position may be measured.'); }, () => '', () => { changed = true; });
  assert.equal(changed, true);
});
console.log(`${passed} motion smoke checks passed.`);
