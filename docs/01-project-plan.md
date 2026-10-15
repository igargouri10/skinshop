# Beauty and personal care commerce — project plan

Status: **Draft for review**. This plan starts the software development lifecycle; it does not represent a completed, deployed, or production approved platform.

Local vertical-slice progress through 2026-10-12: discovery/cart/pricing/admin management, guest/account COD, rewards/quantities and [email verification/password recovery](17-email-verification-password-recovery.md) have requirements, design, implementation and recorded checks. Next is the reviewed commerce migration and line-level sourcing/cancellation/refund slice. Full R1/R2 and deployment/maintenance gates remain open, including real mail delivery, approved refund/payment policies and production identity/operations assessment.

## 1. Purpose and success criteria

Build a Tunisia focused beauty and personal care shop where customers can discover products, order as guests or account holders, pay through an approved provider or cash on delivery, track fulfillment, submit verified reviews, and request eligible returns. Account holders earn optional loyalty rewards. Administrators manage a catalog and procure the exact ordered products from suppliers before arranging delivery. A guided assistant can help customers select products using curated, reviewed scientific evidence.

Success means that the shop completes a trustworthy order journey: a customer sees an honest sourcing estimate, places a valid order, receives accurate status updates, receives the exact item, and can obtain support or a permitted return. Prices, payments, refunds, rewards, and inventory claims must remain consistent during retries, concurrent requests, and failures.

The user confirmed Tunisia only, TND, ASP.NET Core with PostgreSQL, French as the default language with Arabic and English options throughout the platform, and consumption of 100 points when activating the 10% reward. On 2026-10-09, the earlier included-delivery policy was replaced by separate **8.000 TND once-per-order delivery**, free at **100.000 TND**, with nationwide Tunisian coverage and a minimum of **10.000 TND after discounts**, excluding delivery. The free-delivery threshold basis is provisionally net merchandise after discounts. The user also confirmed two days to source, item-level cancellation/refund for unavailable products, 28.500 TND → 29 points, restoring redeemed points on full cancellation and reversing earned points after refunds. [Business decisions](14-business-policy-decisions.md) distinguish these confirmations from unresolved mechanics and recommendations. Carrier arrangements, tax, legal terms and provider contracts remain to resolve. [Delivery pricing](12-delivery-pricing.md) and [localization design](11-localization.md) cover the implemented slice and future flows.

## 2. Scope and release strategy

Use short iterations within a documented lifecycle. Complete an agreed baseline for each phase, then revisit earlier artifacts when a later discovery changes a requirement. Record those changes rather than treating a first draft as immutable.

| Release | Intended outcome | Scope | Entry and exit conditions |
|---|---|---|---|
| R0 — planning and specification | Agree what to build and what needs investigation | Project charter, requirements, business rules, risk register, open decisions, initial diagrams and data model | Exit when core rules and acceptance criteria are reviewed; unresolved items have an owner and a disposition |
| R1 — working local prototype | Demonstrate the order workflow safely | French-default storefront with Arabic/English options; catalog and filters, cart, guest/account checkout, TND calculations, customer details, admin procurement and status workflow, rewards rules, simulated provider payments, support details | Exit after demonstrable flows and relevant automated checks, including each implemented language and Arabic RTL; use sample data and sandbox payments |
| R2 — controlled web pilot | Operate a small real shop | Approved payment integration(s), cash on delivery, delivery/refund procedures, verified reviews, return requests, support, monitoring, backups and restore, legal/privacy content, production security and load validation | Exit after deployment checklist and operational review; launch size follows measured capacity and provider approval |
| R3 — guided advice and mobile | Extend approved journeys | Reviewed menu driven evidence assistant; Android and iOS app approach selected after web validation; store distribution and device tests | Exit after evidence review and device/store requirements are satisfied |
| R4 — ongoing improvement | Sustain and grow the service | Supplier integrations, shipping automation, improved search, additional languages/markets beyond confirmed French/Arabic/English, capacity tuning, fraud controls based on real need | Prioritize from operational evidence and customer feedback |

The user's requested features are the product backlog. Staging them into releases controls delivery risk; it does not remove them from scope. The guided assistant may ship earlier if its editorial and scientific review process is ready. A PWA can improve the web experience, but does not by itself satisfy publication in both app stores.

## 3. Stakeholders and responsibilities

| Role | Responsibility |
|---|---|
| Product owner / shop owner | Approve scope, pricing, sourcing policy, rewards, returns, shipping, and launch readiness |
| Customers, including guests | Validate discovery, checkout, status, review, return, and accessibility journeys |
| Administrators / procurement operators | Maintain exact product variants, source items, record status changes, and resolve sourcing failures |
| Customer support | Handle customer contact, refunds, delivery issues, and return requests |
| Engineering | Architecture, implementation, tests, security controls, reproducible builds, and deployment |
| QA / release reviewer | Acceptance evidence, regression checks, concurrency and failure scenarios |
| Operations owner | Alerts, incident response, backups, restore exercises, provider reconciliation, and maintenance |
| Payment and delivery partners | Contracted payment/refund capabilities and verified delivery/payment evidence |
| Scientific / qualified content reviewer | Approve assistant claims, evidence, contraindications, referral boundaries, and review schedule |
| Legal / privacy adviser | Validate applicable commerce, privacy, return, payment, tax, and consumer disclosures |

