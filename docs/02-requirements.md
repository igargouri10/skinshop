# Beauty and personal care commerce — requirements specification

Status: **Draft baseline for review**. User requested behavior is distinguished from proposed interpretation. Proposed rules require review before being treated as production commitments.

Confirmed decisions: ASP.NET Core backend with PostgreSQL, TypeScript frontend, Tunisia only, TND, French as the default language with Arabic and English options across the whole platform, and 100 points consumed for an activated 10% reward (for example, 124 available points become 24). On 2026-10-09, delivery changed to **8.000 TND separately once per order**, free from **100.000 TND**, with nationwide Tunisian coverage; the prior embedded 10 TND unit allowance is superseded. Minimum order value is **10.000 TND after discounts** excluding delivery. Two days to source, unavailable-item cancellation/refund, 28.500 TND → 29 points, full-cancellation reward restoration and earned-point refund reversals are confirmed. [Delivery pricing](12-delivery-pricing.md) and [business decisions](14-business-policy-decisions.md) distinguish implementations, unresolved mechanics and proposed policies. The user also requested an Ulta Beauty-inspired storefront and administrator management of users, orders, products and reviews while excluding customer financial credentials. [The design baseline](10-storefront-design.md), [localization design](11-localization.md) and [admin management record](13-admin-management.md) describe these slices.

The local PostgreSQL pilot implements discovery/quantities, guest/account COD, staff management, transactional rewards and customer email verification/password recovery with private local mail delivery. Separate cookies, CSRF, ownership, versioned CRUD/archive and audit protect these flows. Verified customers access their own orders/wallet; unverified profiles remain restricted. Paid delivery earns once, explicit reward acceptance debits once and unpaid whole cancellation restores once. Staff reviews retain their source. External email delivery, gateway transfers, customer reviews/media, return requests/eligibility and scientific guidance remain future work. Local item sourcing, partial cancellations, customer agreement, external refund records and signed points are implemented in milestone 18. Runtime `002` stays separate from normalized draft `001` and its 29-table ER diagram.

## 1. Product scope

The platform sells beauty, skincare and other personal care products. Customers browse, search by typing, filter by brand and care category, purchase multiple products as guests or account holders, choose an approved payment method, follow order progress, submit verified postpurchase reviews, and request eligible returns. Account holders can earn and optionally spend rewards. A guided menu driven assistant recommends products through reviewed answers backed by scientific evidence. Administrators source the exact ordered products, manage fulfillment, cancel/refund sourcing failures, and verify delivery and payment.

Initially the business has no physical warehouse. “Available” must describe sourcing availability and lead time truthfully. A catalog listing is not proof that stock has been reserved or that a supplier will fulfill an order.

## 2. Vocabulary and actors

| Term | Meaning |
|---|---|
| Product | A catalog item with name, brand, category and description |
| Variant / SKU | The exact purchasable version, including size, make/model/formulation and identifiers where applicable |
| Merchandise subtotal | Sum of item quantity multiplied by the order's recorded product price, before reward discount and excluding separate delivery; tax treatment is pending |
| TND / millime | Order currency is TND; proposed storage unit is an integer millime, with 1 TND = 1,000 millimes |
| Guest | Customer who checks out without creating or signing into an account |
| Account holder | Authenticated customer with an explicit account relationship; eligible for rewards |
| Admin | Authorized operator who manages catalog, procurement, permitted order transitions, reviews, returns and support |
| Fulfillment status | The physical procurement and delivery stage of an order |
| Payment status | Provider/COD monetary state, independent of fulfillment status |
| Reward ledger | Immutable entries recording points earned, reserved, redeemed, released and adjusted |
| Verified purchase review | A review submitted by an owner of a delivered, paid order for the purchased item |
| Evidence item | A recorded scientific source and reviewed explanation supporting an approved assistant claim |

Actors: visitor, guest customer, registered customer, admin/procurement operator, customer support operator, payment provider, delivery partner, and scientific content reviewer. Staff roles may be combined initially, but permission checks must remain explicit.

## 3. Business rules

“Requested” records a rule explicitly stated by the user. “Proposed” records an implementation interpretation or necessary additional policy that has not been approved.

