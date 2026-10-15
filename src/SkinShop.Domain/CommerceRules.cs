namespace SkinShop.Domain;

public sealed class RuleViolation(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

public sealed record CartLine(long UnitPriceMillimes, int Quantity);
public sealed record Quote(long SubtotalMillimes, long DiscountMillimes,
    long ShippingMillimes, long TotalMillimes, int PointsToReserve);

// These shop policies are documented in docs/02-requirements.md.
// They must run on the server with prices and loyalty balances loaded by the server.
public static class CommerceRules
{
    public const long MinimumMerchandiseMillimes = 10_000;
    public const long FixedDeliveryMillimes = 8_000;
    public const long FreeDeliveryThresholdMillimes = 100_000;
    public const int RewardCostPoints = 100;

    public static Quote QuoteCart(IReadOnlyCollection<CartLine> lines,
        bool isRegisteredCustomer, long availablePoints, bool activateReward)
    {
        if (lines.Count == 0)
            throw new RuleViolation("empty_cart", "Add an item to the cart.");
        // Refunds may leave a negative wallet. Ordinary purchases remain available;
        // only reward redemption requires the positive balance checked below.

        long subtotal = 0;
        checked
        {
            foreach (var line in lines)
            {
                if (line.UnitPriceMillimes < 0 || line.Quantity is < 1 or > 100)
                    throw new RuleViolation("invalid_line", "Each line needs a nonnegative price and a quantity from 1 to 100.");
                subtotal += line.UnitPriceMillimes * line.Quantity;
            }
        }
        if (activateReward && !isRegisteredCustomer)
            throw new RuleViolation("account_required", "Rewards require a customer account.");
        if (activateReward && availablePoints < RewardCostPoints)
            throw new RuleViolation("insufficient_points", "At least 100 available points are required.");

        // Round the 10% discount to the nearest millime, midpoint away from zero.
        // Decimal avoids overflow and binary floating-point error during rounding.
        var discount = activateReward
            ? checked((long)decimal.Round(subtotal / 10m, 0, MidpointRounding.AwayFromZero)) : 0;
        var netMerchandise = subtotal - discount;
        if (netMerchandise < MinimumMerchandiseMillimes)
            throw new RuleViolation("minimum_order", "The merchandise total after discounts must be at least 10.000 TND, excluding delivery.");
        var shippingMillimes = netMerchandise >= FreeDeliveryThresholdMillimes ? 0 : FixedDeliveryMillimes;
        return new(subtotal, discount, shippingMillimes,
            checked(netMerchandise + shippingMillimes), activateReward ? RewardCostPoints : 0);
    }

    public static long EarnedPoints(long netMerchandiseMillimes, bool isRegisteredCustomer, bool delivered, bool paymentConfirmed)
    {
        if (netMerchandiseMillimes < 0)
            throw new RuleViolation("invalid_amount", "Net merchandise cannot be negative.");
        return isRegisteredCustomer && delivered && paymentConfirmed ? RoundedPoints(netMerchandiseMillimes) : 0;
    }

    // Pass the currently credited earning points for this order, after earlier refund adjustments.
    public static long RefundPointsAdjustment(long currentCreditedPoints, long remainingNetMerchandiseMillimes)
    {
        if (currentCreditedPoints < 0 || remainingNetMerchandiseMillimes < 0)
            throw new RuleViolation("invalid_amount", "Refund point inputs cannot be negative.");
        var target = RoundedPoints(remainingNetMerchandiseMillimes);
        if (target > currentCreditedPoints)
            throw new RuleViolation("invalid_refund", "A refund cannot increase earned points.");
        return target - currentCreditedPoints;
    }

    private static long RoundedPoints(long netMerchandiseMillimes)
        => checked((long)decimal.Round(netMerchandiseMillimes / 1_000m, 0, MidpointRounding.AwayFromZero));
}

public enum FulfillmentStatus { Confirmed, Sourcing, Packed, Shipped, OutForDelivery, Delivered, Cancelled }
public enum PaymentStatus { Pending, Paid, Failed, RefundPending, PartiallyRefunded, Refunded }

public static class OrderWorkflow
{
    public static bool CanTransition(FulfillmentStatus from, FulfillmentStatus to,
        bool isAdmin, bool exactItemsSecured, bool deliveryConfirmed, PaymentStatus payment)
    {
        if (!isAdmin || from == to) return false;
        return (from, to) switch
        {
            (FulfillmentStatus.Confirmed, FulfillmentStatus.Sourcing) => true,
            (FulfillmentStatus.Confirmed or FulfillmentStatus.Sourcing, FulfillmentStatus.Packed) => exactItemsSecured,
            (FulfillmentStatus.Packed, FulfillmentStatus.Shipped) => true,
            (FulfillmentStatus.Shipped, FulfillmentStatus.OutForDelivery) => true,
            (FulfillmentStatus.Shipped or FulfillmentStatus.OutForDelivery, FulfillmentStatus.Delivered)
                => deliveryConfirmed && payment == PaymentStatus.Paid,
            (FulfillmentStatus.Confirmed or FulfillmentStatus.Sourcing or FulfillmentStatus.Packed,
                FulfillmentStatus.Cancelled) => true,
            _ => false
        };
    }
}
