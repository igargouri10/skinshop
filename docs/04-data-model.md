# Data model and transactional rules

**Status: implemented management, guest/account COD and rewards pilot plus a wider draft for review.** The API connects to real PostgreSQL using [runtime schema `002`](../database/002_admin_runtime.sql). This compact schema implements administrative persistence, catalog/quotes, [guest checkout](15-guest-checkout.md) and [account rewards](16-customer-accounts-rewards-quantities.md). [The normalized SQL draft `001`](../database/001_initial_schema.sql) and its 29-table ER diagram remain executable design material for an empty disposable database, separate from the running schema. They are not approved production migrations. Integrating the full commerce model requires reviewed migrations, policy approval and tests; the draft does not implement gateways, operational returns/refunds or jobs.

Scope is Tunisia and TND. Money uses integer **millimes**: `1 TND = 1000 millimes`, so the minimum order is `10000`. The domain/runtime DTOs use C# `long` and integer JSON values; the normalized draft uses PostgreSQL `bigint` with nonnegative checks where appropriate. Never use binary floating point for persisted prices, totals, discounts, refunds or loyalty calculations. Runtime IDs are opaque strings, preserving existing sample product IDs; the normalized draft proposes UUIDs. Identifiers and display references are never authorization to read private records.

The [ER diagram source](diagrams/data-model.mmd) can be rendered by Mermaid. Its columns highlight relationships; the SQL contains the complete column definitions and constraints.

French is the confirmed default, with Arabic and English for customer/admin/mobile interfaces and customer communications. Storefront/admin use typed interface messages; runtime products persist `nameFr`, `nameAr` and `nameEn`. The normalized SQL draft and 29-table ER diagram remain unchanged. The following richer translation/communication additions are proposed for a reviewed commerce migration; [localization design](11-localization.md) records their scope.

## Current runtime schema and invariants

| Runtime table | Persisted scope | Safeguards |
|---|---|---|
| `shop_admin_users` | Typed contact/role/active-state document; separate salted password hash and authentication version | Unique normalized email; password never serialized in management responses; role/password/active/archive changes invalidate sessions; self/last usable admin access is protected |
| `shop_admin_products` | Three localized names, brand/care/type, base millime price, availability, sourcing range and approved local image | Validated bounds; public catalog exposes only selling price; archive/unavailable hides products from shopping |
| `shop_admin_orders` | Guest and manual COD contact/item/price snapshots, server total, independent coarse fulfillment/payment state and confirmation flags | Server prices; valid transitions; exact-item prerequisite; contacts/items/prices locked after packing; delivered requires delivery/COD payment confirmation; archive only cancelled unpaid orders |
| `shop_admin_reviews` | Purchased order/product, 1–5 rating, optional text, moderation state and staff provenance | Delivered/paid purchased SKU required; unique order/product pair; immutable `staff_entered` source and originating admin |
| `shop_guest_checkouts` | Hashed guest owner, scoped UUID key, request fingerprint, unique order FK, original receipt and accepted language | Order/audit/receipt inserted atomically; equal retries retain original receipt; changed content rejected; owner-only access; no raw guest capability or duplicate contact payload |
| `shop_guest_checkout_closures` | Hashed guest owner, scoped UUID key and closure timestamp | Recovery serializes with placement; an unaccepted attempt is permanently closed before a fresh order can be reviewed, preventing a late duplicate commit |
| `shop_admin_audit` | Actor ID, entity type/ID, action, version and timestamp | Mutation metadata written in the same transaction; no contact, password or financial payload |
| `shop_loyalty_orders` | Accepted account owner, immutable net-merchandise earning basis and redeemed cost (0/100) | Order/user FKs; one context per order; accepted account customer/items/quantities cannot be rewritten; guest/history purchases gain no retroactive context |
| `shop_loyalty_ledger` | Signed point events: earned, redeemed, redemption restored | One event per order/kind, constrained signs/cost, FK to loyalty context; no wallet-edit endpoint; server balance aggregates all entries |
| `shop_account_tokens` | Random token hash, user/purpose/current-email/auth-version binding, locale, expiry/used dates | Unique hash; verify/reset purposes; atomic single-use and sibling revocation; no raw token; never exposed through staff/customer APIs |
| `shop_account_mail_outbox` | Data Protection-protected message payload, related token/user and bounded delivery/retry metadata | Commit with issuance/reset; Development-only private local file adapter; deterministic message filename; stale recipient/token discarded; no public inbox |

