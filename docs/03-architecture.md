# Architecture and design baseline

Status: full-platform design with a running PostgreSQL storefront/admin pilot, guest/account COD, transactional rewards and [verification/recovery](17-email-verification-password-recovery.md) through a private local mail adapter. Guest browser ownership, account authorization, scoped retries, immutable prices and unique point events are implemented. Online providers, operational refunds, real mail transport, retention and production deployment remain future work.

## Selected stack and rationale

| Layer | Decision | Purpose |
|---|---|---|
| Web | TypeScript; React with Next.js is recommended for the commercial storefront | Responsive customer/admin pages, typed contracts, product-page discoverability. The current prototype uses plain TypeScript to keep the first slice small. |
| Backend | Confirmed ASP.NET Core, recommended .NET 10 LTS | One API for web and future mobile, authorization, transactional business rules, background processing. Microsoft lists .NET 10 as LTS. [Support policy](https://dotnet.microsoft.com/en-us/platform/support/policy) |
| Persistence | Confirmed PostgreSQL; current pilot uses pinned Npgsql 10.0.3 and parameterized SQL | `002_admin_runtime.sql` supplies four typed JSONB management tables plus audit, separate credential columns, optimistic versions and transactions. The normalized 29-table `001` commerce model remains a draft; EF Core/reviewed relational migrations remain an integration option. |
| Media | Private/quarantined object storage with separately published approved review media | Durable uploads across API instances; validation and moderation before public use. |
| Payments | COD plus a merchant-approved local hosted payment provider | Provider owns sensitive payment entry; server verifies settlement. [Feasibility](07-payment-mobile-feasibility.md) |
| Mobile | Proposed React Native with Expo and TypeScript after the web pilot | Android/iOS apps consume the same API. Share contracts and selected logic; screens/auth/storage still need device-specific work. |
| Localization | Confirmed French default; Arabic and English options across all surfaces | Storefront and admin use typed frontend messages, localized catalog names, Arabic RTL and locale-neutral domain codes. Mobile/checkout/notifications follow their respective release slices. [Design](11-localization.md) |
| Delivery | Managed Linux/container hosting with private managed PostgreSQL | Reproducible deployments, controlled scaling, backups and monitoring. Provider/budget selection is pending. |

SQL is a query language; PostgreSQL is the database engine. Laravel and Symfony are valid alternatives, but the confirmed backend is ASP.NET Core. Do not introduce microservices for the initial shop: one deployable modular application makes transactions and operational ownership easier.

## Implemented runtime boundary

```mermaid
flowchart LR
  Storefront[Localized storefront] --> Public[Catalog / guest quote API]
  Staff[Localized admin web] --> Auth[Cookie session + role + CSRF]
  Auth --> Manage[Users / products / manual COD orders / staff reviews]
  Public --> DB[(PostgreSQL runtime 002)]
  Manage --> DB
  Manage --> Audit[Mutation metadata audit]
  Audit --> DB
```

`/admin/` is a separate staff surface. Cookie sessions expire after 30 minutes; HttpOnly/SameSite protection and Secure cookies outside local Development prevent browser script access and insecure production transport. Every request revalidates the stored user role, active/archive state and authentication version, so password/permission changes revoke existing sessions. Login and all mutations require antiforgery proof; login is rate limited. Bootstrap credentials and persistent data-protection keys come from server configuration, without a default password.

Management writes use parameterized Npgsql commands and a transaction-scoped database lock, then validate expected versions and commit the mutation with audit metadata. Deletes archive records; restoration keeps identifiers/history. Packed order contacts/items/prices cannot be rewritten. Only cancelled unpaid orders may be archived; delivery requires delivery confirmation and COD collection confirmation. Reviews are administrative entries requiring a delivered paid purchased SKU and retaining server-controlled provenance. These safeguards do not constitute carrier/payment-provider integration.

The runtime serializes validated typed DTOs into four JSONB tables rather than accepting arbitrary documents. Password hashes/authentication versions are separate user columns. Audit contains actor/entity/action/version/time, excluding contacts and sensitive payloads. No customer PAN/CVV, bank credentials or payment-token fields exist in management storage/contracts. Lists are limited to 500 records and summary counts are database aggregates. This compact pilot needs reviewed migration into the normalized commerce model, pagination and measured performance before a commercial release; the global management-write lock is not a high-throughput design claim.

## System context

The following diagrams describe the target full platform. Providers, couriers, email, workers and customer checkout are not connected by the current pilot.

```mermaid
flowchart LR
  Customer[Guest or account customer] --> Shop[Beauty commerce platform]
  Admin[Admin and support] --> Shop
  Shop --> Pay[Approved payment provider]
  Shop --> Courier[Delivery partner]
  Shop --> Notify[Email service]
  Admin --> Supplier[Exact-product suppliers]
  Reviewer[Scientific content reviewer] --> Shop
```

## Containers and module boundaries

```mermaid
flowchart TB
  Web[TypeScript customer and admin web] --> Edge[HTTPS edge / CDN / load balancer]
  App[Future Android and iOS apps] --> Edge
  Edge --> API[ASP.NET Core API]
  API --> DB[(Private PostgreSQL)]
  API --> Files[Object storage / media quarantine]
  API --> PSP[Hosted payment provider]
  Worker[Background worker] --> DB
  Worker --> Mail[Email / notifications]
  Worker --> PSP
  API --> Metrics[Redacted logs / metrics / alerts]
  Worker --> Metrics
```

| Module | Owns | Important boundary |
|---|---|---|
| Identity | Accounts, sessions, roles, guest ownership proofs | Admin access requires server authorization; customer IDs are derived from authentication. |
| Catalog | Products, exact variants, brands/categories, sourcing estimates | Public read cache is allowed; checkout revalidates current prices and sourcing. |
| Checkout/orders | Required delivery fields, totals, immutable order/item snapshots | Accept one order per scoped idempotency key; no client-supplied price authority. |
| Procurement/fulfillment | Supplier procurement, exact-item verification, packing and shipment history | Admin transitions require verified prerequisites; no silent substitutes. |
| Payments/refunds | Provider attempts, COD evidence, reconciliation and refunds | Browser redirects cannot mark paid. No PAN/CVV or banking passwords enter app storage/logs. |
| Rewards | Wallet, 100-point holds, immutable earned/redemption adjustments | Lock wallet while reserving; commit order and hold together. |
| Reviews/returns | Purchase verification, media moderation, item eligibility and quantities | Enforce order ownership and cumulative quantity/refund limits. |
| Guided assistant | Menu choices and approved evidence/product mappings | No uncontrolled generated medical claims or invented citations. |

Domain code expresses calculations and transition prerequisites. Application services perform authorization, database transactions and idempotency. Infrastructure adapters talk to providers, storage and email. Controllers/endpoints validate transport input and call application services. A predicate receiving `isAdmin` is illustrative domain logic, not an authorization mechanism.

## Language boundary

Supported locale codes are `fr`, `ar` and `en`; French is the default independently of the browser's preferred language. The web client keeps a supported preference in `localStorage` under `skinshop.language` when available and sets `<html lang>` and `dir` (`rtl` for Arabic). `web/i18n.ts` and `web/app.ts` own storefront messages; `web/admin-i18n.ts` and `web/admin.ts` provide staff navigation/editor/status/error text. Presentation switching preserves the cart, stable filter codes and server-calculated amounts; customer-entered contact/review text is not automatically translated.

Catalog reads accept `?lang=fr|ar|en`, falling back to French for missing/unsupported codes. Product names, `areaLabel` and `typeLabel` are presentation fields; exact product IDs and canonical `area`/`type` values remain unchanged. Administrator-edited French/Arabic/English names persist in the runtime catalog. Search examines all three names and known translated care/type labels with accent-insensitive matching. Custom brand/type text retains its entered form pending a richer taxonomy translation model. API error codes are stable and the client translates known codes; arbitrary server diagnostic text must not become the translation contract.

Money stays integer millimes and TND in domain, API and database. Display uses regional `Intl.NumberFormat` conventions with exactly three decimals and Latin digits in this initial design; money/identifiers are direction-isolated in Arabic. Future public-content caches must include locale, and checkout must snapshot the selected communication locale alongside order data. Workers choose a versioned translated notification template from that snapshot. Hosted payment-page languages depend on provider capabilities; the app must request the chosen supported locale where possible without claiming control over provider-owned screens. See [localization](11-localization.md) for future translation data/editorial boundaries.

## Checkout and rewards transaction design

```mermaid
sequenceDiagram
  participant C as Customer
  participant A as API
  participant D as PostgreSQL
  participant P as Payment provider
  participant W as Worker / admin
  C->>A: Submit exact SKUs, quantities, delivery data, optional reward
  A->>D: Begin transaction; lock wallet if reward selected
  A->>D: Validate price, sourcing, minimum, ownership and idempotency
  A->>D: Save snapshots, reserve 100 points, enqueue payment work
  D-->>A: Commit order and reservation
  A-->>C: Order reference and payment pending / COD due
  alt Online payment
    W->>P: Create hosted payment with stable operation key
    P-->>C: Hosted checkout
    P-->>A: Notification or callback
    A->>P: Authenticate and verify payment, amount and TND
    A->>D: Deduplicate and apply verified payment transaction
  end
  W->>D: Source exact items, pack, label and record shipment
  W->>D: Verify delivery and payment
  W->>D: Commit reward debit, award eligible points, mark delivered
  alt Sourcing failure before shipment
    W->>D: Cancel; release active reward hold; queue refund and contact
    W->>P: Refund captured funds using stable operation key
    W->>D: Record verified refund result separately
  end
```

Do not hold a database transaction open during a remote payment call. An outbox and stable provider key let the worker recover from a crash between local commit and provider creation. On callbacks, persist only whitelisted verified fields and deduplicate provider events. If a provider lacks an idempotent creation API, design reconciliation around its documented reference/lookup capabilities before enabling retries.

For 124 points, reserving 100 at accepted checkout displays 24 available immediately. On completion, the reserved points become a posted debit; new earned points are separate. A cancelled uncompleted order releases its hold. An expired hold must also invalidate the associated unpaid discounted checkout; late payment needs reconciliation, not acceptance of an unfunded discount. Protect sequential partial refund calculations by using the current credited earning total for the order.

## Fulfillment state design

```mermaid
stateDiagram-v2
  [*] --> Confirmed
  Confirmed --> Sourcing
  Confirmed --> Packed: Exact items secured and prepared
  Sourcing --> Packed: Exact items secured and prepared
  Packed --> Shipped: Labeled and handed to courier
  Shipped --> OutForDelivery
  Shipped --> Delivered: Delivery and payment confirmed
  OutForDelivery --> Delivered: Delivery and payment confirmed
  Confirmed --> Cancelled
  Sourcing --> Cancelled
  Packed --> Cancelled
  Delivered --> [*]
  Cancelled --> [*]
```

These are the prototype/domain vocabulary. The requirements also describe an optional `pending_confirmation` stage and call Packed `ready_to_ship`. Map these explicitly when choosing the production vocabulary. Payment has a separate state machine. A cancelled order can still have a pending refund. Delivered orders use the return workflow; post-shipment failures require a designed intercept/return path.

## Threat model and verification boundaries

| Boundary / threat | Required control | Verification before pilot |
|---|---|---|
| Customer API → another customer's order | Ownership derived from session or limited guest proof; never an email match | Cross-account and guest-token expiry/replay tests |
| Public user → admin operation | Roles and least privilege, admin MFA, audited reasons | Endpoint authorization tests; customer credentials fail |
| Browser → altered price/reward balance | Load price/wallet from server, validate amounts in transactions | Submitted-price tampering and concurrent reward attempts |
| Provider → fake/replayed payment | Documented authentication, server verification, amount/currency matching, deduplication | Forged callbacks, repeated events, late events and provider timeout recovery |
| Upload → hostile content | Size/type/content validation, quarantine, scanning, safe serving and moderation | Malicious file, metadata/privacy and object-access tests |
| Crash between commit and notification/refund | Durable outbox, bounded retry, idempotent consumer and reconciliation | Kill/restart worker at each commit/call boundary |
| Source/config → credential exposure | Secret manager, separate environments, redacted logs | Repository/log scans and credential rotation exercise |

Use [OWASP ASVS](https://owasp.org/projects/asvs) as a production verification baseline. The current pilot implements management authorization, CSRF, bounded input, protected cookies and audit; remaining controls and production verification remain release requirements. [Deployment and maintenance](06-deployment-maintenance.md) describes capacity and incident handling.

## Current API and planned contracts

Implemented local endpoints:

| Method | Route | Behavior |
|---|---|---|
| GET | `/health/live` | Process-level prototype status |
| GET | `/api/catalog?q=&brand=&area=&type=&lang=` | Active database products with localized names, images, search and intersecting filters; bounded to 500, no pagination yet |
| POST | `/api/quotes` | Server database prices, quantities, after-discount minimum and delivery; optional reward from the authenticated customer wallet; no purchase |
| GET/POST | `/api/admin/session`, `/api/admin/login`, `/api/admin/logout` | Session/CSRF issuance and cookie sign-in/out; login/logout are POST and protected against CSRF |
| GET | `/api/admin/summary`, `/api/admin/audit` | Administrator-only aggregate counts and mutation metadata |
| GET/POST/PUT/DELETE | `/api/admin/{users,products,orders,reviews}` and resource IDs | Administrator-only list/create/versioned edit/archive; POST `/{id}/restore` restores with expected version |

Quote input contains `items: [{productId, quantity}]` and optional `activateReward`. A separate authenticated customer session and server wallet authorize rewards; staff authentication or submitted balances do not. Quotes return current authoritative item prices and one 8.000 TND delivery fee, waived from 100.000 TND merchandise after discount under the provisional basis. The 10.000 TND minimum is checked after discounts excluding delivery. A quote creates no order or points debit. Account checkout checks the reviewed identity/amounts and atomically accepts the order plus optional 100-point redemption; paid delivery and whole unpaid cancellation settle unique earning/restoration events. Partial-item cancellation/refunds and two-day sourcing enforcement still require separate transactional implementation. [Delivery pricing](12-delivery-pricing.md), [account contracts](16-customer-accounts-rewards-quantities.md)

Planned routes include versioned catalog/detail/variants, customer identity/recovery, checkout/orders, hosted-payment initiation/verification, account rewards, customer-owned reviews/media, returns, detailed procurement/refunds and a menu assistant. Manual admin COD orders are separate from these customer checkout routes. Specify reviewed OpenAPI contracts and refine error codes, pagination, ownership, idempotency and concurrency before commercial clients depend on them.

## Sourcing and refund milestone — 2026-10-12

[Milestone 18](18-sourcing-cancellations-refunds.md) adds per-item sourcing, a 48-calendar-hour staff flag, partial cancellation with retained delivery/minimum exception and protected customer agreement, paid external-reimbursement records, cumulative point adjustments and a signed negative wallet. Original accepted economics remain immutable. Customer reference alone grants no access. UUID/version/CSRF/ownership guards and atomic applied-or-closed recovery protect repeated operations. External money movement, customer return eligibility, notifications, carrier evidence and production capacity remain outside this local slice.