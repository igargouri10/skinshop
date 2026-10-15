# Business policy decisions and recommendations

Recorded **2026-10-09**, updated **2026-10-12** with explicit approval of partial-cancellation economics, the sourcing clock and negative points. “Confirmed” means directly authorized by the user. “Proposed” is a reviewable interpretation or recommendation. A documented rule is not proof that its checkout, wallet, refund, carrier or background-job implementation exists.

## Confirmed decisions

| Topic | Confirmed behavior | Implementation / unresolved mechanics |
|---|---|---|
| Delivery price | Separate **8.000 TND once per order**; free from **100.000 TND**; remove the old 10 TND per-unit included allowance | Catalog/quote/manual-order pricing is the current implementation slice. Whether the free-delivery threshold uses before- or after-discount merchandise remains provisional: currently after discount |
| Minimum | **10.000 TND after reward discounts**, excluding delivery | 10 TND with a 10% reward leaves 9 TND and must fail; adding delivery cannot rescue it |
| Coverage | Nationwide Tunisia | No carrier contract or transit-time guarantee follows from confirming the desired coverage |
| Reward use | Optional 10% reward costs 100 points; balances above 100 allowed | 124 → 24 available points; atomic account checkout, earning and unpaid cancellation restoration are implemented locally |
| Fractional earning example | **28.500 TND earns 29 points** | Proposed generalization is nearest whole point, half-up; eligible spending and award timing still need confirmation |
| Cancellation rewards | Restore the 100 redeemed points when the whole order is cancelled | Release an active reservation, or credit a uniquely identified restoration if already committed; partial cancellation/full delivered return treatment still needs policy |
| Refund rewards | Remove corresponding earned points after completed reimbursement; use a **negative points balance** if already spent | Future points reduce the negative balance. No money is charged. Local adjustment ledger is part of milestone 18; external refund processing is not connected |
| Sourcing deadline | **48 calendar hours from order confirmation** | Staff overdue flag, with **no automatic cancellation**. Separate from dispatch/transit estimates |
| Unavailable items | Cancel only unavailable quantities; refund their originally discounted paid amount if already paid | Current checkout is COD, so pre-shipment cancellation reduces collection; paid reimbursement is recorded externally in the local admin pilot |
| Partial order delivery/minimum | **Keep accepted delivery fee**, allow retained order below **10 TND**, **require customer agreement** before shipping | A free order remains free. No extra fee or new minimum check. Customer can cancel the remainder. [Milestone 18](18-sourcing-cancellations-refunds.md) |

The explicit new delivery instruction takes precedence over the old included-delivery request and over the isolated “per order” answer to the earlier 10 TND question. This is 8 TND charged separately once, not a retained 10 TND embedded fee.

## Remaining reward and shipping interpretations

- Proposed earning basis: net merchandise after discounts, excluding delivery, awarded once after delivery and payment confirmation. A paid 28.500 TND qualifying merchandise amount gives 29 points; 25.650 gives 26 under the proposed rounding rule.
- Proposed refund adjustment: recompute total earned points from the remaining qualifying spend, then post the difference. Do not round each refunded item separately, because that can create inconsistent cumulative reversals.
- Confirmed: refunded points already spent use an auditable signed negative wallet. Future earned points reduce the debt, redemption requires at least 100 points, and no financial repayment is charged.
- Full cancellation should restore redeemed points exactly once and reverse any earned points. Decide separately whether a full return after completed delivery restores the reward, and whether a partial cancellation consumes the original 100 points.
- A 100 TND basket with a 10% reward becomes 90 TND. Current provisional threshold treatment adds 8 TND delivery for a 98 TND payable total; the alternative before-discount basis would keep delivery free and charge 90 TND.
- Confirmed partial-cancellation handling: preserve the accepted delivery fee, obtain the customer's agreement to the remaining order and offer cancellation of the remainder. The 10 TND minimum is checked at original checkout and is not reapplied. Whole unpaid cancellation collects zero. Treatment of paid return delivery refunds still needs approved published terms.

## Split shipments and supplier price changes — proposals

The sourcing deadline is now confirmed as 48 calendar hours from confirmation. It is separate from any honestly disclosed procurement, packing and carrier transit estimate. Staff review overdue items; no automatic cancellation runs.

**Separate shipments** mean dispatching available items now and the remaining items later. They add tracking, parcel costs and payment/refund reconciliation. Recommended first release: one parcel by default after sourcing within the approved two-day window. If the shop proposes a split, obtain customer agreement and absorb additional carrier charges rather than automatically collecting another 8 TND. This is a recommendation, not an approved split-shipment policy.

