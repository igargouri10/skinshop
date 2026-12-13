using Microsoft.AspNetCore.Identity;
using Npgsql;
using SkinShop.Domain;

public sealed record LoyaltyEntry(string Id, string OrderId, string Kind, long Points, DateTimeOffset CreatedAt);
public sealed record LoyaltyWallet(long BalancePoints, LoyaltyEntry[] Entries);
public sealed record LoyaltyOrder(string CustomerId, long NetMerchandiseMillimes, int RedeemedPoints);

public sealed class AccountStore(AdminStore admin, NpgsqlDataSource source, AccountSecurityStore security)
{
    public async Task<AuthUser?> RegisterAsync(RegisterAccountRequest request)
    {
        Text(request.FirstName, 100); Text(request.LastName, 100); Text(request.Email, 254);
        if (request.Password is null || request.Password.Length is < 14 or > 128) throw new ApiProblem("password_length");
        var email = request.Email!.Trim().ToLowerInvariant();
        if (!System.Net.Mail.MailAddress.TryCreate(email, out var parsed) || parsed.Address != email) throw new ApiProblem("invalid_email");
        var user = new UserEntity { Id = Guid.NewGuid().ToString("N"), FirstName = request.FirstName!.Trim(),
            LastName = request.LastName!.Trim(), Email = email, Role = "customer", IsActive = true };
        var hash = new PasswordHasher<UserEntity>().HashPassword(user, request.Password);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            try
            {
                await admin.InsertAsync<UserEntity>(user, user.Id, connection, transaction, hash);
            }
            catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
            {
                // Email already registered. Return null so the endpoint sends the same
                // generic response as a genuine sign-up instead of a 409, which would
                // reveal which emails have accounts (enumeration oracle).
                return null;
            }
            await security.QueueTokenAsync(new(user, hash, 1), "verify_email", request.Language, connection, transaction, cooldown: true);
            await transaction.CommitAsync();
        }
        return new(user, hash, 1);
    }
    private static void Text(string? value, int maximum)
    {
        if (string.IsNullOrWhiteSpace(value) || value.Length > maximum || value.Any(char.IsControl)) throw new ApiProblem("invalid_account_field");
    }

    public async Task<UserEntity?> ValidateIdentityAsync(CustomerIdentity? identity, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        if (identity is null) return null;
        var found = await admin.FindAuthAsync(id: identity.Id, connection: connection, transaction: transaction);
        if (found is null || found.PasswordHash is null || found.AuthVersion != identity.AuthVersion || !found.User.IsActive
            || found.User.ArchivedAt is not null || found.User.Role != "customer") throw new ApiProblem("checkout_identity_changed", 409);
        if (!found.User.EmailVerified) throw new ApiProblem("email_verification_required", 403);
        return found.User;
    }

    public async Task<long> BalanceAsync(string customerId, NpgsqlConnection? connection = null, NpgsqlTransaction? transaction = null)
    {
        await using var owned = connection is null ? await source.OpenConnectionAsync() : null;
        await using var command = new NpgsqlCommand("SELECT (COALESCE((SELECT sum(points) FROM shop_loyalty_ledger WHERE customer_id=@customer),0) + COALESCE((SELECT sum(points) FROM shop_loyalty_refund_adjustments WHERE customer_id=@customer),0))::bigint", connection ?? owned!, transaction);
        command.Parameters.AddWithValue("customer", customerId);
        return (long)(await command.ExecuteScalarAsync())!;
    }
    public async Task<LoyaltyWallet> WalletAsync(string customerId)
    {
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var balance = await BalanceAsync(customerId, connection, transaction);
            await using var command = new NpgsqlCommand("SELECT id,order_id,kind,points,created_at FROM shop_loyalty_ledger WHERE customer_id=@customer UNION ALL SELECT id,order_id,'refund_adjustment',points,created_at FROM shop_loyalty_refund_adjustments WHERE customer_id=@customer ORDER BY created_at DESC,id DESC LIMIT 100", connection, transaction);
            command.Parameters.AddWithValue("customer", customerId);
            await using var reader = await command.ExecuteReaderAsync();
            var entries = new List<LoyaltyEntry>();
            while (await reader.ReadAsync()) entries.Add(new(reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetInt64(3), reader.GetFieldValue<DateTimeOffset>(4)));
            return new(balance, entries.ToArray());
        }
    }

    public async Task<CheckoutReceipt[]> OrdersAsync(string customerId)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        await using var command = new NpgsqlCommand("SELECT data::text,version,archived_at FROM shop_admin_orders WHERE data->>'customerId'=@customer ORDER BY created_at DESC,id DESC LIMIT 100", connection, transaction);
        command.Parameters.AddWithValue("customer", customerId);
        var entities = new List<OrderEntity>();
        await using (var reader = await command.ExecuteReaderAsync())
        {
            while (await reader.ReadAsync()) entities.Add(AdminStore.Read<OrderEntity>(reader));
        }
        var orders = new List<CheckoutReceipt>();
        var fulfillment = new FulfillmentStore(admin, source);
        foreach (var order in entities) orders.Add(CheckoutStore.Receipt(order) with { Fulfillment = await fulfillment.ViewAsync(order, false, connection, transaction) });
        return orders.ToArray();
    }
    public async Task<CheckoutReceipt?> OwnedReceiptAsync(string orderId, string customerId)
    {
        if (orderId.Length is < 1 or > 80) return null;
        await using var connection = await source.OpenConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var order = await admin.GetAsync<OrderEntity>(orderId, connection, transaction);
        return order is not null && order.CustomerId == customerId ? CheckoutStore.Receipt(order) with { Fulfillment = await new FulfillmentStore(admin, source).ViewAsync(order, false, connection, transaction) } : null;
    }
    public static async Task<LoyaltyOrder?> LoyaltyContextAsync(string orderId, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("SELECT customer_id,net_merchandise_millimes,redeemed_points FROM shop_loyalty_orders WHERE order_id=@order", connection, transaction);
        command.Parameters.AddWithValue("order", orderId);
        await using var reader = await command.ExecuteReaderAsync();
        return await reader.ReadAsync() ? new(reader.GetString(0), reader.GetInt64(1), reader.GetInt32(2)) : null;
    }
    public static async Task AcceptOrderAsync(OrderEntity order, int redeemedPoints, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        if (order.CustomerId is null) return;
        // Staff can record a manual order against an unverified contact. That
        // alone cannot grant the contact an account or loyalty privileges.
        await using (var eligible = new NpgsqlCommand("SELECT 1 FROM shop_admin_users WHERE id=@customer AND archived_at IS NULL AND password_hash IS NOT NULL AND data->>'role'='customer' AND (data->>'isActive')::boolean AND COALESCE((data->>'emailVerified')::boolean,false)", connection, transaction))
        {
            eligible.Parameters.AddWithValue("customer", order.CustomerId);
            if (await eligible.ExecuteScalarAsync() is null) return;
        }
        await using var command = new NpgsqlCommand("INSERT INTO shop_loyalty_orders(order_id,customer_id,net_merchandise_millimes,redeemed_points) VALUES(@order,@customer,@net,@redeemed)", connection, transaction);
        command.Parameters.AddWithValue("order", order.Id); command.Parameters.AddWithValue("customer", order.CustomerId);
        command.Parameters.AddWithValue("net", checked(order.SubtotalMillimes - order.DiscountMillimes)); command.Parameters.AddWithValue("redeemed", redeemedPoints);
        await command.ExecuteNonQueryAsync();
        if (redeemedPoints > 0) await AppendAsync(order.Id, order.CustomerId, "redeemed", -redeemedPoints, connection, transaction);
    }
    public static async Task SettleOrderAsync(OrderEntity order, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        var context = await LoyaltyContextAsync(order.Id, connection, transaction);
        if (context is null) return;
        if (order.Status == "delivered" && order.PaymentStatus == "paid" && order.PaymentConfirmed && order.DeliveryConfirmed)
        {
            var points = CommerceRules.EarnedPoints(context.NetMerchandiseMillimes - await FulfillmentStore.CancelledNetAsync(order.Id, connection, transaction), true, true, true);
            if (points > 0) await AppendAsync(order.Id, context.CustomerId, "earned", points, connection, transaction);
        }
        else if (order.Status == "cancelled" && order.PaymentStatus == "pending" && context.RedeemedPoints > 0)
            await AppendAsync(order.Id, context.CustomerId, "redemption_restored", context.RedeemedPoints, connection, transaction);
    }
    private static async Task AppendAsync(string orderId, string customerId, string kind, long points, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("INSERT INTO shop_loyalty_ledger(id,customer_id,order_id,kind,points) VALUES(@id,@customer,@order,@kind,@points) ON CONFLICT(order_id,kind) DO NOTHING", connection, transaction);
        command.Parameters.AddWithValue("id", Guid.NewGuid().ToString("N")); command.Parameters.AddWithValue("customer", customerId);
        command.Parameters.AddWithValue("order", orderId); command.Parameters.AddWithValue("kind", kind); command.Parameters.AddWithValue("points", points);
        await command.ExecuteNonQueryAsync();
    }
    public static async Task ProtectAcceptedOrderAsync(OrderEntity input, OrderEntity old, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        var loyalty = await LoyaltyContextAsync(old.Id, connection, transaction);
        if (loyalty is not null && (input.CustomerId != old.CustomerId || input.Items.Length != old.Items.Length
            || input.Items.Where((item, index) => item.ProductId != old.Items[index].ProductId || item.Quantity != old.Items[index].Quantity).Any()))
            throw new ApiProblem("account_order_items_locked", 409);
        await using var checkout = new NpgsqlCommand("SELECT 1 FROM shop_guest_checkouts WHERE order_id=@order", connection, transaction);
        checkout.Parameters.AddWithValue("order", old.Id);
        if (input.CustomerId != old.CustomerId && await checkout.ExecuteScalarAsync() is not null)
            throw new ApiProblem("checkout_customer_locked");
    }
}