| ID | Rule | Status / verification example |
|---|---|---|
| BR001 | Orders use TND in the confirmed Tunisia only market. Monetary calculations must be deterministic and must not use binary floating point for persisted monetary values. Proposed storage uses integer millimes. | Market/currency confirmed; representation proposed. 10.000 TND is 10,000 millimes. Provider conversion rules require verification. |
| BR002 | Net merchandise after reward/item discounts must be at least 10.000 TND. Separate delivery does not count toward this minimum. | Confirmed after-discount rule. 9.999 fails; 10.000 passes. A 10.000 subtotal with 10% reward becomes 9.000 and is rejected even with 8.000 delivery; tax treatment remains pending. |
| BR003 | Registered customers earn one point per one TND spent. Guests do not earn account rewards. | Requested. Eligible spend, rounding and award timing are proposed in BR004. |
| BR004 | 28.500 TND qualifying spend earns 29 points. Proposed generalization: nearest whole point, half-up, calculated from net merchandise after discounts excluding shipping, awarded after delivery and payment confirmation. | Half-point example confirmed; other rounding/basis/timing remain proposed. The local account wallet implements these provisional defaults: 28.499 → 28, 28.500 → 29, 25.650 → 26, posted once after paid delivery. Local partial cancellation and external reimbursement point adjustments are implemented in milestone 18; actual provider transfers remain open. |
| BR005 | A customer with at least 100 available points may choose a 10% reward for an order; activation is explicit and never automatic. Activating the reward consumes 100 points from available balance. Balances can exceed 100. | Consumption confirmed: 124 available becomes 24 at checkout. One reward per order and its application to eligible merchandise only remain proposed. |
| BR006 | Reserve 100 points atomically when a rewarded order is accepted, immediately reducing spendable balance (124 available becomes 24 available plus 100 reserved). Settle the reservation on paid delivery. A full order cancellation restores the redeemed 100 points; release an active hold or post an idempotent restoration if already committed. | Full-cancellation restoration confirmed. Reservation/settlement mechanics, failure/expiry release and partial-cancellation/full-return reward treatment remain proposed. Two concurrent requests cannot both reserve the same 100 points. A retry after release must revalidate funding. |
| BR007 | Reward discounts use an approved rounding rule, recorded with the order. Proposed: calculate 10% of the eligible merchandise total and round to the nearest millime, with an explicitly defined tie rule. | Pending. Display and provider payment amount must equal the persisted order total. |
| BR008 | Remove corresponding earned points after a refund, including when those points have already been spent. Proposed calculation recomputes the rounded earning from remaining eligible net spend and posts the ledger difference, idempotently. | Reversal and handling already-spent points confirmed; a signed negative balance is confirmed and future earning reduces it without monetary charges. Under proposed rounding, 27.900 reduced to 20.000 changes earned points from 28 to 20. Do not invent a financial repayment obligation. |
| BR009 | Out of stock/special order items may be purchased if sourcing is permitted; disclose delay before checkout. Unavailable products cannot be purchased. Admin may search for at most two days. | Confirmed: 48 calendar hours from order confirmation, with staff overdue flags and no automatic cancellation. Nationwide transit estimates/carrier evidence remain open. |
| BR010 | Procurement must acquire the exact purchased SKU/variant and quantity. An unapproved substitute does not satisfy the order. | Requested exact item; substitution workflow is outside the initial baseline. |
| BR011 | Admin controls fulfillment status after verifying sourcing, packing, labeling and handoff. Delivered requires confirmed delivery and confirmed payment, including collected COD where applicable. | Requested; allowed transition design is specified in section 6. |
| BR012 | If an exact item cannot be sourced within two days, cancel that unavailable line, refund its paid amount where collected, and contact the customer rather than automatically cancelling available items. | Item-level cancellation/refund confirmed. Proposed refund uses the allocated discounted line amount. Retained-order consent, the 48-hour clock, frozen delivery and retained-order minimum exception are confirmed and implemented locally. Split shipments and external notification channels remain open; cancellation and reimbursement are separately recorded actions. |
| BR013 | Checkout requires first name, last name, contact number, email and delivery address for every order, including guests, and supports delivery nationwide in Tunisia. | Required details and nationwide scope confirmed. Address validation, carrier coverage arrangements and contact verification remain pending. |
| BR014 | Reviews require a verified purchase, rating from 1 through 5, optional text, and optional media. | Requested. Proposed: allow after delivery and confirmed payment, with one review per purchased SKU per order, editable by its owner. Limits/moderation pending. |
| BR015 | Return requests are accepted only when the item/order meets the published eligibility policy. | Requested. Time limits, opened cosmetics, seals, damaged goods, shipping costs, and exceptions require product owner/legal review. |
| BR016 | Guest orders use secure proof of ownership; matching an email to an existing account must not automatically expose or attach that order. | Derived security rule. Proposed access is a signed, expiring email link or an equivalent verified mechanism. |
| BR017 | Prices, SKU details, discounts, shipping, and customer delivery data are snapshotted on the order. Later catalog/profile edits cannot alter an accepted order silently. | Derived consistency rule; snapshots remain subject to an approved privacy retention policy. |
| BR018 | Only payment methods actually approved for the merchant and integration may be displayed as available. Never collect or store raw card PAN/CVV or banking credentials in the shop. | Secure checkout requested; implementation uses hosted/provider controlled payment entry. |
| BR019 | The guided assistant accepts predefined selections and returns approved, evidence linked answers; no unrestricted customer text chat is required. | Requested interaction. A generative model is optional and must not create unreviewed claims or unsupported citations. |
| BR020 | Reviews, returns, payment state, and fulfillment state are separate records/workflows linked to the order and items. | Requested review/return tables; separation is a proposed data design rule. |
| BR021 | Product prices exclude delivery. Charge a separate fixed 8.000 TND once per order; delivery is free at 100.000 TND or more of qualifying merchandise. Product quantities never multiply the delivery fee. | Confirmed new policy supersedes the embedded 10 TND unit allowance. The threshold basis is provisionally merchandise after discount. One 18.500 cleanser totals 26.500; two total 45.000. 100.000 qualifying merchandise has zero delivery. Actual carrier costs and transit promises remain operational work. |
| BR022 | Administrators manage users, orders, products and reviews through authorized add/edit/delete functions while excluding customer financial credentials. Preserve operational and purchase history through versioned archival/restoration and audited changes. | Management and financial exclusion requested. Current delete interpretation is recoverable archive; packed/fulfilled order snapshots and delivery/payment prerequisites remain protected, and only cancelled unpaid orders may be archived. Order totals and coarse COD payment state are operational fields; PAN/CVV, banking credentials and payment tokens never enter management DTOs/storage. Staff-entered reviews retain explicit provenance. |

