using System.Globalization;
using System.Text;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;
using SkinShop.Domain;

var builder = WebApplication.CreateBuilder(args);
builder.Configuration.AddKeyPerFile("/run/secrets", optional: true);
if (args.Contains("--healthcheck"))
{
    try
    {
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        using var probe = new HttpRequestMessage(HttpMethod.Get, "http://127.0.0.1:8080/health/ready");
        probe.Headers.Host = new Uri(builder.Configuration["SkinShop:PublicBaseUrl"]!).Host;
        using var response = await client.SendAsync(probe); Environment.ExitCode = response.IsSuccessStatusCode ? 0 : 1;
    }
    catch { Environment.ExitCode = 1; }
    return;
}
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 131_072);
var connectionString = builder.Configuration.GetConnectionString("SkinShop")
    ?? throw new InvalidOperationException("Configure ConnectionStrings__SkinShop before starting the application.");
var adminEmail = builder.Configuration["SkinShop:AdminEmail"] ?? "";
var adminPassword = builder.Configuration["SkinShop:AdminPassword"] ?? "";
var commandMode = args.Contains("--migrate") || args.Contains("--bootstrap-admin");
if ((builder.Environment.IsDevelopment() && !commandMode || args.Contains("--bootstrap-admin")) && (!System.Net.Mail.MailAddress.TryCreate(adminEmail, out _) || adminPassword.Length is < 14 or > 128))
    throw new InvalidOperationException("Configure SkinShop__AdminEmail and a SkinShop__AdminPassword of 14 to 128 characters. No default administrator is provided.");
