import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';

// Importing this module never sends requests or reads credentials. The runner
// supplies a disposable database, private mail directory and unused loopback API.
let restartState;
const sensitiveKey = /^(password|passwordHash|confirmPassword|token|tokenHash|actionUrl|protectedPayload|authVersion|pan|cardNumber|cvv|cvc|iban|bankDetails|paymentToken)$/i;

function safeResponse(value) {
  if (Array.isArray(value)) value.forEach(safeResponse);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(!sensitiveKey.test(key), `Private credential or mail capability exposed in API field ${key}.`);
      safeResponse(child);
    }
  }
}

function privateResponse(result) {
  assert.ok(result.headers.get('cache-control')?.includes('no-store'), 'Account responses must prevent caching.');
  safeResponse(result.data);
}

function mailDirectory() {
  const directory = process.env.ACCOUNT_MAIL_DIRECTORY;
  assert.ok(directory, 'The isolated runner must configure its private mail directory.');
  const root = resolve(import.meta.dirname, '..', '.tooling', 'test-runs');
  const absolute = resolve(directory);
  assert.ok(absolute.startsWith(`${root}${sep}`) && /^[a-f0-9]{32}$/.test(absolute.slice(root.length + 1).split(sep)[0]),
    'Account tests may read mail only inside their generated disposable workspace.');
  return absolute;
}

export async function readAccountMail() {
  const directory = mailDirectory();
  let names;
  try { names = await readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return []; throw new Error('Private test mail directory could not be read.'); }
  const messages = [];
  for (const name of names.filter(name => name.endsWith('.json'))) {
    assert.ok(!name.includes('/') && !name.includes('\\'), 'Unsafe private mail filename.');
    try { messages.push(JSON.parse(await readFile(resolve(directory, name), 'utf8'))); }
    catch { throw new Error('Private test mail JSON could not be read.'); }
  }
  return messages;
}

export async function waitForAccountMail(email, kind, { afterIds = [], timeoutMs = 10000 } = {}) {
  const seen = new Set(afterIds);
  const started = Date.now();
  do {
    const found = (await readAccountMail()).filter(message => message.to?.toLowerCase() === email.toLowerCase()
      && message.kind === kind && !seen.has(message.id));
    if (found.length) return found.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    await setTimeout(100);
  } while (Date.now() - started < timeoutMs);
  throw new Error('Expected private test mail was not delivered within the bounded wait.');
}

export function accountMailToken(message) {
  assert.ok(typeof message.actionUrl === 'string', 'Expected account mail must contain an action link.');
  let url;
  try { url = new URL(message.actionUrl); } catch { throw new Error('Private account action link is malformed.'); }
  const fragment = new URLSearchParams(url.hash.slice(1));
  const token = fragment.get('token');
  assert.ok(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), 'Account token must be a 32-byte base64url capability.');
  return token;
}

export async function verifyRegisteredAccount(client, email) {
  const mail = await waitForAccountMail(email, 'verify_email');
  const result = await client.request('POST', '/api/account/verify-email', { token: accountMailToken(mail) });
  assert.equal(result.status, 200, 'Synthetic registered account verification must succeed.');
  assert.deepEqual(result.data, { verified: true });
  const session = await client.accountSession();
  assert.equal(session.authenticated, true);
  assert.equal(session.user.emailVerified, true);
  return mail;
}