## 4. Functional requirements and acceptance criteria

P0/P1/P2 staging is defined in the project plan. “Derived” marks behavior necessary to make the requested feature consistent or secure. Acceptance criteria are requirements for verification; they are not claims that tests have already passed.

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR001 | P0 | Visitors can browse a paginated product catalog. | Listing shows SKU/product name, brand, image, TND price and sourcing availability; selecting an item opens its detail page. Empty catalog has a useful state. |
| FR002 | P0 | Customers can search by typed text. | Search matches documented product fields, handles empty/no-result queries, and returns bounded paginated results. Exact search matching/ranking behavior is reviewed. |
| FR003 | P0 | Customers can browse categories and combine brand and personal care filters such as skin, hair and face. | Each supported filter changes results consistently; combining filters returns their intersection; filters can be cleared and remain visible. Category taxonomy is configurable. |
| FR004 | P0 | Product detail presents exact purchasable variants. | Brand, name, make/model/formulation, SKU/ID, care category, price, size and relevant descriptions are shown. Selecting a variant controls the SKU added to cart. |
| FR005 | P0 | Detail/cart/checkout disclose normal or extended sourcing and shipping estimates. | A special order can be added where permitted; the added delay is visible before submission. An unavailable SKU is rejected server side even if an old browser page shows it. |
| FR006 | P0 | Customers can add several items, change quantities and remove items in a cart. | Positive permitted quantities persist during the session; subtotals recalculate; checkout revalidates price and availability and makes material changes visible before acceptance. |
| FR007 | P0 | Customers can create an account, sign in/out, and recover account access securely. | New credentials are securely processed; sign-out invalidates the relevant session; recovery tokens are bounded and single use; responses do not expose sensitive account details. Identity method is pending. |
| FR008 | P0 | Guests can complete checkout without logging in or creating an account. | Checkout has a guest path; required fields and consent are collected; a successful guest order does not silently create an account or attach to a matching email's account. |
| FR009 | P0 | Checkout collects first/last name, phone, email and delivery address. | Missing/invalid fields produce usable errors; unsupported delivery regions are rejected; the accepted order contains a delivery snapshot. Client validation is backed by server validation. |
| FR010 | P0 | Checkout enforces the minimum and shows an itemized TND total. | Under/at 10 TND after-discount merchandise follows BR002, excluding shipping. Merchandise, discount, separate 8 TND order shipping (zero from the provisional 100 TND net threshold), applicable tax and total equal stored values. One cleanser quotes 26.500 TND including 8.000 shipping; two quote 45.000 with the same single shipping fee. |
| FR011 | P0 | Checkout offers approved online payment methods and cash on delivery. | Each enabled method uses its approved provider flow; card networks Visa/Mastercard are presented through a supporting processor. Stripe, D17 and Flouci are candidates until merchant/provider feasibility is confirmed. |
| FR012 | P0 | Payment processing persists provider references and handles authenticated asynchronous updates. | Success/cancel/failed/pending states are modeled; browser redirects alone cannot mark payment paid; repeated/delayed events do not duplicate charges, orders or ledger entries. Provider reconciliation can recover missed events. |
| FR013 | P0 | Customers receive an order identifier, confirmation and current fulfillment/payment status. | Confirmation contains purchased items and totals; account users see their own orders; guest proof permits access only to the intended order. Status messages explain sourcing delay or payment pending. |
| FR014 | P0 | Account holders can inspect available, reserved and historical reward points. | Balance equals the ledger; balances over 100 are supported; unrelated accounts cannot inspect another account's reward history. |
| FR015 | P0 | Eligible account holders explicitly activate or decline a reward during checkout. | No automatic activation occurs; insufficient points reject redemption; one reservation cannot fund two orders; total and ledger follow approved BR005–BR007. |
| FR016 | P0 | Rewards are awarded and adjusted through order/payment/return events. | One qualifying delivered paid order awards once; duplicate events award zero additional points; cancellation, definitive payment failure or checkout expiry releases a reservation; retries require valid funding; partial refunds recalculate the earned delta. Unapproved edge policies block affected release flows. |
| FR017 | P0 | Authorized staff access a separate admin interface. | Customer credentials cannot enter admin functions; server side permissions protect each action; proposed staff MFA is enforced in production. |
| FR018 | P0 | Admin lists and inspects submitted orders. | Order detail includes order ID, nullable customer ID, name, phone, email, address, item ID/SKU, brand, name, make, category, recorded price, quantity, totals, payment state and fulfillment state. Guests remain identifiable through order contact data. |
| FR019 | P0 | Admin records exact-item sourcing and preparation. | Staff can record supplier/procurement notes and verification; the ordered SKU snapshot is preserved; no unapproved substitute is recorded as fulfilled. Scope of supplier personal/financial data is minimized. |
| FR020 | P0 | Admin changes fulfillment only through allowed transitions. | Allowed changes include confirmation, preparation, shipped/out for delivery, delivered and cancellation; shipped requires handoff readiness; delivered requires verified delivery and confirmed payment. Invalid or unauthorized transitions fail. |
| FR021 | P0 | Admin cancels unavailable items after the two-day sourcing limit and manages refunds/customer contact. | Reason, operator, clock and affected lines/discounted amounts are recorded. Available lines remain subject to agreed retained-order handling. Collected funds enter a refund workflow; unpaid COD adjusts amount due. Pending/failed refunds are visible and retryable; contact action/status is recorded. Partial cancellation/refunds and deadline enforcement are not implemented by current coarse admin CRUD. |
| FR022 | P0 | Admin can maintain products, variants, brands, categories, prices and sourcing estimates. | Authorized changes affect future shopping; accepted order snapshots remain intact; disabling a product preserves order history. Changes are attributable. |
| FR023 | P1 | Verified customers, including guests with valid ownership proof, submit item reviews. | Rating accepts integers 1–5; text is optional; media is optional; ownership and purchase eligibility are checked server side; no unrelated order owner can submit the review. |
| FR024 | P1 | Review media is validated and moderated before public display. | File type/size/count limits are enforced server side; unapproved media remains private; unsafe HTML/scripts do not execute; rejection/reporting paths exist. Moderation and metadata policies are configured. |
| FR025 | P1 | Product pages show approved reviews and aggregate ratings. | Aggregation includes only published eligible reviews; rating count and average agree with the source records; no-review products show a clear state. |
| FR026 | P1 | Customers can request a return for eligible purchased items. | Request references owned order/item and quantity, reason, and policy version; eligibility is evaluated; denied eligibility explains the published policy; guest proof works. |
| FR027 | P1 | Admin manages return review and resolution. | Staff can approve/reject with a recorded reason, record receipt/inspection, and trigger the applicable refund; return quantity cannot exceed eligible delivered quantity; refunds and reward adjustment remain consistent. |
| FR028 | P0 | Customers can find customer service email and phone. | Contact details are visible on the storefront and order help flow; values come from approved shop configuration. No invented contact information is published. |
| FR029 | P1 | The assistant uses selectable menus to narrow product needs. | A customer can start, select a predefined concern/category, receive an approved response and product list, navigate back, and restart. Unavailable products and sourcing delays are represented accurately. |
| FR030 | P1 | Assistant recommendations link to reviewed scientific evidence. | Every recommendation claim has a reviewed source record including title, authors, journal/conference, date, DOI or stable link, claim scope and review date; reviewer can withdraw stale content. Relevance and study quality are assessed; citation counts are one signal, not proof of effectiveness. |
| FR031 | P1 | Assistant respects approved advice boundaries. | It does not diagnose or prescribe; symptom selections that require professional assessment show an approved referral message; no answer invents a paper or implies that a study of an ingredient proves every marketed product works. |
| FR032 | P1 | Customers can access core journeys in Android and iOS apps published through the selected stores. | Approved mobile architecture supports catalog, checkout, order access, rewards, support and appropriate review/return journeys; payment redirect/deep link and session handling are tested on devices; store approval is obtained. |
| FR033 | P0 | Important administrative, payment and reward changes are auditable. | Record actor/system, timestamp, entity, reason and state/value changes; protect logs from ordinary modification; exclude secrets and raw payment data. Audit retention is configured. |
| FR034 | P1 | Important order, cancellation, refund and return messages are sent reliably. | Approved templates include correct order context; retryable failures are visible; duplicate events do not send repeated contradictory messages; secure links expire. Channel(s) and notification consent are approved. |
| FR035 | P0 | Operations can reconcile failed/pending transactions and recover interrupted work. | Authorized support can find unmatched provider events or pending refunds; retries are idempotent; delayed payment success after cancellation enters an explicit review/refund path. |
| FR036 | P0 | The whole platform offers French as the default language, Arabic and English. | With no saved preference the interface opens in French. A visible language selector changes implemented storefront/admin navigation, catalog labels/content, filters, bag, totals, editors, validation and status/help text; the preference survives reload where browser storage is available. Arabic sets document language/direction and provides usable RTL layouts. Future checkout, accounts/rewards, customer reviews/returns, support, notifications, guided assistant and Android/iOS flows implement the same three languages when released. Switching preserves selected exact SKU, cart quantities, filter codes, TND amounts and ownership. Notifications use recorded order/customer language. Brands, identifiers, original user content and scientific source metadata retain their original form. |
| FR037 | P0 | Administrators add, edit, archive and restore users, orders, products and reviews through a separate staff interface. | Each API operation enforces the admin role and mutation CSRF proof; stale versions cannot overwrite changes. Products affect future catalog/quotes. Customer passwords/hashes and financial credentials are excluded from responses; admins retain usable access. Manual COD order prices are calculated server-side, contacts/items lock after packing, and delivered requires confirmed delivery/payment. Staff reviews require a delivered paid purchased SKU and preserve administrative provenance. Archives retain history and follow BR022 safeguards. |