The four management documents are serialized from validated, explicit DTOs, not arbitrary submitted JSON. Common columns retain version, creation/update time and archive timestamp. Management writes use a transaction-scoped database lock plus expected-version checks; stale updates return a conflict. Archival/restore preserves identifiers and references. SQL enforces document-object shape and key/email/review uniqueness; workflow/contact/amount/purchase checks are application validation inside the serialized transaction, not the relational foreign-key/immutable-ledger model in the wider draft.

Checkout ownership and closures now also retain nullable authenticated `customer_id`. A protected guest browser cookie alone cannot read an accepted account purchase after logout. New account and validated staff-linked account orders persist loyalty context; authenticated account APIs authorize their own history across devices. Customer cookies use a separate scheme from staff, revalidate active role/password version and do not authorize administration. Acceptance, optional 100-point debit and ownership commit together; delivered/paid fulfillment and earning or unpaid whole cancellation and restoration also commit together. Ledger events are append-only through the API, with full DB immutability/migration permissions still a production hardening task. The global advisory lock serializes pilot writes; load capacity has not been established.

The 2026-10-12 [verification/recovery slice](17-email-verification-password-recovery.md) adds server-owned email verification to user documents. Existing/new addresses start unverified and account privileges are gated. Verification/reset atomically update auth version, consume tokens and preserve order/point records; email changes clear verification. New manual orders for unverified contacts remain ordinary contact orders without loyalty context. Message links are protected at rest in the outbox and written in plaintext only to the private development inbox representing delivery. Real transport, key/file permissions, cleanup/retention and provider migrations remain release work.

No raw card number, CVV, IBAN, banking credential, payment token or provider secret is stored by these management tables or returned to staff. Operational order amounts and coarse COD confirmation remain visible for fulfillment. Authentication hashes stay in private columns, and cookie protection keys are stored in a protected server-only directory. User archives retain records; they are not a completed customer privacy-erasure workflow.

Startup applies the idempotent runtime DDL and seeds three fictional products plus the configured first administrator. No embedded/default password is provided. Local PostgreSQL data persists across API restarts. The app currently owns development schema initialization; production should separate reviewed migration privileges from runtime data access. Lists are capped at 500, aggregate counts use SQL, and the global write lock/JSONB slice must be assessed and migrated before high-throughput commerce. Guest ownership/retry/recovery now exist; account ownership, media, provider attempts/refunds, ledger/outbox and privacy retention remain future work.

## Proposed localization extension

- Add `product_translations` with product ID, supported locale, translated name/description and publication/version fields; enforce one current translation per product/locale. Category/care/type display translations use stable canonical category identifiers. Exact SKUs, brands, GTINs, formulation identifiers, amounts and workflow codes are never translated into new identities.
- Add an optional supported preferred locale to accounts. Guest checkout explicitly records a locale without creating an account. Store the accepted communication locale on the order and in notification/outbox metadata so a later browser language change does not rewrite the language of an already queued message.
- Add versioned `content_translations` for published help, policy, service, notification and other editorial content. Record locale, content key, version and approval status; policy versions are linked to the order where applicable.
- Add approved translations for assistant nodes/options/answers and claim explanations, tied to the same source/claim version. Record locale-specific review/approval. Keep original paper title, journal, DOI, authors and URL in the source record; an explanatory translation cannot change the evidence or infer a stronger claim.
- Preserve original customer review text and staff/customer notes. A future optional translation feature must label translated text and retain the original; it is outside the current slice. Store Unicode names/addresses as entered and do not transliterate them automatically.

Locale is presentation/communication metadata, not authorization or a different pricing/reward policy. French fallback for ordinary missing content must be explicit; unavailable reviewed assistant translations must not silently publish unreviewed guidance. Validate the supported locale allowlist in application/API boundaries and add migration/integration tests before treating these proposals as persisted capabilities.

## Normalized draft table dictionary

