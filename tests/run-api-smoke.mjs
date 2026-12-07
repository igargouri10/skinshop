import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const settingsPath = resolve(root, '.tooling/local-development.json');
assert.ok(existsSync(settingsPath), 'Run scripts/setup-local.ps1 (Windows) or scripts/setup-local.sh (macOS/Linux) before the PostgreSQL integration suite.');
const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
assert.ok(Number.isInteger(settings.databasePort) && settings.databasePort > 0 && settings.databasePort < 65536, 'Invalid local database port.');
assert.equal(settings.databaseUser, 'skinshop_app', 'The integration service must use the restricted local application role.');
assert.ok(typeof settings.ownerPassword === 'string' && typeof settings.databasePassword === 'string', 'Local database credentials are missing.');

const localDotnet = resolve(root, process.platform === 'win32' ? '.tooling/dotnet/dotnet.exe' : '.tooling/dotnet/dotnet');
const executable = process.env.DOTNET_EXE ?? (existsSync(localDotnet) ? localDotnet : 'dotnet');
const postgresBin = resolve(root, '.tooling/postgresql/pgsql/bin');
const tools = Object.fromEntries(['createdb', 'dropdb', 'psql'].map(name => [name, resolve(postgresBin, process.platform === 'win32' ? `${name}.exe` : name)]));
for (const path of Object.values(tools)) assert.ok(existsSync(path), 'The pinned local PostgreSQL tools are missing.');
const base = process.env.BASE_URL ?? 'http://127.0.0.1:5081';
const url = new URL(base);
assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password,
  'Integration tests require an unused HTTP loopback address.');