## 5. Nonfunctional requirements

These are proposed initial quality requirements. Targets must be accepted against an actual hosting budget, environment and measured workload before launch.

| ID | Area | Requirement and verification |
|---|---|---|
| NFR001 | Security | HTTPS in production; appropriate secure cookies/session/token controls; least privilege; admin MFA; server authorization for every owned/staff resource. Verify unauthorized and cross-account requests fail. |
| NFR002 | Payment security | Use hosted/provider controlled payment entry; never persist/log PAN, CVV or banking credentials. Verify request, database and log schemas; authenticate provider callbacks and handle amount/currency mismatches. This reduces exposure but is not a claim of zero risk or automatic compliance. |
| NFR003 | Data consistency | Use database constraints and atomic transactions for order totals, unique provider events and reward reservations/ledger. Verify retry, concurrent redemption and refund boundary cases. |
| NFR004 | Privacy | Collect only needed customer information; approved retention, consent, export/deletion and logging policies; no private order data in public URLs or broad admin access. Legal applicability must be reviewed. |
| NFR005 | Application security | Validate input, parameterize database access, safely render user content, protect against CSRF where relevant, rate limit sensitive endpoints, and scan/patch dependencies. Verify through threat-informed security checks before production. |
| NFR006 | Load and response time | Define what “1,000 users” do before estimating capacity. Proposed initial test model: 1,000 active sessions generating approximately 50 total requests/second with explicit read/cart/checkout proportions and 30 minutes sustained load. Proposed targets: p95 catalog API under 750 ms and checkout API under 2 s, under 1% server errors, and no inconsistent money/reward records. Exclude external provider latency and define region/data size in the report. These are targets, not current results. |
| NFR007 | Availability | Define a measured uptime objective and maintenance window before launch. Failures should preserve accepted orders and pending payment events; degraded browsing must not bypass checkout validation. No availability guarantee is currently approved. |
| NFR008 | Recovery | Automated encrypted backups, separate restore permissions and a verified restore procedure. Proposed pilot objectives: RPO 24 hours and RTO 4 hours, pending business approval. Exercise restoration before accepting real orders and reassess loss tolerance for payments. |
| NFR009 | Observability | Structured logs, request/order correlation, health checks, latency/error metrics and actionable alerts for checkout, callbacks, failed jobs, refunds and backup failures. Verify logs omit secrets and unnecessary personal data. |
| NFR010 | Reproducibility | Version dependencies/lockfiles, migrations, build/deploy definitions and configuration examples. A clean checkout can recreate a local sample environment; production artifacts have identifiable source/build versions. Secrets are external to source. |
| NFR011 | Maintainability | Clear modular boundaries, typed API contracts, reviewed changes, meaningful tests for business/failure rules and documented decisions. Avoid premature service splitting. |
| NFR012 | Scalability | Stateless API instances where practical, shared persistence, bounded queries/pagination, connection budgets, caching for safe catalog reads and background jobs. Validate scaling with measurements, not a fixed user count assumption. |
| NFR013 | Accessibility / UX | Responsive layouts and a proposed WCAG 2.2 AA target for core web journeys; keyboard operation, readable errors, labels, focus behavior and accessible image/text alternatives. Verify core flows on small screens and with accessibility tools/manual checks. |
| NFR014 | Media | Store media in controlled object storage, limit upload size/count, validate file contents, use safe serving rules, and moderate. Public review media must not expose private uploads or customer metadata unintentionally. |
| NFR015 | Compatibility | Review supported browser/device list; test current supported major web browsers and chosen Android/iOS versions. Currency, address and language presentation follow approved localization rules. |
| NFR016 | Operational safety | Separate development, sandbox/staging and production credentials/data; documented migrations, rollback, incident handling and provider reconciliation. Verify deployment and recovery in staging before production. |
| NFR017 | Localization quality | Use typed translation keys and stable locale-neutral API/domain codes; French fallback for invalid/missing locale or unapproved ordinary content. Format TND display/dates for the selected locale without changing integer millime calculations. Verify each language, Arabic RTL, mixed-direction identifiers, persisted preference, missing-key/content behavior and catalog search/filter parity. Review commercial/legal/scientific translations before publication; do not silently substitute an unreviewed assistant claim. |