| Area | Table | Purpose and important fields |
| --- | --- | --- |
| Accounts | `users` | Account identifier, normalized unique email, stable authentication subject, role and account timestamps. Credential handling belongs to ASP.NET Core Identity or the selected identity provider. |
| Catalog | `brands` | Brand name and stable slug. |
| Catalog | `categories` | Category hierarchy; a product may belong to several categories. |
| Catalog | `products` | Product identity, brand, manufacturer, description and care area: skin, hair, face, body, oral, cosmetics or other. |
| Catalog | `product_categories` | Product/category many-to-many relationship. |
| Catalog | `product_variants` | Purchasable exact SKU, optional GTIN, size/formulation attributes, current price, publication state, sourcing availability and estimated lead time. |
| Sourcing | `suppliers` | Supplier identity and contact details. |
| Sourcing | `supplier_offers` | Supplier SKU mapped to an exact variant, optional cost, reported availability, verification time and lead time. |
| Checkout | `orders` | Optional customer account, immutable checkout contact/delivery snapshot, total components, independent payment and fulfillment states, and delivery timestamps. |
| Checkout | `order_items` | Exact variant and immutable brand/product/manufacturer/SKU/category/attribute/price/quantity/lead-time snapshots. Discount allocation and return eligibility are also frozen. |
| Operations | `order_status_history` | Append-only fulfillment history with administrator identity or a system creation event, timestamp and reason. |
| Procurement | `procurement_orders` | Purchase request to a supplier for a particular customer order. |
| Procurement | `procurement_items` | Requested/received quantity and sourcing cost for the exact ordered variant. Composite foreign keys prohibit sourcing a different variant or another order's line. |
| Payments | `payment_attempts` | Payment provider, provider reference, requested/captured amounts, status, stable idempotency key and cash collection administrator. No card number, CVV, banking credentials or raw provider payload. |
| Payments | `refunds` | Refund against a captured attempt, optional return request, total and merchandise portions, provider reference, idempotency key and outcome. |
| Returns | `return_requests` | Customer/guest request, order, reason, administrative decision and processing state. |
| Returns | `return_items` | Purchased line, requested and approved return quantities, and reported item condition. |
| Reviews | `reviews` | One review per purchased line, rating from 1 to 5, optional text, account/guest authorship and moderation state. |
| Reviews | `review_media` | Private object-storage key, allowed media type, byte size and malware/content scan state. |
| Rewards | `loyalty_wallets` | Posted balance and active reserved points for an account. Guest orders have no wallet. |
| Rewards | `loyalty_reservations` | Atomic 100-point hold for one eligible order; reserved, committed or released. |
| Rewards | `loyalty_ledger_entries` | Append-only earning, earning adjustment, redemption or audited manual adjustment, tied to an account/order and an idempotency key. |
| Optional assistant | `evidence_sources` | DOI/link, publication, study kind, dated citation count, curated summary, quality assessment, reviewer, approval and retraction state. |
| Optional assistant | `chatbot_nodes` | Menu, answer or referral content. |
| Optional assistant | `chatbot_options` | Selectable option and the next node, with deterministic ordering. |
| Optional assistant | `chatbot_recommendations` | Approved answer-to-product-to-evidence relationship, rationale and safety notes. |
| Reliability | `webhook_receipts` | Verified event identity, whitelisted order/provider reference, amount/currency/outcome, payload hash and processing status for durable deduplication and retries. |
| Reliability | `outbox_messages` | Durable application event written in the same transaction as the business change; a worker publishes it with retries. |
| Reliability | `idempotency_requests` | Account/guest-bound request key, request hash and resulting resource reference for safe checkout retries. |

## Identity, snapshots and sourcing

A guest order has `customer_id = NULL` even when its email matches an existing account. A guest email is not proof of ownership. Account orders require authenticated account ownership; guest order/review/return access requires a verified, expiring authorization mechanism. If an order access token is used, store its hash only and send the token through a secure channel. Do not authorize order access from its sequential number, an email address, or a customer-supplied account identifier. A future guest-to-account linking feature needs an explicit verified claim workflow.

At checkout, copy contact information, delivery address, exact product details, price, discount allocation, estimated lead time and return eligibility into the order. Later account, catalog and supplier edits must not rewrite these snapshots. Snapshot immutability and append-only audit records need restricted application/database permissions and appropriate migration safeguards; this draft does not contain immutability triggers. Corrections after placement should be explicit audited amendments or cancellation/replacement according to the eventual policy.

`available_to_source` means an administrator has a credible supplier source; it does **not** promise stock in a local warehouse. `backorder` means customers are explicitly told about extra sourcing time before placing the order. `unavailable` variants cannot be ordered. Supplier availability is dated information, and checkout revalidates it. Sourcing may use several suppliers or procurement requests, but it must match SKU/GTIN, brand, size, formulation and variant attributes. Obtain customer agreement through a separate future workflow before any substitution; the draft supports exact-item fulfillment only.

