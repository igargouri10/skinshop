# SkinShop — software engineering project

> **Status: pilot, not a live store.** It runs locally with synthetic data. Cash on delivery is the only payment method. Online payments, live email delivery, returns, hosting and production security, load and backup checks are still open. See [Testing](docs/05-testing.md) for what is verified.

**Summary**

- **Problem:** a Tunisia-only beauty and personal care shop needs a storefront, cash-on-delivery checkout, customer accounts with rewards, and a staff admin to run orders.
- **Stack:** TypeScript frontend (`web/`), ASP.NET Core API (`src/SkinShop.Api`), PostgreSQL via Npgsql, optional Resend email, Docker/Compose staging package.
- **Server-side price recompute:** the client never sets prices; quotes and orders are priced on the server from active database products.
- **Idempotent checkout:** retried placement requests do not create duplicate orders; rewards are deducted in the same transaction as acceptance.
- **CSRF protection:** antiforgery tokens on staff and checkout mutations, with separate strict same-site cookies for customers and staff.
- **Rate limits:** per-IP limits on login, account, mail and checkout routes, plus a per-account failed-login lockout.
- **Status:** a local PostgreSQL-backed pilot and staging package, not a commercial launch (see below).

```mermaid
flowchart LR
    Browser["Browser<br/>TypeScript frontend"] -->|HTTPS JSON + CSRF| API["ASP.NET Core API<br/>SkinShop.Api"]
    API -->|Npgsql| DB[("PostgreSQL")]
    API -->|durable outbox| Worker["Mail worker<br/>(hosted service)"]
    Worker -->|Resend API or local inbox| Mail["Account email"]
    Worker --> DB
    subgraph Deploy["Docker / Compose deployment"]
        API
        Worker
    end
```

This workspace starts the development lifecycle for a Tunisia-only beauty and personal care shop. Confirmed choices: **TypeScript frontend, ASP.NET Core backend, PostgreSQL, TND, French as the default language with Arabic and English options, optional 10% rewards costing 100 points** (124 available points become 24 at checkout). Delivery is **8.000 TND separately charged once per order**, free for orders of **100.000 TND or more**. The current interpretation checks that free-delivery threshold on merchandise after discounts, pending confirmation. The **10.000 TND minimum is confirmed after discounts**, excluding delivery. Nationwide coverage, a two-day sourcing limit, 28.500 TND → 29 points, restoration of redeemed points on full cancellation and removal of refunded earned points are recorded in [business policy decisions](docs/14-business-policy-decisions.md).

The current deliverable is a **planning/design foundation plus a local PostgreSQL-backed storefront and admin pilot**, not a commercial launch. The storefront supports discovery, quantities, guest/account COD checkout and transactional rewards. Customers verify their email, recover access and view their own orders/points. Staff manage users/products/orders and staff-entered reviews through protected versioned operations. Item sourcing, partial cancellation, protected customer agreement, external reimbursement records and signed refund-point adjustments now have a local workflow. Verification/recovery messages use a private local inbox in Development; a Resend adapter and Docker staging package are prepared. French, Arabic RTL and English are supported. Online payments, live email/provider validation, customer return requests and commercial release controls remain open.

## Project documents