One person may perform several roles initially. Production still requires an identified owner for each operational duty.

## 4. Lifecycle deliverables and phase gates

| Phase | Main activities | Required artifacts | Gate before progressing |
|---|---|---|---|
| Planning | Define goals, stakeholders, scope, releases, dependencies, risks, and budget constraints | This plan, backlog, risk register, decision log | Product owner accepts the initial scope and assigns unresolved decisions |
| Requirement analysis | Define customer/admin journeys, edge cases, money/reward rules, eligibility, and service targets | Requirements specification, acceptance criteria, glossary, traceability | Review and resolve blockers for the next release, particularly minimum order, reward accrual, sourcing/payment timing, returns, and provider feasibility |
| Design | Define boundaries, schema, interfaces, state transitions, security and failure handling | System context/container diagrams, ER diagram, use cases, checkout and refund sequences, state diagrams, API contract, wireframes, threat model, architecture decisions | A design walkthrough shows how each P0 requirement is met and how duplicate requests, concurrency, failures, and unauthorized access are handled |
| Coding | Implement small vertical slices with migrations, code review, and automated checks | Source code, migrations, seed data, configuration example, API implementation, reproducible setup guide | Each slice meets its acceptance criteria; secrets and production data are excluded from source control |
| Testing | Verify behavior, integration, authorization, performance, accessibility, and recovery | Test plan, test cases/results, defect log, load report, restore evidence, release checklist | No unresolved critical defects; required acceptance, security, load and restore checks pass for the target environment |
| Deployment | Build versioned artifacts, provision approved infrastructure, run migrations, deploy, verify, and support rollback | CI/CD workflow, environment manifest, infrastructure configuration, migration/rollback procedure, runbooks | Provider approval and production configuration exist; smoke checks, monitoring, support, backup and rollback are ready |
| Maintenance | Monitor service, reconcile money, patch dependencies, review evidence, restore data, and refine backlog | Incident records, patch/change log, maintenance schedule, capacity trends, evidence review log | Recurring reviews occur; changes re-enter relevant requirement/design/test gates |

## 5. Technology decision

The user selected a TypeScript frontend, ASP.NET Core backend and PostgreSQL database. React/Next.js and a supported .NET release (proposed .NET 10) remain implementation proposals. Treat the backend as a modular monolith initially: separate catalog, ordering, payments, rewards, reviews/returns, identity, and admin responsibilities within one deployable backend. This reduces early operational complexity while preserving clear boundaries.

Use the confirmed ASP.NET Core/PostgreSQL choice for the foundation. Database and runtime versions should be pinned after compatibility and support are verified. Record later technology changes in an architecture decision rather than silently switching frameworks.

Store images and approved review media in object storage, not in database rows. Introduce background jobs for reliable provider events, notifications, and media processing. Choose a managed database, deployment service, object storage, and email provider through an architecture decision before production. Redis, a separate search engine, and microservices are later choices driven by measured need.

Mobile proposal: deliver a responsive web experience first, then choose a React Native/Expo app or another reviewed approach that reuses the backend API. Sharing TypeScript models and business validation does not guarantee that every web UI component can be reused in a native app.

## 6. Prioritized implementation backlog

| Priority | Work package | Dependencies | Evidence of completion |
|---|---|---|---|
| P0 | Approve monetary, sourcing, shipping, cancellation, returns, and reward rules | Product owner decisions | Reviewed business rule table and examples |
| P0 | Validate local payment options and merchant eligibility | Provider documentation/contract, business registration details | Feasibility record covering TND, settlement, hosted checkout, callbacks, refunds, fees, and onboarding |
| P0 | Catalog and honest sourcing availability | Product/variant model, pricing policy | Search/filter/product acceptance criteria pass |
| P0 | French-default platform with Arabic and English options | Translation dictionaries, catalog/content translations, RTL layout and locale contract | Every implemented core journey switches languages without changing cart, money, identifiers or authorization; Arabic layout and fallback pass |
| P0 | Guest/account checkout and secure order ownership | Identity design, shipping rules | Checkout succeeds and an unrelated person cannot view or change the order |
| P0 | Order, payment, procurement, and refund workflow | Payment interface, state design | Duplicate, delayed, failed, and concurrent events produce consistent results |
| P0 | Admin interface and audit trail | Role permissions, order workflow | Only authorized staff perform allowed changes; changes are attributable |
| P0 | Optional loyalty redemption and ledger | Approved money rules | Award, reserve, spend, cancel, and refund scenarios pass |
| P0 | Test/deploy/operate foundation | Hosting decisions | Reproducible setup, CI, monitoring, backup restore and rollback evidence |
| P1 | Verified reviews and safe media | Order completion, proof of ownership, storage | Buyer-only review access and media validation pass |
| P1 | Eligible return workflow | Approved return policy, fulfillment/payment states | Request, approval/rejection, receipt and refund paths pass |
| P1 | Customer email/status notifications | Email provider and templates | Retry-safe notifications and secure guest links work |
| P1 | Guided evidence assistant | Approved content and review owner | Every reachable recommendation maps to reviewed content and evidence |
| P1 | Android/iOS distribution | Mobile architecture, store accounts, privacy disclosures | Device testing and store approval evidence |
| P2 | Supplier/shipping integrations and scaling improvements | Pilot data, partner APIs | Measured benefit and regression evidence |