## Money and order rules

The confirmed minimum is at least `10000` millimes **after discount**, excluding delivery. Product prices contain no delivery allowance. Charge `8000` once per order, waived from `100000` qualifying merchandise; the after-discount free-delivery basis is provisional. A `10 TND` basket with a 10% reward leaves `9 TND` and is rejected even though adding delivery would exceed 10 TND. Orders contain placed purchases; draft carts belong in the application or a later cart schema. These checks apply when accepting a new order; partial cancellation must not rewrite accepted snapshots or implicitly reapply minimum/shipping decisions.

In the normalized target, `product_variants.price_millimes` and immutable order-item prices hold public product prices excluding delivery. The runtime product base-price field already stores that product price; removing the old computed 10 TND allowance does not reprice its stored value. Manual accepted order snapshots retain their original prices and totals, including historical inclusive-policy orders. Supplier procurement costs never become customer price authority. Future reviewed migrations need cost/policy snapshots, exact variants and explicit line cancellation/refund records; [delivery pricing](12-delivery-pricing.md) describes these. Updating the draft does not implement customer checkout.

For phase one, the only order discount is one opted-in 100-point reward:

```text
subtotal = sum(unit_price_millimes × quantity)
discount = opted_in_and_reserved ? round_nearest_millime_away_from_zero(subtotal / 10) : 0
merchandise_payable = subtotal - discount
minimum_passes = merchandise_payable >= 10000
shipping_fee = merchandise_payable >= 100000 ? 0 : 8000 // threshold basis provisional
total = merchandise_payable + shipping_fee
```

Allocate the order discount to order lines using proportional integer allocation, with a deterministic largest-remainder tie-break, so line discounts sum exactly to the order discount. Return refunds use the original line's **discounted** amount; do not refund the undiscounted catalog price. For partial quantity returns, allocate rounding deterministically across units so cumulative merchandise refunds never exceed that line's original payable amount.

The database checks minimum order value, TND currency, positive quantities, nonnegative amounts, rating ranges, valid state labels and the arithmetic of generated totals. **The application must enforce cross-row sums inside transactions:** the order subtotal equals its lines; total line discounts equal the order discount; there is at least one line; a reward discount has the corresponding active or committed reservation; and no product becomes an order line at a customer-supplied price.

Separate 8 TND order delivery/free from 100 TND and nationwide coverage are confirmed. The free-delivery threshold basis, tax, invoices, carrier arrangements/transit estimates and approved returns still need review. Proposed line refunds use their original allocated discounted merchandise amount. Confirmed merchant-caused partial cancellation preserves the accepted delivery fee and requires customer agreement, allowing a retained order below 10 TND; milestone 18 implements the local workflow. Proposed full cancellation refunds all collected order amounts including shipping. Local external-reimbursement records and point adjustments do not transfer money or approve published return terms.

## Fulfillment, payment and procurement

Keep payment state separate from fulfillment state. An online payment can succeed while sourcing is pending; a cash-on-delivery order can ship while still unpaid. A canceled order with a pending refund remains `fulfillment_status = cancelled` until the payment is reconciled. A returned delivered order keeps its fulfillment history and uses separate return/refund records.

The proposed fulfillment path is:

```text
confirmed → sourcing → packed → shipped → out_for_delivery → delivered
```

Permit a direct `shipped → delivered` transition when a carrier supplies delivery confirmation without an intermediate update. A cancellation before delivery requires an administrator decision and customer notification. A delivered order uses the return workflow. The application validates allowed transitions; CHECK constraints only validate labels. Administrators change fulfillment state, and each change writes history with their authenticated identity and an outbox event in the same transaction. The `system` audit actor covers order creation; additional automatic fulfillment transitions require an explicit policy.

Before `packed`, verify exact variants and sufficient received procurement quantities. Before `shipped`, verify packing, labeling and dispatch details in the operational workflow. Before `delivered`, require delivery confirmation **and confirmed payment**. Cash collection needs administrator identity and reconciliation evidence. Provider events update payment state after verification; a browser redirect is not proof of payment.

Application transactions also verify that a supplier offer belongs to the procurement request's supplier, all open procurement quantities stay within the requested customer quantities, and received quantities cannot be counted twice across procurement requests. Composite foreign keys already enforce the customer order and exact product variant.

