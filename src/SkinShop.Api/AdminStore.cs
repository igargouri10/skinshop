using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Npgsql;
using NpgsqlTypes;

public class ManagedEntity
{
    public string Id { get; set; } = "";
    public int Version { get; set; }
    public DateTimeOffset? ArchivedAt { get; set; }
}
public class UserEntity : ManagedEntity
{
    public string FirstName { get; set; } = "";
    public string LastName { get; set; } = "";
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public string Address { get; set; } = "";
    public string City { get; set; } = "";
    public string Role { get; set; } = "customer";
    public bool IsActive { get; set; } = true;
    // Only possession of a purpose-bound email token can set this. Legacy rows
    // without the property deliberately deserialize as unverified.
    public bool EmailVerified { get; set; }
}
public sealed class UserWrite : UserEntity { public string? Password { get; set; } }
public class ProductEntity : ManagedEntity
{
    public string NameFr { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string Brand { get; set; } = "";
    public string Area { get; set; } = "";
    public string Type { get; set; } = "";
    public long BasePriceMillimes { get; set; }
    public string Availability { get; set; } = "source_on_demand";
    public int LeadTimeMinDays { get; set; }
    public int LeadTimeMaxDays { get; set; }
    public string ImagePath { get; set; } = "/assets/placeholder.svg";
    public Product PublicProduct() => new(Id, NameEn, Brand, Area, Type, BasePriceMillimes,
        Availability, LeadTimeMinDays, LeadTimeMaxDays, NameFr, NameAr, ImagePath);
}
public sealed class OrderItem
{
    public string ProductId { get; set; } = "";
    public int Quantity { get; set; }
    public string ProductName { get; set; } = "";
    public long UnitPriceMillimes { get; set; }
}
public class OrderEntity : ManagedEntity
{
    public bool FulfillmentTracked { get; set; }
    public string? CustomerId { get; set; }
    public bool AccountPurchase { get; set; }
    public string FirstName { get; set; } = "";
    public string LastName { get; set; } = "";
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public string Address { get; set; } = "";
    public string City { get; set; } = "";
    public string Status { get; set; } = "confirmed";
    public string PaymentStatus { get; set; } = "pending";
    public string PaymentMethod { get; set; } = "cash_on_delivery";
    public long SubtotalMillimes { get; set; }
    public long DiscountMillimes { get; set; }
    public long ShippingMillimes { get; set; }
    // Records written before separate delivery retain their original unit prices and totals.
    public string PricingPolicyVersion { get; set; } = "legacy_included_delivery_v1";
    public long TotalMillimes { get; set; }
    public OrderItem[] Items { get; set; } = [];
    public bool ExactItemsSecured { get; set; }
    public bool DeliveryConfirmed { get; set; }
    public bool PaymentConfirmed { get; set; }
}
public class ReviewEntity : ManagedEntity
{
    public string OrderId { get; set; } = "";
    public string ProductId { get; set; } = "";
    public int Rating { get; set; }
    public string Text { get; set; } = "";
    public string ModerationStatus { get; set; } = "pending";
    public string Source { get; set; } = "staff_entered";
    public string CreatedByAdminId { get; set; } = "";
}
public sealed record RestoreRequest(int Version);
public sealed record LoginRequest(string Email, string Password);
public sealed record AuthUser(UserEntity User, string? PasswordHash, int AuthVersion);
public sealed class ApiProblem(string code, int status = 400) : Exception(code)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}

public sealed class AdminStore(NpgsqlDataSource source)
{
    internal NpgsqlDataSource DataSource => source;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static string Table<T>() where T : ManagedEntity => typeof(T) == typeof(UserEntity) ? "shop_admin_users"
        : typeof(T) == typeof(ProductEntity) ? "shop_admin_products" : typeof(T) == typeof(OrderEntity) ? "shop_admin_orders"
        : typeof(T) == typeof(ReviewEntity) ? "shop_admin_reviews" : throw new InvalidOperationException();

