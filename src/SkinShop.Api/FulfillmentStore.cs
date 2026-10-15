using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Npgsql;
using NpgsqlTypes;
using SkinShop.Domain;

public sealed record SourcingRequest(int ExpectedVersion, string ProductId, string State, int SecuredQuantity, bool ExactItemVerified, string? SupplierReference = null);
public sealed record CancellationRequest(int ExpectedVersion, string ProductId, int Quantity, string Reason);
public sealed record RefundItemRequest(string ProductId, int Quantity);
public sealed record RefundRequest(int ExpectedVersion, RefundItemRequest[]? Items, bool IncludeShipping, string Reason);
public sealed record ConfirmRefundRequest(int ExpectedVersion, string ExternalReference);
public sealed record CustomerDecisionRequest(int ExpectedVersion, string Decision);
public sealed record FulfillmentLine(string ProductId, string ProductName, int Quantity, long UnitPriceMillimes,
    long DiscountMillimes, long NetMillimes, string SourceState, int SecuredQuantity, int CancelledQuantity,
    int RemainingQuantity, long CancelledNetMillimes,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? ExactItemVerified = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SupplierReference = null);
public sealed record FulfillmentRefund(string Id, string State, long NetMerchandiseMillimes, long ShippingMillimes,
    long TotalMillimes, DateTimeOffset CreatedAt, DateTimeOffset? ConfirmedAt, RefundItemRequest[] Items,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Reason = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExternalReference = null);
public sealed record FulfillmentView(int OrderVersion, DateTimeOffset AcceptedAt, DateTimeOffset SourceDeadline,
    bool IsSourceOverdue, bool AwaitingCustomerDecision, string DecisionState, FulfillmentLine[] Lines,
    long CancelledNetMillimes, long CurrentTotalMillimes, long AmountToCollectMillimes,
    long RefundPendingMillimes, long RefundCompletedMillimes, FulfillmentRefund[] Refunds);