const runId = randomUUID().replaceAll('-', '');
const database = `skinshop_test_${runId}`;
const databasePattern = /^skinshop_test_[a-f0-9]{32}$/;
assert.ok(databasePattern.test(database) && database !== settings.databaseName, 'Unsafe disposable database name.');
const testRunsRoot = resolve(root, '.tooling/test-runs');
const runDirectory = resolve(testRunsRoot, runId);
assert.ok(runDirectory.startsWith(`${testRunsRoot}${sep}`), 'Temporary key directory must remain inside the local test workspace.');
const keysDirectory = resolve(runDirectory, 'keys');
const mailDirectory = resolve(runDirectory, 'mail');
const adminEmail = `admin-${runId}@example.invalid`;
const adminPassword = `Smoke!${randomBytes(32).toString('base64url')}`;
const ownerEnvironment = { ...process.env, PGPASSWORD: settings.ownerPassword, PGCONNECT_TIMEOUT: '5' };
const applicationDatabaseEnvironment = { ...process.env, PGPASSWORD: settings.databasePassword, PGCONNECT_TIMEOUT: '5' };
const ownerArguments = ['--host=127.0.0.1', `--port=${settings.databasePort}`, '--username=skinshop_owner', '--no-password'];
const applicationArguments = ['--host=127.0.0.1', `--port=${settings.databasePort}`, '--username=skinshop_app', '--no-password'];
const previousEnvironment = Object.fromEntries(['BASE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'ACCOUNT_MAIL_DIRECTORY'].map(name => [name, process.env[name]]));
let server;
let created = false;
let runError;

async function command(exe, args, environment, name) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(exe, args, { cwd: root, windowsHide: true, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', bytes => { output += String(bytes); });
    // Consume output without emitting connection strings, passwords or server logs.
    child.stderr.on('data', () => {});
    child.once('error', () => reject(new Error(`${name} could not start.`)));
    child.once('close', code => code === 0 ? resolveCommand(output.trim()) : reject(new Error(`${name} failed (exit ${code}).`)));
  });
}

async function verifyUnusedPort() {
  await new Promise((resolvePort, reject) => {
    const listener = createServer();
    listener.once('error', () => reject(new Error('The integration API port is in use; select an unused BASE_URL.')));
    listener.listen(Number(url.port || 80), url.hostname.replace(/^\[|\]$/g, ''), () => listener.close(resolvePort));
  });
}

function connectionValue(value) { return `"${String(value).replaceAll('"', '""')}"`; }
async function startApi() {
  const environment = {
    ...process.env, ASPNETCORE_ENVIRONMENT: 'Development', DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false',
    ConnectionStrings__SkinShop: `Host=127.0.0.1;Port=${settings.databasePort};Database=${connectionValue(database)};Username=skinshop_app;Password=${connectionValue(settings.databasePassword)}`,
    SkinShop__AdminEmail: adminEmail, SkinShop__AdminPassword: adminPassword,
    SkinShop__DataProtectionPath: keysDirectory,
    SkinShop__AccountMailMode: 'local', SkinShop__AccountMailDirectory: mailDirectory,
    SkinShop__PublicBaseUrl: base
  };
  let spawnFailed = false;
  let listening = false;
  server = spawn(executable, ['bin/Debug/net10.0/SkinShop.Api.dll', '--urls', base], {
    cwd: resolve(root, 'src/SkinShop.Api'), windowsHide: true, env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', bytes => { if (String(bytes).includes('Now listening on:')) listening = true; });
  server.stderr.on('data', () => {});
  server.once('error', () => { spawnFailed = true; });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnFailed || server.exitCode !== null || server.signalCode !== null) throw new Error('The isolated API failed to start.');
    if (listening) {
      try {
        const response = await fetch(`${base}/health/live`, { signal: AbortSignal.timeout(1000) });
        if (response.ok && (await response.json()).status === 'ok') return;
      } catch { /* Retry only while this newly spawned loopback service starts. */ }
    }
    await setTimeout(200);
  }
  throw new Error('The isolated API did not become ready.');
}

async function stopApi() {
  if (!server || server.exitCode !== null || server.signalCode !== null || !server.pid) return;
  const stopped = new Promise(resolveStopped => server.once('close', () => resolveStopped(true)));
  server.kill();
  if (await Promise.race([stopped, setTimeout(10000, false, { ref: false })])) return;
  server.kill('SIGKILL');
  assert.ok(await Promise.race([stopped, setTimeout(5000, false, { ref: false })]), 'Isolated API failed to stop; its database must be preserved.');
}

async function snapshot() {
  await waitForMailIdle();
  const query = `SELECT jsonb_build_object(
    'users', (SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'authVersion',auth_version,'dataHash',md5(data::text),'archivedAt',archived_at) ORDER BY id) FROM shop_admin_users),
    'products', (SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'dataHash',md5(data::text),'archivedAt',archived_at) ORDER BY id) FROM shop_admin_products),
    'orders', (SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'dataHash',md5(data::text),'archivedAt',archived_at) ORDER BY id) FROM shop_admin_orders),
    'reviews', (SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'dataHash',md5(data::text),'archivedAt',archived_at) ORDER BY id) FROM shop_admin_reviews),
    'guestCheckouts', (SELECT jsonb_agg(jsonb_build_object('orderId',order_id,'customerId',customer_id,'ownerHash',guest_owner_hash,'key',idempotency_key,'requestHash',request_fingerprint,'receiptHash',md5(receipt::text),'language',language) ORDER BY order_id) FROM shop_guest_checkouts),
    'closedCheckouts', (SELECT jsonb_agg(jsonb_build_object('customerId',customer_id,'ownerHash',guest_owner_hash,'key',idempotency_key,'closedAt',created_at) ORDER BY guest_owner_hash,idempotency_key) FROM shop_guest_checkout_closures),
    'loyaltyOrders', (SELECT jsonb_agg(jsonb_build_object('orderId',order_id,'customerId',customer_id,'netMerchandise',net_merchandise_millimes,'redeemedPoints',redeemed_points,'createdAt',created_at) ORDER BY order_id) FROM shop_loyalty_orders),
    'loyaltyLedger', (SELECT jsonb_agg(jsonb_build_object('id',id,'customerId',customer_id,'orderId',order_id,'kind',kind,'points',points,'createdAt',created_at) ORDER BY id) FROM shop_loyalty_ledger),
    'accountTokens', (SELECT jsonb_agg(jsonb_build_object('id',id,'userId',user_id,'purpose',purpose,'tokenHash',token_hash,'emailHash',md5(email_snapshot),'authVersion',auth_version,'language',language,'expiresAt',expires_at,'usedAt',used_at,'createdAt',created_at) ORDER BY id) FROM shop_account_tokens),
    'accountMail', (SELECT jsonb_agg(jsonb_build_object('id',id,'userId',user_id,'tokenId',token_id,'payloadHash',md5(protected_payload),'state',state,'attempts',attempts,'nextAttempt',next_attempt_at,'createdAt',created_at,'deliveredAt',delivered_at) ORDER BY id) FROM shop_account_mail_outbox),
    'fulfillment', (SELECT jsonb_agg(to_jsonb(f) ORDER BY order_id) FROM shop_order_fulfillment f),
    'fulfillmentLines', (SELECT jsonb_agg(to_jsonb(f) ORDER BY order_id,product_id) FROM shop_order_fulfillment_lines f),
    'operations', (SELECT jsonb_agg(to_jsonb(f) ORDER BY order_id,idempotency_key) FROM shop_order_operations f),
    'operationClosures', (SELECT jsonb_agg(to_jsonb(f) ORDER BY order_id,idempotency_key) FROM shop_order_operation_closures f),
    'refunds', (SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM shop_order_refunds f),
    'refundLines', (SELECT jsonb_agg(to_jsonb(f) ORDER BY refund_id,product_id) FROM shop_order_refund_lines f),
    'refundPoints', (SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM shop_loyalty_refund_adjustments f),
    'auditCount', (SELECT count(*) FROM shop_admin_audit));`;
  const output = await command(tools.psql,
    [...applicationArguments, `--dbname=${database}`, '--no-psqlrc', '--set=ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--command', query],
    applicationDatabaseEnvironment, 'Disposable database snapshot');
  return JSON.parse(output);
}

async function expireToken(tokenHash) {
  assert.ok(created && databasePattern.test(database) && database !== settings.databaseName,
    'Token-expiry fixtures require the runner-owned disposable database.');
  assert.match(tokenHash, /^[a-f0-9]{64}$/, 'Invalid synthetic token fingerprint.');
  await command(tools.psql,
    [...applicationArguments, `--dbname=${database}`, '--no-psqlrc', '--set=ON_ERROR_STOP=1', '--command',
      `UPDATE shop_account_tokens SET expires_at=created_at+interval '1 microsecond' WHERE token_hash='${tokenHash}' AND current_database()='${database}';`],
    applicationDatabaseEnvironment, 'Disposable account token expiry fixture');
}
async function expireSourcing(orderId) {
  assert.ok(created && databasePattern.test(database) && database !== settings.databaseName);
  assert.match(orderId, /^[a-f0-9]{32}$/);
  await command(tools.psql,
    [...applicationArguments, `--dbname=${database}`, '--no-psqlrc', '--set=ON_ERROR_STOP=1', '--command',
      `UPDATE shop_order_fulfillment SET accepted_at=now()-interval '49 hours',source_deadline=now()-interval '1 hour' WHERE order_id='${orderId}' AND current_database()='${database}';`],
    applicationDatabaseEnvironment, 'Disposable sourcing deadline fixture');
}

async function waitForMailIdle() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const count = await command(tools.psql,
      [...applicationArguments, `--dbname=${database}`, '--no-psqlrc', '--set=ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--command',
        "SELECT count(*) FROM shop_account_mail_outbox WHERE state='pending';"],
      applicationDatabaseEnvironment, 'Disposable account mail completion check');
    if (count === '0') return;
    await setTimeout(200);
  }
  throw new Error('The private account mail outbox did not finish before the persistence snapshot.');
}