Sum captured payments and succeeded refunds under a locked order/payment record. Prevent total captures above the expected order amount and refunds above captured money; check each refund's provider matches its payment attempt. Derive order payment state from these records. Failed payment attempts remain audit records, and canceled cash-on-delivery orders do not need refunds when no cash was collected. A late payment after cancellation must enter reconciliation/refund handling, not silently reopen the order.

## Loyalty lifecycle

The user confirmed **28.500 TND → 29 points**. Proposed generalization is nearest whole point with half-up rounding: `floor((net_merchandise_millimes + 500) / 1000)`. Proposed eligible spending is merchandise after discounts excluding delivery, awarded only after delivery and payment confirmation; these basis/timing choices still need confirmation. Under that proposal 25.650 TND earns 26 points; guests earn nothing. An account can keep more than 100 points and chooses whether to use one 100-point reward. One reward per order remains proposed; new earning cannot fund that same order's reward. The local runtime implements these provisional defaults with an accepted-order debit and unique earning/restoration events. The following reservation design is the wider normalized target for provider/payment integration; it is not the current runtime's storage model.

Wallet values have precise meanings:

```text
balance_points = sum(all posted ledger delta_points)
reserved_points = sum(points on reservations with status = reserved)
available_points = max(0, balance_points - reserved_points)
```

| Event | Posted balance | Reserved | Displayed available |
| --- | ---: | ---: | ---: |
| Before checkout | 124 | 0 | 124 |
| Customer opts in; checkout atomically reserves 100 | 124 | 100 | 24 |
| A 20 TND basket is delivered and paid; redeem 100 and earn 18 after its 2 TND discount | 42 | 0 | 42 |
| Alternative: order canceled before completion; release the hold | 124 | 0 | 124 |

Checkout creates the order, reservation and discount atomically while locking the wallet row. Check `balance_points - reserved_points >= 100`, then add 100 to `reserved_points`. The customer immediately sees 24 available points in the example. Two concurrent checkouts cannot spend the same points.

On delivered-and-paid completion, lock the order and wallet; change the reservation to `committed`, reduce reserved points by 100, append a `redeem = -100` ledger entry, and update posted balance. Append the eligible earning entry and update balance in the same transaction. Unique idempotency keys and a unique redemption per reservation prevent duplicate callbacks from applying either operation twice. A zero-point earning needs no zero-valued ledger record.

Cancellation, terminal payment failure or checkout expiry releases an active reservation, reduces reserved points and preserves the posted balance. An expiry must cancel/void the still-pending discounted checkout or otherwise reconcile it; do not release points while leaving a fulfillable discounted order active. Do not expire a valid paid order or an accepted cash-on-delivery order's hold while it is being sourced or delivered. Reservation expiry duration and extension rules are policy decisions to implement before checkout.

For a succeeded refund on a delivered order, recompute:

```text
remaining_net_merchandise = original_discounted_merchandise
                          - succeeded_merchandise_refunds
target_earned_points = floor((remaining_net_merchandise + 500) / 1000) // half-up proposal
previous_earned_points = sum(order ledger entries with reason earn or earn_adjustment)
delta = target_earned_points - previous_earned_points
```

Append an adjustment only when `delta` is nonzero. Canceled undelivered orders have target earning zero. Never compute a refund reversal from the original subtotal or delivery fee. Confirmed on 2026-10-12: a refund can make the signed points balance negative; display that balance and let future earned points reduce it, with no financial charge. Redemption requires at least 100 points. The runtime uses a separate append-only `shop_loyalty_refund_adjustments` table, unions it into the wallet and posts cumulative rounded reversals once per externally completed refund. Existing valid reward purchases keep their accepted economics if later reversals create debt. The normalized draft still needs a reviewed production migration.

Full cancellation restores the redeemed 100 points, confirmed: release the active hold, or append one idempotent restoration if it was already committed. This is a separate event from earned-point reversal. Restoration after a full delivered return, or treatment of redemption on partial cancellation, remains undecided. The draft does not contain an operational restoration service; a reviewed migration must permit and test an explicit restoration ledger reason before production settlement.

The wallet is a cached aggregate for transactional decisions; the append-only ledger is the audit source. No SQL trigger maintains the aggregate in this draft. Application services must update the wallet and ledger/hold together in one transaction, use a consistent lock order, and periodically reconcile the cached sums. Restrict direct writes and never let a client submit loyalty deltas.

