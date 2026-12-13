using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Identity;

public sealed record RegisterAccountRequest(string? FirstName, string? LastName, string? Email, string? Password, string? Language = null);
public sealed record AccountProfile(string Id, string FirstName, string LastName, string Email, bool EmailVerified);
public sealed record CustomerIdentity(string Id, int AuthVersion, bool EmailVerified);
public sealed record AccountLanguageRequest(string? Language = null);
public sealed record AccountTokenRequest(string? Token);
public sealed record ForgotPasswordRequest(string? Email, string? Language = null);
public sealed record ResetPasswordRequest(string? Token, string? Password, string? ConfirmPassword);

public static class AccountEndpoints
{
    public const string Scheme = "SkinShop.Customer";
    private static readonly string DummyPasswordHash = new PasswordHasher<UserEntity>().HashPassword(new(), Guid.NewGuid().ToString("N"));

    public static void MapAccountEndpoints(this WebApplication app)
    {
        var account = app.MapGroup("/api/account");
        account.AddEndpointFilter<CustomerSessionFilter>();
        account.AddEndpointFilter<CsrfFilter>();
        account.MapGet("/session", async (HttpContext context, IAntiforgery antiforgery, AdminStore admin, AccountStore store) =>
        {
            var identity = Current(context);
            var user = identity is null ? null : (await admin.FindAuthAsync(id: identity.Id))?.User;
            return Results.Ok(new { authenticated = user is not null,
                csrfToken = antiforgery.GetAndStoreTokens(context).RequestToken,
                user = user is null ? null : Profile(user),
                wallet = user is null || !user.EmailVerified ? null : new { balancePoints = await store.BalanceAsync(user.Id) } });
        });
        account.MapPost("/register", async (RegisterAccountRequest request, HttpContext context, AccountStore store) =>
        {
            var auth = await store.RegisterAsync(request);
            // Sign in only when a row was actually created. For an already-registered
            // email RegisterAsync returns null; we still return the same generic body
            // so registration cannot be used to enumerate existing accounts.
            if (auth is not null) await SignInAsync(context, auth);
            return Results.Ok(new { authenticated = true });
        }).RequireRateLimiting("account-auth");
        account.MapPost("/login", async (LoginRequest request, HttpContext context, AdminStore store, LoginThrottle throttle) =>
        {
            if (request.Email is null || request.Password is null || request.Email.Length > 254 || request.Password.Length > 128)
                throw new ApiProblem("invalid_credentials", 401);
            var ip = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            // Same response for every email, existing or not, so lockout does not reveal which accounts exist.
            // Keyed on (email, ip) so a stranger cannot lock a victim's account from a different IP.
            if (throttle.IsLockedOut("account", request.Email, ip)) throw new ApiProblem("too_many_attempts", 429);
            var found = await store.FindAuthAsync(email: request.Email);
            var verification = new PasswordHasher<UserEntity>().VerifyHashedPassword(found?.User ?? new(), found?.PasswordHash ?? DummyPasswordHash, request.Password);
            if (found is null || found.PasswordHash is null || verification == PasswordVerificationResult.Failed
                || !found.User.IsActive || found.User.ArchivedAt is not null || found.User.Role != "customer")
            {
                throttle.RecordFailure("account", request.Email, ip);
                throw new ApiProblem("invalid_credentials", 401);
            }
            throttle.Reset("account", request.Email, ip);
            await SignInAsync(context, found);
            return Results.Ok(new { authenticated = true });
        }).RequireRateLimiting("account-auth");
        account.MapPost("/logout", async (HttpContext context) =>
        {
            await context.SignOutAsync(Scheme);
            return Results.Ok(new { authenticated = false });
        });
        account.MapPost("/request-verification", async (AccountLanguageRequest request, HttpContext context, AccountSecurityStore store) =>
        {
            await store.RequestVerificationAsync(Required(context), request.Language);
            return Results.Ok(new { accepted = true });
        }).RequireRateLimiting("account-mail");
        account.MapPost("/verify-email", async (AccountTokenRequest request, HttpContext context, AccountSecurityStore store) =>
        {
            var identity = Current(context);
            var auth = await store.VerifyEmailAsync(request.Token, identity);
            if (identity is not null) await SignInAsync(context, auth);
            return Results.Ok(new { verified = true });
        }).RequireRateLimiting("account-token");
        account.MapPost("/forgot-password", async (ForgotPasswordRequest request, AccountSecurityStore store) =>
        {
            // A minimum response duration and identical response avoid an immediate
            // existence oracle. Rate limits bound abuse of the delayed endpoint.
            var started = System.Diagnostics.Stopwatch.StartNew();
            await store.ForgotPasswordAsync(request);
            var remaining = 200 - started.ElapsedMilliseconds;
            if (remaining > 0) await Task.Delay(TimeSpan.FromMilliseconds(remaining));
            return Results.Ok(new { accepted = true });
        }).RequireRateLimiting("account-mail");
        account.MapPost("/reset-password", async (ResetPasswordRequest request, HttpContext context, AccountSecurityStore store) =>
        {
            await store.ResetPasswordAsync(request, Current(context));
            await context.SignOutAsync(Scheme);
            return Results.Ok(new { reset = true });
        }).RequireRateLimiting("account-token");
        account.MapGet("/wallet", async (HttpContext context, AccountStore store) => Results.Ok(await store.WalletAsync(RequiredVerified(context).Id)));
        account.MapGet("/orders", async (HttpContext context, AccountStore store) => Results.Ok(await store.OrdersAsync(RequiredVerified(context).Id)));
        account.MapGet("/orders/{id}", async (string id, HttpContext context, AccountStore store) =>
        {
            var receipt = await store.OwnedReceiptAsync(id, RequiredVerified(context).Id);
            return receipt is null ? (IResult)Results.NotFound(new { code = "not_found" }) : Results.Ok(receipt);
        });
        account.MapPost("/orders/{id}/decision", async (string id, CustomerDecisionRequest request, HttpContext context, FulfillmentStore store) =>
        {
            var identity = RequiredVerified(context);
            return Results.Ok(await store.DecideAsync(id, request, FulfillmentStore.Key(context), identity.Id, null, identity));
        });
        account.MapPost("/orders/{id}/operations/{key}/resolve", async (string id, string key, HttpContext context, FulfillmentStore store) =>
        {
            var identity = RequiredVerified(context);
            return Results.Ok(await store.ResolveAsync(id, FulfillmentStore.Key(key), identity.Id, null, identity, false));
        });
    }