export class SecurityClient {
  cookies = new Map();
  csrfToken;
  user;
  constructor(base) { this.base = base; }
  async request(method, path, body, { csrf = true, extraHeaders = {} } = {}) {
    const headers = { Accept: 'application/json', ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    if (csrf && method !== 'GET' && this.csrfToken) headers['X-CSRF-TOKEN'] = this.csrfToken;
    const response = await fetch(`${this.base}${path}`, { method, headers, redirect: 'manual',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0];
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator); const value = pair.slice(separator + 1);
      if (!value || /max-age=0\b/i.test(header)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    const data = text && response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : undefined;
    if (data !== undefined) safeResponse(data);
    return { status: response.status, data, headers: response.headers };
  }
  async accountSession() {
    const result = await this.request('GET', '/api/account/session');
    assert.equal(result.status, 200); privateResponse(result);
    assert.ok(typeof result.data.csrfToken === 'string' && result.data.csrfToken.length > 20);
    this.csrfToken = result.data.csrfToken; this.user = result.data.user;
    return result.data;
  }
  async adminSession() {
    const result = await this.request('GET', '/api/admin/session');
    assert.equal(result.status, 200); privateResponse(result);
    this.csrfToken = result.data.csrfToken; return result.data;
  }
  async record(id) {
    const result = await this.request('GET', '/api/admin/users?includeArchived=true');
    assert.equal(result.status, 200); privateResponse(result);
    const record = result.data.find(record => record.id === id);
    assert.ok(record, 'Expected synthetic customer record must be present.'); return record;
  }
  async update(record, changes) {
    const result = await this.request('PUT', `/api/admin/users/${record.id}`, { ...record, ...changes });
    assert.equal(result.status, 200); privateResponse(result); return result.data;
  }
}

function registration(prefix, language = 'fr') {
  return { firstName: 'Synthetic', lastName: 'Security Buyer', email: `security-${prefix}-${randomUUID()}@example.invalid`,
    password: `Synthetic-security-${randomUUID()}!`, language };
}

function assertError(result, status, code) {
  assert.equal(result.status, status); assert.equal(result.data?.code, code); privateResponse(result);
}

function validActionMail(message, base, kind, language) {
  assert.equal(message.kind, kind); assert.equal(message.language, language);
  assert.ok(typeof message.id === 'string' && typeof message.to === 'string' && typeof message.createdAt === 'string');
  assert.ok(typeof message.subject === 'string' && message.subject.length > 5);
  assert.ok(typeof message.body === 'string' && message.body.length > 20);
  const url = new URL(message.actionUrl);
  assert.ok(url.origin === new URL(base).origin, 'Account mail must use configured origin, never request Host or forwarding headers.');
  assert.equal(url.pathname, '/account-action.html');
  assert.equal(url.search, '', 'Account credentials must not appear in URL queries.');
  assert.ok(!url.username && !url.password);
  const fragment = new URLSearchParams(url.hash.slice(1));
  assert.equal(fragment.get('action'), kind === 'verify_email' ? 'verify-email' : 'reset-password');
  assert.equal(fragment.get('lang'), language);
  accountMailToken(message);
  assert.ok(!Object.keys(message).some(key => /password|passwordhash|authversion|tokenhash/i.test(key)), 'Private mail must not contain passwords or storage hashes.');
}

export async function runAccountSecuritySmoke({ expireToken, restartApi } = {}) {
  const base = process.env.BASE_URL;
  const url = new URL(base);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.notEqual(url.port, '5080', 'Account security tests may not use the development shop.');
  mailDirectory();
  assert.equal(typeof expireToken, 'function', 'The disposable runner must supply a scoped token-expiry fixture.');
  assert.equal(typeof restartApi, 'function', 'The disposable runner must supply its controlled restart callback.');
  assert.match(process.env.ADMIN_EMAIL ?? '', /^admin-[a-f0-9]{32}@example\.invalid$/);
  let passed = 0;
  async function check(name, action) { await action(); passed++; console.log(`PASS ${name}`); }
  const admin = new SecurityClient(base);
  const anonymous = new SecurityClient(base);
  const main = new SecurityClient(base);
  const other = new SecurityClient(base);
  const expiring = new SecurityClient(base);
  const recovery = new SecurityClient(base);
  const changedEmail = new SecurityClient(base);
  const olderDevice = new SecurityClient(base);
  const mainInput = registration('main');
  delete mainInput.language; // Public registration defaults to French.
  const otherInput = registration('other', 'ar');
  const expiringInput = registration('expiry', 'en');
  const recoveryInput = registration('recovery', 'en');
  const changedEmailInput = registration('changed-email');
  let mainMail; let otherMail; let expiringMail; let recoveryMail; let recoveryId; let emailChangeMail;

  await admin.adminSession();
  assert.equal((await admin.request('POST', '/api/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })).status, 200);
  assert.equal((await admin.adminSession()).authenticated, true);
  await anonymous.accountSession(); await main.accountSession();

  await check('verification and recovery mutations reject missing antiforgery proof before any mail or account change', async () => {
    const before = (await readAccountMail()).length;
    for (const [path, body] of [
      ['/api/account/request-verification', { language: 'fr' }],
      ['/api/account/verify-email', { token: 'invalid' }],
      ['/api/account/forgot-password', { email: mainInput.email, language: 'fr' }],
      ['/api/account/reset-password', { token: 'invalid', password: mainInput.password, confirmPassword: mainInput.password }]
    ]) assertError(await anonymous.request('POST', path, body, { csrf: false }), 400, 'invalid_csrf');
    assert.equal((await readAccountMail()).length, before);
  });

  await check('account recovery validates email, supported language and password boundaries without sending malformed requests', async () => {
    const before = (await readAccountMail()).length;
    assertError(await anonymous.request('POST', '/api/account/forgot-password', { email: 'not-an-email', language: 'fr' }), 400, 'invalid_email');
    assertError(await anonymous.request('POST', '/api/account/forgot-password', { email: mainInput.email, language: 'xx' }), 400, 'invalid_language');
    assertError(await anonymous.request('POST', '/api/account/register', { ...mainInput, language: 'xx' }), 400, 'invalid_language');
    assertError(await anonymous.request('POST', '/api/account/reset-password', { token: 'invalid', password: 'A'.repeat(129), confirmPassword: 'A'.repeat(129) }), 400, 'password_length');
    assertError(await anonymous.request('POST', '/api/account/request-verification', { language: 'fr' }), 401, 'account_required');
    assert.equal((await readAccountMail()).length, before);
  });
  // Deliberately bad mail requests also consume production abuse limits. Restart
  // this isolated service instead of weakening limits or waiting a full minute.
  await restartApi();

  await check('a new account ignores forged verification and wallet fields and remains restricted until email ownership is proved', async () => {
    const result = await main.request('POST', '/api/account/register', { ...mainInput, emailVerified: true, verified: true, role: 'admin', balancePoints: 100000 },
      { extraHeaders: { Host: 'untrusted.example.invalid', 'X-Forwarded-Host': 'untrusted.example.invalid' } });
    assert.ok([200, 201].includes(result.status)); privateResponse(result);
    const session = await main.accountSession();
    assert.equal(session.authenticated, true); assert.equal(session.user.emailVerified, false); assert.equal(session.wallet, null);
    const stored = await admin.record(main.user.id);
    assert.equal(stored.role, 'customer'); assert.equal(stored.emailVerified, false);
    assert.equal((await admin.update(stored, { emailVerified: true })).emailVerified, false,
      'A staff DTO cannot manufacture email ownership proof.');
    mainMail = await waitForAccountMail(mainInput.email, 'verify_email');
    validActionMail(mainMail, base, 'verify_email', 'fr');
  });

  await check('unverified accounts cannot read orders or points, request a quote, or silently place an order as guests', async () => {
    for (const path of ['/api/account/wallet', '/api/account/orders', '/api/account/orders/synthetic-missing'])
      assertError(await main.request('GET', path), 403, 'email_verification_required');
    const items = [{ productId: 'demo-cleanser', quantity: 1 }];
    for (const activateReward of [false, true])
      assertError(await main.request('POST', '/api/quotes', { items, activateReward }), 403, 'email_verification_required');
    const checkoutSession = await main.request('GET', '/api/checkout/session');
    assert.equal(checkoutSession.status, 200); main.csrfToken = checkoutSession.data.csrfToken;
    const checkout = await main.request('POST', '/api/checkout/orders', { firstName: 'Synthetic', lastName: 'Buyer', email: mainInput.email,
      phone: '22123456', address: 'Synthetic restricted address', city: 'Tunis', language: 'fr', items, expectedCustomerId: null,
      expectedQuote: { subtotalMillimes: 18500, discountMillimes: 0, shippingMillimes: 8000, totalMillimes: 26500,
        items: [{ productId: 'demo-cleanser', quantity: 1, unitPriceMillimes: 18500 }] } },
      { extraHeaders: { 'Idempotency-Key': randomUUID() } });
    assertError(checkout, 403, 'email_verification_required');
    await main.accountSession();
  });

  await check('verification resend cooldown returns accepted without duplicating pending messages or revealing token state', async () => {
    const before = (await readAccountMail()).filter(mail => mail.to === mainInput.email).length;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await main.request('POST', '/api/account/request-verification', { language: 'ar' });
      assert.equal(result.status, 200); assert.deepEqual(result.data, { accepted: true }); privateResponse(result);
    }
    await setTimeout(1200);
    assert.equal((await readAccountMail()).filter(mail => mail.to === mainInput.email).length, before);
  });

  await check('opening an account link is non-consuming and serves a page with protected referrer and cache headers', async () => {
    const response = await fetch(mainMail.actionUrl, { redirect: 'manual' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(response.headers.get('cache-control')?.includes('no-store'));
    const text = await response.text();
    assert.ok(!text.includes(accountMailToken(mainMail)), 'Static HTML must never echo an account token.');
    assert.equal((await main.accountSession()).user.emailVerified, false);
  });

  await check('malformed, tampered and wrong-purpose verification capabilities fail without granting access', async () => {
    for (const token of ['invalid', 'A'.repeat(43), `${accountMailToken(mainMail).slice(0, 42)}!`])
      assertError(await main.request('POST', '/api/account/verify-email', { token }), 400, 'invalid_account_token');
    assertError(await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(mainMail),
      password: mainInput.password, confirmPassword: mainInput.password }), 400, 'invalid_account_token');
    assert.equal((await main.accountSession()).user.emailVerified, false);
  });

  await check('verification messages support Arabic and English while unverified sessions keep a null wallet', async () => {
    for (const [client, input] of [[other, otherInput], [expiring, expiringInput], [recovery, recoveryInput], [changedEmail, changedEmailInput]]) {
      await client.accountSession();
      assert.ok([200, 201].includes((await client.request('POST', '/api/account/register', input)).status));
      const session = await client.accountSession();
      assert.equal(session.user.emailVerified, false); assert.equal(session.wallet, null);
      validActionMail(await waitForAccountMail(input.email, 'verify_email'), base, 'verify_email', input.language);
    }
    otherMail = await waitForAccountMail(otherInput.email, 'verify_email');
    expiringMail = await waitForAccountMail(expiringInput.email, 'verify_email');
    recoveryMail = await waitForAccountMail(recoveryInput.email, 'verify_email');
    recoveryId = recovery.user.id;
    emailChangeMail = await waitForAccountMail(changedEmailInput.email, 'verify_email');
    assert.ok(/[\u0600-\u06ff]/.test(otherMail.subject), 'Arabic account mail must have an Arabic subject.');
  });

  await check('a verification link for another signed-in customer fails without consuming the rightful token', async () => {
    assertError(await other.request('POST', '/api/account/verify-email', { token: accountMailToken(mainMail) }), 409, 'account_identity_mismatch');
    assert.equal((await other.accountSession()).user.emailVerified, false);
    assert.equal((await main.accountSession()).user.emailVerified, false);
  });

  await check('successful verification refreshes only its matching session and revokes every previously issued device session', async () => {
    await olderDevice.accountSession();
    assert.equal((await olderDevice.request('POST', '/api/account/login', { email: mainInput.email, password: mainInput.password })).status, 200);
    assert.equal((await olderDevice.accountSession()).user.emailVerified, false);
    const verified = await main.request('POST', '/api/account/verify-email', { token: accountMailToken(mainMail) });
    assert.equal(verified.status, 200); assert.deepEqual(verified.data, { verified: true }); privateResponse(verified);
    const session = await main.accountSession();
    assert.equal(session.authenticated, true); assert.equal(session.user.emailVerified, true); assert.deepEqual(session.wallet, { balancePoints: 0 });
    assert.equal((await olderDevice.accountSession()).authenticated, false);
    assertError(await olderDevice.request('GET', '/api/account/wallet'), 401, 'account_required');
    assert.equal((await main.request('GET', '/api/account/orders')).status, 200);
  });

  await check('used verification links cannot be replayed and anonymous verification does not create a signed-in session', async () => {
    assertError(await main.request('POST', '/api/account/verify-email', { token: accountMailToken(mainMail) }), 400, 'invalid_account_token');
    const result = await anonymous.request('POST', '/api/account/verify-email', { token: accountMailToken(otherMail) });
    assert.equal(result.status, 200); assert.deepEqual(result.data, { verified: true }); privateResponse(result);
    assert.equal((await anonymous.accountSession()).authenticated, false);
    assert.equal((await other.accountSession()).authenticated, false);
    assert.equal((await other.request('POST', '/api/account/login', { email: otherInput.email, password: otherInput.password })).status, 200);
    assert.equal((await other.accountSession()).user.emailVerified, true);
  });

  await check('expired verification tokens fail even when the signed-in customer still knows their password', async () => {
    await expireToken(createHash('sha256').update(accountMailToken(expiringMail)).digest('hex'));
    assertError(await expiring.request('POST', '/api/account/verify-email', { token: accountMailToken(expiringMail) }), 400, 'invalid_account_token');
    assert.equal((await expiring.accountSession()).user.emailVerified, false);
  });

  await check('forgot-password responses are identical for unknown, inactive and staff email addresses and do not emit recovery mail', async () => {
    const inactive = await admin.record(expiring.user.id);
    await admin.update(inactive, { isActive: false });
    const before = (await readAccountMail()).length;
    for (const email of [`missing-security-${randomUUID()}@example.invalid`, expiringInput.email, process.env.ADMIN_EMAIL]) {
      const result = await anonymous.request('POST', '/api/account/forgot-password', { email, language: 'fr' });
      assert.equal(result.status, 200); assert.deepEqual(result.data, { accepted: true }); privateResponse(result);
    }
    await setTimeout(1200);
    assert.equal((await readAccountMail()).length, before);
    await admin.update(await admin.record(inactive.id), { isActive: true });
  });

  let resetMail;
  await check('password recovery of an unverified customer sends a trusted localized reset capability without exposing it to the browser API', async () => {
    const result = await anonymous.request('POST', '/api/account/forgot-password', { email: recoveryInput.email.toUpperCase(), language: 'ar' });
    assert.equal(result.status, 200); assert.deepEqual(result.data, { accepted: true }); privateResponse(result);
    resetMail = await waitForAccountMail(recoveryInput.email, 'reset_password');
    validActionMail(resetMail, base, 'reset_password', 'ar');
    assert.ok(/[\u0600-\u06ff]/.test(resetMail.subject));
  });

  const replacementPassword = `Synthetic-recovered-${randomUUID()}!`;
  await check('reset validation rejects a verification token, mismatched passwords and too-short passwords without consuming a valid reset token', async () => {
    assertError(await anonymous.request('POST', '/api/account/verify-email', { token: accountMailToken(resetMail) }), 400, 'invalid_account_token');
    assertError(await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(resetMail),
      password: replacementPassword, confirmPassword: `${replacementPassword}-different` }), 400, 'password_mismatch');
    assertError(await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(resetMail),
      password: 'Short!123', confirmPassword: 'Short!123' }), 400, 'password_length');
    assert.equal((await recovery.accountSession()).user.emailVerified, false);
  });