## Reviews, media, returns and assistant content

A review must belong to a delivered, paid purchased line, and the author must prove ownership through their account or verified guest access. The purchased-line foreign key is necessary but does **not** establish this authorization by itself. The single review-per-line constraint, rating range and moderation state are enforced in SQL. The account relationship and eligibility are checked by the application.

Media is stored in object storage, not database blobs. The proposed initial limit is three attachments per review and 10 MiB per attachment; supported formats are JPEG, PNG, WebP and MP4. The byte limit is in SQL, while attachment count, actual file signatures, decoding, malware scanning, EXIF removal and upload rate limits are application/storage controls. Keep uploads private until both media scanning and review moderation succeed. A public product rating uses approved verified-purchase reviews only.

Return requests can cover several lines of the same order. The application checks the frozen eligibility/window, delivery date, condition, ownership, and cumulative returned/pending quantities before accepting or approving a request. Returning an opened personal-care item may require different rules from an unopened item or a damaged/incorrect delivery; the legal and business policy must be agreed before products are marked eligible. Return approval is independent of actual refund success.

The optional assistant tables contain reviewed content rather than a trained model. Selectable menu options lead to curated answers and exact-product/evidence mappings. Scientific evidence is assessed for study quality, relevance, population, formulation, limitations, current status and conflicts; a citation count is dated metadata, not a proof threshold. Evidence about an ingredient does not establish that every branded product containing it has proven efficacy. Do not publish a recommendation unless its source and mapping are currently approved and a qualified reviewer has assessed its rationale and safety notes. Deactivate affected mappings when evidence is revoked or retracted. Referral nodes handle symptoms that need a clinician; the assistant does not diagnose. No symptom/chat history is collected by these tables.

## Reliability, access and verification

Write business changes and outbox records in the same database transaction. Workers claim pending work safely, retry with backoff, and require idempotent consumers; outbox delivery is at least once. Keep payloads to minimal resource references and avoid secret tokens, payment data and health answers. Invalid provider events must not mutate payment state. For valid events, deduplicate `(provider, provider_event_id)`, verify signatures/authentication and event replay limits, check expected order/amount/currency, then apply one transactional change. Store a payload hash and whitelisted normalized event fields rather than a raw webhook body. A duplicate receipt in `received` or `failed` state must remain retryable; only already-processed events are acknowledged without repeating the business action. Recover work from the normalized record or fetch and verify the original event through the provider's authenticated API.

Checkout request idempotency is scoped to a server-bound account or guest session. Repeating the same key and request hash returns the original resource; repeating a key with a different hash is a conflict. A key is not a substitute for account/guest authorization. Retain payment/refund idempotency records long enough to prevent delayed provider retries from initiating duplicate financial operations; generic request expiry is not permission to reuse a provider operation key.

Use migrations, restricted runtime database roles, administrator authorization, encrypted transport and storage, managed secrets, backups, restore rehearsals, and audited retention rules in implementation/deployment. Financial/history foreign keys intentionally avoid cascading account or product deletion; use account pseudonymization and catalog archiving under the agreed retention policy. Contact/address snapshots are personal data and require limited access. Do not place them in logs, analytics or assistant prompts.

The draft SQL executed successfully in PGlite (embedded PostgreSQL) and passed **18 checks** on 2026-10-09, including after-discount minimums, separate 8 TND/free-threshold enforcement, generated totals, currency/rating/money bounds, discount rounding and a mismatched procurement line. See [test results](05-testing.md). Production PostgreSQL server validation of this normalized draft, application transactions, racing two reward checkouts, event replay, discounted partial refunds, negative loyalty adjustments and account/guest ownership tests remain implementation work. The draft and embedded checks do not establish production readiness.

## Sourcing and refund milestone — 2026-10-12

[Milestone 18](18-sourcing-cancellations-refunds.md) adds per-item sourcing, a 48-calendar-hour staff flag, partial cancellation with retained delivery/minimum exception and protected customer agreement, paid external-reimbursement records, cumulative point adjustments and a signed negative wallet. Original accepted economics remain immutable. Customer reference alone grants no access. UUID/version/CSRF/ownership guards and atomic applied-or-closed recovery protect repeated operations. External money movement, customer return eligibility, notifications, carrier evidence and production capacity remain outside this local slice.
