using SkinShop.Domain;

var passed = 0;
void Check(string name, Action assertion)
{
    try { assertion(); passed++; Console.WriteLine($"PASS {name}"); }
    catch (Exception e) { Console.Error.WriteLine($"FAIL {name}: {e.Message}"); Environment.Exit(1); }
}
void Equal<T>(T expected, T actual) where T : notnull
{
    if (!EqualityComparer<T>.Default.Equals(expected, actual))
        throw new Exception($"Expected {expected}, got {actual}");
}
void Reject(string code, Action action)
{
    try { action(); } catch (RuleViolation e) { Equal(code, e.Code); return; }
    throw new Exception($"Expected rejection {code}");
}
Quote Q(long amount, bool activate = false, long points = 124, bool registered = true)
    => CommerceRules.QuoteCart([new(amount, 1)], registered, points, activate);

Check("BR minimum exact boundary adds separate delivery", () => Equal(18_000L, Q(10_000).TotalMillimes));
Check("BR one millime below minimum", () => Reject("minimum_order", () => Q(9_999)));
Check("BR fixed shipping cannot satisfy merchandise minimum", () => Reject("minimum_order", () => Q(9_000)));
Check("BR minimum evaluated after reward", () => Reject("minimum_order", () => Q(10_000, activate: true)));
Check("BR discounted minimum exact boundary", () => Equal(18_000L, Q(11_111, activate: true).TotalMillimes));
Check("BR discounted minimum one millime below", () => Reject("minimum_order", () => Q(11_110, activate: true)));
Check("BR no automatic reward", () => Equal(0L, Q(20_000, points: 300).DiscountMillimes));
Check("BR 124 points minus activated reward leaves 24", () => Equal(24L, 124 - Q(20_000, true).PointsToReserve));
Check("BR reward excludes shipping", () => Equal(26_000L, Q(20_000, true).TotalMillimes));
Check("BR delivery charged once for multiple units and lines", () => {
    var quote = CommerceRules.QuoteCart([new(18_500, 2), new(9_500, 1)], false, 0, false);
    Equal(46_500L, quote.SubtotalMillimes); Equal(8_000L, quote.ShippingMillimes); Equal(54_500L, quote.TotalMillimes);
});
Check("BR delivery separate for 18.500 example", () => {
    var quote = Q(18_500); Equal(18_500L, quote.SubtotalMillimes); Equal(8_000L, quote.ShippingMillimes); Equal(26_500L, quote.TotalMillimes);
});
Check("BR 99.500 below free delivery threshold", () => Equal(8_000L, Q(99_500).ShippingMillimes));
Check("BR one millime below free delivery threshold", () => Equal(8_000L, Q(99_999).ShippingMillimes));
Check("BR free delivery at exact 100 TND", () => Equal(100_000L, Q(100_000).TotalMillimes));
Check("BR free delivery above 100 TND", () => Equal(0L, Q(100_001).ShippingMillimes));
Check("BR free delivery threshold after reward discount", () => {
    var quote = Q(100_000, true); Equal(8_000L, quote.ShippingMillimes); Equal(98_000L, quote.TotalMillimes);
});
Check("BR discounted free delivery exact boundary", () => Equal(0L, Q(111_111, true).ShippingMillimes));
Check("BR discounted one millime below free delivery", () => Equal(8_000L, Q(111_110, true).ShippingMillimes));
Check("BR only one reward even above 200 points", () => Equal(100, Q(20_000, true, 300).PointsToReserve));
Check("BR 99 points cannot redeem", () => Reject("insufficient_points", () => Q(20_000, true, 99)));
Check("BR guest cannot redeem", () => Reject("account_required", () => Q(20_000, true, registered: false)));
Check("BR discount millime rounding below midpoint", () => Equal(1_200L, Q(12_004, true).DiscountMillimes));
Check("BR discount millime rounding at midpoint", () => Equal(1_201L, Q(12_005, true).DiscountMillimes));
Check("BR earning rounds 28.500 to 29", () => Equal(29L, CommerceRules.EarnedPoints(28_500, true, true, true)));
Check("BR earning rounds 28.400 to 28", () => Equal(28L, CommerceRules.EarnedPoints(28_400, true, true, true)));
Check("BR earning below midpoint rounds down", () => Equal(28L, CommerceRules.EarnedPoints(28_499, true, true, true)));
Check("BR earning above midpoint rounds up", () => Equal(29L, CommerceRules.EarnedPoints(28_501, true, true, true)));
Check("BR earning decimal rounding safely handles largest amount", () => Equal(9_223_372_036_854_776L, CommerceRules.EarnedPoints(long.MaxValue, true, true, true)));
Check("BR no points for guest", () => Equal(0L, CommerceRules.EarnedPoints(20_000, false, true, true)));
Check("BR no points before delivery", () => Equal(0L, CommerceRules.EarnedPoints(20_000, true, false, true)));
Check("BR no points for unpaid delivery", () => Equal(0L, CommerceRules.EarnedPoints(20_000, true, true, false)));
Check("BR points use net merchandise excluding delivery", () => {
    var quote = Q(20_000, true);
    Equal(18L, CommerceRules.EarnedPoints(quote.SubtotalMillimes - quote.DiscountMillimes, true, true, true));
});
Check("BR refund uses rounded remaining order earning", () => Equal(-1L, CommerceRules.RefundPointsAdjustment(29, 28_499)));
Check("BR small partial refund need not change rounded points", () => Equal(0L, CommerceRules.RefundPointsAdjustment(29, 28_500)));
Check("BR full refund reverses earnings", () => Equal(-20L, CommerceRules.RefundPointsAdjustment(20, 0)));
Check("BR successive partial refunds use current credited earnings", () => {
    var first = CommerceRules.RefundPointsAdjustment(20, 19_499);
    Equal(-1L, CommerceRules.RefundPointsAdjustment(20 + first, 18_499));
});
Check("BR invalid refund cannot earn more points", () => Reject("invalid_refund", () => CommerceRules.RefundPointsAdjustment(20, 21_000)));
Check("BR negative wallet can make an ordinary purchase", () => Equal(28_000L, Q(20_000, points: -1).TotalMillimes));
Check("BR negative wallet cannot redeem a reward", () => Reject("insufficient_points", () => Q(20_000, points: -1, activate: true)));
Check("BR negative net merchandise rejected", () => Reject("invalid_amount", () => CommerceRules.EarnedPoints(-1, true, true, true)));
Check("BR negative refund remainder rejected", () => Reject("invalid_amount", () => CommerceRules.RefundPointsAdjustment(20, -1)));
Check("BR empty cart rejected", () => Reject("empty_cart", () => CommerceRules.QuoteCart([], false, 0, false)));
Check("BR zero quantity rejected", () => Reject("invalid_line", () => CommerceRules.QuoteCart([new(20_000, 0)], false, 0, false)));
Check("BR excessive quantity rejected", () => Reject("invalid_line", () => CommerceRules.QuoteCart([new(20_000, 101)], false, 0, false)));
Check("BR negative price rejected", () => Reject("invalid_line", () => Q(-1)));
Check("BR quantity multiplies exactly", () => Equal(19_000L, CommerceRules.QuoteCart([new(9_500, 2)], false, 0, false).SubtotalMillimes));
Check("BR overflow fails closed", () => {
    try { CommerceRules.QuoteCart([new(long.MaxValue, 2)], false, 0, false); }
    catch (OverflowException) { return; }
    throw new Exception("Expected overflow rejection");
});
Check("FR admin required for status changes", () => Equal(false, OrderWorkflow.CanTransition(FulfillmentStatus.Packed, FulfillmentStatus.Shipped, false, true, false, PaymentStatus.Paid)));
Check("FR exact SKU secured before packing", () => Equal(false, OrderWorkflow.CanTransition(FulfillmentStatus.Sourcing, FulfillmentStatus.Packed, true, false, false, PaymentStatus.Pending)));
Check("FR packed order can ship for COD", () => Equal(true, OrderWorkflow.CanTransition(FulfillmentStatus.Packed, FulfillmentStatus.Shipped, true, true, false, PaymentStatus.Pending)));
Check("FR delivered requires paid", () => Equal(false, OrderWorkflow.CanTransition(FulfillmentStatus.OutForDelivery, FulfillmentStatus.Delivered, true, true, true, PaymentStatus.Pending)));
Check("FR delivered requires carrier confirmation", () => Equal(false, OrderWorkflow.CanTransition(FulfillmentStatus.Shipped, FulfillmentStatus.Delivered, true, true, false, PaymentStatus.Paid)));
Check("FR delivered when paid and carrier confirms", () => Equal(true, OrderWorkflow.CanTransition(FulfillmentStatus.OutForDelivery, FulfillmentStatus.Delivered, true, true, true, PaymentStatus.Paid)));
Check("FR delivered cannot be cancelled; use return workflow", () => Equal(false, OrderWorkflow.CanTransition(FulfillmentStatus.Delivered, FulfillmentStatus.Cancelled, true, true, true, PaymentStatus.Paid)));
Check("FR sourcing can cancel", () => Equal(true, OrderWorkflow.CanTransition(FulfillmentStatus.Sourcing, FulfillmentStatus.Cancelled, true, false, false, PaymentStatus.Paid)));
Check("FR cannot skip packing", () => Equal(false, OrderWorkflow.CanTransition(FulfillmentStatus.Confirmed, FulfillmentStatus.Shipped, true, true, false, PaymentStatus.Paid)));

Console.WriteLine($"{passed} domain checks passed. No database, payment, concurrency, or security certification implied.");
