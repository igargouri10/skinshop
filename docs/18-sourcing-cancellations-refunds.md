# Sourcing, partial cancellation and refund tracking

Milestone dated 2026-10-12. Applies to the local ASP.NET Core/PostgreSQL COD pilot. Customer approval on this date confirms the economic rules below; it does not create a carrier contract, payment-provider refund integration or published return terms.

## Requirements and acceptance criteria

| ID | Behavior | Acceptance criterion |
|---|---|---|
| PROC-01 | Source each accepted product independently | Staff record searching, secured or unavailable, secured quantity, exact-item verification and an optional opaque supplier reference. Packing requires all retained quantities secured and exact-item verification |
| PROC-02 | 48 calendar hours from order confirmation | Staff see a UTC deadline and an overdue flag if unsourced retained items remain; no automatic cancellation or delivery promise |
| PROC-03 | Cancel unavailable quantities before shipment/payment | Cancellation retains original quantities, prices and checkout quote as immutable history; latest collection amount removes the allocated discounted cancelled quantity |
| PROC-04 | Preserve the originally accepted delivery fee | A formerly free order stays free after partial cancellation. A paid 8 TND fee stays 8 TND. Never add a second fee or reapply the 10 TND minimum |
| PROC-05 | Require customer agreement to the revised order | Staff cannot pack/ship until the protected owner accepts; the owner may instead cancel all remaining items. A later partial cancellation requires fresh agreement |
| PROC-06 | Whole unpaid cancellation restores redeemed points once | No amount is collected, including delivery. A partial cancellation retains the original 100-point redemption |
| PROC-07 | Record paid refunds without moving money | Delivered, paid quantities can be reserved for a pending reimbursement. Staff record external completion using an opaque reference. Quantity/amount/shipping caps prevent over-refunding |
| PROC-08 | Reverse earned points on completed reimbursement | Recompute cumulative rounded points on retained eligible net spending. Record only the difference, once per refund. Pending reimbursement does not remove points |
| PROC-09 | Negative wallet balance is allowed | If earned points were spent, refund adjustment can make the balance negative. Future earning repays it; no monetary charge; redemption still requires 100 available points |
| PROC-10 | Owner, role, CSRF, version and replay protections | Guests need their protected original browser cookie; verified members need their account. Reference/email alone cannot read or mutate an order. Staff operations require administrator access |
| PROC-11 | Recover uncertain operations safely | Cancellation, refund, confirmation and customer decisions use a UUID key and request fingerprint. Resolution either finds the applied action or atomically closes the absent key, preventing a late commit |
| PROC-12 | French, Arabic and English | Admin sourcing/refund controls and customer tracking are translated; Arabic uses RTL, with isolated money/reference display |

## Design

The original order JSON and original idempotent acceptance receipt remain unchanged financially. Normalized side tables hold accepted line economics, sourcing, cumulative cancelled quantities, consent, reimbursements and point adjustments. Whole-order status/payment status and audit versions still live in the existing management store. Mutations use the same transaction/advisory lock as checkout, account earning and generic staff workflow changes.

```mermaid
sequenceDiagram
  participant Staff
  participant API
  participant DB as PostgreSQL
  participant Buyer
  Staff->>API: Mark an exact accepted product unavailable
  API->>DB: Versioned sourcing update + audit
  Staff->>API: Cancel quantity + UUID key
  API->>DB: Lock; allocate cancelled net; set consent pending
  API-->>Staff: Updated payable amount; packing blocked
  Buyer->>API: Read own protected order
  API-->>Buyer: Original quote + current amount + retained items
  Buyer->>API: Accept remaining or cancel remaining + version + UUID
  API->>DB: Ownership; replay/closure check; update consent/status/points
  API-->>Buyer: Latest protected receipt
  Staff->>API: Pack exact secured retained items, then ship
  API->>DB: Enforce sourcing + consent gates
  Note over Staff,DB: Delivered+paid awards points once on retained eligible merchandise
```

```mermaid
erDiagram
  shop_admin_orders ||--o| shop_order_fulfillment : tracks
  shop_order_fulfillment ||--|{ shop_order_fulfillment_lines : snapshots
  shop_order_fulfillment ||--o{ shop_order_operations : deduplicates
  shop_order_fulfillment ||--o{ shop_order_operation_closures : closes_uncertain_attempts
  shop_order_fulfillment ||--o{ shop_order_refunds : reserves
  shop_order_refunds ||--|{ shop_order_refund_lines : allocates
  shop_order_refunds ||--o| shop_loyalty_refund_adjustments : reverses_points
  shop_loyalty_orders ||--o{ shop_loyalty_refund_adjustments : preserves_earning_context
```