**Supplier price increases** mean the shop pays more to acquire an item after accepting the customer's price. Recommended rule: freeze the accepted customer price and let the shop absorb the difference. If the exact item cannot be obtained, use the agreed cancellation/refund process. A price change before checkout requires a refreshed quote and customer review; an accepted order must never acquire a unilateral surcharge. Treatment of exceptional commercially impossible sourcing remains to define.

## Launch payments and sourcing — proposals

Recommended sequence: complete customer cash-on-delivery checkout first, then add a merchant-approved hosted local provider such as Flouci. A merchant contract and tested capabilities are release gates; Visa/Mastercard are supported card networks only if the contracted provider enables them. Do not advertise a payment method before it works.

With provider-enabled preauthorization, authorize at order placement, source within the agreed window, then capture only the amount for agreed available items; release the remainder. Flouci documents [preauthorization initiation](https://docs.flouci.com/api-reference/advanced-payment-flow/initiate-pre-authorization) and [full or partial capture](https://docs.flouci.com/api-reference/advanced-payment-flow/confirm-payment). Verify authorization expiry, account enablement, TND amounts and retries in the merchant sandbox before selecting this workflow.

If preauthorization is unavailable, an alternative is to confirm the sourced items, obtain the customer's agreement and send a secure hosted payment link before dispatch. Immediate upfront capture is another option, but creates refund obligations when sourcing fails. These approaches affect order-expiry and customer communication rules and are not yet approved.

Partial capture is **not** proof of partial refund support after capture. The documented Flouci [refund operation](https://docs.flouci.com/api-reference/refund-payment) is an enabled/exclusive feature for completed payments and describes returning payment to the original method; verify partial refund capability explicitly with the provider. [Production approval](https://docs.flouci.com/essentials/production) is required. No gateway, capture, refund or reconciliation is currently implemented.

## Return policy — legal baseline and proposed implementation

Primary source: Tunisia **Law No. 2000-83**, [official ministry PDF](https://www.mtc.gov.tn/fileadmin/texte_juridiques/L2000-0083.pdf), articles 30–32 and 35. This is a policy research baseline, not reviewed published shop terms.

- Article 30 provides a **10-working-day withdrawal period after receiving goods**, with reimbursement within **10 working days after their return**; change-of-mind return transport is borne by the customer.
- Article 31 addresses nonconforming or late goods and reimbursement of the paid amount and related expenses within **10 working days after return**. A shop should not use a change-of-mind hygiene rule to reject a damaged, defective or wrong item.
- Article 32 lists withdrawal exceptions, including specified goods that cannot be returned, customized goods and rapidly deteriorating goods. It does **not expressly create a blanket “all opened cosmetics are nonreturnable” rule**. Any product-specific hygiene exclusion needs a legally valid basis and review before publication.
- Article 35 addresses unavailability, notification no later than 24 hours before the promised delivery date and reimbursement of the paid amount. Partial cancellation with retention of remaining items needs customer agreement and legal review; the requested two-day sourcing policy does not replace the statutory duties.

Recommended draft shop policy: allow qualifying change-of-mind returns requested within 10 working days, with original packaging/seals where a lawful product-specific condition applies; customer pays change-of-mind return shipping. For wrong, damaged or defective goods, offer an appropriate replacement/refund workflow and have the shop cover associated transport. Refund accepted returned quantities at their original discounted paid amount, never current catalog price; original delivery refund treatment needs legally reviewed terms, especially for full cancellation and nonconforming goods. Do not impose an arbitrary short photo-reporting cutoff that removes statutory rights.

Operational design: ownership verification → request with reason and optional evidence → eligibility/legal exception check → return instructions or other resolution → inspection where appropriate → refund to original payment method, or an agreed documented COD reimbursement method → notification and idempotent reward adjustment. COD reimbursement should use an approved external payout process and customer-agreed method; customer bank/card details must not be collected in the admin interface. Never ask for card passwords, PINs or CVV. A voluntary goodwill return after the legal period can be a separate shop policy.

Before publishing: identify the legal/policy reviewer; confirm working-day calculation, transport/refund amounts, product-specific exceptions and routes for late delivery/nonconformity; translate approved terms into French, Arabic and English; snapshot their version on orders. Customer return requests/eligibility and provider payouts remain future implementation. Milestone 18 records staff reimbursement reservations/completion and points without transferring money.

## Lifecycle impact

These changes update requirements, examples and the commerce designs. Guest/member COD checkout, account verification/recovery, ledger earning/restoration and the local [sourcing/cancellation/refund-recording milestone](18-sourcing-cancellations-refunds.md) have passed their documented local gates. The original inclusive-pricing evidence remains historical. Provider contracts/transfers, customer return eligibility, external notifications, carrier integration, commercial migrations and production operations still need design, implementation and release gates. Sourcing is explicitly a staff flag without automatic cancellation. Local completion does not approve unresolved commercial policies.
