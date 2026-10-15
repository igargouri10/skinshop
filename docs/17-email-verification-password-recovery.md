# Email verification and password recovery

Milestone completed locally 2026-10-12. Requirements, security design, implementation and executed checks extend the account/rewards slice. External mail delivery and production deployment remain release gates.

## Requirements and acceptance

| ID | Behavior |
|---|---|
| EV01 | New and existing customer emails begin unverified. Registration/login may open the profile, while account orders, wallet, rewards and account checkout require verified email. Guest checkout remains available after explicit sign-out. |
| EV02 | Registration queues a verification message in the selected French/Arabic/English language. An authenticated customer can request a resend, with rate limits and a per-account cooldown. |
| EV03 | Verification requires an explicit POST using a random, bounded, purpose-specific, expiring token. Loading a link never changes the account. Invalid/expired/used/wrong-purpose tokens fail without consuming other valid tokens. |
| EV04 | Verification atomically marks the current email verified, consumes sibling links and increments authentication version to revoke pre-verification sessions. Only a matching requester session may be refreshed; anonymous verification never logs in. |
| PR01 | Forgot-password requests return the same accepted response for existing, unknown, inactive, archived and staff accounts. Only an eligible active customer with a password receives a recovery message. |
| PR02 | Reset requires a valid single-use recovery token and two matching passwords of 14–128 characters. The new hash, auth-version change, token invalidation and notification commit together. No password is emailed or stored in plaintext. |
| PR03 | Successful reset revokes existing sessions, invalidates all sibling recovery/verification links and establishes current-email ownership. The customer signs in through the normal login form afterward. |
| AS01 | Tokens bind to current user/email/auth version. Staff email/role/password/active/archive changes invalidate old links; email edits clear verified state. Submitted verification flags cannot establish ownership. |
| AS02 | Mutations require CSRF; customer and staff principals remain separate. Neither raw token nor password enters public responses, logs, browser storage, management APIs or unprotected database payloads. |
| AS03 | Links use a configured trusted origin and URL fragment. The action page clears the fragment into memory, uses no-referrer/no-store and makes no GET mutation or third-party request. |
| AS04 | A durable protected outbox supports bounded retries and process restart. Development delivery writes to a configured server-only local folder outside web assets; no HTTP inbox exists. |
| AL01 | Registration, verification state/resend, recovery requests, link errors and password confirmation work in French, Arabic RTL and English. |
| AC01 | Existing guest checkout, quantity controls, order snapshots and atomic rewards remain regression requirements. An uncertain checkout keeps its original retry key during authentication/verification changes. |

These criteria extend FR007, FR013–FR016, FR036 and the existing security/ownership requirements. Technical defaults are a 24-hour verification link and a 30-minute recovery link, random tokens with at least 256 bits of entropy and single-use consumption. Delivery/provider choices and production operating policy remain separate gates.

## Account and message design

```mermaid
sequenceDiagram
    actor Customer
    participant Web
    participant API as Account API
    participant DB as PostgreSQL
    participant Mail as Private local mail adapter
    Customer->>Web: Register / request verification or recovery
    Web->>API: Validated fields, locale and CSRF proof
    API->>DB: Transaction: token hash + protected outbox message
    API-->>Web: Accepted; no token or account-existence detail
    DB->>Mail: Worker reads protected pending message
    Mail-->>Customer: Local development message with fragment link
    Customer->>Web: Open link; fragment moves to memory
    Customer->>Web: Explicitly verify / confirm both passwords
    Web->>API: POST token + CSRF (+ matching passwords for reset)
    API->>DB: Lock; check purpose, expiry, email and auth version
    API->>DB: Consume once; update verification/hash; revoke old sessions
    API-->>Web: Verified / reset; normal sign-in afterward
```

Requesting a reset must not change credentials, verify the address, lock the account or revoke working sessions. Receiving and successfully consuming a recovery link is the email side-channel proof. Administrative users do not gain public password recovery in this slice; staff recovery/MFA require a separate approved operating process.

Unknown users do not receive mail, while HTTP request responses remain generic. IP limits and an account resend cooldown reduce abuse; uniform timing and distributed abuse resistance still need production assessment. New messages must not invalidate an existing working recovery link merely because an unauthenticated party requested another message. Sibling links are invalidated upon successful consumption and identity changes.

Customer profile state is server controlled. Old purchase contacts, prices, rewards and guest ownership stay intact when an email is verified or a password changes. Historic guest purchases are never claimed through matching email. Submitted `emailVerified` values are ignored; staff email corrections require fresh proof.

[Runtime token/outbox relationship diagram](diagrams/account-security.mmd) documents the implemented storage independently of the wider commerce ER draft.

## API and local operation

| Route | Input / response |
|---|---|
| `GET /api/account/session` | Adds `user.emailVerified`; authenticated unverified user has `wallet: null` |
| `POST /api/account/register` | Existing fields plus selected `language`; signs into the unverified profile and queues verification |
| `POST /api/account/request-verification` | `{ language }` from an authenticated customer; `{ accepted: true }` |
| `POST /api/account/verify-email` | `{ token }`; `{ verified: true }` |
| `POST /api/account/forgot-password` | `{ email, language }`; generic `{ accepted: true }` |
| `POST /api/account/reset-password` | `{ token, password, confirmPassword }`; `{ reset: true }` |
| `/account-action.html` | Explicit verification/reset page; fragment has `action`, `token` and `lang`, then is removed |

