# Admin management implementation

Recorded on **2026-10-08**. This slice adds a separate `/admin` staff interface and authenticated management API backed by PostgreSQL. French is the primary interface language, with Arabic and English options and right-to-left Arabic layout. Product edits feed the existing storefront catalog and quote API.

## Staff access and customer financial privacy

Staff sign in with an administrator email and password. Bootstrap credentials come from server configuration, not committed source files or customer browser storage. Passwords are stored as salted hashes. Authentication uses a server-validated cookie rather than a browser-stored bearer token. Mutations, login and logout require an antiforgery token, and private API endpoints enforce the administrator role even when called directly outside the interface. Login attempts are rate limited.

Customer financial credentials are outside this management model. There are no card number, CVV, bank account, IBAN or payment-token fields in the admin form, input contracts, database management tables or output DTOs. Responses use explicit allowlists rather than returning database entities or hiding sensitive columns in CSS. Unrecognized financial fields submitted by a client are not persisted or returned. Staff can see operational order amounts and payment confirmation/status; those fields allow fulfillment without exposing banking details. Passwords and password hashes are also omitted from every management response.

Local HTTP development cookies can be exercised on loopback. Production must use HTTPS, secure cookies, protected/persisted ASP.NET Core data-protection keys, strong secrets, restricted bootstrap access and managed PostgreSQL credentials. A local integration suite is evidence for the implemented authorization rules; it is not a production security certification.

## Management behavior

| Area | Implemented management behavior | History and invariants |
|---|---|---|
| Users | Add/edit names, email, phone, delivery address/city, active state and customer/admin role; optional customer password and required strong admin password | Passwords never returned; administrators must retain a working administrative account |
| Products | Add/edit French, Arabic and English names; brand, care area, type, product price, availability, sourcing lead times and approved local image | Public product price has no embedded delivery allowance; active edits affect fresh quotes. New order shipping is 8.000 TND once or free from the provisional 100.000 TND net-merchandise threshold |
| Orders | Receive guest storefront COD orders and enter manual orders; inspect contact/item snapshots; edit eligible contacts/items and fulfillment evidence; move through the documented workflow | Server calculates selling prices/totals. Packed and fulfilled orders retain original contacts/items/prices. Delivery requires delivery and payment confirmation. Guest checkout is recorded in [its lifecycle milestone](15-guest-checkout.md) |
| Reviews | Add/edit rating, optional text and moderation state for a valid purchased item | Order must be delivered and paid, product must belong to that order, and rating must be 1–5. Server-controlled `source: "staff_entered"` and `createdByAdminId` retain administrative provenance |

The delete action **archives** a record instead of erasing it. Archived records disappear from active results and can be restored using the archived-record view. Versions increase after each mutation. Requests with a stale version return a conflict rather than silently overwriting another staff member's changes. Archiving a customer revokes their access while existing orders retain their contact snapshots and remain fulfillable. Archived/inactive customers cannot be selected for new orders. Orders can only be archived after cancellation while payment is still pending; delivered or paid orders cannot be erased through this CRUD interface.

Fulfillment follows:

```mermaid
stateDiagram-v2
    [*] --> Confirmed
    Confirmed --> Sourcing
    Confirmed --> Packed: Exact items secured
    Sourcing --> Packed: Exact items secured
    Packed --> Shipped
    Shipped --> OutForDelivery
    Shipped --> Delivered: Delivery and payment confirmed
    OutForDelivery --> Delivered: Delivery and payment confirmed
    Confirmed --> Cancelled
    Sourcing --> Cancelled
    Packed --> Cancelled
```

Manual entry is separate from customer checkout. It does not charge a payment provider, book a carrier or send customer messages. Administrative payment confirmation in this slice applies to cash on delivery; future online payments must be verified with the provider server-side and must not become an editable free-form `paid` flag.

The 2026-10-09 business decisions add a two-day sourcing limit, cancellation/refund of unavailable lines, nationwide coverage and revised rewards. Policies are recorded in [the decision register](14-business-policy-decisions.md). The 2026-10-10 [account/rewards slice](16-customer-accounts-rewards-quantities.md) adds server-owned wallets and transactional earning/redemption/restoration. Accepted account items/customer stay read-only; tracking and pre-packing contacts remain editable. There is still no sourcing deadline job, line-cancellation/refund service or carrier integration. The coarse editor must not fake partial refunds by replacing accepted snapshots.