| Document | Contents |
|---|---|
| [Project plan](docs/01-project-plan.md) | Scope, stakeholders, lifecycle phases/gates, releases, backlog, risks |
| [Requirements](docs/02-requirements.md) | Business/functional/nonfunctional requirements, acceptance criteria, implementation scope and decisions |
| [Architecture](docs/03-architecture.md) | Selected stack, system/module diagrams, checkout sequence, fulfillment states, threat model and API direction |
| [Data model](docs/04-data-model.md) | Table dictionary, money/reward transactions, procurement, returns/reviews, guest ownership and reliability |
| [Testing](docs/05-testing.md) | Executed checks, traceability, limitations and the production verification plan |
| [Deployment and maintenance](docs/06-deployment-maintenance.md) | Hosting, 1,000-user capacity questions, security, recovery, reproducible releases and operations |
| [Payment and mobile feasibility](docs/07-payment-mobile-feasibility.md) | Official-source findings for Tunisia, local gateways, card networks and Android/iOS distribution |
| [Guided assistant](docs/08-guided-assistant.md) | Menu-based guidance, evidence review, product claim boundaries and tests |
| [Source register](docs/09-source-register.md) | Official payment/mobile sources checked 2026-10-08 |
| [Storefront design](docs/10-storefront-design.md) | Ulta Beauty-inspired visual direction, original demo product images and responsive shopping bag UI |
| [Localization](docs/11-localization.md) | Confirmed French/Arabic/English scope, storefront/admin localization, RTL, translated catalog and future mobile/notification content |
| [Delivery pricing](docs/12-delivery-pricing.md) | Separate 8 TND order delivery, free delivery threshold, minimum/discount examples and future price snapshots |
| [Admin management](docs/13-admin-management.md) | Staff login, financial privacy, users/products/orders/reviews CRUD, archival, audit, concurrency and workflow safeguards |
| [Business policy decisions](docs/14-business-policy-decisions.md) | Confirmed decisions, remaining ambiguities and proposals for split shipments, pricing, payments and returns |
| [Guest checkout milestone](docs/15-guest-checkout.md) | Requirements, sequence diagram, API/ownership/retry design, test evidence and remaining release gates |
| [Accounts, rewards and quantities](docs/16-customer-accounts-rewards-quantities.md) | Acceptance criteria, account ownership, transactional points, quantity behavior and verification |
| [Email verification and recovery](docs/17-email-verification-password-recovery.md) | Requirements, security diagram, expiring single-use links, private local delivery and test evidence |
| [Sourcing, cancellations and refunds](docs/18-sourcing-cancellations-refunds.md) | Approved partial-order rules, per-item sourcing, protected customer decisions, external reimbursement records and signed points |
| [Docker staging and email](docs/19-staging-release.md) | Resend transport, leased retries, immutable release packaging, controlled migrations, production configuration and staging operations |
| [Runtime schema](database/002_admin_runtime.sql) | Management/audit, checkout ownership/recovery, accepted loyalty context and append-only point events |
| [ER diagram](docs/diagrams/data-model.mmd) / [SQL draft](database/001_initial_schema.sql) | Proposed relational design; SQL is for an empty disposable database |

Mermaid diagrams cover the proposed full platform and current runtime boundary. The 29-table ER diagram and `001` SQL remain the wider normalized commerce draft. The smaller `002` runtime schema supports this management pilot; a reviewed migration must integrate the full checkout/payment/loyalty/return model before commercial use.

## Run locally on macOS/Linux

Required: Node.js 24, npm, `curl`, `make` and a C compiler (Xcode Command Line Tools on macOS). Everything else is installed project-locally under the ignored `.tooling/` folder, never system-wide.

```bash
bash .tooling/dotnet-install.sh --version 10.0.401 --install-dir .tooling/dotnet   # after: curl -fsSL https://dot.net/v1/dotnet-install.sh -o .tooling/dotnet-install.sh
npm ci --ignore-scripts
./scripts/start.sh
```

`scripts/setup-local.sh` mirrors `setup-local.ps1`: it downloads the official PostgreSQL 18.6 source archive, checks its pinned SHA-256, builds it into `.tooling/postgresql/pgsql` (about one minute; no official macOS binary zip exists), creates the random admin/database credentials in `.tooling/local-development.json`, initializes the cluster and listens on 127.0.0.1 only. `scripts/start.sh` uses the same environment variable names as `start.ps1` and serves http://127.0.0.1:5080/. Stop the database with `.tooling/postgresql/pgsql/bin/pg_ctl -D .tooling/postgres-data stop`. `npm run test:api` works unchanged after setup.

## Tests & CI

[`.github/workflows/verify.yml`](.github/workflows/verify.yml) runs on every push and pull request:

- **application (Windows):** `scripts/verify.ps1`: locked `npm ci`, TypeScript check and build, localization checks, the C# domain check suite, a locked API restore/build, the embedded-PostgreSQL schema checks, the API smoke suites against a disposable PostgreSQL database, and published Production-mode checks. The staged release is uploaded as an artifact.
- **container (Ubuntu):** builds the pinned Linux Docker image, validates the staging Compose file and runs `tests/container-smoke.mjs` (Linux startup and isolated database end to end).
- **supply-chain (Ubuntu):** `dotnet list package --vulnerable --include-transitive` (fails on findings), `npm audit --omit=dev --audit-level=high` and gitleaks secret scanning.

Dependabot proposes weekly NuGet, npm and GitHub Actions updates. Detailed results and limits are in the [test report](docs/05-testing.md); deployment is covered in [staging release](docs/19-staging-release.md) and [deployment and maintenance](docs/06-deployment-maintenance.md).

## Run locally on Windows

Required: Node.js 24 (tested with 24.14.1), npm, .NET SDK **10.0.401**, and PostgreSQL. An ignored SDK is available in `.tooling/dotnet`; scripts use it if present and otherwise use `dotnet` from PATH. The local setup script provisions pinned PostgreSQL 18.6 binaries/data under `.tooling`, restricted to loopback. These tools and local data are not committed or system-wide installations.

```powershell
npm.cmd ci --ignore-scripts
.\scripts\start.ps1
```