  await check('a reset token cannot be used while another customer is signed in and remains usable for the intended customer', async () => {
    assertError(await main.request('POST', '/api/account/reset-password', { token: accountMailToken(resetMail),
      password: replacementPassword, confirmPassword: replacementPassword }), 409, 'account_identity_mismatch');
    assert.equal((await recovery.accountSession()).authenticated, true);
  });

  await check('concurrent consumption changes a password exactly once, proves email ownership, revokes old cookies and never logs in the requester', async () => {
    const body = { token: accountMailToken(resetMail), password: replacementPassword, confirmPassword: replacementPassword };
    const results = await Promise.all(Array.from({ length: 4 }, () => anonymous.request('POST', '/api/account/reset-password', body)));
    assert.equal(results.filter(result => result.status === 200).length, 1);
    for (const result of results) {
      if (result.status === 200) { assert.deepEqual(result.data, { reset: true }); privateResponse(result); }
      else assertError(result, 400, 'invalid_account_token');
    }
    assert.equal((await anonymous.accountSession()).authenticated, false);
    assert.equal((await recovery.accountSession()).authenticated, false);
    assert.equal((await admin.record(recoveryId)).emailVerified, true);
  });

  await check('a successful reset invalidates sibling verification links and prevents the old password from restoring a session', async () => {
    assertError(await anonymous.request('POST', '/api/account/verify-email', { token: accountMailToken(recoveryMail) }), 400, 'invalid_account_token');
    assertError(await recovery.request('POST', '/api/account/login', { email: recoveryInput.email, password: recoveryInput.password }), 401, 'invalid_credentials');
    const result = await recovery.request('POST', '/api/account/login', { email: recoveryInput.email, password: replacementPassword });
    assert.equal(result.status, 200); privateResponse(result);
    const session = await recovery.accountSession();
    assert.equal(session.authenticated, true); assert.equal(session.user.emailVerified, true); assert.deepEqual(session.wallet, { balancePoints: 0 });
  });