## 6. Workflows and state boundaries

### 6.1 Purchase

1. Customer browses/searches/filters and selects an exact SKU.
2. Customer adds one or more items and sees sourcing lead time and TND prices.
3. Guest or authenticated customer supplies delivery/contact fields.
4. Server validates product state, quantity, shipping region, current prices, minimum and optional reward. Material cart changes require customer review.
5. Server persists an order snapshot and any atomic reward reservation. Online payment proceeds through the provider; COD records a due payment state.
6. Provider events update payment state after authentication, reconciliation and amount/currency verification. A browser return is a user experience signal, not payment proof.
7. Admin verifies exact-item sourcing and prepares/hands off the package.
8. Delivery evidence plus payment confirmation permits completion and reward settlement.
9. Customer gains applicable review/return access through ownership proof.

### 6.2 Fulfillment

Proposed statuses: `pending_confirmation`, `confirmed`, `sourcing`, `ready_to_ship`, `shipped`, `out_for_delivery`, `delivered`, `canceled`.

`pending_confirmation → confirmed → sourcing → ready_to_ship → shipped → out_for_delivery → delivered` is the full path. `shipped → delivered` is allowed when the delivery partner does not report an intermediate out-for-delivery event. Optional stages may be hidden from customers but the recorded handoff checks remain required. If items are already sourced, admin may move from confirmed to ready to ship after recording readiness.

