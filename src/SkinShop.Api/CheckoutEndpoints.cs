using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.DataProtection;

public sealed record CheckoutExpectedItem(string? ProductId, int Quantity, long UnitPriceMillimes);
public sealed record CheckoutExpectedQuote(long SubtotalMillimes, long DiscountMillimes,
    long ShippingMillimes, long TotalMillimes, CheckoutExpectedItem[]? Items);
public sealed record GuestCheckoutRequest(CartRequestItem[]? Items, string? FirstName, string? LastName,
    string? Email, string? Phone, string? Address, string? City, string? Language, CheckoutExpectedQuote? ExpectedQuote,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ActivateReward = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] string? ExpectedCustomerId = null);
public sealed record CheckoutReceiptQuote(long SubtotalMillimes, long DiscountMillimes,
    long ShippingMillimes, long TotalMillimes);
public sealed record CheckoutReceiptItem(string ProductId, int Quantity, string ProductName, long UnitPriceMillimes);
public sealed record CheckoutReceipt(string OrderId, string Status, string PaymentMethod, string PaymentStatus,
    string Currency, CheckoutReceiptQuote Quote, CheckoutReceiptItem[] Items)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public FulfillmentView? Fulfillment { get; init; }
}
public sealed record CheckoutSubmission(CheckoutReceipt Receipt, bool Replayed);
public sealed record CheckoutAttemptResolution(string State, CheckoutReceipt? Receipt = null);

// The cookie is a protected random capability, unrelated to a customer or administrator identity.
// Its server-enforced expiry and stable hash survive application restarts with persistent keys.
public sealed class CheckoutGuestSession(IDataProtectionProvider protection)
{
    public const string CookieName = "SkinShop.Guest";
    private static readonly TimeSpan Lifetime = TimeSpan.FromDays(30);
    private readonly ITimeLimitedDataProtector protector = protection.CreateProtector("SkinShop.GuestCheckout.v1").ToTimeLimitedDataProtector();

    public string? OwnerHash(HttpContext context)
    {
        if (!context.Request.Cookies.TryGetValue(CookieName, out var cookie) || cookie.Length > 2048) return null;
        try
        {
            var token = protector.Unprotect(cookie);
            if (token.Length != 64 || token.Any(c => !char.IsAsciiHexDigit(c))) return null;
            return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
        }
        catch (CryptographicException) { return null; }
    }

    public bool Ensure(HttpContext context, bool development)
    {
        if (OwnerHash(context) is not null) return true;
        var token = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        context.Response.Cookies.Append(CookieName, protector.Protect(token, Lifetime), new CookieOptions
        {
            HttpOnly = true, SameSite = SameSiteMode.Strict, Secure = !development || context.Request.IsHttps,
            Path = "/api/checkout", IsEssential = true, Expires = DateTimeOffset.UtcNow.Add(Lifetime)
        });
        return false;
    }
}

public static partial class CheckoutEndpoints
{
    public static void MapCheckoutEndpoints(this WebApplication app)
    {
        var checkout = app.MapGroup("/api/checkout").RequireRateLimiting("checkout");
        checkout.AddEndpointFilter<CustomerSessionFilter>();
        checkout.AddEndpointFilter<CsrfFilter>();
        checkout.MapGet("/session", (HttpContext context, CheckoutGuestSession guest, IAntiforgery antiforgery) =>
        {
            var existingSession = guest.Ensure(context, app.Environment.IsDevelopment());
            return Results.Ok(new { csrfToken = antiforgery.GetAndStoreTokens(context).RequestToken, existingSession });
        });
        checkout.MapPost("/orders", async (GuestCheckoutRequest request, HttpContext context,
            CheckoutGuestSession guest, CheckoutStore store) =>
        {
            var ownerHash = guest.OwnerHash(context) ?? throw new ApiProblem("checkout_session_required", 401);
            if (context.Request.Headers["Idempotency-Key"].Count != 1
                || !Guid.TryParseExact(context.Request.Headers["Idempotency-Key"].ToString(), "D", out var key)
                || key == Guid.Empty) throw new ApiProblem("invalid_idempotency_key");
            var result = await store.SubmitAsync(request, ownerHash, key, AccountEndpoints.Current(context));
            return result.Replayed ? (IResult)Results.Ok(result.Receipt)
                : Results.Created($"/api/checkout/orders/{result.Receipt.OrderId}", result.Receipt);
        });
        checkout.MapGet("/orders/{id}", async (string id, HttpContext context, CheckoutGuestSession guest, CheckoutStore store) =>
        {
            AccountEndpoints.EnsureVerified(AccountEndpoints.Current(context));
            var ownerHash = guest.OwnerHash(context);
            if (ownerHash is null || id.Length is < 1 or > 80 || !ProductIdPattern().IsMatch(id))
                return Results.NotFound(new { code = "not_found" });
            var receipt = await store.OwnedReceiptAsync(id, ownerHash, AccountEndpoints.Current(context));
            return receipt is null ? (IResult)Results.NotFound(new { code = "not_found" }) : Results.Ok(receipt);
        });
        checkout.MapPost("/attempts/{key}/resolve", async (string key, HttpContext context, CheckoutGuestSession guest, CheckoutStore store) =>
        {
            var ownerHash = guest.OwnerHash(context) ?? throw new ApiProblem("checkout_session_required", 401);
            if (!Guid.TryParseExact(key, "D", out var attemptKey) || attemptKey == Guid.Empty)
                throw new ApiProblem("invalid_idempotency_key");
            var resolution = await store.ResolveAttemptAsync(ownerHash, attemptKey, AccountEndpoints.Current(context));
            return resolution.Receipt is null
                ? (IResult)Results.Ok(new { state = resolution.State })
                : Results.Ok(new { state = resolution.State, receipt = resolution.Receipt });
        });
        checkout.MapPost("/orders/{id}/decision", async (string id, CustomerDecisionRequest request, HttpContext context, CheckoutGuestSession guest, FulfillmentStore store) =>
            Results.Ok(await store.DecideAsync(id, request, FulfillmentStore.Key(context), null, guest.OwnerHash(context), AccountEndpoints.Current(context))));
        checkout.MapPost("/orders/{id}/operations/{key}/resolve", async (string id, string key, HttpContext context, CheckoutGuestSession guest, FulfillmentStore store) =>
            Results.Ok(await store.ResolveAsync(id, FulfillmentStore.Key(key), null, guest.OwnerHash(context), AccountEndpoints.Current(context), false)));
    }