Tokens that are malformed, wrong-purpose, expired, reused or superseded return `invalid_account_token`. Unverified protected account actions return `email_verification_required`; a different signed-in customer cannot consume another account's verification token. Password mismatch/length and rate errors have localized messages.

The Windows start script configures `SkinShop__AccountMailMode=local`, `.tooling/account-mail` and the trusted loopback `SkinShop__PublicBaseUrl`. Mail files are outside `wwwroot`, ignored by source control and never served through an API. Open the generated JSON file locally and use its `actionUrl` in the browser to test. Treat the link as a temporary secret; do not copy it into shared screenshots or commit it. This folder simulates an inbox; no email reaches a real recipient.

The integration runner supplies a separate mail folder and trusted origin for each disposable test database, preserving isolation from shop data. Database state stores token hashes and Data Protection-protected message payloads. Local file delivery contains the actual link because it represents the development email; production transport, protected keys, delivery permissions and retention are still required. Production fails closed without an implemented approved mail adapter.

## Verification and lifecycle gate

Executed **2026-10-12**: strict TypeScript/API builds passed with zero C# warnings/errors. Five localization checks passed. The isolated real-PostgreSQL run passed **37 public checks, 62 admin groups, 28 guest groups, 30 account/reward groups and 23 verification/recovery groups**. Existing account fixtures now prove email ownership before testing rewards. Controlled restarts retain users/auth versions, prices, guest ownership/retry closures, ledger/context, token metadata and protected mail records. A pending reset link remained usable across a process restart and consumed once afterward. Disposable test data/private mail were removed without altering shop data.

New API checks cover generic request responses, CSRF/input/role/verification gates, cooldowns, three-language messages, trusted fragment links and safe action-page headers, GET non-consumption, malformed/tampered/wrong-purpose/used/expired tokens, cross-account denial, simultaneous reset consumption, confirmed passwords, old-password and old-cookie denial, sibling link revocation, staff email edits/forged flags, private mail non-exposure and rate limits. Email verification expiry and reset expiry are induced only inside the generated disposable database through a bounded fixture callback; production limits are preserved rather than raised for tests.

Browser evidence: a labelled synthetic customer registered and saw the restricted profile. Resend kept a generic accepted message. The private JSON message led to an action page whose URL was cleared before API work; explicit confirmation displayed verified success. The earlier session was revoked, and normal sign-in then exposed an empty wallet/order history. Forgot-password produced the generic response and a private reset message. The reset form showed localized empty-password validation in French/English/Arabic; at 390px, Arabic RTL measured document width 375px, main client/scroll width 333px and form width 285px, without overflow. The viewport was reset. Reset completion, mismatched-password behavior, concurrency and revocation were verified by API tests; browser verification did not change an existing password or claim a full password-entry journey. No real email, payment or shipment was sent.

Browser review found that refreshing verification after the earlier cookie was revoked left the signup form and a misleading unverified message. The client now switches to login with a session-ended message and avoids resend POST when anonymous; strict TypeScript verification passed after that fix. A second synthetic customer verified in another tab and refreshed successfully into the unlocked profile. Both synthetic sessions were signed out and the shop remains ready for testing; pending checkout keys are untouched. Console warning/error entries were empty when inspected. Screenshots: [restricted profile](../artifacts/security-fr-pending.png), [verification success](../artifacts/security-fr-verified.png), [unlocked account](../artifacts/security-fr-unlocked.png), [generic recovery request](../artifacts/security-fr-forgot.png), [verification refresh](../artifacts/security-fr-refresh.png). Arabic phone dimensions are smoke evidence; the screenshot renderer is not device certification.

No external inbox delivery/bounces, mail filesystem-failure injection, process crash during file acknowledgement, browser network-loss fault injection, complete accessibility assessment or production penetration/load/restore test was performed. Durable replay/consumption behavior is covered by the recorded API restart/concurrency tests. Expired token/outbox retention cleanup is not implemented yet; the local inbox contains temporary secrets and requires local operator handling.

Before production: select/configure an email provider and sender domain, verify real inbox delivery and bounce/retry behavior, review email ownership/contact changes and recovery abuse controls, protect Data Protection keys/mail payloads, approve retention, and test deployment/backup restoration. Admin MFA/recovery and signed-in password/email change interfaces are later identity work.

## Sources and design basis

Checked 2026-10-12. Random single-use expiring recovery links, generic requests, confirmed passwords, session revocation and normal sign-in after reset follow the [OWASP Forgot Password guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html). Current-address ownership and separate verification proof follow the [OWASP Email Validation and Verification guidance](https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html). Fragment links and protected local delivery are this project's implementation choices; the source guidance does not certify this implementation.

## Staging transport follow-up, 2026-10-14

[Milestone 19](19-staging-release.md) adds the Resend adapter and leased outbox retries, keeping external network calls outside commerce transactions. The private inbox remains Development-only. Production requires encrypted persistent keys, trusted HTTPS origin/ingress and explicit migration setup. Provider acceptance is distinct from inbox delivery; live delivery, bounce processing and retention remain operational release gates.