Cancellation is initially allowed before shipment when sourcing fails or another approved cancellation condition is met. After shipment, undelivered/canceled requests require an explicit intercept/return policy; do not invent an automatic transition. Delivered orders use the return workflow. Authorized corrections require reasons and audit, rather than arbitrary status editing.

Admin remains the actor that confirms fulfillment, matching the user request. Provider callbacks affect payment state, not an unverified shipment or delivery assertion.

### 6.3 Payment and refund

Proposed payment states include `pending`, `authorized`, `paid`, `failed`, `canceled`, `partially_refunded`, and `refunded`. A COD order can additionally record `due`/collection pending. A provider may support only some states. Individual payment/refund attempts have their own identifiers and pending/succeeded/failed states; order payment status is derived from accepted monetary transactions.

A canceled order with a pending or failed refund remains canceled in fulfillment and visibly unresolved financially. An authorization may be voided rather than refunded. Cash refunds require a documented manual payment record. The payment capture/authorization strategy before supplier sourcing is an open decision that depends on provider capability.

### 6.4 Return and review

Proposed return states: requested, under review, approved, rejected, awaiting item, received, resolved, closed. Only approved policy paths are permitted. Refund completion remains a separate monetary event. Returned quantity, prior returns and prior refunds must be checked.

Proposed review states: submitted, awaiting moderation, published, rejected, withdrawn. A purchase verification record remains linked even if the product becomes inactive. Rating calculations include only published reviews. Review editing and handling a refunded purchase require policy decisions.

## 7. Data needs for design

The ER diagram and schema must account for the following concepts. Exact columns/constraints are design work, not yet a final schema.