async function dropDisposableDatabase() {
  assert.ok(databasePattern.test(database) && database !== settings.databaseName, 'Refusing to drop a non-test database.');
  const identity = await command(tools.psql,
    [...ownerArguments, '--dbname=postgres', '--no-psqlrc', '--set=ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--command',
      `SELECT datname || '|' || pg_get_userbyid(datdba) FROM pg_database WHERE datname='${database}';`],
    ownerEnvironment, 'Disposable database ownership verification');
  assert.equal(identity, `${database}|skinshop_app`, 'Refusing to drop a database without the expected disposable identity and owner.');
  await command(tools.dropdb, [...ownerArguments, '--maintenance-db=postgres', '--force', database], ownerEnvironment, 'Disposable database cleanup');
}

try {
  await verifyUnusedPort();
  await mkdir(keysDirectory, { recursive: true });
  await command(tools.createdb,
    [...ownerArguments, '--maintenance-db=postgres', '--owner=skinshop_app', '--template=template0', '--encoding=UTF8', database],
    ownerEnvironment, 'Disposable database creation');
  created = true;
  process.env.BASE_URL = base;
  process.env.ADMIN_EMAIL = adminEmail;
  process.env.ADMIN_PASSWORD = adminPassword;
  process.env.ACCOUNT_MAIL_DIRECTORY = mailDirectory;
  if (process.argv.includes('--deployment-only')) {
    const { runDeploymentSmoke } = await import('./deployment-smoke.mjs');
    await runDeploymentSmoke({ root, executable, runDirectory,
      connectionString: `Host=127.0.0.1;Port=${settings.databasePort};Database=${connectionValue(database)};Username=skinshop_app;Password=${connectionValue(settings.databasePassword)}`,
      adminEmail, adminPassword, command, fresh:true });
  } else {
  await startApi();
  if (process.argv.includes('--procurement-only')) {
    const { runProcurementSmoke, verifyProcurementRestart } = await import('./procurement-smoke.mjs');
    await runProcurementSmoke({ expireSourcing });
    const before = await snapshot(); await stopApi(); await startApi(); await verifyProcurementRestart();
    assert.deepEqual(await snapshot(), before, 'Procurement state survives restart without duplicate writes.');
  } else {
  await import('./api-smoke.mjs');
  const { Client } = await import('./admin-smoke.mjs');
  const { runCheckoutSmoke, verifyCheckoutRestart } = await import('./checkout-smoke.mjs');
  await runCheckoutSmoke();

  // Retain an authenticated cookie to verify both persisted data and persisted
  // data-protection keys across a complete API process restart.
  const persistentClient = new Client();
  await persistentClient.session();
  assert.equal((await persistentClient.request('POST', '/api/admin/login', { email: adminEmail, password: adminPassword })).status, 200);
  assert.equal((await persistentClient.session()).authenticated, true);
  // A synthetic pre-change record deliberately omits the new pricing fields.
  // Verify that reading and fulfilling it preserves the customer's original price.
  const legacyId = `legacy-${runId}`;
  const legacyPayload = {
    id: legacyId, version: 1, archivedAt: null,
    firstName: 'Legacy', lastName: 'Synthetic', email: 'legacy@example.invalid', phone: '22123456',
    address: 'Synthetic legacy address', city: 'Tunis', customerId: null,
    status: 'packed', paymentStatus: 'pending', paymentMethod: 'cash_on_delivery',
    totalMillimes: 28500, items: [{ productId: 'demo-cleanser', quantity: 1,
      productName: 'Synthetic historic cleanser', unitPriceMillimes: 28500 }],
    exactItemsSecured: true, deliveryConfirmed: false, paymentConfirmed: false
  };
  await command(tools.psql,
    [...applicationArguments, `--dbname=${database}`, '--no-psqlrc', '--set=ON_ERROR_STOP=1', '--command',
      `INSERT INTO shop_admin_orders(id,version,data) VALUES ('${legacyId}',1,$legacy$${JSON.stringify(legacyPayload)}$legacy$::jsonb);`],
    applicationDatabaseEnvironment, 'Synthetic legacy price fixture');
  const legacyHashBefore = (await snapshot()).orders.find(order => order.id === legacyId).dataHash;
  let legacyOrder = await persistentClient.record('orders', legacyId);
  assert.equal(legacyOrder.pricingPolicyVersion, 'legacy_included_delivery_v1');
  assert.equal(legacyOrder.subtotalMillimes, 28500);
  assert.equal(legacyOrder.shippingMillimes, 0); assert.equal(legacyOrder.totalMillimes, 28500);
  assert.equal((await snapshot()).orders.find(order => order.id === legacyId).dataHash, legacyHashBefore,
    'Reading historical order prices must not rewrite its persisted payload.');
  legacyOrder = await persistentClient.update('orders', legacyOrder, { status: 'shipped', shippingMillimes: 8000,
    subtotalMillimes: 18500, totalMillimes: 26500, pricingPolicyVersion: 'separate_delivery_v2' });
  assert.equal(legacyOrder.pricingPolicyVersion, 'legacy_included_delivery_v1');
  assert.equal(legacyOrder.items[0].unitPriceMillimes, 28500);
  assert.equal(legacyOrder.subtotalMillimes, 28500);
  assert.equal(legacyOrder.shippingMillimes, 0); assert.equal(legacyOrder.totalMillimes, 28500);
  console.log('PASS historical order price snapshots survive reads and fulfillment under the new delivery policy');
  const before = await snapshot();
  assert.ok(before.users.length >= 3 && before.products.length >= 4 && before.orders.length >= 2 && before.reviews.length >= 1,
    'Expected persisted synthetic CRUD records before restart.');
  const catalogBefore = await (await fetch(`${base}/api/catalog?lang=en`)).json();
  await stopApi();
  await startApi();
  await verifyCheckoutRestart();
  const after = await snapshot();
  assert.deepEqual(after, before, 'Record IDs, versions, archive states, payload fingerprints and audit count must survive restart unchanged.');
  assert.deepEqual(await (await fetch(`${base}/api/catalog?lang=en`)).json(), catalogBefore, 'Admin-edited catalog must survive restart.');
  const resumed = await persistentClient.session();
  assert.equal(resumed.authenticated, true, 'Previously issued session must validate using persisted server keys and user state.');
  assert.equal(resumed.user.role, 'admin');
  assert.equal((await persistentClient.request('POST', '/api/admin/logout', {})).status, 200);
  console.log('PASS PostgreSQL records, edited catalog and protected admin session survive API restart');
  const { runAccountSmoke, verifyAccountRestart } = await import('./account-smoke.mjs');
  await runAccountSmoke();
  const accountBefore = await snapshot();
  await stopApi();
  await startApi();
  await verifyAccountRestart();
  assert.deepEqual(await snapshot(), accountBefore,
    'Account, ledger, accepted checkout and order records must survive restart without duplicate writes.');
  const { runAccountSecuritySmoke, verifyAccountSecurityRestart } = await import('./account-security-smoke.mjs');
  await runAccountSecuritySmoke({ expireToken, restartApi: async () => {
    const state = await snapshot();
    await stopApi(); await startApi();
    assert.deepEqual(await snapshot(), state, 'Account-security fixtures and mail must persist across the mid-suite restart.');
  } });
  const securityBefore = await snapshot();
  await stopApi();
  await startApi();
  assert.deepEqual(await snapshot(), securityBefore,
    'Verification/reset token metadata and protected mail records must survive restart before consuming a link.');
  await verifyAccountSecurityRestart();
  await stopApi(); await startApi();
  const { runProcurementSmoke, verifyProcurementRestart } = await import('./procurement-smoke.mjs');
  await runProcurementSmoke({ expireSourcing, legacyFixtureOrderId: legacyId });
  const procurementBefore = await snapshot();
  await stopApi(); await startApi();
  await verifyProcurementRestart();
  assert.deepEqual(await snapshot(), procurementBefore, 'Sourcing, refunds, decisions and point adjustments persist without duplicate writes.');
  }
  }
} catch (error) {
  runError = error;
} finally {
  let stopped = false;
  try { await stopApi(); stopped = true; }
  catch (error) { runError ??= error; }
  if (created && stopped) {
    try { await dropDisposableDatabase(); created = false; }
    catch (error) { runError ??= error; }
  }
  if (!created) {
    // The resolved path and generated basename are checked before recursive removal.
    assert.ok(runDirectory.startsWith(`${testRunsRoot}${sep}`) && /^[a-f0-9]{32}$/.test(runId), 'Unsafe temporary directory cleanup target.');
    await rm(runDirectory, { recursive: true, force: true });
  }
  for (const [name, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
if (runError) throw runError;
console.log('Disposable PostgreSQL database removed; the development shop database was not modified.');