P0 means essential to safely demonstrate or launch the core shop; a local prototype may use explicit simulated integrations. P1 means a requested feature staged after the core dependency is ready. P2 means an enhancement proposed for later review.

## 7. Risk register

| ID | Risk | Effect | Mitigation / release condition | Owner |
|---|---|---|---|---|
| RISK001 | Ordered exact SKU cannot be sourced, or supplier price changes | Cancellation, margin loss, disappointed customers | Record supplier lead time and exact variant; disclose sourcing; confirm cancellation deadline, price policy, and refund process | Product owner / procurement |
| RISK002 | A requested payment brand/provider is unavailable to this merchant or cannot meet refund requirements | Checkout cannot go live as described | Verify actual merchant eligibility and capabilities; ship only approved methods and COD policy | Product owner / engineering |
| RISK003 | Duplicate callback, retry, or concurrent redemption | Duplicate orders/refunds or incorrect points | Idempotency keys, transactions, authenticated callbacks, event deduplication, reward reservation and reconciliation tests | Engineering |
| RISK004 | Payment succeeds while the shop is unavailable | Customer charged without visible order | Persist order/payment intent before redirect, reconcile provider records, process retryable events and support recovery | Engineering / operations |
| RISK005 | Account takeover, admin misuse, exposed credentials or customer data | Fraud or privacy incident | Hosted payment entry, least privilege, admin MFA, secure identity, secret management, audit, patching and incident runbook | Engineering / operations |
| RISK006 | Demand exceeds measured capacity | Slow pages or failed checkout | Define representative workload; load test; use caching, pagination, connection limits and horizontal scaling where needed | Engineering / operations |
| RISK007 | Advice is unsupported or unsuitable for a customer's symptoms | Misleading recommendations or harm | Curated menus and approved evidence; qualified review; referral rules; no diagnosis; withdraw stale content | Content reviewer / product owner |
| RISK008 | Return, privacy, tax or refund policy is legally incorrect | Customer disputes or enforcement | Obtain jurisdiction-specific review before publishing policy or taking real orders | Product owner / legal adviser |
| RISK009 | Backup exists but cannot be restored | Prolonged outage/data loss | Test restoration and document recovery ownership, objectives and procedure | Operations |
| RISK010 | Review media is abusive, malicious or privacy sensitive | Unsafe content or exposed information | File validation, private quarantine, moderation, safe rendering, metadata policy and reporting | Engineering / support |
| RISK011 | Scope spans commerce, procurement, science content, and two app stores | Uncontrolled delivery effort | Release slices, decision log, dependency checks, explicit acceptance and change review | Product owner |
| RISK012 | Reward spending followed by returns yields a negative or disputed balance | Financial inconsistencies | Ledger-based adjustments; confirm treatment of already spent earned points and returned discounted orders | Product owner / engineering |

## 8. Working practices and change control

1. Maintain one authoritative requirement ID for each behavior and link it to its design, implementation, and verification.
2. Deliver vertical slices: for example, catalog to cart to guest order to admin confirmation before expanding integrations.
3. Review pull requests with the relevant acceptance criteria and risk scenarios. Keep environments and credentials separate.
4. Record requirement changes with the reason, affected IDs, migration/customer impact, and acceptance changes.
5. Version source, dependency locks, database migrations, configuration templates, build definitions, and deployment instructions. Use environment-specific secret storage.
6. Define “done” as demonstrable behavior plus relevant verification and operational documentation, not merely code written.

No fixed delivery estimate is approved. Estimate after the main decisions, available developer time, provider onboarding, content review, and mobile expectations are known.

## 9. Decisions needed next

The requirement specification contains the complete decision table. Resolve the following first because they affect architecture and checkout:

- Frontend framework, runtime/database versions and developer setup for the confirmed stack.
- Remaining reward rounding/basis/timing and partial cancellation/return mechanics; the 10 TND minimum after discounts is now confirmed.
- Precise clock/enforcement for the confirmed two-day sourcing limit, payment timing, carrier costs/transit promises and unavailable-line cancellation/refund implementation. Nationwide Tunisia and separate order delivery pricing are confirmed; the 100 TND free-delivery threshold basis still needs confirmation.
- Actual payment providers available to the merchant; card networks and processors are different choices.
- Return eligibility, customer identity and guest order access. French default with Arabic/English is confirmed; translation/editorial ownership remains implementation work.
- Pilot capacity/recovery targets and production operating budget.

Remaining decisions can be sequenced into later releases if the unresolved behavior is excluded from that release and recorded clearly.