Discount allocation uses proportional whole-millime shares and largest remainders with stable accepted line order to conserve the original discount. Within a line, cumulative cancelled/refunded net is floored proportionally; successive operations use differences of cumulative totals. This preserves every millime when the whole line is eventually removed, without independently rounding each action.

COD cancellations reduce future collection rather than pretending to refund uncollected cash. A delivered paid refund reservation prevents the same quantities being reserved again. Shipping can be reserved once when all retained merchandise is reserved for refund. External completion changes payment status to partially refunded/refunded and appends an earned-points adjustment. Completing refunds in a different order remains cumulative. Original redemption is not automatically restored on a delivered return: that return-policy decision remains open.

Staff proofs and supplier references are absent from customer responses. Customer receipts exclude contact details and financial credentials. All private API responses prevent caching. Read operations use a repeatable-read snapshot; historical orders synthesize a view without writes and initialize tracking only on a subsequent mutation. Historical orders without an earning event receive no retroactive point adjustment.

## API and screens

Admin: order **Approvisionnement et remboursements** action opens line sourcing, cancellation, pending refund and external-completion controls. Routes under `/api/admin/orders/{id}`: GET `fulfillment`; POST `sourcing`, `cancellations`, `refunds`, `refunds/{refundId}/confirm`, `operations/{key}/resolve`.

Customers: checkout confirmation, the storefront footer and member order history link to `/order-tracking.html`. Member links use account ownership; guests use the original browser cookie. GET own receipt plus POST `decision` and `operations/{key}/resolve` are scoped under `/api/account/orders/{id}` or `/api/checkout/orders/{id}`. A decision requires the latest order version and UUID `Idempotency-Key`.

The browser stores only order ID, action key and ownership scope for uncertain customer decisions; staff uncertainty stores only order ID/action key. Contact details, action bodies and financial data are not stored for recovery. A fresh receipt does not by itself release an uncertain action: the serialized resolver confirms application or closes the key first.

## Verification and limitations

Final complete run passed **204 API/integration groups**: 37 public, 62 staff, 28 guest checkout, 30 accounts/rewards, 23 verification/recovery and **24 sourcing/cancellation/refund groups**. Restart verification retained normalized sourcing, decisions, refund reservations/proofs, adjustment events, operation keys and closure records without duplicate writes. An additional focused runner (`npm.cmd run test:procurement`) passed 23 groups plus restart verification; the complete run includes the historical fixture group. Disposable databases/private test mail were cleaned; these integration runs did not modify development shop data.

Strict TypeScript and API builds passed, with zero C# warnings/errors. **56 domain checks**, **18 embedded PostgreSQL draft checks** and **6 localization checks** passed. The domain suite now explicitly allows ordinary shopping with negative points while rejecting reward redemption below 100. The full regression retained prior email, COD, owner, CSRF, version, payment and archive guards. New tests cover frozen free delivery below the minimum, cumulative millime allocations, fresh consent after another cancellation, duplicate/concurrent cancellations and confirmations, closure preventing late decisions, cross-owner refusal, refund quantity/shipping caps, points debt and future repayment.

Browser verification used labelled synthetic guest order `6630c6cadb1d424eb8d25bf8173132da`: cleanser plus shampoo accepted at 48.500 TND; staff marked shampoo unavailable and cancelled it; the original quote stayed 48.500 while collection became 26.500 (18.500 retained item + original 8.000 delivery). The guest tracking page displayed the cancelled quantity and accepted the remaining order; the admin saw consent, secured the exact retained item and successfully packed it. No real payment or shipment occurred. French and English tracking, Arabic RTL and reload of the protected owner receipt were checked. Dates display in Africa/Tunis with a 24-hour clock. At a 390px viewport, document width was 375px and main client/scroll width both 333px, with main bounds 20–355px; the viewport override was reset.

Evidence: [customer approval screen](../artifacts/sourcing-fr-consent.png), [approved/current order](../artifacts/sourcing-fr-approved.png), [Arabic phone viewport](../artifacts/sourcing-ar-phone.png). Browser checks exercised cancellation/consent/sourcing/packing. Paid refund completion, points debt, ownership/concurrency and operation closures were verified through the isolated API suite, not a real payout or a browser transfer.

This slice does not implement customer return requests, return eligibility/inspection, provider refunds/payouts, external email/SMS notification, split parcels, carrier evidence, exact catalog variants/GTIN, production migrations, load testing or deployment. Account history uses bounded sequential line/refund reads (maximum 100 orders); capacity at 1,000 users is unmeasured. Contacting customers about sourcing failure remains an operational task until an approved notification adapter exists. The 48-hour flag does not cancel automatically.