  await check('a password-change notification contains no reusable action capability or password', async () => {
    const notice = await waitForAccountMail(recoveryInput.email, 'password_changed');
    assert.ok(!notice.actionUrl, 'Password-change notifications must not include a token-bearing action URL.');
    assert.ok(typeof notice.body === 'string' && notice.body.length > 20);
    assert.ok(!JSON.stringify(notice).includes(replacementPassword) && !JSON.stringify(notice).includes(recoveryInput.password),
      'No plaintext password may be persisted in account mail.');
  });

  await check('expired reset capabilities do not invalidate the password or signed-in account session', async () => {
    assert.deepEqual((await anonymous.request('POST', '/api/account/forgot-password', { email: mainInput.email, language: 'en' })).data, { accepted: true });
    const expiredReset = await waitForAccountMail(mainInput.email, 'reset_password');
    await expireToken(createHash('sha256').update(accountMailToken(expiredReset)).digest('hex'));
    assertError(await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(expiredReset),
      password: replacementPassword, confirmPassword: replacementPassword }), 400, 'invalid_account_token');
    assert.equal((await main.accountSession()).authenticated, true);
  });
  await restartApi();
  assert.equal((await main.accountSession()).authenticated, true);

  let changedReset;
  const newEmail = `security-replaced-${randomUUID()}@example.invalid`;
  await check('staff cannot forge verified-email status and an email change clears verification, revokes sessions and binds old tokens to the previous address', async () => {
    const result = await changedEmail.request('POST', '/api/account/verify-email', { token: accountMailToken(emailChangeMail) });
    assert.equal(result.status, 200); assert.equal((await changedEmail.accountSession()).user.emailVerified, true);
    assert.deepEqual((await anonymous.request('POST', '/api/account/forgot-password', { email: changedEmailInput.email, language: 'fr' })).data, { accepted: true });
    changedReset = await waitForAccountMail(changedEmailInput.email, 'reset_password');
    const record = await admin.record(changedEmail.user.id);
    const changed = await admin.update(record, { email: newEmail, emailVerified: true });
    assert.equal(changed.emailVerified, false);
    assert.equal((await changedEmail.accountSession()).authenticated, false);
    assertError(await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(changedReset),
      password: replacementPassword, confirmPassword: replacementPassword }), 400, 'invalid_account_token');
    assert.equal((await changedEmail.request('POST', '/api/account/login', { email: newEmail, password: changedEmailInput.password })).status, 200);
    const pending = await changedEmail.accountSession();
    assert.equal(pending.user.emailVerified, false); assert.equal(pending.wallet, null);
    assertError(await changedEmail.request('GET', '/api/account/wallet'), 403, 'email_verification_required');
  });

  await check('private account messages and token storage have no public API or static-file path', async () => {
    for (const path of ['/api/account/mail', '/api/account/tokens', `/account-mail/${mainMail.id}.json`])
      assert.equal((await anonymous.request('GET', path)).status, 404);
  });

  const persistentResetResult = await anonymous.request('POST', '/api/account/forgot-password', { email: otherInput.email, language: 'en' });
  assert.equal(persistentResetResult.status, 200); assert.deepEqual(persistentResetResult.data, { accepted: true });
  const persistentResetMail = await waitForAccountMail(otherInput.email, 'reset_password');
  const persistentReplacement = `Synthetic-restart-recovered-${randomUUID()}!`;
  restartState = { base, other, otherInput, anonymous, persistentResetMail, persistentReplacement, passed };

  await check('account mail rate limiting blocks credential flooding and ignores untrusted forwarded-IP bypasses', async () => {
    let limited = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const result = await anonymous.request('POST', '/api/account/forgot-password', { email: `missing-${randomUUID()}@example.invalid`, language: 'fr' });
      if (result.status === 429) { limited = true; privateResponse(result); break; }
      assert.equal(result.status, 200); assert.deepEqual(result.data, { accepted: true });
    }
    assert.ok(limited, 'Mail requests must be rate limited.');
    const bypass = await anonymous.request('POST', '/api/account/forgot-password', { email: `missing-${randomUUID()}@example.invalid`, language: 'fr' },
      { extraHeaders: { 'X-Forwarded-For': '192.0.2.174' } });
    assert.equal(bypass.status, 429); privateResponse(bypass);
  });
  console.log(`${passed} account email verification and password recovery integration checks passed.`);
  return { passed };
}

