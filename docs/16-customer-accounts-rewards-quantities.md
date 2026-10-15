# Customer accounts, rewards and quantity controls

Milestone completed locally 2026-10-10 following the working guest COD checkout. Requirements, design, implementation and verification for this slice are recorded below; the full commercial release gates remain open.

## Requirements and acceptance

| ID | Behavior |
|---|---|
| CQ01 | A product card lets the customer choose quantity with one-piece minus/plus controls before adding it. |
| CQ02 | The cart lets the customer add or subtract one piece, edit a bounded quantity, and remove the whole product line. Quantities remain 1–100; minus is disabled at one and deletion remains explicit. |
| CQ03 | Quantity changes update estimates immediately and invalidate an old server quote; uncertain checkout locks all cart controls. The final server quote/acceptance remains authoritative. |
| CA01 | Customers register and sign in/out without staff access; guests can still buy. New accounts start with zero points. |
| CA02 | Customers see only their own profile, orders and wallet/ledger. A reference, submitted customer ID or guest cookie does not authorize another account's order. |
| CA03 | Password hashes and customer cookies stay server controlled; credentials/contact data are not saved in frontend storage. Account mutations require CSRF and bounded/rate-limited inputs. |
| CR01 | A customer with at least 100 available points may explicitly activate a 10% merchandise discount. Acceptance deducts 100 points atomically; identical retries never debit again. |
| CR02 | Two concurrent purchases cannot both spend the same 100 points. Failed/stale/under-minimum requests leave points unchanged. The 10 TND merchandise minimum is checked after discount, excluding delivery. |
| CR03 | Award points once after delivered plus payment-confirmed. Restore redeemed points once on whole unpaid cancellation. No fake refund/payment processing is implied. |
| CL01 | Product/cart quantities, accounts, wallet, order history and errors support French, Arabic RTL and English. Switching languages preserves IDs/quantities/amounts. |

This slice traces to FR006–FR016, FR036, BR001–BR008 and existing fulfillment safeguards. Guest checkout's GC01–GC09 remain regression requirements.

## Business-rule baseline

Confirmed: optional 100-point reward for 10% off, balances may exceed 100, 124 → 24 on use, 28.500 TND → 29 earned points, after-discount minimum, 8 TND separate order delivery/free from 100 TND, and reward restoration on cancellation.

Provisional local defaults remain the current domain rules: nearest-whole-point half-up, net merchandise after discounts excluding delivery, earning available only on paid delivery, and free-delivery threshold after discount. Clarification was requested during this milestone. A signed wallet can represent future refund adjustments; the negative-balance versus separate-debt policy and actual refund integration are not approved merely by building accounts. Partial cancellation/redemption, delivered returns and reward stacking remain subject to the policy record. [Business decisions](14-business-policy-decisions.md)

## Design and ownership

```mermaid
sequenceDiagram
    actor Customer
    participant Web
    participant Account as Customer session
    participant API as Checkout API
    participant DB as PostgreSQL
    actor Staff
    Customer->>Web: Select quantities, sign in, choose reward
    Web->>Account: Load own identity and wallet
    Web->>API: Quote IDs/quantities and explicit reward choice
    API->>DB: Read server prices and account balance
    API-->>Web: Merchandise/discount/delivery/total
    Customer->>Web: Review and confirm COD
    Web->>API: Expected identity + quote + frozen retry key
    API->>DB: Transaction: identity check, key lookup, wallet check
    API->>DB: Order + accepted snapshots + unique redemption entry
    DB-->>API: Commit once
    API-->>Web: Order receipt
    Staff->>API: Confirm exact items, delivery and payment
    API->>DB: Same transaction: delivered state + unique earning entry
    Customer->>Account: View own orders and wallet
```

Customer authentication uses a separate HttpOnly cookie from staff authentication. An active server user/role/authentication version is revalidated; inactive/archived/password-changed accounts lose access. A client-supplied expected customer ID is only reviewed-identity evidence: the server decides ownership. Expiry or account switching must reject a changed checkout identity rather than silently convert a signed-in purchase to guest.

Existing guest cookie/CSRF/idempotency/recovery protection continues to identify the browser attempt, with an additional account-owner check for account purchases. Account receipt/retry/recovery cannot be read after logout solely using the guest cookie. Successful equal retries return the original acceptance, preserving amounts and avoiding a second debit. An immutable ledger records point deltas and unique order events; available balance comes from the server aggregate. Staff fulfillment and ledger changes commit together.

Quantity selection is presentation state until checkout. Product ID and quantity are submitted; prices, discounts, fees and points are loaded or computed by the server. Reducing to one never silently deletes a line. Controls have localized product-specific accessible names. Changing quantity revokes any old reviewable quote. Quantity/auth/reward changes are blocked during uncertain submission; account reauthentication can recover the same pending attempt without discarding its key.

## Implemented API and persistence