| Domain | Core entities and relationships |
|---|---|
| Identity | Customer/account, role, session/recovery metadata; guest order has nullable account ID |
| Catalog | Product, exact variant/SKU, brand, care category, images, sourcing availability/lead time, supplier reference where applicable |
| Commerce | Cart/items, order, immutable order items and monetary snapshots, delivery/contact snapshot, status history, procurement record |
| Payments | Payment attempt/transaction, provider reference, processed event, refund attempt/transaction, COD collection record |
| Rewards | Customer reward ledger, reservation and order linkage; derive available/reserved amounts without losing history |
| Reviews | Verified review, purchased item link, media asset, moderation history |
| Returns | Return request, return items/quantities, decision/inspection events, refund linkage |
| Guidance | Menu nodes/options, approved answers, product mappings, evidence sources, claim-source links, reviewer/version/review date |
| Operations | Staff audit event, notification/outbox job, support contact configuration, reconciliation record |
| Localization | Product/category/content translations by locale, account preference, order/notification locale snapshot, versioned and approved guided-answer translations; future schema extension |

## 8. Requirement traceability and verification approach

| Business area | Requirements | Required design artifacts | Verification focus |
|---|---|---|---|
| Catalog and sourcing | BR009–BR010, FR001–FR006, FR022 | Catalog ER/use cases, product/variant interface | Search/filter combinations, exact variant, stale availability, delay disclosure |
| Checkout and identity | BR001–BR002, BR013, BR016–BR018, BR021, FR007–FR013 | Guest/account flow, API contract, threat model, separate-delivery pricing | After-discount minimum, quantity/mixed-cart product prices, single 8 TND delivery, 100 TND free-delivery boundary, required fields, snapshots and ownership |
| Payments and order operations | BR011–BR012, FR012, FR017–FR021, FR033–FR035 | State diagrams, payment/fulfillment sequences, event design | Duplicate/out-of-order events, COD, cancel/refund failure, delivery prerequisites |
| Loyalty | BR003–BR008, FR014–FR016 | Ledger schema and concurrent checkout/refund sequences | 99/100/200 point cases, optional use, reservation race, award once, refund delta |
| Reviews and returns | BR014–BR015, BR020, FR023–FR027 | Review/return ER and states, media security design | Purchased item access, rating bounds, upload safety, eligibility, quantity/refund limits |
| Guidance | BR019, FR029–FR031 | Menu/claim/evidence graph and editorial workflow | Every reachable answer approved, no fabricated source, referral paths, withdrawn evidence |
| Mobile and customer support | FR028, FR032, FR034 | Mobile architecture, navigation/deep links, contact/notification design | Device checkout/payment return, secure guest links, accessible support |
| Localization | FR036, NFR017 | Locale contract, translation dictionaries/content model, RTL wireframes and language snapshots | French default, persisted switching, translated discovery/errors, Arabic RTL, language-neutral money/IDs, reviewed notifications/assistant content |
| Admin management | BR022, FR017, FR022, FR033, FR037 | `/admin/` interface, cookie/CSRF contracts, runtime `002` schema and management audit | Anonymous/customer denial, financial/password privacy, version conflicts, archive/restore, order safeguards and review provenance |
| Quality / operations | NFR001–NFR017 | Threat model, deployment, load model and recovery design | Authorization/security, measured load, rebuild, restore, rollback, alerts and localization quality |

Suggested test naming: `TC-FR010-minimum-boundary` and `TC-BR006-concurrent-reservation`. Traceability should link to real tests/results when implementation exists; this document does not substitute for executable verification.

## 9. Open decisions and assumptions