    public async Task<(NpgsqlConnection Connection, NpgsqlTransaction Transaction)> BeginAsync()
    {
        var connection = await source.OpenConnectionAsync();
        var transaction = await connection.BeginTransactionAsync();
        try
        {
            await using var command = new NpgsqlCommand("SELECT pg_advisory_xact_lock(836491927)", connection, transaction);
            await command.ExecuteNonQueryAsync();
            return (connection, transaction);
        }
        catch { await transaction.DisposeAsync(); await connection.DisposeAsync(); throw; }
    }

    public async Task InitializeAsync(string email, string password, bool seedDemo = true)
    {
        var (connection, transaction) = await BeginAsync();
        await using (connection) await using (transaction)
        {
            if (await ActiveAdminCountAsync(connection, transaction) == 0)
            {
                var admin = new UserEntity { Id = Guid.NewGuid().ToString("N"), Version = 1,
                    FirstName = "Store", LastName = "Administrator", Email = email.Trim().ToLowerInvariant(), Role = "admin" };
                await InsertAsync<UserEntity>(admin, "bootstrap", connection, transaction,
                    new PasswordHasher<UserEntity>().HashPassword(admin, password));
            }
            ProductEntity[] seeds = [
                new() { Id = "demo-cleanser", NameEn = "Gentle face cleanser", NameFr = "Nettoyant doux pour le visage", NameAr = "غسول لطيف للوجه", Brand = "Demo Botanics", Area = "Face", Type = "Cleanser", BasePriceMillimes = 18500, Availability = "source_on_demand", LeadTimeMinDays = 3, LeadTimeMaxDays = 5, ImagePath = "/assets/cleanser.png" },
                new() { Id = "demo-shampoo", NameEn = "Everyday hair shampoo", NameFr = "Shampooing quotidien", NameAr = "شامبو للاستخدام اليومي", Brand = "Demo Care", Area = "Hair", Type = "Shampoo", BasePriceMillimes = 22000, Availability = "preorder", LeadTimeMinDays = 5, LeadTimeMaxDays = 8, ImagePath = "/assets/shampoo.png" },
                new() { Id = "demo-lotion", NameEn = "Body lotion", NameFr = "Lait pour le corps", NameAr = "لوشن للجسم", Brand = "Demo Care", Area = "Skin", Type = "Moisturizer", BasePriceMillimes = 9500, Availability = "source_on_demand", LeadTimeMinDays = 3, LeadTimeMaxDays = 5, ImagePath = "/assets/lotion.png" }
            ];
            foreach (var product in seedDemo ? seeds : [])
                if (await GetAsync<ProductEntity>(product.Id, connection, transaction) is null)
                    await InsertAsync(product, "bootstrap", connection, transaction);
            await transaction.CommitAsync();
        }
    }