| Route | Behavior |
|---|---|
| `GET /api/account/session` | Customer identity/profile, server wallet balance and CSRF token; anonymous returns no user or wallet |
| `POST /api/account/register` | Validated names/email, 14–128-character password, server-set customer role and zero-point account |
| `POST /api/account/login`, `/logout` | Separate `SkinShop.Customer` HttpOnly/Strict cookie, 30-minute lifetime and CSRF proof |
| `GET /api/account/wallet` | Aggregate balance and latest 100 ledger entries, including order/event/date and signed point delta |
| `GET /api/account/orders`, `/orders/{id}` | Latest 100 own receipts or one owned receipt, with accepted item/price snapshots and current status |
| `POST /api/quotes` | Server-authenticated customer/wallet and explicit `activateReward`; supplied balances never authorize a discount |
| Existing `/api/checkout` routes | Account owner validation adds to browser-scoped idempotency/recovery; accepted metadata remains private |

Private responses use `no-store`; every mutation requires antiforgery proof and authentication attempts are rate limited. Staff and customer principals are deliberately selected per interface, including CSRF identity binding. Password/active/role/archive changes revoke cookies. Email ownership is not verified yet and there is no password recovery/change UI.

The additive local runtime schema adds account ownership to checkout/closure records, `shop_loyalty_orders` for immutable eligible-spend/redemption context and `shop_loyalty_ledger` for unique order/kind events. Balances aggregate all events; there is no points-edit endpoint. New validated staff orders linked to a customer also earn on paid delivery. Historical orders receive no retroactive points. The server-controlled `accountPurchase` hint makes accepted account items/customer read-only in staff forms, while contacts remain editable before packing. APIs enforce the immutable context regardless of that hint. Legacy guest fingerprints and accepted historical prices are preserved. [Runtime data model](04-data-model.md)

## Verification and lifecycle gate

Executed **2026-10-10**: strict TypeScript/API builds passed (zero C# warnings/errors), four localization checks passed, and disposable real-PostgreSQL integration passed **37 public checks, 62 admin groups, 28 guest checkout groups and 30 account/reward groups**. Two API process restarts preserved authenticated ownership, accepted prices, idempotency/closure metadata, record fingerprints, audit state, loyalty context and ledger. The isolated test database was safely removed and did not alter development shop data. The domain/draft-schema projects did not change; their preceding 55/18 passing checks are historical evidence.

Account coverage verifies anonymous/other-owner denial, registration validation/CSRF/role isolation, unique emails, no financial/password exposure, server wallet authority, 28.500 → 29, accumulation to 124, optional reward and 124 → 24, after-discount minimum, failed/stale identity rollback, concurrent equal retry/debit once, distinct simultaneous redemptions, discounted earning, cancellation restoration once, re-login/device ownership, cookie tampering and active/archive/password revocation. Authentication flood tests reject untrusted forwarded-IP bypasses.

Browser observations: product plus/minus chose two pieces before adding; cart plus/minus changed one piece at a time, stopped at one, and whole-item removal emptied the line. Direct product values 0/101 reset to a valid quantity on leaving the field; direct cart entry changed totals and invalidated the old quote. A synthetic customer registered and placed a two-of-each basket at 100 TND with free delivery; the wallet remained zero until a labelled demo paid-delivery transition. The staff form preserved ownership/items/prices while fulfillment succeeded, and the wallet then showed +100. A second explicitly rewarded basket quoted 100 − 10 + 8 = 98 TND (provisional after-discount free-delivery basis), accepted once and showed −100. Cancelling that unpaid demo order restored +100; the account displayed its two own orders and three ledger events. Sign-out/sign-in preserved that history. French, English and Arabic screens were exercised; Arabic RTL at 390px measured document width 390px and dialog client/scroll width 375px. Viewport overrides were reset and console warnings/errors were empty at the recorded check.

Evidence: [quantity controls](../artifacts/quantities-fr-bag.png), [reward quote](../artifacts/rewards-fr-bag.png), [earned wallet](../artifacts/account-fr-earned.png), [restored wallet](../artifacts/account-fr-restored.png). The two browser orders are synthetic, labelled with fictitious contacts and no actual shipment/payment; they remain for inspection. The paid-delivery flags simulate fulfillment only. Server integration covers recovery/concurrency; browser lost-response/expiry fault injection and full accessibility/device/load/restore verification remain outstanding. The phone screenshot renderer is not used as visual certification; width/RTL measurements are the responsive evidence.

The subsequent [2026-10-12 verification/recovery milestone](17-email-verification-password-recovery.md) implements email ownership and password reset locally, gating account privileges and using a protected outbox/private inbox. Production follow-ups include real mail delivery, signed-in password/email changes, privacy/retention, admin MFA, reviewed migrations, gateways/refunds/carriers, notifications, load and backup restoration. Native apps and scientific guidance remain separate releases.