export async function verifyAccountSecurityRestart() {
  assert.ok(restartState, 'Run the account security suite before restart verification.');
  const { base, other, otherInput, anonymous, persistentResetMail, persistentReplacement } = restartState;
  assert.equal((await other.accountSession()).authenticated, true, 'Valid customer cookies and account verification survive process restart.');
  assert.equal(other.user.emailVerified, true);
  const messages = await readAccountMail();
  assert.equal(messages.filter(message => message.id === persistentResetMail.id).length, 1, 'Restart must not duplicate delivered mail files.');
  validActionMail(persistentResetMail, base, 'reset_password', 'en');
  await anonymous.accountSession();
  const reset = await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(persistentResetMail),
    password: persistentReplacement, confirmPassword: persistentReplacement });
  assert.equal(reset.status, 200); assert.deepEqual(reset.data, { reset: true }); privateResponse(reset);
  assert.equal((await anonymous.accountSession()).authenticated, false);
  assert.equal((await other.accountSession()).authenticated, false, 'A reset consumed after restart must revoke the earlier cookie.');
  assertError(await other.request('POST', '/api/account/login', { email: otherInput.email, password: otherInput.password }), 401, 'invalid_credentials');
  assert.equal((await other.request('POST', '/api/account/login', { email: otherInput.email, password: persistentReplacement })).status, 200);
  const session = await other.accountSession();
  assert.equal(session.user.emailVerified, true); assert.deepEqual(session.wallet, { balancePoints: 0 });
  assertError(await anonymous.request('POST', '/api/account/reset-password', { token: accountMailToken(persistentResetMail),
    password: persistentReplacement, confirmPassword: persistentReplacement }), 400, 'invalid_account_token');
  await waitForAccountMail(otherInput.email, 'password_changed');
  console.log('PASS pending account reset link, delivered mail and valid customer session survive API restart; consuming the link revokes old sessions exactly once');
}