if (commandMode)
{
    await using var commandSource = NpgsqlDataSource.Create(connectionString);
    if (args.Contains("--migrate")) await DatabaseMigrations.ApplyAsync(commandSource, Path.Combine(AppContext.BaseDirectory, "database"));
    if (args.Contains("--bootstrap-admin")) await new AdminStore(commandSource).InitializeAsync(adminEmail, adminPassword, seedDemo: false);
    Console.WriteLine("Requested database setup completed."); return;
}
var keyPath = builder.Configuration["SkinShop:DataProtectionPath"];
if (string.IsNullOrWhiteSpace(keyPath)) throw new InvalidOperationException("Configure SkinShop__DataProtectionPath to a persistent, protected server-only directory.");
Directory.CreateDirectory(keyPath);
ProductionHosting.Configure(builder, keyPath);
builder.Services.AddSingleton(NpgsqlDataSource.Create(connectionString));
builder.Services.AddSingleton<AdminStore>();
builder.Services.AddSingleton<CheckoutStore>();
builder.Services.AddSingleton<FulfillmentStore>();
builder.Services.AddSingleton<CheckoutGuestSession>();
builder.Services.AddSingleton<AccountStore>();
builder.Services.AddSingleton<AccountMailConfiguration>();
builder.Services.AddSingleton<IAccountMailDelivery, AccountMailDelivery>();
builder.Services.AddHttpClient("account-mail", client => { client.Timeout = TimeSpan.FromSeconds(15); client.MaxResponseContentBufferSize = 16_384; })
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, PooledConnectionLifetime = TimeSpan.FromMinutes(5) });
builder.Services.AddSingleton<AccountSecurityStore>();
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<LoginThrottle>();
builder.Services.AddHostedService<AccountMailWorker>();
builder.Services.AddHsts(options => { options.MaxAge = TimeSpan.FromDays(365); options.IncludeSubDomains = true; });
builder.Services.AddAntiforgery(options =>
{
    options.HeaderName = "X-CSRF-TOKEN";
    options.Cookie.Name = "SkinShop.Csrf"; options.Cookie.HttpOnly = true; options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
});
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme).AddCookie(options =>
{
    options.Cookie.Name = "SkinShop.Admin"; options.Cookie.HttpOnly = true; options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
    options.ExpireTimeSpan = TimeSpan.FromMinutes(30); options.SlidingExpiration = false;
    options.Events.OnRedirectToLogin = context => { context.Response.StatusCode = 401; return Task.CompletedTask; };
    options.Events.OnRedirectToAccessDenied = context => { context.Response.StatusCode = 403; return Task.CompletedTask; };
    options.Events.OnValidatePrincipal = AdminEndpoints.ValidatePrincipalAsync;
}).AddCookie(AccountEndpoints.Scheme, options =>
{
    options.Cookie.Name = AccountEndpoints.Scheme; options.Cookie.HttpOnly = true; options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment() ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
    options.ExpireTimeSpan = TimeSpan.FromMinutes(30); options.SlidingExpiration = false;
    options.Events.OnRedirectToLogin = context => { context.Response.StatusCode = 401; return Task.CompletedTask; };
    options.Events.OnRedirectToAccessDenied = context => { context.Response.StatusCode = 403; return Task.CompletedTask; };
    options.Events.OnValidatePrincipal = AccountEndpoints.ValidatePrincipalAsync;
});
builder.Services.AddAuthorization(options => options.AddPolicy("admin", policy => policy.RequireAuthenticatedUser().RequireRole("admin")));
// Partition rate limits by the client's IPv4 address, or by the /64 prefix for IPv6,
// so a client cannot rotate through a /64 to get a fresh bucket per request.
static string ClientPartition(HttpContext context)
{
    var ip = context.Connection.RemoteIpAddress;
    if (ip is null) return "unknown";
    if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6)
    {
        var bytes = ip.GetAddressBytes();
        System.Array.Clear(bytes, 8, 8); // keep only the /64 network prefix
        return new System.Net.IPAddress(bytes).ToString();
    }
    return ip.ToString();
}
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = 429;
    options.AddPolicy("login", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    options.AddPolicy("checkout", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    options.AddPolicy("account-auth", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    options.AddPolicy("account-mail", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    options.AddPolicy("account-token", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    // Public read endpoints each do a product table scan; cap per client so they cannot be used for DB
    // amplification, but keep the ceilings well above normal browsing (and the API smoke suite).
    options.AddPolicy("catalog", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 300, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    options.AddPolicy("quotes", context => RateLimitPartition.GetFixedWindowLimiter(ClientPartition(context),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
});
var app = builder.Build();
// Validate the selected delivery mode before listening; local mail stays private/Development-only.
_ = app.Services.GetRequiredService<AccountMailConfiguration>();
var runtimeSource = app.Services.GetRequiredService<NpgsqlDataSource>();
if (app.Environment.IsDevelopment())
{
    await DatabaseMigrations.ApplyAsync(runtimeSource, Path.Combine(AppContext.BaseDirectory, "database"));
    await app.Services.GetRequiredService<AdminStore>().InitializeAsync(adminEmail, adminPassword);
}
else await DatabaseMigrations.VerifyAsync(runtimeSource, Path.Combine(AppContext.BaseDirectory, "database"));
if (!app.Environment.IsDevelopment())
{
    app.UseForwardedHeaders(); app.UseHsts();
    app.UseWhen(context => !context.Request.Path.StartsWithSegments("/health"), branch => branch.UseHttpsRedirection());
}
app.Use(async (context, next) =>
{
    context.Response.Headers.XContentTypeOptions = "nosniff";
    context.Response.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
    context.Response.Headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";
    context.Response.Headers["Cross-Origin-Opener-Policy"] = "same-origin";
    context.Response.Headers["Cross-Origin-Resource-Policy"] = "same-origin";
    context.Response.Headers.XFrameOptions = "DENY";
    if (context.Request.Path == "/account-action.html" || context.Request.Path == "/order-tracking.html")
    {
        context.Response.Headers["Referrer-Policy"] = "no-referrer";
        context.Response.Headers.CacheControl = "no-store";
    }
    context.Response.Headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
    if (context.Request.Path.StartsWithSegments("/api/admin") || context.Request.Path.StartsWithSegments("/api/checkout")
        || context.Request.Path.StartsWithSegments("/api/account") || context.Request.Path == "/api/quotes")
        context.Response.Headers.CacheControl = "no-store";
    try { await next(); }
    catch (ApiProblem error) { context.Response.StatusCode = error.Status; await context.Response.WriteAsJsonAsync(new { code = error.Code }); }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation)
    { context.Response.StatusCode = 409; await context.Response.WriteAsJsonAsync(new { code = "duplicate_record" }); }
    catch (Exception error) when (error is NpgsqlException or InvalidOperationException or OverflowException)
    {
        context.RequestServices.GetRequiredService<ILogger<Program>>().LogError(error, "Request failed with a service error; returning 503.");
        context.Response.StatusCode = 503; await context.Response.WriteAsJsonAsync(new { code = "service_unavailable" });
    }
});
app.UseRateLimiter();
app.UseAuthentication(); app.UseAuthorization();
app.UseDefaultFiles();
app.UseStaticFiles();
app.MapAdminEndpoints();
app.MapCheckoutEndpoints();
app.MapAccountEndpoints();
app.MapGet("/health/live", () => Results.Ok(new { status = "ok" }));
app.MapGet("/health/ready", ProductionHosting.ReadyAsync);
app.MapGet("/api/catalog", async (string? q, string? brand, string? area, string? type, string? lang, AdminStore store) =>
{
    static bool Match(string value, string? filter) => string.IsNullOrWhiteSpace(filter)
        || value.Equals(filter.Trim(), StringComparison.OrdinalIgnoreCase);
    if (q?.Length > 200) return Results.BadRequest(new { code = "query_too_long" });
    var language = ProductLocalization.Language(lang);
    var query = ProductLocalization.Normalize(q ?? "");
    var products = (await store.ListAsync<ProductEntity>()).Where(p => p.Availability != "unavailable").Select(p => p.PublicProduct());
    return Results.Ok(products.Where(p =>
        (query.Length == 0 || ProductLocalization.SearchText(p).Contains(query, StringComparison.Ordinal))
        && Match(p.Brand, brand) && Match(p.Area, area) && Match(p.Type, type))
        .Select(p => ProductLocalization.Translate(p, language)));
}).RequireRateLimiting("catalog");
app.MapPost("/api/quotes", async (QuoteRequest request, HttpContext context, AdminStore store, AccountStore accounts) =>
{
    if (request.Items is null || request.Items.Length is 0 or > 50)
        return Results.BadRequest(new { code = "invalid_cart", message = "Provide between 1 and 50 cart lines." });
    if (request.Items.Any(i => i is null || string.IsNullOrWhiteSpace(i.ProductId)))
        return Results.BadRequest(new { code = "invalid_line", message = "Each line needs a product ID." });
    if (request.Items.Select(i => i.ProductId).Distinct(StringComparer.Ordinal).Count() != request.Items.Length)
        return Results.BadRequest(new { code = "duplicate_line", message = "Combine quantities for the same product." });
    try
    {
        var products = (await store.ListAsync<ProductEntity>()).Where(p => p.Availability != "unavailable").Select(p => p.PublicProduct()).ToArray();
        var pricedItems = request.Items.Select(i =>
        {
            var product = products.SingleOrDefault(p => p.Id == i.ProductId)
                ?? throw new RuleViolation("unknown_product", "A product is no longer available.");
            return new { productId = i.ProductId, quantity = i.Quantity, unitPriceMillimes = ProductPricing.SellingPriceMillimes(product) };
        }).ToArray();
        var lines = pricedItems.Select(i => new CartLine(i.unitPriceMillimes, i.quantity)).ToArray();
        var identity = await AccountEndpoints.AuthenticateAsync(context);
        AccountEndpoints.EnsureVerified(identity);
        var balance = identity is null ? 0 : await accounts.BalanceAsync(identity.Id);
        var quote = CommerceRules.QuoteCart(lines, identity is not null, Math.Max(0, balance), request.ActivateReward);
        return Results.Ok(new { quote, items = pricedItems, currency = "TND", shippingConfigured = true, deliveryIncluded = false,
            deliveryPolicy = new { fixedFeeMillimes = CommerceRules.FixedDeliveryMillimes,
                freeShippingThresholdMillimes = CommerceRules.FreeDeliveryThresholdMillimes,
                thresholdBasis = "net_merchandise_after_discount", pricingPolicyVersion = ProductPricing.PolicyVersion } });
    }
    catch (RuleViolation e) { return Results.UnprocessableEntity(new { code = e.Code, message = e.Message }); }
    catch (OverflowException) { return Results.BadRequest(new { code = "amount_overflow", message = "Cart amount is too large." }); }
}).RequireRateLimiting("quotes");
app.Run();

public sealed record Product(string Id, string Name, string Brand, string Area, string Type,
    long BasePriceMillimes, string Availability, int LeadTimeMinDays, int LeadTimeMaxDays,
    string NameFr = "", string NameAr = "", string ImagePath = "/assets/placeholder.svg");
public sealed record CartRequestItem(string ProductId, int Quantity);
public sealed record QuoteRequest(CartRequestItem[]? Items, bool ActivateReward = false);
public sealed record LocalizedProduct(string Id, string Name, string Brand, string Area, string Type,
    long PriceMillimes, string Availability, int LeadTimeMinDays, int LeadTimeMaxDays,
    string AreaLabel, string TypeLabel, string ImagePath);

public static class ProductPricing
{
    // Product prices exclude delivery, which is calculated once for the complete order.
    public const string PolicyVersion = "separate_delivery_v2";

    public static long SellingPriceMillimes(Product product)
        => product.BasePriceMillimes;
}

public static class ProductLocalization
{
    public static string Language(string? language) => language?.Trim().ToLowerInvariant() switch
    {
        "ar" => "ar",
        "en" => "en",
        _ => "fr"
    };

    public static LocalizedProduct Translate(Product product, string language)
    {
        var name = language switch { "fr" => product.NameFr, "ar" => product.NameAr, _ => product.Name };
        var areaLabel = (product.Area, language) switch
        {
            ("Face", "fr") => "Visage", ("Face", "ar") => "الوجه",
            ("Hair", "fr") => "Cheveux", ("Hair", "ar") => "الشعر",
            ("Skin", "fr") => "Peau", ("Skin", "ar") => "البشرة",
            ("Body", "fr") => "Corps", ("Body", "ar") => "الجسم",
            ("Other", "fr") => "Autre", ("Other", "ar") => "أخرى",
            _ => product.Area
        };
        var typeLabel = (product.Type, language) switch
        {
            ("Cleanser", "fr") => "Nettoyant", ("Cleanser", "ar") => "غسول",
            ("Shampoo", "fr") => "Shampooing", ("Shampoo", "ar") => "شامبو",
            ("Moisturizer", "fr") => "Hydratant", ("Moisturizer", "ar") => "مرطب",
            _ => product.Type
        };
        return new(product.Id, name, product.Brand, product.Area, product.Type,
            ProductPricing.SellingPriceMillimes(product), product.Availability, product.LeadTimeMinDays,
            product.LeadTimeMaxDays, areaLabel, typeLabel, product.ImagePath);
    }

    public static string SearchText(Product product)
    {
        var translations = new[] { "fr", "ar", "en" }.Select(language => Translate(product, language));
        return Normalize($"{product.Brand} {product.Area} {product.Type} "
            + string.Join(" ", translations.Select(p => $"{p.Name} {p.AreaLabel} {p.TypeLabel}")));
    }

    // Accent-insensitive French search also accepts Arabic words with optional vowel marks.
    public static string Normalize(string value)
    {
        var result = new StringBuilder();
        foreach (var character in value.Trim().Normalize(NormalizationForm.FormD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(character) != UnicodeCategory.NonSpacingMark)
                result.Append(char.ToLowerInvariant(character));
        }
        return result.ToString().Normalize(NormalizationForm.FormC);
    }
}
