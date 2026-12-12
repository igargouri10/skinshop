using System.Security.Claims;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;
using Npgsql;
using SkinShop.Domain;

public static partial class AdminEndpoints
{
    public static void MapAdminEndpoints(this WebApplication app)
    {
        var auth = app.MapGroup("/api/admin");
        auth.MapGet("/session", (HttpContext context, IAntiforgery antiforgery) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            var authenticated = context.User.Identity?.IsAuthenticated == true;
            return Results.Ok(new { authenticated, user = authenticated ? new {
                id = context.User.FindFirstValue(ClaimTypes.NameIdentifier), email = context.User.FindFirstValue(ClaimTypes.Email), role = context.User.FindFirstValue(ClaimTypes.Role) } : null,
                csrfToken = antiforgery.GetAndStoreTokens(context).RequestToken });
        });
        auth.MapPost("/login", async (LoginRequest input, HttpContext context, AdminStore store, LoginThrottle throttle) =>
        {
            if (input.Email is null || input.Password is null || input.Email.Length > 254 || input.Password.Length > 128)
                return Results.Json(new { code = "invalid_credentials" }, statusCode: 401);
            var ip = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            // Same response for every email, existing or not, so lockout does not reveal which accounts exist.
            // Keyed on (email, ip) so a stranger cannot lock the admin account from a different IP.
            if (throttle.IsLockedOut("admin", input.Email, ip)) return Results.Json(new { code = "too_many_attempts" }, statusCode: 429);
            var found = await store.FindAuthAsync(email: input.Email);
            var hasher = new PasswordHasher<UserEntity>();
            var dummy = new UserEntity();
            var hash = found?.PasswordHash ?? DummyPasswordHash;
            var verification = hasher.VerifyHashedPassword(found?.User ?? dummy, hash, input.Password);
            if (found is null || found.PasswordHash is null || verification == PasswordVerificationResult.Failed
                || !found.User.IsActive || found.User.ArchivedAt is not null)
            {
                throttle.RecordFailure("admin", input.Email, ip);
                return Results.Json(new { code = "invalid_credentials" }, statusCode: 401);
            }
            throttle.Reset("admin", input.Email, ip);
            var claims = new[] { new Claim(ClaimTypes.NameIdentifier, found.User.Id), new Claim(ClaimTypes.Email, found.User.Email),
                new Claim(ClaimTypes.Role, found.User.Role), new Claim("auth_version", found.AuthVersion.ToString()) };
            await context.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme,
                new ClaimsPrincipal(new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme)),
                new AuthenticationProperties { IsPersistent = false });
            return Results.Ok(new { authenticated = true });
        }).AddEndpointFilter<CsrfFilter>().RequireRateLimiting("login");
        auth.MapPost("/logout", async (HttpContext context) =>
        {
            await context.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.Ok(new { authenticated = false });
        }).AddEndpointFilter<CsrfFilter>();

        var admin = app.MapGroup("/api/admin").RequireAuthorization("admin");
        admin.AddEndpointFilter<CsrfFilter>();
        admin.MapGet("/summary", async (AdminStore store) => Results.Ok(await store.SummaryAsync()));
        admin.MapGet("/audit", async (AdminStore store) => Results.Ok(await store.AuditListAsync()));
        MapResource<ProductEntity>(admin, "products", ValidateProduct);
        MapResource<OrderEntity>(admin, "orders", ValidateOrderAsync);
        MapResource<ReviewEntity>(admin, "reviews", ValidateReviewAsync);
        MapUsers(admin);
        admin.MapGet("/orders/{id}", async (string id, AdminStore store) => Results.Ok(await store.GetAsync<OrderEntity>(id) ?? throw new ApiProblem("not_found", 404)));
        admin.MapGet("/orders/{id}/fulfillment", async (string id, FulfillmentStore store) => Results.Ok(await store.ReadAsync(id, true)));
        admin.MapPost("/orders/{id}/sourcing", async (string id, SourcingRequest request, HttpContext context, FulfillmentStore store) => Results.Ok(await store.SourcingAsync(id, request, Actor(context))));
        admin.MapPost("/orders/{id}/cancellations", async (string id, CancellationRequest request, HttpContext context, FulfillmentStore store) => Results.Ok(await store.CancelAsync(id, request, FulfillmentStore.Key(context), Actor(context))));
        admin.MapPost("/orders/{id}/refunds", async (string id, RefundRequest request, HttpContext context, FulfillmentStore store) => Results.Ok(await store.RefundAsync(id, request, FulfillmentStore.Key(context), Actor(context))));
        admin.MapPost("/orders/{id}/refunds/{refundId}/confirm", async (string id, string refundId, ConfirmRefundRequest request, HttpContext context, FulfillmentStore store) => Results.Ok(await store.ConfirmRefundAsync(id, refundId, request, FulfillmentStore.Key(context), Actor(context))));
        admin.MapPost("/orders/{id}/operations/{key}/resolve", async (string id, string key, FulfillmentStore store) => Results.Ok(await store.ResolveAsync(id, FulfillmentStore.Key(key), null, null, null, true)));
    }
    private static readonly string DummyPasswordHash = new PasswordHasher<UserEntity>().HashPassword(new(), Guid.NewGuid().ToString("N"));
    public static async Task ValidatePrincipalAsync(CookieValidatePrincipalContext context)
    {
        var id = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
        if (id is null) { context.RejectPrincipal(); return; }
        var found = await context.HttpContext.RequestServices.GetRequiredService<AdminStore>().FindAuthAsync(id: id);
        if (found is null || !found.User.IsActive || found.User.ArchivedAt is not null
            || found.User.Role != context.Principal?.FindFirstValue(ClaimTypes.Role)
            || found.AuthVersion.ToString() != context.Principal?.FindFirstValue("auth_version"))
        {
            context.RejectPrincipal();
            await context.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        }
    }
    private static string Actor(HttpContext context) => context.User.FindFirstValue(ClaimTypes.NameIdentifier)!;
    private static void CheckVersion(ManagedEntity? existing, int version, bool allowArchived = false)
    {
        if (existing is null) throw new ApiProblem("not_found", 404);
        if (existing.Version != version) throw new ApiProblem("version_conflict", 409);
        if (!allowArchived && existing.ArchivedAt is not null) throw new ApiProblem("entity_archived", 409);
    }
    private static void ValidateId(string id)
    {
        if (id.Length is < 1 or > 80 || !IdPattern().IsMatch(id)) throw new ApiProblem("invalid_id");
    }
    [GeneratedRegex("^[a-zA-Z0-9_-]+$")] private static partial Regex IdPattern();
    private static void Text(string? value, int max, bool required = true)
    {
        if (value is null || value.Length > max || (required && string.IsNullOrWhiteSpace(value))) throw new ApiProblem("invalid_field");
        if (value.Any(c => char.IsControl(c) && c is not '\n' and not '\r' and not '\t')) throw new ApiProblem("invalid_field");
    }
    private static void Contact(string? first, string? last, string? email, string? phone, string? address, string? city, bool delivery)
    {
        Text(first, 100); Text(last, 100); Text(email, 254); Text(phone, 40, delivery); Text(address, 500, delivery); Text(city, 100, delivery);
        if (!System.Net.Mail.MailAddress.TryCreate(email, out var parsed) || !parsed.Address.Equals(email, StringComparison.OrdinalIgnoreCase)) throw new ApiProblem("invalid_email");
    }
    private delegate Task ValidateEntity<T>(T input, T? old, AdminStore store, NpgsqlConnection connection, NpgsqlTransaction transaction) where T : ManagedEntity;
    private static void MapResource<T>(RouteGroupBuilder group, string resource, ValidateEntity<T> validate) where T : ManagedEntity
    {
        group.MapGet($"/{resource}", async (bool? includeArchived, AdminStore store) => Results.Ok(await store.ListAsync<T>(includeArchived == true)));
        group.MapPost($"/{resource}", async (T input, HttpContext context, AdminStore store) =>
        {
            input.Id = string.IsNullOrWhiteSpace(input.Id) ? Guid.NewGuid().ToString("N") : input.Id;
            ValidateId(input.Id);
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                await validate(input, null, store, connection, transaction);
                if (input is ReviewEntity review) { review.Source = "staff_entered"; review.CreatedByAdminId = Actor(context); }
                var result = await store.InsertAsync(input, Actor(context), connection, transaction);
                if (input is OrderEntity createdOrder)
                {
                    createdOrder.FulfillmentTracked = true;
                    await FulfillmentStore.InitializeAsync(createdOrder, connection, transaction);
                    await AccountStore.AcceptOrderAsync(createdOrder, 0, connection, transaction);
                }
                await transaction.CommitAsync();
                return Results.Created($"/api/admin/{resource}/{result.Id}", result);
            }
        });
        group.MapPut($"/{resource}/{{id}}", async (string id, T input, HttpContext context, AdminStore store) =>
        {
            ValidateId(id); input.Id = id;
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var old = await store.GetAsync<T>(id, connection, transaction); CheckVersion(old, input.Version);
                input.ArchivedAt = old!.ArchivedAt;
                await validate(input, old, store, connection, transaction);
                var result = await store.UpdateAsync(input, input.Version, Actor(context), "update", connection, transaction);
                if (input is OrderEntity updatedOrder) await AccountStore.SettleOrderAsync(updatedOrder, connection, transaction);
                await transaction.CommitAsync(); return Results.Ok(result);
            }
        });
        group.MapDelete($"/{resource}/{{id}}", async (string id, int version, HttpContext context, AdminStore store) =>
        {
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var old = await store.GetAsync<T>(id, connection, transaction); CheckVersion(old, version);
                if (old is OrderEntity order && (order.Status != "cancelled" || order.PaymentStatus != "pending")) throw new ApiProblem("order_archive_requires_cancelled_unpaid");
                old!.ArchivedAt = DateTimeOffset.UtcNow;
                var result = await store.UpdateAsync(old, version, Actor(context), "archive", connection, transaction);
                await transaction.CommitAsync(); return Results.Ok(result);
            }
        });
        group.MapPost($"/{resource}/{{id}}/restore", async (string id, RestoreRequest input, HttpContext context, AdminStore store) =>
        {
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var old = await store.GetAsync<T>(id, connection, transaction); CheckVersion(old, input.Version, true);
                if (old!.ArchivedAt is null) throw new ApiProblem("not_archived", 409);
                old.ArchivedAt = null;
                var result = await store.UpdateAsync(old, input.Version, Actor(context), "restore", connection, transaction);
                await transaction.CommitAsync(); return Results.Ok(result);
            }
        });
    }
    private static void MapUsers(RouteGroupBuilder group)
    {
        group.MapGet("/users", async (bool? includeArchived, AdminStore store) => Results.Ok(await store.ListAsync<UserEntity>(includeArchived == true)));
        group.MapPost("/users", async (UserWrite input, HttpContext context, AdminStore store) =>
        {
            ValidateUser(input, null, Actor(context));
            UserEntity user = CopyUser(input); user.Id = Guid.NewGuid().ToString("N");
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var hash = string.IsNullOrEmpty(input.Password) ? null : new PasswordHasher<UserEntity>().HashPassword(user, input.Password);
                await store.InsertAsync<UserEntity>(user, Actor(context), connection, transaction, hash);
                await transaction.CommitAsync(); return Results.Created($"/api/admin/users/{user.Id}", user);
            }
        });
        group.MapPut("/users/{id}", async (string id, UserWrite input, HttpContext context, AdminStore store) =>
        {
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var old = await store.GetAsync<UserEntity>(id, connection, transaction); CheckVersion(old, input.Version);
                input.Id = id; ValidateUser(input, old, Actor(context));
                await ProtectLastAdminAsync(old!, input.Role == "admin" && input.IsActive, store, connection, transaction);
                UserEntity user = CopyUser(input); user.ArchivedAt = old!.ArchivedAt;
                user.EmailVerified = old.EmailVerified && user.Email == old.Email && user.Role == old.Role;
                var hash = string.IsNullOrEmpty(input.Password) ? null : new PasswordHasher<UserEntity>().HashPassword(user, input.Password);
                var invalidate = hash is not null || user.Role != old.Role || user.IsActive != old.IsActive || user.Email != old.Email;
                await store.UpdateAsync<UserEntity>(user, input.Version, Actor(context), "update", connection, transaction, hash, invalidate);
                await transaction.CommitAsync(); return Results.Ok(user);
            }
        });
        group.MapDelete("/users/{id}", async (string id, int version, HttpContext context, AdminStore store) =>
        {
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var old = await store.GetAsync<UserEntity>(id, connection, transaction); CheckVersion(old, version);
                if (id == Actor(context)) throw new ApiProblem("cannot_archive_self");
                await ProtectLastAdminAsync(old!, false, store, connection, transaction);
                old!.ArchivedAt = DateTimeOffset.UtcNow;
                await store.UpdateAsync(old, version, Actor(context), "archive", connection, transaction, invalidateAuth: true);
                await transaction.CommitAsync(); return Results.Ok(old);
            }
        });
        group.MapPost("/users/{id}/restore", async (string id, RestoreRequest input, HttpContext context, AdminStore store) =>
        {
            var (connection, transaction) = await store.BeginAsync();
            await using (connection) await using (transaction)
            {
                var old = await store.GetAsync<UserEntity>(id, connection, transaction); CheckVersion(old, input.Version, true);
                if (old!.ArchivedAt is null) throw new ApiProblem("not_archived", 409);
                old.ArchivedAt = null;
                await store.UpdateAsync(old, input.Version, Actor(context), "restore", connection, transaction, invalidateAuth: true);
                await transaction.CommitAsync(); return Results.Ok(old);
            }
        });
    }
    private static UserEntity CopyUser(UserEntity input) => new() { Id = input.Id, Version = input.Version,
        FirstName = input.FirstName.Trim(), LastName = input.LastName.Trim(), Email = input.Email.Trim().ToLowerInvariant(),
        Phone = input.Phone.Trim(), Address = input.Address.Trim(), City = input.City.Trim(), Role = input.Role, IsActive = input.IsActive };
    private static void ValidateUser(UserWrite input, UserEntity? old, string actor)
    {
        Contact(input.FirstName, input.LastName, input.Email, input.Phone, input.Address, input.City, false);
        if (input.Role is not "admin" and not "customer") throw new ApiProblem("invalid_role");
        if (old?.Id == actor && (input.Role != "admin" || !input.IsActive)) throw new ApiProblem("cannot_disable_self");
        if (((old is null || old.Role != "admin") && input.Role == "admin" && string.IsNullOrEmpty(input.Password))
            || (!string.IsNullOrEmpty(input.Password) && input.Password.Length is < 14 or > 128)) throw new ApiProblem("password_length");
    }
    private static async Task ProtectLastAdminAsync(UserEntity old, bool remainsAdmin, AdminStore store, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        if (old.Role == "admin" && old.IsActive && !remainsAdmin
            && await store.ActiveAdminCountAsync(connection, transaction) <= 1)
            throw new ApiProblem("last_admin_required");
    }
    private static Task ValidateProduct(ProductEntity input, ProductEntity? old, AdminStore store, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        Text(input.NameFr, 200); Text(input.NameAr, 200); Text(input.NameEn, 200); Text(input.Brand, 120); Text(input.Type, 80);
        if (input.Area is not "Face" and not "Hair" and not "Skin" and not "Body" and not "Other") throw new ApiProblem("invalid_area");
        if (input.Availability is not "source_on_demand" and not "preorder" and not "unavailable") throw new ApiProblem("invalid_availability");
        if (input.BasePriceMillimes is < 0 or > 10_000_000 || input.LeadTimeMinDays < 0 || input.LeadTimeMaxDays < input.LeadTimeMinDays || input.LeadTimeMaxDays > 365) throw new ApiProblem("invalid_product_amount");
        if (input.ImagePath is not "/assets/cleanser.png" and not "/assets/shampoo.png" and not "/assets/lotion.png" and not "/assets/placeholder.svg") throw new ApiProblem("invalid_image_path");
        return Task.CompletedTask;
    }
    private static async Task ValidateOrderAsync(OrderEntity input, OrderEntity? old, AdminStore store, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        Contact(input.FirstName, input.LastName, input.Email, input.Phone, input.Address, input.City, true);
        if (input.PaymentMethod != "cash_on_delivery") throw new ApiProblem("unsupported_payment_method");
        if (input.Items is null || input.Items.Length is < 1 or > 50 || input.Items.Any(i => i is null || i.Quantity is < 1 or > 100 || string.IsNullOrWhiteSpace(i.ProductId))
            || input.Items.Select(i => i.ProductId).Distinct().Count() != input.Items.Length) throw new ApiProblem("invalid_order_items");
        if (input.CustomerId is not null && (old is null || input.CustomerId != old.CustomerId))
        {
            var customer = await store.GetAsync<UserEntity>(input.CustomerId, connection, transaction);
            if (customer is null || !customer.IsActive || customer.ArchivedAt is not null || customer.Role != "customer") throw new ApiProblem("invalid_customer");
        }
        if (old is null)
        {
            input.FulfillmentTracked = true;
            input.AccountPurchase = input.CustomerId is not null;
            if (input.Status != "confirmed" || input.PaymentStatus != "pending" || input.PaymentConfirmed || input.DeliveryConfirmed) throw new ApiProblem("initial_order_must_be_unpaid_confirmed");
            await PriceItemsAsync(input, store, connection, transaction);
            return;
        }
        input.AccountPurchase = old.AccountPurchase;
        await new FulfillmentStore(store, store.DataSource).ValidateGenericUpdateAsync(input, old, connection, transaction);
        input.FulfillmentTracked = true;
        await AccountStore.ProtectAcceptedOrderAsync(input, old, connection, transaction);
        if (input.PaymentStatus != old.PaymentStatus) throw new ApiProblem("payment_status_is_server_controlled");
        var deliveryTransition = input.Status == "delivered" && old.Status is "shipped" or "out_for_delivery";
        if (input.PaymentConfirmed != old.PaymentConfirmed && !(deliveryTransition && input.PaymentConfirmed)) throw new ApiProblem("payment_confirmation_requires_delivery");
        if (input.DeliveryConfirmed != old.DeliveryConfirmed && !(deliveryTransition && input.DeliveryConfirmed)) throw new ApiProblem("delivery_confirmation_requires_delivery");
        var from = ParseStatus(old.Status); var to = ParseStatus(input.Status);
        var payment = deliveryTransition && input.PaymentConfirmed ? PaymentStatus.Paid : old.PaymentStatus == "paid" ? PaymentStatus.Paid : PaymentStatus.Pending;
        if (from != to && !OrderWorkflow.CanTransition(from, to, true, input.ExactItemsSecured, input.DeliveryConfirmed, payment)) throw new ApiProblem("invalid_order_transition");
        if (from is FulfillmentStatus.Packed or FulfillmentStatus.Shipped or FulfillmentStatus.OutForDelivery or FulfillmentStatus.Delivered or FulfillmentStatus.Cancelled)
        {
            if (from is not FulfillmentStatus.Cancelled && !input.ExactItemsSecured) throw new ApiProblem("secured_items_cannot_be_reversed");
            if (input.CustomerId != old.CustomerId || input.FirstName != old.FirstName || input.LastName != old.LastName || input.Email != old.Email || input.Phone != old.Phone || input.Address != old.Address || input.City != old.City
                || input.Items.Length != old.Items.Length || input.Items.Where((i, n) => i.ProductId != old.Items[n].ProductId || i.Quantity != old.Items[n].Quantity).Any()) throw new ApiProblem("order_details_locked");
            PreservePricingSnapshot(input, old);
        }
        else
        {
            // Prices remain the original snapshot if item identities and quantities are unchanged.
            if (input.Items.Length == old.Items.Length && input.Items.Select((i, n) => i.ProductId == old.Items[n].ProductId && i.Quantity == old.Items[n].Quantity).All(v => v))
            { PreservePricingSnapshot(input, old); }
            else await PriceItemsAsync(input, store, connection, transaction);
        }
        if (deliveryTransition) input.PaymentStatus = "paid";
    }
    private static void PreservePricingSnapshot(OrderEntity input, OrderEntity old)
    {
        input.Items = old.Items;
        input.SubtotalMillimes = old.SubtotalMillimes;
        input.DiscountMillimes = old.DiscountMillimes;
        input.ShippingMillimes = old.ShippingMillimes;
        input.TotalMillimes = old.TotalMillimes;
        input.PricingPolicyVersion = old.PricingPolicyVersion;
    }
    private static FulfillmentStatus ParseStatus(string status) => status switch
    {
        "confirmed" => FulfillmentStatus.Confirmed, "sourcing" => FulfillmentStatus.Sourcing,
        "packed" => FulfillmentStatus.Packed, "shipped" => FulfillmentStatus.Shipped,
        "out_for_delivery" => FulfillmentStatus.OutForDelivery, "delivered" => FulfillmentStatus.Delivered,
        "cancelled" => FulfillmentStatus.Cancelled, _ => throw new ApiProblem("invalid_order_status")
    };
    private static async Task PriceItemsAsync(OrderEntity input, AdminStore store, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        foreach (var item in input.Items)
        {
            var product = await store.GetAsync<ProductEntity>(item.ProductId, connection, transaction);
            if (product is null || product.ArchivedAt is not null || product.Availability == "unavailable") throw new ApiProblem("unknown_product");
            item.ProductName = product.NameFr;
            item.UnitPriceMillimes = ProductPricing.SellingPriceMillimes(product.PublicProduct());
        }
        Quote quote;
        try { quote = CommerceRules.QuoteCart(input.Items.Select(i => new CartLine(i.UnitPriceMillimes, i.Quantity)).ToArray(), false, 0, false); }
        catch (RuleViolation error) { throw new ApiProblem(error.Code, 422); }
        input.SubtotalMillimes = quote.SubtotalMillimes;
        input.DiscountMillimes = quote.DiscountMillimes;
        input.ShippingMillimes = quote.ShippingMillimes;
        input.TotalMillimes = quote.TotalMillimes;
        input.PricingPolicyVersion = ProductPricing.PolicyVersion;
    }
    private static async Task ValidateReviewAsync(ReviewEntity input, ReviewEntity? old, AdminStore store, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        if (input.Rating is < 1 or > 5 || input.ModerationStatus is not "pending" and not "published" and not "rejected") throw new ApiProblem("invalid_review");
        Text(input.Text, 4000, false);
        Text(input.OrderId, 80); Text(input.ProductId, 80);
        if (old is not null && (input.OrderId != old.OrderId || input.ProductId != old.ProductId)) throw new ApiProblem("review_purchase_locked");
        if (old is not null) { input.Source = old.Source; input.CreatedByAdminId = old.CreatedByAdminId; }
        var order = await store.GetAsync<OrderEntity>(input.OrderId, connection, transaction);
        if (order is null || order.ArchivedAt is not null || order.Status != "delivered" || order.PaymentStatus is not "paid" and not "partially_refunded" and not "refunded"
            || !order.Items.Any(i => i.ProductId == input.ProductId)
            || (old is null && !await FulfillmentStore.ReviewEligibleAsync(order.Id, input.ProductId, connection, transaction))) throw new ApiProblem("verified_purchase_required");
        var reviews = await store.ListAsync<ReviewEntity>(true, connection, transaction);
        if (reviews.Any(r => r.Id != input.Id && r.OrderId == input.OrderId && r.ProductId == input.ProductId)) throw new ApiProblem("review_already_exists", 409);
    }
}
public sealed class CsrfFilter(IAntiforgery antiforgery) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var method = context.HttpContext.Request.Method;
        if (method is not "GET" and not "HEAD" and not "OPTIONS")
        {
            try { await antiforgery.ValidateRequestAsync(context.HttpContext); }
            catch (AntiforgeryValidationException) { return Results.BadRequest(new { code = "invalid_csrf" }); }
        }
        return await next(context);
    }
}