// All mutations share the commerce advisory transaction lock. Original order JSON
// and original acceptance receipts are never repriced or rewritten by this store.
public sealed class FulfillmentStore(AdminStore admin, NpgsqlDataSource source)
{
    public static Guid Key(HttpContext context)
    {
        if (context.Request.Headers["Idempotency-Key"].Count != 1) throw new ApiProblem("invalid_idempotency_key");
        return Key(context.Request.Headers["Idempotency-Key"].ToString());
    }
    public static Guid Key(string value)
        => Guid.TryParseExact(value, "D", out var key) && key != Guid.Empty ? key : throw new ApiProblem("invalid_idempotency_key");
    public async Task<FulfillmentView> ReadAsync(string id, bool staff)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var order = await admin.GetAsync<OrderEntity>(id, connection, transaction) ?? throw new ApiProblem("not_found", 404);
        return await ViewAsync(order, staff, connection, transaction);
    }
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private sealed record Context(DateTimeOffset AcceptedAt, DateTimeOffset Deadline, string Decision);

    public static async Task InitializeAsync(OrderEntity order, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using (var exists = new NpgsqlCommand("SELECT 1 FROM shop_order_fulfillment WHERE order_id=@id", connection, transaction))
        {
            exists.Parameters.AddWithValue("id", order.Id);
            if (await exists.ExecuteScalarAsync() is not null) return;
        }
        DateTimeOffset accepted;
        await using (var created = new NpgsqlCommand("SELECT created_at FROM shop_admin_orders WHERE id=@id", connection, transaction))
        {
            created.Parameters.AddWithValue("id", order.Id);
            accepted = new DateTimeOffset((DateTime)(await created.ExecuteScalarAsync())!);
        }
        await using (var command = new NpgsqlCommand("INSERT INTO shop_order_fulfillment(order_id,accepted_at,source_deadline) VALUES(@id,@accepted,@deadline)", connection, transaction))
        {
            command.Parameters.AddWithValue("id", order.Id); command.Parameters.AddWithValue("accepted", accepted);
            command.Parameters.AddWithValue("deadline", accepted.AddHours(48)); await command.ExecuteNonQueryAsync();
        }
        var allocations = AllocateDiscount(order.Items, order.DiscountMillimes);
        var historicalSecured = order.Status is "packed" or "shipped" or "out_for_delivery" or "delivered";
        for (var index = 0; index < order.Items.Length; index++)
        {
            var item = order.Items[index];
            await using var command = new NpgsqlCommand("INSERT INTO shop_order_fulfillment_lines(order_id,product_id,ordinal,product_name,quantity,unit_price_millimes,discount_millimes,source_state,secured_quantity,cancelled_quantity,exact_item_verified) VALUES(@order,@product,@ordinal,@name,@quantity,@price,@discount,@state,@secured,@cancelled,@verified)", connection, transaction);
            command.Parameters.AddWithValue("order", order.Id); command.Parameters.AddWithValue("product", item.ProductId);
            command.Parameters.AddWithValue("ordinal", index); command.Parameters.AddWithValue("name", item.ProductName);
            command.Parameters.AddWithValue("quantity", item.Quantity); command.Parameters.AddWithValue("price", item.UnitPriceMillimes);
            command.Parameters.AddWithValue("discount", allocations[index]); command.Parameters.AddWithValue("state", historicalSecured ? "secured" : "searching");
            command.Parameters.AddWithValue("secured", historicalSecured ? item.Quantity : 0);
            command.Parameters.AddWithValue("cancelled", order.Status == "cancelled" ? item.Quantity : 0);
            command.Parameters.AddWithValue("verified", historicalSecured); await command.ExecuteNonQueryAsync();
        }
    }

    private static long[] AllocateDiscount(OrderItem[] items, long discount)
    {
        var gross = items.Select(i => checked(i.UnitPriceMillimes * i.Quantity)).ToArray();
        var subtotal = gross.Aggregate(0L, (sum, value) => checked(sum + value));
        if (discount < 0 || discount > subtotal) throw new ApiProblem("invalid_order_amount");
        if (subtotal == 0) return new long[items.Length];
        var result = gross.Select(value => (long)decimal.Floor(discount * (decimal)value / subtotal)).ToArray();
        var remainder = discount - result.Sum();
        var priority = Enumerable.Range(0, items.Length).OrderByDescending(i => discount * (decimal)gross[i] / subtotal - result[i]).ThenBy(i => i).ToArray();
        for (var i = 0; i < remainder; i++) result[priority[i]]++;
        return result;
    }

    public async Task<FulfillmentView> ViewAsync(OrderEntity order, bool staff = false, NpgsqlConnection? connection = null, NpgsqlTransaction? transaction = null)
    {
        await using var owned = connection is null ? await source.OpenConnectionAsync() : null;
        var db = connection ?? owned!;
        Context? context;
        await using (var command = new NpgsqlCommand("SELECT accepted_at,source_deadline,decision_state FROM shop_order_fulfillment WHERE order_id=@order", db, transaction))
        {
            command.Parameters.AddWithValue("order", order.Id); await using var reader = await command.ExecuteReaderAsync();
            context = await reader.ReadAsync() ? new(reader.GetFieldValue<DateTimeOffset>(0), reader.GetFieldValue<DateTimeOffset>(1), reader.GetString(2)) : null;
        }
        var lines = new List<FulfillmentLine>();
        if (context is null)
        {
            DateTimeOffset accepted;
            await using (var command = new NpgsqlCommand("SELECT created_at FROM shop_admin_orders WHERE id=@id", db, transaction))
            { command.Parameters.AddWithValue("id", order.Id); accepted = new DateTimeOffset((DateTime)(await command.ExecuteScalarAsync())!); }
            context = new(accepted, accepted.AddHours(48), "not_required");
            var discounts = AllocateDiscount(order.Items, order.DiscountMillimes);
            var secured = order.Status is "packed" or "shipped" or "out_for_delivery" or "delivered";
            for (var i = 0; i < order.Items.Length; i++)
            {
                var item = order.Items[i]; var cancelled = order.Status == "cancelled" ? item.Quantity : 0;
                var net = checked(item.Quantity * item.UnitPriceMillimes - discounts[i]);
                lines.Add(new(item.ProductId, item.ProductName, item.Quantity, item.UnitPriceMillimes, discounts[i], net,
                    secured ? "secured" : "searching", secured ? item.Quantity : 0, cancelled, item.Quantity - cancelled,
                    cancelled == 0 ? 0 : net, staff ? secured : null));
            }
        }
        else
        {
            await using var command = new NpgsqlCommand("SELECT product_id,product_name,quantity,unit_price_millimes,discount_millimes,source_state,secured_quantity,cancelled_quantity,exact_item_verified,supplier_reference FROM shop_order_fulfillment_lines WHERE order_id=@order ORDER BY ordinal", db, transaction);
            command.Parameters.AddWithValue("order", order.Id); await using var reader = await command.ExecuteReaderAsync();
            while (await reader.ReadAsync())
            {
                var quantity = reader.GetInt32(2); var price = reader.GetInt64(3); var discount = reader.GetInt64(4); var cancelled = reader.GetInt32(7);
                lines.Add(new(reader.GetString(0), reader.GetString(1), quantity, price, discount, checked(price * quantity - discount),
                    reader.GetString(5), reader.GetInt32(6), cancelled, quantity - cancelled,
                    NetForQuantity(price, discount, quantity, cancelled), staff ? reader.GetBoolean(8) : null,
                    staff && !reader.IsDBNull(9) ? reader.GetString(9) : null));
            }
        }
        var refunds = new List<FulfillmentRefund>();
        await using (var command = new NpgsqlCommand("SELECT id,state,net_merchandise_millimes,shipping_millimes,total_millimes,created_at,confirmed_at,reason,external_reference FROM shop_order_refunds WHERE order_id=@order ORDER BY created_at,id", db, transaction))
        {
            command.Parameters.AddWithValue("order", order.Id); await using var reader = await command.ExecuteReaderAsync();
            while (await reader.ReadAsync()) refunds.Add(new(reader.GetString(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt64(3), reader.GetInt64(4),
                reader.GetFieldValue<DateTimeOffset>(5), reader.IsDBNull(6) ? null : reader.GetFieldValue<DateTimeOffset>(6), [],
                staff ? reader.GetString(7) : null, staff && !reader.IsDBNull(8) ? reader.GetString(8) : null));
        }
        for (var i = 0; i < refunds.Count; i++)
        {
            await using var command = new NpgsqlCommand("SELECT product_id,quantity FROM shop_order_refund_lines WHERE refund_id=@refund ORDER BY product_id", db, transaction);
            command.Parameters.AddWithValue("refund", refunds[i].Id); await using var reader = await command.ExecuteReaderAsync();
            var items = new List<RefundItemRequest>(); while (await reader.ReadAsync()) items.Add(new(reader.GetString(0), reader.GetInt32(1)));
            refunds[i] = refunds[i] with { Items = items.ToArray() };
        }
        var cancelledNet = lines.Sum(i => i.CancelledNetMillimes);
        var remaining = lines.Sum(i => i.RemainingQuantity);
        var total = remaining == 0 || order.Status == "cancelled" ? 0 : checked(order.TotalMillimes - cancelledNet);
        return new(order.Version, context.AcceptedAt, context.Deadline,
            order.Status is "confirmed" or "sourcing" && DateTimeOffset.UtcNow > context.Deadline && lines.Any(l => l.RemainingQuantity > l.SecuredQuantity),
            context.Decision == "pending", context.Decision, lines.ToArray(), cancelledNet, total,
            order.PaymentStatus == "pending" ? total : 0,
            refunds.Where(r => r.State == "pending").Sum(r => r.TotalMillimes), refunds.Where(r => r.State == "completed").Sum(r => r.TotalMillimes), refunds.ToArray());
    }

    private static long NetForQuantity(long price, long discount, int originalQuantity, int quantity)
        => checked((long)decimal.Floor((price * (decimal)originalQuantity - discount) * quantity / originalQuantity));

    public async Task<FulfillmentView> SourcingAsync(string id, SourcingRequest input, string actor)
    {
        if (input.State is not "searching" and not "secured" and not "unavailable") throw new ApiProblem("invalid_sourcing_state");
        Reference(input.SupplierReference, required: false);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var order = await RequiredOrder(id, input.ExpectedVersion, connection, transaction); PreShipment(order);
            if (order.Status == "packed") throw new ApiProblem("pre_shipment_unpaid_required", 409);
            await InitializeAsync(order, connection, transaction);
            var view = await ViewAsync(order, true, connection, transaction);
            var line = view.Lines.SingleOrDefault(l => l.ProductId == input.ProductId) ?? throw new ApiProblem("order_item_not_found", 404);
            if (line.RemainingQuantity == 0 || input.SecuredQuantity < 0 || input.SecuredQuantity > line.RemainingQuantity
                || (input.State == "secured" && (input.SecuredQuantity != line.RemainingQuantity || !input.ExactItemVerified))
                || (input.State == "unavailable" && input.SecuredQuantity != 0)
                || (input.SecuredQuantity > 0 && !input.ExactItemVerified)) throw new ApiProblem("invalid_sourcing_quantity");
            await using var command = new NpgsqlCommand("UPDATE shop_order_fulfillment_lines SET source_state=@state,secured_quantity=@quantity,exact_item_verified=@verified,supplier_reference=@reference WHERE order_id=@order AND product_id=@product", connection, transaction);
            command.Parameters.AddWithValue("state", input.State); command.Parameters.AddWithValue("quantity", input.SecuredQuantity);
            command.Parameters.AddWithValue("verified", input.ExactItemVerified); command.Parameters.AddWithValue("reference", NpgsqlDbType.Text, (object?)input.SupplierReference ?? DBNull.Value);
            command.Parameters.AddWithValue("order", id); command.Parameters.AddWithValue("product", input.ProductId); await command.ExecuteNonQueryAsync();
            if (order.Status == "confirmed") order.Status = "sourcing";
            order.ExactItemsSecured = false;
            await admin.UpdateAsync(order, order.Version, actor, "source_item", connection, transaction);
            var result = await ViewAsync(order, true, connection, transaction); await transaction.CommitAsync(); return result;
        }
    }

    public async Task<FulfillmentView> CancelAsync(string id, CancellationRequest input, Guid key, string actor)
    {
        Text(input.Reason, 500); var fingerprint = Fingerprint("cancel", input);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            if (await Replayed(id, key, fingerprint, connection, transaction)) return await ExistingView(id, connection, transaction);
            var order = await RequiredOrder(id, input.ExpectedVersion, connection, transaction); PreShipment(order);
            await InitializeAsync(order, connection, transaction);
            var view = await ViewAsync(order, true, connection, transaction);
            var line = view.Lines.SingleOrDefault(l => l.ProductId == input.ProductId) ?? throw new ApiProblem("order_item_not_found", 404);
            if (line.SourceState != "unavailable" || input.Quantity < 1 || input.Quantity > line.RemainingQuantity - line.SecuredQuantity) throw new ApiProblem("invalid_cancellation_quantity");
            await CancelQuantity(id, line.ProductId, input.Quantity, connection, transaction);
            await FinishCancellation(order, connection, transaction);
            await admin.UpdateAsync(order, order.Version, actor, "cancel_item", connection, transaction);
            await AccountStore.SettleOrderAsync(order, connection, transaction);
            await SaveOperation(id, key, fingerprint, "cancel", connection, transaction);
            var result = await ViewAsync(order, true, connection, transaction); await transaction.CommitAsync(); return result;
        }
    }

    private static async Task CancelQuantity(string id, string product, int quantity, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("UPDATE shop_order_fulfillment_lines SET cancelled_quantity=cancelled_quantity+@quantity,secured_quantity=LEAST(secured_quantity,quantity-cancelled_quantity-@quantity) WHERE order_id=@id AND product_id=@product", connection, transaction);
        command.Parameters.AddWithValue("quantity", quantity); command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("product", product); await command.ExecuteNonQueryAsync();
    }
    private async Task FinishCancellation(OrderEntity order, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        var view = await ViewAsync(order, true, connection, transaction);
        var all = view.Lines.All(l => l.RemainingQuantity == 0);
        await SetDecision(order.Id, all ? "cancelled" : "pending", connection, transaction);
        order.Status = all ? "cancelled" : "sourcing"; order.ExactItemsSecured = false;
    }
    private static async Task SetDecision(string id, string decision, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("UPDATE shop_order_fulfillment SET decision_state=@decision WHERE order_id=@id", connection, transaction);
        command.Parameters.AddWithValue("decision", decision); command.Parameters.AddWithValue("id", id); await command.ExecuteNonQueryAsync();
    }

    public async Task<CheckoutReceipt> DecideAsync(string id, CustomerDecisionRequest input, Guid key, string? customerId, string? guestOwnerHash, CustomerIdentity? identity)
    {
        if (input.Decision is not "accept_remaining" and not "cancel_remaining") throw new ApiProblem("invalid_customer_decision");
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var order = await admin.GetAsync<OrderEntity>(id, connection, transaction) ?? throw new ApiProblem("not_found", 404);
            var scope = await OwnerScope(order, customerId, guestOwnerHash, identity, connection, transaction);
            var fingerprint = Fingerprint("decision", input);
            if (await Replayed(id, key, fingerprint, connection, transaction, scope))
                return CheckoutStore.Receipt(order) with { Fulfillment = await ViewAsync(order, false, connection, transaction) };
            Check(order, input.ExpectedVersion); PreShipment(order);
            await InitializeAsync(order, connection, transaction);
            var view = await ViewAsync(order, false, connection, transaction);
            if (!view.AwaitingCustomerDecision) throw new ApiProblem("customer_decision_not_pending", 409);
            if (input.Decision == "cancel_remaining")
            {
                foreach (var line in view.Lines.Where(l => l.RemainingQuantity > 0)) await CancelQuantity(id, line.ProductId, line.RemainingQuantity, connection, transaction);
                order.Status = "cancelled"; order.ExactItemsSecured = false;
                await SetDecision(id, "cancelled", connection, transaction);
            }
            else await SetDecision(id, "accepted", connection, transaction);
            await admin.UpdateAsync(order, order.Version, customerId ?? "guest", "customer_partial_decision", connection, transaction);
            await AccountStore.SettleOrderAsync(order, connection, transaction);
            await SaveOperation(id, key, fingerprint, "decision", connection, transaction, scope);
            var result = CheckoutStore.Receipt(order) with { Fulfillment = await ViewAsync(order, false, connection, transaction) };
            await transaction.CommitAsync(); return result;
        }
    }

    public async Task<FulfillmentView> RefundAsync(string id, RefundRequest input, Guid key, string actor)
    {
        Text(input.Reason, 500);
        if (input.Items is null || input.Items.Length > 50 || (input.Items.Length == 0 && !input.IncludeShipping) || input.Items.Any(i => i is null || i.Quantity is < 1 or > 100)
            || input.Items.Select(i => i.ProductId).Distinct().Count() != input.Items.Length) throw new ApiProblem("invalid_refund_items");
        var fingerprint = Fingerprint("refund", input);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            if (await Replayed(id, key, fingerprint, connection, transaction)) return await ExistingView(id, connection, transaction);
            var order = await RequiredOrder(id, input.ExpectedVersion, connection, transaction);
            if (order.Status != "delivered" || order.PaymentStatus is not "paid" and not "partially_refunded" || !order.PaymentConfirmed || !order.DeliveryConfirmed)
                throw new ApiProblem("paid_delivery_required", 409);
            await InitializeAsync(order, connection, transaction);
            var view = await ViewAsync(order, true, connection, transaction);
            var allocations = new List<(RefundItemRequest Item, long Net)>();
            foreach (var item in input.Items)
            {
                var line = view.Lines.SingleOrDefault(l => l.ProductId == item.ProductId) ?? throw new ApiProblem("order_item_not_found", 404);
                var reserved = view.Refunds.SelectMany(r => r.Items).Where(i => i.ProductId == item.ProductId).Sum(i => i.Quantity);
                if (reserved + item.Quantity > line.RemainingQuantity) throw new ApiProblem("refund_quantity_exceeded", 409);
                var before = line.CancelledQuantity + reserved;
                var net = checked(NetForQuantity(line.UnitPriceMillimes, line.DiscountMillimes, line.Quantity, before + item.Quantity)
                    - NetForQuantity(line.UnitPriceMillimes, line.DiscountMillimes, line.Quantity, before));
                allocations.Add((item, net));
            }
            long shipping = 0;
            if (input.IncludeShipping)
            {
                if (view.Refunds.Any(r => r.ShippingMillimes > 0)) throw new ApiProblem("shipping_already_refunded", 409);
                if (view.Lines.Any(l => view.Refunds.SelectMany(r => r.Items).Where(i => i.ProductId == l.ProductId).Sum(i => i.Quantity)
                    + input.Items.Where(i => i.ProductId == l.ProductId).Sum(i => i.Quantity) != l.RemainingQuantity))
                    throw new ApiProblem("shipping_refund_requires_all_items");
                shipping = order.ShippingMillimes;
            }
            var netMerchandise = allocations.Sum(i => i.Net); var total = checked(netMerchandise + shipping);
            if (total <= 0 || checked(view.RefundPendingMillimes + view.RefundCompletedMillimes + total) > view.CurrentTotalMillimes)
                throw new ApiProblem("refund_amount_exceeded", 409);
            var refundId = Guid.NewGuid().ToString("N");
            await using (var command = new NpgsqlCommand("INSERT INTO shop_order_refunds(id,order_id,net_merchandise_millimes,shipping_millimes,total_millimes,reason) VALUES(@id,@order,@net,@shipping,@total,@reason)", connection, transaction))
            {
                command.Parameters.AddWithValue("id", refundId); command.Parameters.AddWithValue("order", id);
                command.Parameters.AddWithValue("net", netMerchandise); command.Parameters.AddWithValue("shipping", shipping);
                command.Parameters.AddWithValue("total", total); command.Parameters.AddWithValue("reason", input.Reason.Trim()); await command.ExecuteNonQueryAsync();
            }
            foreach (var allocation in allocations)
            {
                await using var command = new NpgsqlCommand("INSERT INTO shop_order_refund_lines(refund_id,order_id,product_id,quantity,net_millimes) VALUES(@refund,@order,@product,@quantity,@net)", connection, transaction);
                command.Parameters.AddWithValue("refund", refundId); command.Parameters.AddWithValue("order", id);
                command.Parameters.AddWithValue("product", allocation.Item.ProductId); command.Parameters.AddWithValue("quantity", allocation.Item.Quantity);
                command.Parameters.AddWithValue("net", allocation.Net); await command.ExecuteNonQueryAsync();
            }
            await admin.UpdateAsync(order, order.Version, actor, "request_refund", connection, transaction);
            await SaveOperation(id, key, fingerprint, "refund", connection, transaction);
            var result = await ViewAsync(order, true, connection, transaction); await transaction.CommitAsync(); return result;
        }
    }

    public async Task<FulfillmentView> ConfirmRefundAsync(string id, string refundId, ConfirmRefundRequest input, Guid key, string actor)
    {
        Reference(input.ExternalReference, required: true); var fingerprint = Fingerprint("confirm_refund", new { refundId, input });
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            if (await Replayed(id, key, fingerprint, connection, transaction)) return await ExistingView(id, connection, transaction);
            var order = await RequiredOrder(id, input.ExpectedVersion, connection, transaction);
            var view = await ViewAsync(order, true, connection, transaction);
            var refund = view.Refunds.SingleOrDefault(r => r.Id == refundId) ?? throw new ApiProblem("refund_not_found", 404);
            if (refund.State != "pending") throw new ApiProblem("refund_already_completed", 409);
            await using (var command = new NpgsqlCommand("UPDATE shop_order_refunds SET state='completed',confirmed_at=now(),external_reference=@reference WHERE id=@id AND order_id=@order", connection, transaction))
            {
                command.Parameters.AddWithValue("reference", input.ExternalReference); command.Parameters.AddWithValue("id", refundId);
                command.Parameters.AddWithValue("order", id); await command.ExecuteNonQueryAsync();
            }
            var completedTotal = checked(view.RefundCompletedMillimes + refund.TotalMillimes);
            order.PaymentStatus = completedTotal == view.CurrentTotalMillimes ? "refunded" : "partially_refunded";
            await AdjustRefundPoints(order, refundId, view, refund, connection, transaction);
            await admin.UpdateAsync(order, order.Version, actor, "record_external_refund", connection, transaction);
            await SaveOperation(id, key, fingerprint, "confirm_refund", connection, transaction);
            var result = await ViewAsync(order, true, connection, transaction); await transaction.CommitAsync(); return result;
        }
    }

    private static async Task AdjustRefundPoints(OrderEntity order, string refundId, FulfillmentView view, FulfillmentRefund refund, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        var loyalty = await AccountStore.LoyaltyContextAsync(order.Id, connection, transaction); if (loyalty is null) return;
        long credited;
        await using (var command = new NpgsqlCommand("SELECT COALESCE((SELECT sum(points) FROM shop_loyalty_ledger WHERE order_id=@order AND kind='earned'),0) + COALESCE((SELECT sum(points) FROM shop_loyalty_refund_adjustments WHERE order_id=@order),0)", connection, transaction))
        { command.Parameters.AddWithValue("order", order.Id); credited = checked((long)(decimal)(await command.ExecuteScalarAsync())!); }
        if (credited == 0) return; // Legacy paid orders without an earning event never gain or lose points retroactively.
        var refundedNet = checked(view.Refunds.Where(r => r.State == "completed").Sum(r => r.NetMerchandiseMillimes) + refund.NetMerchandiseMillimes);
        var remainingNet = checked(loyalty.NetMerchandiseMillimes - view.CancelledNetMillimes - refundedNet);
        var adjustment = CommerceRules.RefundPointsAdjustment(credited, remainingNet);
        if (adjustment == 0) return;
        await using var insert = new NpgsqlCommand("INSERT INTO shop_loyalty_refund_adjustments(id,refund_id,customer_id,order_id,points) VALUES(@id,@refund,@customer,@order,@points)", connection, transaction);
        insert.Parameters.AddWithValue("id", Guid.NewGuid().ToString("N")); insert.Parameters.AddWithValue("refund", refundId);
        insert.Parameters.AddWithValue("customer", loyalty.CustomerId); insert.Parameters.AddWithValue("order", order.Id);
        insert.Parameters.AddWithValue("points", adjustment); await insert.ExecuteNonQueryAsync();
    }

    public async Task ValidateGenericUpdateAsync(OrderEntity input, OrderEntity old, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await InitializeAsync(old, connection, transaction);
        if (input.CustomerId != old.CustomerId || input.Items.Length != old.Items.Length || input.Items.Where((item, i) => item.ProductId != old.Items[i].ProductId || item.Quantity != old.Items[i].Quantity).Any())
            throw new ApiProblem("fulfillment_order_items_locked", 409);
        var view = await ViewAsync(old, true, connection, transaction);
        if (input.Status is "packed" or "shipped" or "out_for_delivery" && (view.AwaitingCustomerDecision || view.Lines.All(l => l.RemainingQuantity == 0)))
            throw new ApiProblem("customer_decision_required", 409);
        if (input.Status == "packed" && old.Status != "packed" && view.Lines.Any(l => l.RemainingQuantity > 0 && (l.SourceState != "secured" || l.SecuredQuantity != l.RemainingQuantity || l.ExactItemVerified != true)))
            throw new ApiProblem("items_not_secured", 409);
        if (input.Status == "cancelled" && old.Status != "cancelled")
        {
            if (old.PaymentStatus != "pending") throw new ApiProblem("paid_order_requires_refund");
            foreach (var line in view.Lines.Where(l => l.RemainingQuantity > 0)) await CancelQuantity(old.Id, line.ProductId, line.RemainingQuantity, connection, transaction);
            await SetDecision(old.Id, "cancelled", connection, transaction);
        }
    }

    public static async Task<long> CancelledNetAsync(string orderId, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("SELECT unit_price_millimes,discount_millimes,quantity,cancelled_quantity FROM shop_order_fulfillment_lines WHERE order_id=@order", connection, transaction);
        command.Parameters.AddWithValue("order", orderId); await using var reader = await command.ExecuteReaderAsync();
        long total = 0; while (await reader.ReadAsync()) total = checked(total + NetForQuantity(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt32(2), reader.GetInt32(3)));
        return total;
    }
    public static async Task<bool> ReviewEligibleAsync(string orderId, string productId, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("SELECT quantity-cancelled_quantity-COALESCE((SELECT sum(rl.quantity) FROM shop_order_refund_lines rl JOIN shop_order_refunds r ON r.id=rl.refund_id WHERE rl.order_id=l.order_id AND rl.product_id=l.product_id AND r.state='completed'),0) FROM shop_order_fulfillment_lines l WHERE l.order_id=@order AND l.product_id=@product", connection, transaction);
        command.Parameters.AddWithValue("order", orderId); command.Parameters.AddWithValue("product", productId);
        var result = await command.ExecuteScalarAsync(); return result is null || Convert.ToInt64(result) > 0;
    }
    private async Task<OrderEntity> RequiredOrder(string id, int version, NpgsqlConnection connection, NpgsqlTransaction transaction)
    { var order = await admin.GetAsync<OrderEntity>(id, connection, transaction); Check(order, version); return order!; }
    private static void Check(OrderEntity? order, int version)
    { if (order is null) throw new ApiProblem("not_found", 404); if (order.ArchivedAt is not null) throw new ApiProblem("entity_archived", 409); if (order.Version != version) throw new ApiProblem("version_conflict", 409); }
    private static void PreShipment(OrderEntity order)
    { if (order.Status is not "confirmed" and not "sourcing" and not "packed" || order.PaymentStatus != "pending") throw new ApiProblem("pre_shipment_unpaid_required", 409); }
    private static void Text(string? text, int maximum)
    { if (string.IsNullOrWhiteSpace(text) || text.Length > maximum || text.Any(char.IsControl)) throw new ApiProblem("invalid_fulfillment_field"); }
    private static void Reference(string? reference, bool required)
    {
        if (!required && string.IsNullOrEmpty(reference)) return;
        if (string.IsNullOrEmpty(reference) || reference.Length > 80 || reference.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not '-' and not '_' and not '.')) throw new ApiProblem("invalid_operational_reference");
    }
    private static string Fingerprint(string operation, object request) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(operation + JsonSerializer.Serialize(request, Json))));
    private static async Task<bool> Replayed(string id, Guid key, string fingerprint, NpgsqlConnection connection, NpgsqlTransaction transaction, string scope = "admin")
    {
        await using (var command = new NpgsqlCommand("SELECT fingerprint,actor_scope FROM shop_order_operations WHERE order_id=@id AND idempotency_key=@key", connection, transaction))
        {
            command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("key", key);
            await using var reader = await command.ExecuteReaderAsync();
            if (await reader.ReadAsync())
            {
                if (reader.GetString(0) != fingerprint || reader.GetString(1) != scope) throw new ApiProblem("idempotency_conflict", 409);
                return true;
            }
        }
        await using var closure = new NpgsqlCommand("SELECT actor_scope FROM shop_order_operation_closures WHERE order_id=@id AND idempotency_key=@key", connection, transaction);
        closure.Parameters.AddWithValue("id", id); closure.Parameters.AddWithValue("key", key);
        if (await closure.ExecuteScalarAsync() is string owner) throw new ApiProblem(owner == scope ? "attempt_closed" : "idempotency_conflict", 409);
        return false;
    }
    private static async Task SaveOperation(string id, Guid key, string fingerprint, string operation, NpgsqlConnection connection, NpgsqlTransaction transaction, string scope = "admin")
    {
        await using var command = new NpgsqlCommand("INSERT INTO shop_order_operations(order_id,idempotency_key,fingerprint,operation,actor_scope) VALUES(@id,@key,@fingerprint,@operation,@scope)", connection, transaction);
        command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("key", key); command.Parameters.AddWithValue("fingerprint", fingerprint);
        command.Parameters.AddWithValue("operation", operation); command.Parameters.AddWithValue("scope", scope); await command.ExecuteNonQueryAsync();
    }
    private async Task<FulfillmentView> ExistingView(string id, NpgsqlConnection connection, NpgsqlTransaction transaction)
        => await ViewAsync(await admin.GetAsync<OrderEntity>(id, connection, transaction) ?? throw new ApiProblem("not_found", 404), true, connection, transaction);
    private async Task<string> OwnerScope(OrderEntity order, string? customerId, string? guestHash, CustomerIdentity? identity, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        if (customerId is not null)
        {
            if (order.CustomerId != customerId || identity?.Id != customerId) throw new ApiProblem("not_found", 404);
            await new AccountStore(admin, source, null!).ValidateIdentityAsync(identity, connection, transaction);
            return "customer:" + customerId;
        }
        if (guestHash is null || identity is not null) throw new ApiProblem("not_found", 404);
        await using var owns = new NpgsqlCommand("SELECT customer_id FROM shop_guest_checkouts WHERE order_id=@id AND guest_owner_hash=@owner", connection, transaction);
        owns.Parameters.AddWithValue("id", order.Id); owns.Parameters.AddWithValue("owner", guestHash);
        await using var reader = await owns.ExecuteReaderAsync();
        if (!await reader.ReadAsync() || !reader.IsDBNull(0)) throw new ApiProblem("not_found", 404);
        return "guest:" + guestHash;
    }
    public async Task<object> ResolveAsync(string id, Guid key, string? customerId, string? guestHash, CustomerIdentity? identity, bool staff)
    {
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var order = await admin.GetAsync<OrderEntity>(id, connection, transaction) ?? throw new ApiProblem("not_found", 404);
            var scope = staff ? "admin" : await OwnerScope(order, customerId, guestHash, identity, connection, transaction);
            await using (var lookup = new NpgsqlCommand("SELECT actor_scope FROM shop_order_operations WHERE order_id=@id AND idempotency_key=@key", connection, transaction))
            {
                lookup.Parameters.AddWithValue("id", id); lookup.Parameters.AddWithValue("key", key);
                if (await lookup.ExecuteScalarAsync() is string actor)
                {
                    if (actor != scope) throw new ApiProblem("not_found", 404);
                    return new { state = "applied", fulfillment = await ViewAsync(order, staff, connection, transaction) };
                }
            }
            await FulfillmentStore.InitializeAsync(order, connection, transaction);
            await using var close = new NpgsqlCommand("INSERT INTO shop_order_operation_closures(order_id,idempotency_key,actor_scope) VALUES(@id,@key,@scope) ON CONFLICT DO NOTHING", connection, transaction);
            close.Parameters.AddWithValue("id", id); close.Parameters.AddWithValue("key", key); close.Parameters.AddWithValue("scope", scope);
            await close.ExecuteNonQueryAsync();
            await using var check = new NpgsqlCommand("SELECT actor_scope FROM shop_order_operation_closures WHERE order_id=@id AND idempotency_key=@key", connection, transaction);
            check.Parameters.AddWithValue("id", id); check.Parameters.AddWithValue("key", key);
            if ((string)(await check.ExecuteScalarAsync())! != scope) throw new ApiProblem("not_found", 404);
            await transaction.CommitAsync(); return new { state = "closed" };
        }
    }
}