    public static CustomerIdentity? Current(HttpContext context)
    {
        if (context.User.Identity?.IsAuthenticated != true || context.User.Identity.AuthenticationType != Scheme
            || context.User.FindFirstValue(ClaimTypes.Role) != "customer") return null;
        var id = context.User.FindFirstValue(ClaimTypes.NameIdentifier);
        return id is not null && int.TryParse(context.User.FindFirstValue("auth_version"), out var version)
            ? new(id, version, context.User.FindFirstValue("email_verified") == "true") : null;
    }
    public static CustomerIdentity Required(HttpContext context) => Current(context) ?? throw new ApiProblem("account_required", 401);
    public static CustomerIdentity RequiredVerified(HttpContext context)
    {
        var identity = Required(context); EnsureVerified(identity); return identity;
    }
    public static void EnsureVerified(CustomerIdentity? identity)
    {
        if (identity is not null && !identity.EmailVerified) throw new ApiProblem("email_verification_required", 403);
    }
    public static AccountProfile Profile(UserEntity user) => new(user.Id, user.FirstName, user.LastName, user.Email, user.EmailVerified);

    public static async Task<CustomerIdentity?> AuthenticateAsync(HttpContext context)
    {
        var authentication = await context.AuthenticateAsync(Scheme);
        // Staff and customer sessions can coexist; public customer routes deliberately
        // use only the customer principal, including antiforgery identity binding.
        context.User = authentication.Succeeded && authentication.Principal is not null
            ? authentication.Principal : new ClaimsPrincipal(new ClaimsIdentity());
        return Current(context);
    }
    private static Task SignInAsync(HttpContext context, AuthUser auth)
    {
        var claims = new[] { new Claim(ClaimTypes.NameIdentifier, auth.User.Id), new Claim(ClaimTypes.Role, "customer"),
            new Claim("auth_version", auth.AuthVersion.ToString()), new Claim("email_verified", auth.User.EmailVerified ? "true" : "false") };
        return context.SignInAsync(Scheme, new ClaimsPrincipal(new ClaimsIdentity(claims, Scheme)), new AuthenticationProperties { IsPersistent = false });
    }
    public static async Task ValidatePrincipalAsync(CookieValidatePrincipalContext context)
    {
        var id = context.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
        var found = id is null ? null : await context.HttpContext.RequestServices.GetRequiredService<AdminStore>().FindAuthAsync(id: id);
        if (found is null || found.PasswordHash is null || !found.User.IsActive || found.User.ArchivedAt is not null
            || found.User.Role != "customer" || found.AuthVersion.ToString() != context.Principal?.FindFirstValue("auth_version"))
        {
            context.RejectPrincipal();
            await context.HttpContext.SignOutAsync(Scheme);
        }
    }
}

public sealed class CustomerSessionFilter : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        await AccountEndpoints.AuthenticateAsync(context.HttpContext);
        return await next(context);
    }
}