Open the [storefront](http://127.0.0.1:5080/) or [admin page](http://127.0.0.1:5080/admin/). `start.ps1` prepares the local database/configuration and builds TypeScript and the API before starting it. Use Ctrl+C to stop the API. PostgreSQL data persists under `.tooling/postgres-data`; restarting the API does not reset management records.

The generated administrator email/password and database configuration are in ignored [.tooling/local-development.json](.tooling/local-development.json). Do not deploy or commit this file. The API requires database/admin credentials, persistent Data Protection keys and explicit account-mail configuration. `start.ps1` sets `SkinShop__AccountMailMode=local`, a private `.tooling/account-mail` folder and the trusted loopback `SkinShop__PublicBaseUrl`. Registration/verification/recovery messages are JSON files there; open the matching local message and copy its `actionUrl` into the browser. The fragment is cleared on arrival; explicitly confirm verification or enter/confirm a new password. No inbox or token is exposed through a web API. Existing accounts also require email verification; purchase history/points are retained. Staging/Production requires Resend configuration, trusted HTTPS/proxy/host settings, encrypted persistent authentication keys and an explicitly migrated database. See [staging setup](docs/19-staging-release.md); live hosting/provider verification and commercial release gates remain open.

```powershell
./scripts/verify.ps1
```

This builds the web/API, runs the executable C# domain check suite, tests the normalized draft with embedded PostgreSQL and exercises a temporary API against a disposable real PostgreSQL database. `npm.cmd run test:api` includes **37 public checks, 62 admin groups, 28 guest groups, 30 account/reward groups, 23 verification/recovery groups and 24 sourcing/refund groups**, with historical-price preservation and controlled API restarts. Six localization checks include account action and order-tracking pages. Results are in [the test report](docs/05-testing.md). Tests use synthetic credentials and separate private inboxes; they must not run against live data. The C# suite remains a console assertion runner; standard `dotnet test` discovery is not configured yet.

### Run on macOS or Linux

The helper scripts are PowerShell and provision tooling under `.tooling`. With PowerShell 7 (`pwsh`) they may work, but this is untested. Without them, run the steps manually. Required: Node.js 24, .NET SDK 10.0.401 and a PostgreSQL server you control (use a disposable database).

```bash
npm ci --ignore-scripts
npm run check:web && npm run build:web && npm run test:i18n && npm run test:schema
dotnet restore src/SkinShop.Api --configfile NuGet.Config --locked-mode
dotnet build src/SkinShop.Api --no-restore
dotnet run --project tests/SkinShop.Domain.Tests
```

To run the API itself, set `ConnectionStrings__SkinShop`, `SkinShop__AdminEmail`, `SkinShop__AdminPassword` (14 to 128 characters), `SkinShop__DataProtectionPath`, `SkinShop__AccountMailMode=local`, `SkinShop__AccountMailDirectory` (a private folder) and a loopback `SkinShop__PublicBaseUrl`, with `ASPNETCORE_ENVIRONMENT=Development`. Compare with what `scripts/start.ps1` sets. The Linux container path is exercised in CI with `docker build` and `node tests/container-smoke.mjs`.

Public API routes: `GET /api/catalog`, `POST /api/quotes`, `GET /health/live`, plus checkout session/placement/owned receipt/recovery routes described in [guest checkout](docs/15-guest-checkout.md). Catalog and quotes use active database products and server-owned prices. Quotes itemize one separate 8.000 TND delivery fee, waived at the provisional 100.000 TND net-merchandise threshold. Account routes under `/api/account` provide session, register/login/logout, own wallet/ledger and own orders. Customer and staff cookies are separate. Only the authenticated server wallet can authorize an optional reward; checkout checks reviewed identity and deducts points in the same transaction as acceptance. Guest checkout stays available and earns no points. COD is the only implemented payment method.

Staff API routes under `/api/admin` include session/login/logout, summary/audit and CRUD for users, products, orders and reviews. Every private operation checks the administrator role; mutations also require CSRF proof. Password hashes and customer card/banking/payment-token details are never exposed. Delete archives and preserves history. Packed order contacts/items/prices are protected, delivered requires delivery and COD payment confirmation, and paid/delivered orders cannot be erased through this interface.

## Current verification and next slice

Completed locally **2026-10-12**: item sourcing, 48-hour staff overdue flags, unavailable-quantity cancellation, protected guest/member approval of remaining items, retained delivery/minimum exception, external reimbursement records and signed refund points. **204 API/integration groups, 56 domain checks, 18 draft-schema checks and 6 language checks passed**, including restart persistence and duplicate/concurrent operation protection. Browser verification covered a 48.500 → 26.500 TND synthetic partial order, customer approval, exact-item sourcing/packing and French/English/Arabic phone tracking. Try [admin](http://127.0.0.1:5080/admin/) → order → **Approvisionnement et remboursements**, or [customer tracking](http://127.0.0.1:5080/order-tracking.html). [Requirements/design/evidence](docs/18-sourcing-cancellations-refunds.md), [screenshot](artifacts/sourcing-fr-approved.png). Money reimbursement remains external; no gateway transfer is connected.

Completed locally **2026-10-12**: verification/resend, forgot-password, explicit password-reset page, hashed expiring single-use links, protected durable mail outbox and session revocation. Unverified accounts can open their profile but cannot access wallet/orders/account checkout; guest access stays available. Staff cannot forge verification, and an email change clears it. **180 API/integration checks and five localization checks passed**, with strict TypeScript/API builds and persistence checks. Browser checks covered registration → private inbox → explicit verification → sign-in/unlocked account, generic recovery request, translated reset form/empty-field validation and Arabic phone layout. Reset completion/concurrency/old-password denial were verified through the API suite, not by changing a user's password in the browser. [Milestone design/evidence](docs/17-email-verification-password-recovery.md), [verification screenshot](artifacts/security-fr-verified.png).

Completed **2026-10-10**: product and cart minus/plus controls, direct quantity entry (1–100), whole-line removal, customer registration/login/logout, own order history/wallet and atomic rewards. Browser verification covered quote invalidation, numeric bounds, a 100 TND account order, simulated paid delivery earning 100 points, a second 10% reward order at 98 TND including delivery, and cancellation restoring the 100 points. French/English/Arabic accounts and Arabic RTL at 390px passed the recorded smoke checks. [Quantity screenshot](artifacts/quantities-fr-bag.png), [wallet screenshot](artifacts/account-fr-restored.png), [requirements/design/evidence](docs/16-customer-accounts-rewards-quantities.md). API suites passed **37 public, 62 admin, 28 guest and 30 account/reward groups**, with restart persistence; strict frontend/backend builds and four localization checks passed. All browser orders in this milestone were labelled synthetic; no real payment or shipment occurred.

Fresh browser verification confirms the separate delivery fee and total in French/English, free delivery at exactly 100 TND in Arabic, the minimum excluding shipping, Arabic RTL at phone width and the admin product/order pricing display. [Pricing screenshot](artifacts/delivery-fr-bag.png) and [detailed evidence](docs/05-testing.md). Earlier broader CRUD observations remain historical; the current pricing flow has now been checked directly.

Guest COD checkout is now verified from bag through contact details/review to confirmation and the staff dashboard. Try: add products → calculate total → continue as guest → enter delivery details → review → confirm COD. [Confirmation](artifacts/checkout-fr-confirmation.jpg), [admin evidence](artifacts/checkout-admin-order.jpg), and [milestone record](docs/15-guest-checkout.md). Latest checkout checks passed: **28 guest groups, 62 admin groups, 37 public API checks, 4 localization checks and restart recovery**. The labelled synthetic browser order is retained for inspection; no real payment or shipment was made.

Verification completed **2026-10-09** after the separate-delivery change: **37 API/static-file checks, 62 admin integration check groups, synthetic legacy-order preservation, restart persistence, 4 localization checks, 55 domain checks and 18 embedded PostgreSQL draft-schema checks passed**. C# and strict TypeScript builds passed without warnings/errors. Earlier browser checks covered staff login/session renewal, product creation/edit/archive/restore, new storefront filters and price updates, customer creation/edit/archive, multi-item manual order creation and protected status changes, review eligibility, and French/Arabic/English responsive layouts; fresh delivery-browser evidence is described above. Details and limits are in [the test report](docs/05-testing.md). These results do not prove production capacity, gateway settlement, backup restoration or financial correctness under concurrent commerce requests.

Next implement customer return requests and eligibility/inspection using reviewed terms, then connect an approved payment/refund and notification provider. Reviewed commerce migrations, exact variants, carrier evidence, external mail/retention and signed-in credential changes remain open. Customer-owned reviews/media, production operational checks and store apps also follow. Staff-created reviews retain their administrative source.

Confirmed on 2026-10-12: partial cancellation keeps accepted delivery, permits a retained order below 10 TND and requires customer agreement; sourcing uses 48 calendar hours from confirmation with a staff flag; already-spent refunded points use a negative wallet repaid by future earning. Still review the free-delivery threshold basis, generalized point earning, tax/carrier arrangements, payment timing and return terms. External reimbursement recording does not transfer money. Accepted historical prices remain unchanged. Commercial translations and remaining workflows still need implementation and review.

The source is now stored in the private GitHub repository https://github.com/igargouri10/skinshop with the verification workflow. Render and Resend accounts have been opened; hosting resources, live mail credentials, app-store listings and a public deployment are not yet configured. Render still needs authorized access to the private repository.