    public async Task<T[]> ListAsync<T>(bool archived = false, NpgsqlConnection? connection = null, NpgsqlTransaction? transaction = null) where T : ManagedEntity
    {
        await using var owned = connection is null ? await source.OpenConnectionAsync() : null;
        await using var command = new NpgsqlCommand($"SELECT data::text,version,archived_at FROM {Table<T>()} WHERE (@archived OR archived_at IS NULL) ORDER BY CASE id WHEN 'demo-cleanser' THEN 1 WHEN 'demo-shampoo' THEN 2 WHEN 'demo-lotion' THEN 3 ELSE 4 END,created_at,id LIMIT 500", connection ?? owned!, transaction);
        command.Parameters.AddWithValue("archived", archived);
        await using var reader = await command.ExecuteReaderAsync();
        var items = new List<T>();
        while (await reader.ReadAsync()) items.Add(Read<T>(reader));
        return items.ToArray();
    }
    public async Task<T?> GetAsync<T>(string id, NpgsqlConnection? connection = null, NpgsqlTransaction? transaction = null) where T : ManagedEntity
    {
        await using var owned = connection is null ? await source.OpenConnectionAsync() : null;
        await using var command = new NpgsqlCommand($"SELECT data::text,version,archived_at FROM {Table<T>()} WHERE id=@id", connection ?? owned!, transaction);
        command.Parameters.AddWithValue("id", id);
        await using var reader = await command.ExecuteReaderAsync();
        return await reader.ReadAsync() ? Read<T>(reader) : null;
    }
    internal static T Read<T>(NpgsqlDataReader reader) where T : ManagedEntity
    {
        var entity = JsonSerializer.Deserialize<T>(reader.GetString(0), Json)!;
        entity.Version = reader.GetInt32(1);
        entity.ArchivedAt = reader.IsDBNull(2) ? null : reader.GetFieldValue<DateTimeOffset>(2);
        if (entity is OrderEntity order && order.PricingPolicyVersion == "legacy_included_delivery_v1")
        {
            // Describe stored snapshots; never apply the current delivery policy to historical orders.
            order.SubtotalMillimes = order.Items.Aggregate(0L, (sum, item) => checked(sum + checked(item.UnitPriceMillimes * item.Quantity)));
            order.DiscountMillimes = 0;
            order.ShippingMillimes = checked(order.TotalMillimes - order.SubtotalMillimes);
        }
        return entity;
    }
    public async Task<T> InsertAsync<T>(T entity, string actor, NpgsqlConnection connection, NpgsqlTransaction transaction, string? passwordHash = null) where T : ManagedEntity
    {
        entity.Version = 1; entity.ArchivedAt = null;
        var user = typeof(T) == typeof(UserEntity);
        await using var command = new NpgsqlCommand($"INSERT INTO {Table<T>()}(id,version,data{(user ? ",password_hash" : "")}) VALUES(@id,1,@data{(user ? ",@password" : "")})", connection, transaction);
        command.Parameters.AddWithValue("id", entity.Id);
        command.Parameters.AddWithValue("data", NpgsqlDbType.Jsonb, JsonSerializer.Serialize<T>(entity, Json));
        if (user) command.Parameters.AddWithValue("password", NpgsqlDbType.Text, (object?)passwordHash ?? DBNull.Value);
        await command.ExecuteNonQueryAsync();
        await AuditAsync(actor, Table<T>(), entity.Id, "create", entity.Version, connection, transaction);
        return entity;
    }
    public async Task<T> UpdateAsync<T>(T entity, int expectedVersion, string actor, string action, NpgsqlConnection connection, NpgsqlTransaction transaction, string? passwordHash = null, bool invalidateAuth = false) where T : ManagedEntity
    {
        entity.Version = checked(expectedVersion + 1);
        var user = typeof(T) == typeof(UserEntity);
        await using var command = new NpgsqlCommand($"UPDATE {Table<T>()} SET data=@data,version=@newVersion,archived_at=@archived,updated_at=now(){(user ? ",password_hash=COALESCE(@password,password_hash),auth_version=auth_version+@invalidate" : "")} WHERE id=@id AND version=@expected", connection, transaction);
        command.Parameters.AddWithValue("data", NpgsqlDbType.Jsonb, JsonSerializer.Serialize<T>(entity, Json));
        command.Parameters.AddWithValue("id", entity.Id);
        command.Parameters.AddWithValue("expected", expectedVersion);
        command.Parameters.AddWithValue("newVersion", entity.Version);
        command.Parameters.AddWithValue("archived", NpgsqlDbType.TimestampTz, (object?)entity.ArchivedAt ?? DBNull.Value);
        if (user)
        {
            command.Parameters.AddWithValue("password", NpgsqlDbType.Text, (object?)passwordHash ?? DBNull.Value);
            command.Parameters.AddWithValue("invalidate", invalidateAuth ? 1 : 0);
        }
        if (await command.ExecuteNonQueryAsync() != 1) throw new ApiProblem("version_conflict", 409);
        await AuditAsync(actor, Table<T>(), entity.Id, action, entity.Version, connection, transaction);
        return entity;
    }
    public async Task<AuthUser?> FindAuthAsync(string? email = null, string? id = null, NpgsqlConnection? connection = null, NpgsqlTransaction? transaction = null)
    {
        await using var owned = connection is null ? await source.OpenConnectionAsync() : null;
        await using var command = new NpgsqlCommand("SELECT data::text,version,archived_at,password_hash,auth_version FROM shop_admin_users WHERE (@id IS NOT NULL AND id=@id) OR (@email IS NOT NULL AND lower(data->>'email')=@email) LIMIT 1", connection ?? owned!, transaction);
        command.Parameters.AddWithValue("email", NpgsqlDbType.Text, (object?)email?.Trim().ToLowerInvariant() ?? DBNull.Value);
        command.Parameters.AddWithValue("id", NpgsqlDbType.Text, (object?)id ?? DBNull.Value);
        await using var reader = await command.ExecuteReaderAsync();
        return await reader.ReadAsync() ? new(Read<UserEntity>(reader), reader.IsDBNull(3) ? null : reader.GetString(3), reader.GetInt32(4)) : null;
    }
    public async Task<int> ActiveAdminCountAsync(NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("SELECT count(*)::integer FROM shop_admin_users WHERE archived_at IS NULL AND data->>'role'='admin' AND (data->>'isActive')::boolean AND password_hash IS NOT NULL", connection, transaction);
        return (int)(await command.ExecuteScalarAsync())!;
    }
    public async Task<object[]> AuditListAsync()
    {
        await using var command = source.CreateCommand("SELECT id,actor_id,entity_type,entity_id,action,version,created_at FROM shop_admin_audit ORDER BY id DESC LIMIT 200");
        await using var reader = await command.ExecuteReaderAsync();
        var rows = new List<object>();
        while (await reader.ReadAsync()) rows.Add(new { id = reader.GetInt64(0), actorId = reader.GetString(1), entityType = reader.GetString(2).Replace("shop_admin_", ""), entityId = reader.GetString(3), action = reader.GetString(4), version = reader.GetInt32(5), createdAt = reader.GetFieldValue<DateTimeOffset>(6) });
        return rows.ToArray();
    }
    public async Task<object> SummaryAsync()
    {
        await using var command = source.CreateCommand("""
            SELECT
              (SELECT count(*) FROM shop_admin_users WHERE archived_at IS NULL),
              (SELECT count(*) FROM shop_admin_products WHERE archived_at IS NULL),
              (SELECT count(*) FROM shop_admin_orders WHERE archived_at IS NULL),
              (SELECT count(*) FROM shop_admin_reviews WHERE archived_at IS NULL),
              (SELECT count(*) FROM shop_admin_orders WHERE archived_at IS NULL AND data->>'status' IN ('confirmed','sourcing')),
              (SELECT count(*) FROM shop_admin_reviews WHERE archived_at IS NULL AND data->>'moderationStatus'='pending')
            """);
        await using var reader = await command.ExecuteReaderAsync();
        await reader.ReadAsync();
        return new { users = reader.GetInt64(0), products = reader.GetInt64(1), orders = reader.GetInt64(2),
            reviews = reader.GetInt64(3), pendingOrders = reader.GetInt64(4), pendingReviews = reader.GetInt64(5) };
    }
    private static async Task AuditAsync(string actor, string type, string id, string action, int version, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("INSERT INTO shop_admin_audit(actor_id,entity_type,entity_id,action,version) VALUES(@actor,@type,@id,@action,@version)", connection, transaction);
        command.Parameters.AddWithValue("actor", actor); command.Parameters.AddWithValue("type", type.Replace("shop_admin_", ""));
        command.Parameters.AddWithValue("id", id); command.Parameters.AddWithValue("action", action); command.Parameters.AddWithValue("version", version);
        await command.ExecuteNonQueryAsync();
    }
}