    // Only these typed fields affect an order or the idempotency fingerprint. Unknown fields,
    // including purported identity, payment status, and payment credentials, are never stored.
    public static GuestCheckoutRequest Normalize(GuestCheckoutRequest input) => input with
    {
        FirstName = input.FirstName?.Trim(), LastName = input.LastName?.Trim(),
        Email = input.Email?.Trim().ToLowerInvariant(), Phone = NormalizePhone(input.Phone),
        Address = input.Address?.Trim(), City = input.City?.Trim(), Language = input.Language?.Trim().ToLowerInvariant()
    };

    private static string? NormalizePhone(string? phone)
    {
        if (phone is null) return null;
        var compact = new string(phone.Where(c => c is not ' ' and not '-' and not '(' and not ')').ToArray());
        return LocalPhonePattern().IsMatch(compact) ? $"+216{compact}" : compact;
    }

    public static void Validate(GuestCheckoutRequest original, GuestCheckoutRequest input)
    {
        Text(original.FirstName, 100); Text(original.LastName, 100); Text(original.Email, 254);
        Text(original.Phone, 40); Text(original.Address, 500, allowNewlines: true); Text(original.City, 100);
        if (!System.Net.Mail.MailAddress.TryCreate(input.Email, out var email)
            || !email.Address.Equals(input.Email, StringComparison.OrdinalIgnoreCase)) throw new ApiProblem("invalid_email");
        if (input.Phone is null || !InternationalPhonePattern().IsMatch(input.Phone)) throw new ApiProblem("invalid_phone");
        if (input.Language is not "fr" and not "ar" and not "en") throw new ApiProblem("invalid_language");
        if (input.Items is null || input.Items.Length is 0 or > 50) throw new ApiProblem("invalid_cart");
        if (input.Items.Any(i => i is null || !ValidProductId(i.ProductId) || i.Quantity is < 1 or > 100))
            throw new ApiProblem("invalid_line");
        if (input.Items.Select(i => i.ProductId).Distinct(StringComparer.Ordinal).Count() != input.Items.Length)
            throw new ApiProblem("duplicate_line");
        var quote = input.ExpectedQuote;
        if (quote is null || quote.SubtotalMillimes < 0 || quote.DiscountMillimes < 0 || quote.ShippingMillimes < 0
            || quote.TotalMillimes < 0 || quote.Items is null || quote.Items.Length is 0 or > 50
            || quote.Items.Any(i => i is null || !ValidProductId(i.ProductId) || i.Quantity is < 1 or > 100 || i.UnitPriceMillimes < 0)
            || quote.Items.Select(i => i.ProductId).Distinct(StringComparer.Ordinal).Count() != quote.Items.Length)
            throw new ApiProblem("invalid_expected_quote");
    }

    private static bool ValidProductId(string? id) => id is { Length: >= 1 and <= 80 } && ProductIdPattern().IsMatch(id);
    private static void Text(string? value, int maximum, bool allowNewlines = false)
    {
        if (string.IsNullOrWhiteSpace(value) || value.Length > maximum
            || value.Any(c => char.IsControl(c) && !(allowNewlines && c is '\r' or '\n')))
            throw new ApiProblem("invalid_checkout_field");
    }
    [GeneratedRegex("^[a-zA-Z0-9_-]+$")] private static partial Regex ProductIdPattern();
    [GeneratedRegex("^[0-9]{8}$")] private static partial Regex LocalPhonePattern();
    [GeneratedRegex("^\\+216[0-9]{8}$")] private static partial Regex InternationalPhonePattern();
}