| ID | Decision | Proposed starting point / uncertainty | Needed before |
|---|---|---|---|
| Q001 | Implementation versions and frontend framework | ASP.NET Core + PostgreSQL and TypeScript confirmed; React/Next.js and .NET 10 proposed. Confirm supported versions and available developer experience | Architecture implementation |
| Q002 | Delivery coverage | Nationwide Tunisia confirmed. Carrier agreement, address/postcode validation and transit promises remain pending; language scope is separately confirmed in FR036. | Checkout and launch |
| Q003 | Minimum order basis | Closed: 10 TND net merchandise after reward discount, excluding delivery. Tax-inclusive/exclusive price treatment remains in Q016. | Checkout rules |
| Q004 | Reward accrual and redemption | 100 points for 10% and 28.500 → 29 points confirmed. General half-up rounding, net merchandise excluding shipping, paid-delivery award timing, one reward/order and stacking restrictions remain proposed. | Loyalty implementation |
| Q005 | Reward after refund/return | Restore 100 points on full cancellation and remove refunded earned points even if spent, confirmed. Negative balance versus separate debt, partial cancellation and delivered-return redemption restoration still pending. | Refund/return/loyalty release |
| Q006 | Shipping and supplier promises | Separate 8 TND/order, free from 100 TND, nationwide scope and two days to source confirmed. Threshold before/after discount, sourcing clock/enforcement, carrier arrangements/transit and notification channels remain pending. | Checkout and order launch |
| Q007 | Partial fulfillment and pricing | Cancel/refund unavailable item confirmed. Customer consent to retained order, remaining minimum/free-shipping treatment, split shipments and supplier-price-increase allocation are proposals in the business decision record. | Procurement/payment workflow |
| Q008 | Payment timing and merchant options | COD plus approved local online provider proposed; confirm Stripe/D17/Flouci merchant eligibility, TND settlement, capture timing, callback/refund support and fees | Real payment integration |
| Q009 | Return eligibility and law | Official Law 2000-83 arts 30–32/35 research and proposed policy recorded in business decisions: qualifying withdrawal 10 working days, no blanket opened-cosmetics exception assumed. Product-specific exceptions, monetary/transport terms and reviewer remain to approve. | Real orders and return release |
| Q010 | Guest verification/account linking | Secure email ownership link proposed; confirm verification method, expiry, recovery and explicit account claim procedure | Guest order access |
| Q011 | Reviews and media policy | One review per SKU/order proposed; approve edits, refund effects, text/media limits, moderation and deletion handling | Review release |
| Q012 | Assistant evidence standard | Qualified reviewer and relevance/quality review proposed; define credible venue criteria, citation metric/date/threshold, review cadence, symptom boundaries and approved product claims | Assistant release |
| Q013 | Mobile expectation | Responsive web first, dedicated store app later proposed; confirm timeline, native needs, notification requirements and store accounts | Mobile architecture |
| Q014 | Hosting budget and service targets | Pilot workload/performance, uptime, RPO/RTO are draft targets; infrastructure/location/operating owner pending | Production design/load validation |
| Q015 | Admin workflows and roles | User confirmed admin management of users/orders/products/reviews with financial exclusion. Current local role is admin/customer and delete is recoverable archive with finalized-order safeguards. Support role split, staff count, production MFA, detailed delivery/COD evidence, retention and correction rights remain pending | Production admin launch |
| Q016 | Tax, invoicing and customer communications | Tax/pricing display, receipts/invoices, legal terms, email/phone configuration and message channels pending | Real commerce launch |

## 10. Baseline approval

This is an initial specification, not a signed-off SRS. Product owner review should record approved rules, rejected proposals, answers to blocking decisions, the target release, and the date/version of the baseline. Design and implementation may proceed against explicit provisional assumptions for a local prototype, but real orders must not rely on unresolved payment, customer policy, privacy, refund or operational commitments.

## 11. Guest COD milestone — 2026-10-09

[Guest checkout requirements and design](15-guest-checkout.md) define acceptance criteria GC01–GC09 for FR007–FR013: required contacts, current-price review, separate delivery/minimum rules, explicit COD acceptance, atomic order persistence, retry idempotency, browser-session receipt ownership, localized UI and staff fulfillment. The existing carrier/returns/tax/payment policy questions still gate real commerce; this local milestone does not approve those policies or add account rewards.

## 12. Customer accounts, rewards and quantities — 2026-10-10

[Acceptance criteria CQ01–CQ03, CA01–CA03, CR01–CR03 and CL01](16-customer-accounts-rewards-quantities.md) add one-piece product/cart controls, bounded direct quantity entry and whole-item removal; customer registration/login/logout; own order history and immutable point events; explicit optional reward redemption with atomic concurrency/idempotency protection. Paid delivery earns once and whole unpaid cancellation restores redeemed points once. Guests remain supported without earning points. All new UI messages support French, Arabic RTL and English. Thirty account/reward API groups and browser journeys verified this local slice; policy questions Q004–Q009 and production identity/operations gates remain open.

## 13. Email verification and password recovery — 2026-10-12

[EV01–EV04, PR01–PR03, AS01–AS04, AL01 and AC01](17-email-verification-password-recovery.md) define server-owned verification gates, generic recovery requests, single-use expiring email/auth-version-bound tokens, password confirmation, old-session/sibling-link revocation and localized action pages. Twenty-three new integration groups pass with prior checkout/rewards regressions and restart persistence. Delivery is explicitly private/local; external provider delivery, retention and production abuse/security assessment remain gates. Existing email addresses are not silently marked verified, and old purchase/point history is preserved.

## Sourcing and refund milestone — 2026-10-12

[Milestone 18](18-sourcing-cancellations-refunds.md) adds per-item sourcing, a 48-calendar-hour staff flag, partial cancellation with retained delivery/minimum exception and protected customer agreement, paid external-reimbursement records, cumulative point adjustments and a signed negative wallet. Original accepted economics remain immutable. Customer reference alone grants no access. UUID/version/CSRF/ownership guards and atomic applied-or-closed recovery protect repeated operations. External money movement, customer return eligibility, notifications, carrier evidence and production capacity remain outside this local slice.