## API contracts

| Endpoint | Behavior |
|---|---|
| `GET /api/admin/session` | Anonymous or authenticated session summary and antiforgery token; no password or financial details |
| `POST /api/admin/login` | Administrator credentials plus `X-CSRF-TOKEN`; establishes the session cookie |
| `POST /api/admin/logout` | Requires session antiforgery proof; clears authorization |
| `GET /api/admin/{users,products,orders,reviews}` | Administrator-only list; `includeArchived=true` includes archived records |
| `POST /api/admin/{resource}` | Validated creation; returns the created allowlisted record |
| `PUT /api/admin/{resource}/{id}` | Validated versioned update |
| `DELETE /api/admin/{resource}/{id}?version=n` | Versioned archival under the resource's history rules |
| `POST /api/admin/{resource}/{id}/restore` | Versioned restoration using `{ "version": n }` |
| `GET /api/admin/audit` | Administrator-only mutation metadata: actor, entity, action, version and time; no contact/financial payload |

Clients refresh the session/antiforgery token after login because the authenticated identity changes. API calls return JSON errors and HTTP authorization responses rather than redirecting callers to an HTML login page.

The executable runtime schema is `database/002_admin_runtime.sql`, with compact PostgreSQL management tables, JSONB record data, separate password hashes/authentication versions, optimistic record versions, archive timestamps and an audit table. The application serializes typed, limited management records into these tables; arbitrary submitted JSON is not stored wholesale. The original `001_initial_schema.sql` remains the wider commerce design draft and is not this slice's runtime schema. Integrating that full order/payment/loyalty/return model requires a reviewed migration before live commerce. Management mutations currently use a transaction-scoped database lock for consistent validation and audit; this correctness-first implementation is not evidence for high write throughput.

## Verification and remaining scope

`tests/admin-smoke.mjs` exercises a temporary loopback API with a disposable real PostgreSQL database and runner-supplied administrator credentials. It creates synthetic records and must never run against a live shop. Assertions cover anonymous denial for all four resources and each mutation, login/CSRF controls, cookie flags, customer-role rejection, financial/password output privacy, invalid inputs, create/edit/archive/restore persistence, stale versions, catalog/quote integration, fulfillment prerequisites, immutable packed-order snapshots, verified reviews, audit metadata and logout denial.

Latest verification completed **2026-10-09** against real **PostgreSQL 18.6**: **37 public API/static-file checks and 62 admin security/CRUD check groups passed**, including new separate-delivery order totals/free-shipping boundaries, directory routing, archived-customer fulfillment and frontend assets. Synthetic legacy-order read/fulfillment checks preserve historical prices/totals. A complete API restart preserved record IDs, versions, archive states, payload fingerprints, audit count, edited catalog and an existing authenticated cookie using persisted server keys. The runner stopped its API, verified the unique test database name/owner, dropped only that disposable database and removed its temporary key directory; the development shop database was not modified by the integration runner. .NET and strict TypeScript builds passed, along with domain (55), draft-schema/PGlite (18) and storefront/admin-localization (4) checks. Earlier browser management/language evidence and fresh separate-delivery observations are distinguished in [the test report](05-testing.md); its archived synthetic records are not commercial transactions.

Later account/COD/rewards and email verification/recovery are implemented locally. Staff cannot forge email verification, and changing a customer's email clears it and revokes earlier sessions/links. Real mail delivery, online payments/refunds, media scanning, returns, suppliers/carriers, notifications, reviewed guidance, load tests and deployment retain their gates. Staff reviews remain labelled administrative submissions. Lists are bounded to 500 rows while summaries aggregate active records; production pagination/performance remain required.

## Sourcing and refund milestone — 2026-10-12

[Milestone 18](18-sourcing-cancellations-refunds.md) adds per-item sourcing, a 48-calendar-hour staff flag, partial cancellation with retained delivery/minimum exception and protected customer agreement, paid external-reimbursement records, cumulative point adjustments and a signed negative wallet. Original accepted economics remain immutable. Customer reference alone grants no access. UUID/version/CSRF/ownership guards and atomic applied-or-closed recovery protect repeated operations. External money movement, customer return eligibility, notifications, carrier evidence and production capacity remain outside this local slice.