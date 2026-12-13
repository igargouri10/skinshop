using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;
using SkinShop.Domain;

public sealed class CheckoutStore(AdminStore admin, NpgsqlDataSource source, AccountStore accounts)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    // Cap guest (not-signed-in) checkout volume. A fresh cookie mints a new owner
    // hash, so without a cap one source could place COD orders without bound; these
    // limit orders per cookie and per destination phone over a rolling day.
    private const int MaxGuestOrdersPerOwnerPerDay = 10;
    private const int MaxOrdersPerPhonePerDay = 10;

    public async Task<CheckoutSubmission> SubmitAsync(GuestCheckoutRequest original, string ownerHash, Guid key, CustomerIdentity? identity = null)
    {
        var input = CheckoutEndpoints.Normalize(original);
        var fingerprint = Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(input, Json)));
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var customer = await accounts.ValidateIdentityAsync(identity, connection, transaction);
            // Look up a retry before validating today's catalog. The acceptance receipt is
            // immutable, even if prices, product availability, or fulfillment later change.
            await using (var lookup = new NpgsqlCommand("SELECT request_fingerprint,receipt::text,customer_id FROM shop_guest_checkouts WHERE guest_owner_hash=@owner AND idempotency_key=@key", connection, transaction))
            {
                lookup.Parameters.AddWithValue("owner", ownerHash); lookup.Parameters.AddWithValue("key", key);
                await using var reader = await lookup.ExecuteReaderAsync();
                if (await reader.ReadAsync())
                {
                    CheckIdentity(reader.IsDBNull(2) ? null : reader.GetString(2), customer?.Id);
                    if (!reader.GetString(0).Equals(fingerprint, StringComparison.Ordinal)) throw new ApiProblem("idempotency_conflict", 409);
                    return new(JsonSerializer.Deserialize<CheckoutReceipt>(reader.GetString(1), Json)!, true);
                }
            }

            // The supplied expected identity is only a checkout consent guard. The
            // cookie and active server record determine the real purchase owner.
            CheckIdentity(input.ExpectedCustomerId, customer?.Id);

            await using (var closed = new NpgsqlCommand("SELECT customer_id FROM shop_guest_checkout_closures WHERE guest_owner_hash=@owner AND idempotency_key=@key", connection, transaction))
            {
                closed.Parameters.AddWithValue("owner", ownerHash); closed.Parameters.AddWithValue("key", key);
                await using var reader = await closed.ExecuteReaderAsync();
                if (await reader.ReadAsync())
                {
                    CheckIdentity(reader.IsDBNull(0) ? null : reader.GetString(0), customer?.Id);
                    throw new ApiProblem("attempt_closed", 409);
                }
            }

            CheckoutEndpoints.Validate(original, input);
            // Guest-order rate caps (signed-in customers are bounded by account creation).
            if (customer is null)
            {
                await using (var ownerCount = new NpgsqlCommand("SELECT count(*) FROM shop_guest_checkouts WHERE guest_owner_hash=@owner AND customer_id IS NULL AND created_at > now() - interval '1 day'", connection, transaction))
                {
                    ownerCount.Parameters.AddWithValue("owner", ownerHash);
                    if ((long)(await ownerCount.ExecuteScalarAsync())! >= MaxGuestOrdersPerOwnerPerDay) throw new ApiProblem("too_many_orders", 429);
                }
                await using (var phoneCount = new NpgsqlCommand("SELECT count(*) FROM shop_admin_orders WHERE data->>'phone'=@phone AND created_at > now() - interval '1 day'", connection, transaction))
                {
                    phoneCount.Parameters.AddWithValue("phone", input.Phone!);
                    if ((long)(await phoneCount.ExecuteScalarAsync())! >= MaxOrdersPerPhonePerDay) throw new ApiProblem("too_many_orders", 429);
                }
            }
            var items = new List<OrderItem>();
            foreach (var item in input.Items!)
            {
                var product = await admin.GetAsync<ProductEntity>(item.ProductId, connection, transaction);
                if (product is null || product.ArchivedAt is not null || product.Availability == "unavailable")
                    throw new ApiProblem("unknown_product", 422);
                var localized = ProductLocalization.Translate(product.PublicProduct(), input.Language!);
                items.Add(new() { ProductId = product.Id, Quantity = item.Quantity,
                    ProductName = localized.Name, UnitPriceMillimes = localized.PriceMillimes });
            }
            Quote quote;
            try
            {
                var balance = customer is null ? 0 : await accounts.BalanceAsync(customer.Id, connection, transaction);
                quote = CommerceRules.QuoteCart(items.Select(i => new CartLine(i.UnitPriceMillimes, i.Quantity)).ToArray(), customer is not null, Math.Max(0, balance), input.ActivateReward);
            }
            catch (RuleViolation error) { throw new ApiProblem(error.Code, 422); }
            catch (OverflowException) { throw new ApiProblem("amount_overflow"); }
            var expected = input.ExpectedQuote!;
            var expectedItems = expected.Items!;
            if (expected.SubtotalMillimes != quote.SubtotalMillimes || expected.DiscountMillimes != quote.DiscountMillimes
                || expected.ShippingMillimes != quote.ShippingMillimes || expected.TotalMillimes != quote.TotalMillimes
                || expectedItems.Length != items.Count
                || expectedItems.Any(e => !items.Any(i => i.ProductId == e.ProductId && i.Quantity == e.Quantity && i.UnitPriceMillimes == e.UnitPriceMillimes)))
                throw new ApiProblem("price_changed", 409);

            var order = new OrderEntity
            {
                Id = Guid.NewGuid().ToString("N"), CustomerId = customer?.Id, AccountPurchase = customer is not null, FulfillmentTracked = true,
                FirstName = input.FirstName!, LastName = input.LastName!,
                Email = input.Email!, Phone = input.Phone!, Address = input.Address!, City = input.City!,
                Status = "confirmed", PaymentMethod = "cash_on_delivery", PaymentStatus = "pending",
                SubtotalMillimes = quote.SubtotalMillimes, DiscountMillimes = quote.DiscountMillimes,
                ShippingMillimes = quote.ShippingMillimes, TotalMillimes = quote.TotalMillimes,
                PricingPolicyVersion = ProductPricing.PolicyVersion, Items = items.ToArray()
            };
            await admin.InsertAsync(order, customer?.Id ?? "guest", connection, transaction);
            await FulfillmentStore.InitializeAsync(order, connection, transaction);
            await AccountStore.AcceptOrderAsync(order, quote.PointsToReserve, connection, transaction);
            var receipt = Receipt(order);
            await using var save = new NpgsqlCommand("INSERT INTO shop_guest_checkouts(guest_owner_hash,idempotency_key,request_fingerprint,order_id,receipt,language,customer_id) VALUES(@owner,@key,@fingerprint,@order,@receipt,@language,@customer)", connection, transaction);
            save.Parameters.AddWithValue("owner", ownerHash); save.Parameters.AddWithValue("key", key);
            save.Parameters.AddWithValue("fingerprint", fingerprint); save.Parameters.AddWithValue("order", order.Id);
            save.Parameters.AddWithValue("receipt", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(receipt, Json));
            save.Parameters.AddWithValue("language", input.Language!);
            save.Parameters.AddWithValue("customer", NpgsqlDbType.Text, (object?)customer?.Id ?? DBNull.Value);
            await save.ExecuteNonQueryAsync();
            await transaction.CommitAsync();
            return new(receipt, false);
        }
    }

    public async Task<CheckoutAttemptResolution> ResolveAttemptAsync(string ownerHash, Guid key, CustomerIdentity? identity = null)
    {
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var customer = await accounts.ValidateIdentityAsync(identity, connection, transaction);
            // Resolving an uncertain request is serialized with submission. Either the
            // original commit wins, or this closure prevents a late request from creating
            // an order after the customer has been told the attempt did not succeed.
            await using (var lookup = new NpgsqlCommand("SELECT receipt::text,customer_id FROM shop_guest_checkouts WHERE guest_owner_hash=@owner AND idempotency_key=@key", connection, transaction))
            {
                lookup.Parameters.AddWithValue("owner", ownerHash); lookup.Parameters.AddWithValue("key", key);
                await using var reader = await lookup.ExecuteReaderAsync();
                if (await reader.ReadAsync())
                {
                    CheckIdentity(reader.IsDBNull(1) ? null : reader.GetString(1), customer?.Id);
                    return new("accepted", JsonSerializer.Deserialize<CheckoutReceipt>(reader.GetString(0), Json)!);
                }
            }
            await using (var existing = new NpgsqlCommand("SELECT customer_id FROM shop_guest_checkout_closures WHERE guest_owner_hash=@owner AND idempotency_key=@key", connection, transaction))
            {
                existing.Parameters.AddWithValue("owner", ownerHash); existing.Parameters.AddWithValue("key", key);
                await using var reader = await existing.ExecuteReaderAsync();
                if (await reader.ReadAsync()) CheckIdentity(reader.IsDBNull(0) ? null : reader.GetString(0), customer?.Id);
            }
            await using var close = new NpgsqlCommand("INSERT INTO shop_guest_checkout_closures(guest_owner_hash,idempotency_key,customer_id) VALUES(@owner,@key,@customer) ON CONFLICT DO NOTHING", connection, transaction);
            close.Parameters.AddWithValue("owner", ownerHash); close.Parameters.AddWithValue("key", key);
            close.Parameters.AddWithValue("customer", NpgsqlDbType.Text, (object?)customer?.Id ?? DBNull.Value);
            await close.ExecuteNonQueryAsync();
            await transaction.CommitAsync();
            return new("closed");
        }
    }

    public async Task<CheckoutReceipt?> OwnedReceiptAsync(string id, string ownerHash, CustomerIdentity? identity = null)
    {
        await using var connection = await source.OpenConnectionAsync();
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        await using (var ownership = new NpgsqlCommand("SELECT customer_id FROM shop_guest_checkouts WHERE order_id=@id AND guest_owner_hash=@owner", connection, transaction))
        {
            ownership.Parameters.AddWithValue("id", id); ownership.Parameters.AddWithValue("owner", ownerHash);
            await using var reader = await ownership.ExecuteReaderAsync();
            if (!await reader.ReadAsync() || (reader.IsDBNull(0) ? null : reader.GetString(0)) != identity?.Id) return null;
        }
        var order = await admin.GetAsync<OrderEntity>(id, connection, transaction);
        return order is null ? null : Receipt(order) with { Fulfillment = await new FulfillmentStore(admin, source).ViewAsync(order, false, connection, transaction) };
    }

    public static CheckoutReceipt Receipt(OrderEntity order) => new(order.Id, order.Status, order.PaymentMethod,
        order.PaymentStatus, "TND", new(order.SubtotalMillimes, order.DiscountMillimes, order.ShippingMillimes, order.TotalMillimes),
        order.Items.Select(i => new CheckoutReceiptItem(i.ProductId, i.Quantity, i.ProductName, i.UnitPriceMillimes)).ToArray());

    private static void CheckIdentity(string? expected, string? actual)
    {
        if (!string.Equals(expected, actual, StringComparison.Ordinal)) throw new ApiProblem("checkout_identity_changed", 409);
    }
}
