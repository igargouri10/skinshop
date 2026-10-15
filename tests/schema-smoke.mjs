import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
let passed = 0;
async function check(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
async function rejected(sql, params, expectedCode = '23514') {
  await assert.rejects(db.query(sql, params), error => error.code === expectedCode);
}
async function insert(sql, params = []) { return (await db.query(sql, params)).rows[0].id; }
async function order(customerId, subtotal = 10005, discount = 0,
  shipping = subtotal - discount >= 100000 ? 0 : 8000) {
  return insert(`INSERT INTO orders (customer_id,customer_first_name,customer_last_name,customer_phone,
    customer_email,delivery_address_line1,delivery_city,delivery_postal_code,subtotal_millimes,
    discount_millimes,shipping_fee_millimes,payment_method) VALUES ($1,'Test','Customer','00000000','test@example.invalid',
    'Synthetic address','Tunis','1000',$2,$3,$4,'cash_on_delivery') RETURNING id`, [customerId, subtotal, discount, shipping]);
}
async function line(orderId, productId, variantId) {
  return insert(`INSERT INTO order_items (order_id,product_id,product_variant_id,sku_snapshot,
    product_name_snapshot,brand_name_snapshot,variant_name_snapshot,sourcing_status_snapshot,
    lead_days_min_snapshot,lead_days_max_snapshot,quantity,unit_price_millimes)
    VALUES ($1,$2,$3,'TEST-SKU','Test product','Test brand','Test variant','available_to_source',
    1,3,1,10005) RETURNING id`, [orderId, productId, variantId]);
}
try {
  const sql = await readFile(new URL('../database/001_initial_schema.sql', import.meta.url), 'utf8');
  await check('complete draft DDL executes in embedded PostgreSQL', async () => {
    await db.exec(sql);
    const count = (await db.query("SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")).rows[0].count;
    assert.equal(count, (sql.match(/CREATE TABLE /g) ?? []).length);
  });
  const user1 = await insert("INSERT INTO users(email,auth_subject) VALUES ('first@example.invalid','test-1') RETURNING id");
  const user2 = await insert("INSERT INTO users(email,auth_subject) VALUES ('second@example.invalid','test-2') RETURNING id");
  const brand = await insert("INSERT INTO brands(name,slug) VALUES ('Test brand','test-brand') RETURNING id");
  const product = await insert("INSERT INTO products(brand_id,name,slug,care_area) VALUES ($1,'Test product','test-product','skin') RETURNING id", [brand]);
  const variant = await insert("INSERT INTO product_variants(product_id,sku,variant_name,price_millimes) VALUES ($1,'TEST-SKU','Test variant',10005) RETURNING id", [product]);
  const guestOrder = await order(null);
  const firstOrder = await order(user1, 20005, 2001);
  const secondOrder = await order(user2);
  await check('guest customer ID remains null', async () => assert.equal((await db.query('SELECT customer_id FROM orders WHERE id=$1', [guestOrder])).rows[0].customer_id, null));
  await check('rounding matches C# at half millime and total includes one delivery fee', async () => assert.equal(Number((await db.query('SELECT total_millimes FROM orders WHERE id=$1', [firstOrder])).rows[0].total_millimes), 26004));
  await check('minimum order after discount excludes delivery', async () => {
    await assert.rejects(order(null, 9999), error => error.code === '23514');
    await assert.rejects(order(user1, 10000, 1000), error => error.code === '23514');
    const boundaryOrder = await order(null, 10000);
    assert.equal(Number((await db.query('SELECT total_millimes FROM orders WHERE id=$1', [boundaryOrder])).rows[0].total_millimes), 18000);
  });
  await check('incorrect discount rounding rejected', async () => {
    await assert.rejects(order(user1, 20005, 2000), error => error.code === '23514');
  });
  await check('free delivery starts at 100 TND after discount', async () => {
    const below = await order(null, 99999);
    const at = await order(null, 100000);
    const discounted = await order(user1, 100000, 10000);
    const rows = (await db.query('SELECT id,shipping_fee_millimes,total_millimes FROM orders WHERE id=ANY($1::uuid[])', [[below, at, discounted]])).rows;
    assert.equal(Number(rows.find(row => row.id === below).shipping_fee_millimes), 8000);
    assert.equal(Number(rows.find(row => row.id === at).shipping_fee_millimes), 0);
    assert.equal(Number(rows.find(row => row.id === discounted).total_millimes), 98000);
  });
  await check('forged delivery amount and incorrect free delivery rejected', async () => {
    await assert.rejects(order(null, 18500, 0, 0), error => error.code === '23514');
    await assert.rejects(order(null, 37000, 0, 16000), error => error.code === '23514');
    await assert.rejects(order(null, 100000, 0, 8000), error => error.code === '23514');
  });
  await check('account email normalized unique', async () => rejected("INSERT INTO users(email,auth_subject) VALUES (' FIRST@example.invalid ','different-subject')", [], '23505'));
  await check('non-TND variant rejected', async () => rejected("UPDATE product_variants SET currency='USD' WHERE id=$1", [variant]));
  await check('negative price rejected', async () => rejected('UPDATE product_variants SET price_millimes=-1 WHERE id=$1', [variant]));
  const firstLine = await line(firstOrder, product, variant);
  const secondLine = await line(secondOrder, product, variant);
  await check('rating above five rejected', async () => rejected('INSERT INTO reviews(order_item_id,rating) VALUES ($1,6)', [firstLine]));
  await check('rating below one rejected', async () => rejected('INSERT INTO reviews(order_item_id,rating) VALUES ($1,0)', [firstLine]));
  await check('duplicate review line rejected', async () => {
    await db.query('INSERT INTO reviews(order_item_id,rating) VALUES ($1,5)', [firstLine]);
    await rejected('INSERT INTO reviews(order_item_id,rating) VALUES ($1,4)', [firstLine], '23505');
  });
  await check('order quantity bounded at 100', async () => rejected('UPDATE order_items SET quantity=101 WHERE id=$1', [firstLine]));
  await db.query('INSERT INTO loyalty_wallets(customer_id,balance_points) VALUES ($1,124)', [user1]);
  await check('guest order cannot reserve account points', async () => rejected(`INSERT INTO loyalty_reservations
    (customer_id,order_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')`, [user1, guestOrder], '23503'));
  await check('reward hold amount must be 100', async () => rejected(`INSERT INTO loyalty_reservations
    (customer_id,order_id,points,expires_at) VALUES ($1,$2,99,now()+interval '1 hour')`, [user1, firstOrder]));
  const supplier = await insert("INSERT INTO suppliers(name) VALUES ('Test supplier') RETURNING id");
  const procurement = await insert(`INSERT INTO procurement_orders(order_id,supplier_id,admin_user_id)
    VALUES ($1,$2,$3) RETURNING id`, [firstOrder, supplier, user1]);
  await check('procurement cannot reference another order line', async () => rejected(`INSERT INTO procurement_items
    (procurement_order_id,order_id,order_item_id,product_variant_id,requested_quantity)
    VALUES ($1,$2,$3,$4,1)`, [procurement, firstOrder, secondLine, variant], '23503'));
  await check('provider operation idempotency is unique', async () => {
    const sql = `INSERT INTO payment_attempts(order_id,provider,idempotency_key,amount_millimes)
      VALUES ($1,'cash_on_delivery','test-payment-key',10005)`;
    await db.query(sql, [firstOrder]); await rejected(sql, [firstOrder], '23505');
  });
  console.log(`${passed} schema checks passed in PGlite. Server deployment, application transactions and concurrent connections are not tested.`);
} finally { await db.close(); }
