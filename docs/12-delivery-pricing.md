# Separate delivery fee and free-delivery threshold

Updated **2026-10-09** following the user's explicit change. Product prices no longer include delivery. Add a fixed **8.000 TND once per order**, regardless of item quantity, and make delivery free when qualifying merchandise is **100.000 TND or more**. Nationwide Tunisian coverage is confirmed; carrier contracts and delivery estimates remain operational work. This supersedes the 2026-10-08 policy adding 10.000 TND to every product unit.

The minimum of **10.000 TND is confirmed after reward discounts**, excluding delivery. The free-delivery threshold is provisionally also evaluated after discounts; that separate threshold basis is awaiting confirmation. The user's later “per order” answer is interpreted consistently with the explicit new 8 TND separate order fee, not as permission to retain the old embedded 10 TND allowance.

## Calculation

All persisted amounts use integer millimes (`1 TND = 1000 millimes`). Server-owned active product prices and quantities determine the quote:

```text
public_unit_price = stored_product_price // no delivery allowance
merchandise_subtotal = sum(public_unit_price × quantity)
reward_discount = optional_account_reward ? round_half_up(merchandise_subtotal / 10) : 0
net_merchandise = merchandise_subtotal - reward_discount
minimum_passes = net_merchandise >= 10000
separate_shipping = net_merchandise >= 100000 ? 0 : 8000 // provisional threshold basis
order_total = net_merchandise + separate_shipping
```

Guests cannot activate an account reward. The current public quote flow is guest-only; account reward examples below are design/domain examples, not customer checkout or a settled wallet. Never trust submitted client prices, delivery fees or balances.

## Examples

| Sample product | Product unit price |
|---|---:|
| Gentle face cleanser | **18.500 TND** |
| Everyday hair shampoo | **22.000 TND** |
| Body lotion | **9.500 TND** |

| Basket / policy boundary | Merchandise | Discount | Net merchandise | Delivery | Result |
|---|---:|---:|---:|---:|---|
| One cleanser | 18.500 | 0.000 | 18.500 | 8.000 | **26.500 TND** |
| Two cleansers | 37.000 | 0.000 | 37.000 | 8.000 | **45.000 TND** |
| Cleanser and shampoo | 40.500 | 0.000 | 40.500 | 8.000 | **48.500 TND** |
| One lotion | 9.500 | 0.000 | 9.500 | — | Rejected: delivery cannot meet the minimum |
| Two lotions | 19.000 | 0.000 | 19.000 | 8.000 | **27.000 TND** |
| Minimum, no reward | 10.000 | 0.000 | 10.000 | 8.000 | **18.000 TND** |
| Minimum basket with reward | 10.000 | 1.000 | 9.000 | — | Rejected after discount |
| Just below free delivery | 99.999 | 0.000 | 99.999 | 8.000 | **107.999 TND** |
| Free-delivery boundary | 100.000 | 0.000 | 100.000 | 0.000 | **100.000 TND** |
| 100 TND with reward | 100.000 | 10.000 | 90.000 | 8.000 | **98.000 TND**, under provisional threshold basis |

## Presentation and quote contract

Catalog cards display product prices. French, Arabic and English content discloses the fixed order fee and free-delivery threshold. The bag and successful quote show merchandise, discount, a distinct delivery line and final total. Show “free delivery” only when the threshold qualifies; do not label paid delivery as included or free.

`POST /api/quotes` reports configured separate delivery (`shippingConfigured: true`, `deliveryIncluded: false`), with authoritative item prices and `quote.shippingMillimes` of `8000` or `0`. Its `deliveryPolicy` records `fixedFeeMillimes: 8000`, `freeShippingThresholdMillimes: 100000`, `thresholdBasis: "net_merchandise_after_discount"` and `pricingPolicyVersion: "separate_delivery_v2"`. These fields represent pricing, not a carrier booking or accepted order. Switching languages cannot alter quantities, currency or money. Guest COD checkout now validates the reviewed quote again and saves its accepted snapshots; online payments, carrier bookings and refunds remain future work. [Guest checkout](15-guest-checkout.md)

## Historical snapshots and partial cancellations

New quotes/orders use the new policy. Accepted older order item prices and totals must retain their original snapshots; do not subtract the former allowance from an already accepted purchase. Runtime base-price fields for products need no data repricing because the removed 10 TND allowance was computed rather than stored in that field.

A future reviewed commerce migration must record the delivery-policy version, accepted shipping fee, product prices, allocated discount and accepted total. Line cancellations/refunds must be explicit records, not edits rewriting those accepted totals. Refund unavailable items at their original discounted line amount where money was collected; COD orders with no payment adjust the amount due rather than issuing a nonexistent payment refund. Actual line cancellation/refund services remain future implementation.

Still open: whether a merchant-caused partial cancellation keeps originally free delivery when the retained items fall below 100 TND, whether remaining merchandise below the minimum is fulfilled or requires customer choice, and the allocation of shipping refunds on full cancellation/returns. Proposed customer-friendly treatment is to preserve the accepted delivery charge on merchant-caused partial cancellations and ask the customer to accept the remaining order, subject to legal review. These proposals are not approved production policy.

## Rewards and verification boundaries

The user confirmed 28.500 TND → 29 points. Nearest-whole-point, half-up rounding across other values is the proposed generalization. Net merchandise after discount, excluding separate shipping, and awarding only after paid delivery remain proposed earning rules. Refunds remove corresponding earned points; restoring spent rewards on full cancellation is confirmed. Operational ledger/refund/negative-balance mechanics are not implemented by a price quote.

The previous 2026-10-08 inclusive-pricing API/browser checks and screenshots are historical evidence for a superseded policy. Current 2026-10-09 pricing checks and the additional guest COD checkout checks are recorded in [the test report](05-testing.md), including fixed/free delivery, minimums, accepted snapshots, retry/recovery and ownership. No test result changes the provisional status of the free-delivery basis or general earning policy, or implements refunds, wallet settlement or delivery jobs.

