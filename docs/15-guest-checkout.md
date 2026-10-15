# Guest cash-on-delivery checkout — lifecycle slice

Date: 2026-10-09. This milestone implements a local guest purchase journey on the current PostgreSQL runtime. Test evidence is recorded after execution; this design is not a production-release certificate.

## Plan and requirements

The customer can buy without creating an account. Scope: bag, current quote, delivery contact details, explicit cash-on-delivery confirmation, order reference, private browser-session receipt, and staff fulfillment in the existing admin interface. This covers the guest portion of FR007–FR013 and the existing BR001/BR002/BR021 money rules. Customer accounts, rewards settlement, online payments, email/SMS notifications, carrier integration and refunds are subsequent milestones.

Required delivery information: first name, last name, email, Tunisian contact number, address and city. Delivery coverage is Tunisia nationwide. Products are sourced after ordering; accepting an order does not prove supplier availability or promise a delivery date. The two-day sourcing policy remains a business requirement; this slice does not install an automatic deadline/cancellation job.

Acceptance criteria:

| ID | Observable result |
|---|---|
| GC01 | Guest enters required contacts and reviews item quantities, subtotal, delivery and total before explicitly confirming COD. |
| GC02 | Server calculates authoritative prices; 18.500 TND + 8.000 delivery = 26.500. One fee covers the whole order; net merchandise from 100.000 receives free delivery. |
| GC03 | Merchandise must reach 10.000 TND after discount, excluding shipping. Guests cannot redeem rewards. |
| GC04 | Price/availability changes cause an error or fresh quote and a new explicit confirmation; no silent price increase on submission. |
| GC05 | Double clicks, concurrent equal submissions and retries after a lost response create one order per guest/idempotency key. Different content under that key is rejected. |
| GC06 | Order contacts and accepted item/price snapshots persist atomically and appear in the staff orders list. Only server-owned COD/pending/confirmed defaults are accepted. |
| GC07 | One guest cannot read another guest's receipt by knowing the order reference. Receipt responses omit contact and financial credentials. |
| GC08 | French is the default; checkout, errors and confirmation also work in English and Arabic RTL on a phone. |
| GC09 | Staff cannot mark delivered without confirming delivery and payment; paid order history remains retained. |

## Design

```mermaid
sequenceDiagram
    actor Customer
    participant Web as TypeScript storefront
    participant API as ASP.NET Core
    participant DB as PostgreSQL
    actor Admin
    Customer->>Web: Bag → calculate quote → guest details
    Web->>API: GET /api/checkout/session
    API-->>Web: HttpOnly protected guest cookie + CSRF token
    Customer->>Web: Review amounts → confirm COD
    Web->>API: POST /api/checkout/orders (key, proof, expected quote)
    API->>DB: Transaction: scoped key lookup + current products
    alt Accepted key exists with same fingerprint
        DB-->>API: Original receipt
    else New key and current price matches review
        API->>DB: Order + audit + guest ownership/key + initial receipt
        DB-->>API: Commit
    else Changed price or invalid request
        API-->>Web: Stable error; no new order
    end
    API-->>Web: Receipt with order reference and COD amount
    Web-->>Customer: Confirmation; clear purchased bag
    Admin->>API: Authenticated orders list and fulfillment
    API->>DB: Versioned state updates
```

Transport contract: `GET /api/checkout/session` returns `{csrfToken}`. `POST /api/checkout/orders` requires `X-CSRF-TOKEN` and a UUID `Idempotency-Key`. The body contains `items`, `firstName`, `lastName`, `email`, `phone`, `address`, `city`, `language` and `expectedQuote`. The expected quote contains subtotal, discount, shipping and total in integer millimes plus the quoted product IDs, quantities and unit prices. It is evidence of the customer's reviewed amounts, not authority to set prices.

The creation receipt contains `orderId`, fulfillment/payment status, payment method, TND quote and accepted item snapshots. First acceptance returns 201; an identical retry returns 200 with the original receipt. `GET /api/checkout/orders/{id}` returns the current receipt only to the matching guest session. Missing and inaccessible references both return 404. There is no public order listing or lookup by email/reference alone.

Guest identity is an opaque protected HttpOnly/SameSite cookie, separate from administrator authentication. The key is scoped to the guest identity and persisted with a request fingerprint. One database transaction records the order, audit metadata, guest ownership and original receipt. The original receipt supports safe retry even after catalog edits or fulfillment changes; owned receipt reads can show the current status. Typed input excludes card/bank credentials and client-controlled staff flags. Private checkout responses use `no-store`; mutations require CSRF proof and are rate limited.

The browser keeps contact details in memory and freezes the submitted payload/key while its outcome is uncertain. Only the pending UUID is saved in session storage before submitting; contacts and the request body are not saved there. Retrying in the same page reuses the key and frozen body. Cart edits are blocked while confirmation is in flight or a network error leaves the outcome uncertain. A known rejection allows correction; `price_changed` requires a fresh quote and another explicit confirmation.

Reload recovery calls `POST /api/checkout/attempts/{key}/resolve` with CSRF proof and the existing guest cookie. Under the same database lock as placement, it either returns `{state:"accepted", receipt}` with the original receipt or records a durable closure and returns `{state:"closed"}`. A late original submission then receives `409 attempt_closed`; an absent receipt alone would not establish that a pending request cannot commit. This avoids duplicate orders while allowing a safely closed attempt to be reviewed again with a new key. Losing the guest cookie blocks automatic recovery. Browser-local continuity is limited by the cookie and server protection keys; account recovery and verified email links are later work.

## Implementation and verification record

Implemented in `web/app.ts`/`web/i18n.ts`, storefront HTML/CSS, `CheckoutEndpoints.cs`/`CheckoutStore.cs`, API wiring and runtime schema `002`. `shop_guest_checkouts` stores accepted language, owner/key hashes and original receipt alongside its order FK; `shop_guest_checkout_closures` stores scoped closed attempts. The wider 29-table normalized commerce draft remains separate from the current typed runtime; this milestone is not a migration of the entire commerce model.

Executed gate on 2026-10-09: strict TypeScript and .NET builds passed; 37 public API checks, 62 admin integration groups, 28 guest checkout integration groups, 4 localization checks and restart persistence/recovery checks passed. A browser-created labelled synthetic COD order reached the authenticated admin dashboard with the same reference/contact/26.500 TND total. French/English/Arabic review, French required-field validation and Arabic 390px RTL/width were checked. [Detailed test evidence and limits](05-testing.md)

Verification must cross every boundary: storefront form → API validation → committed PostgreSQL order → admin list → protected status transitions → receipt. Integration tests use a disposable database and synthetic contacts. Restart tests retain protected guest proof and retry keys. Browser tests use labelled synthetic local orders; no real shipment or payment is created.

## Deployment and maintenance gate

This milestone remains local until staging/production release work is completed: reviewed migrations and commercial product data, HTTPS and secret/key protection, privacy retention and guest recovery policy, shared abuse controls across replicas, monitoring, reproducible CI releases, measured load, backup restoration, and approved supplier/carrier/payment/return arrangements. The existing write serialization is suitable for this local slice; capacity for 1,000 users has not been measured.

Subsequent milestone completed locally 2026-10-10: [customer accounts, transactional rewards and quantity controls](16-customer-accounts-rewards-quantities.md). Account ownership now adds to the browser-scoped checkout contract; guest checkout and its original fingerprints remain compatible. Reviewed commerce migrations, line-level sourcing/cancellation, payments/refunds and customer notifications remain subsequent work.
