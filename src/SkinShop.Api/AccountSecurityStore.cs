using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.WebUtilities;
using Npgsql;
using NpgsqlTypes;

public sealed class AccountMailConfiguration
{
    public string Mode { get; }
    public string DirectoryPath { get; } = "";
    public string ApiKey { get; } = "";
    public string From { get; } = "";
    public Uri PublicBaseUri { get; }
    public AccountMailConfiguration(IConfiguration configuration, IWebHostEnvironment environment)
    {
        Mode = configuration["SkinShop:AccountMailMode"] ?? "";
        if (Mode is not "local" and not "resend" || Mode == "local" && !environment.IsDevelopment())
            throw new InvalidOperationException("Configure a supported email provider. Local delivery is Development-only.");
        if (!Uri.TryCreate(configuration["SkinShop:PublicBaseUrl"], UriKind.Absolute, out var uri)
            || uri.UserInfo.Length > 0 || uri.Query.Length > 0 || uri.Fragment.Length > 0 || uri.AbsolutePath != "/"
            || (Mode == "local" ? !uri.IsLoopback || uri.Scheme is not "http" and not "https" : uri.Scheme != "https" || uri.IsLoopback || uri.HostNameType != UriHostNameType.Dns))
            throw new InvalidOperationException("Configure a trusted public HTTPS origin for email links; local mode requires a loopback origin.");
        PublicBaseUri = uri;
        if (Mode == "resend")
        {
            ApiKey = configuration["SkinShop:ResendApiKey"] ?? "";
            From = configuration["SkinShop:MailFrom"] ?? "";
            if (!ApiKey.StartsWith("re_", StringComparison.Ordinal) || ApiKey.Length is < 12 or > 512 || ApiKey.Any(char.IsWhiteSpace)
                || !System.Net.Mail.MailAddress.TryCreate(From, out var from) || from.Address != From || From.Any(char.IsControl))
                throw new InvalidOperationException("Configure the email API key and a verified sender address through private secrets.");
            return;
        }
        var directory = configuration["SkinShop:AccountMailDirectory"];
        if (string.IsNullOrWhiteSpace(directory) || !Path.IsPathFullyQualified(directory))
            throw new InvalidOperationException("Configure SkinShop__AccountMailDirectory as an absolute, private server directory.");
        DirectoryPath = Path.GetFullPath(directory);
        var webDirectories = new[] { environment.WebRootPath, Path.Combine(environment.ContentRootPath, "wwwroot"), Path.Combine(AppContext.BaseDirectory, "wwwroot") };
        foreach (var webDirectory in webDirectories.Where(p => !string.IsNullOrWhiteSpace(p)))
        {
            var root = Path.GetFullPath(webDirectory!).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (DirectoryPath.Equals(root, StringComparison.OrdinalIgnoreCase)
                || DirectoryPath.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The private account mailbox cannot be beneath a public static-file directory.");
        }
        Directory.CreateDirectory(DirectoryPath);
    }
    public string ActionUrl(string purpose, string token, string language)
        => new Uri(PublicBaseUri, "account-action.html").AbsoluteUri
            + $"#action={(purpose == "verify_email" ? "verify-email" : "reset-password")}&token={token}&lang={language}";
}

public sealed record AccountMailMessage(string Id, string To, string Kind, string Language, string Subject,
    string Body, string? ActionUrl, DateTimeOffset CreatedAt);
public sealed record ProtectedAccountMail(AccountMailMessage Message, int AuthVersion);
internal sealed record AccountToken(string Id, string UserId, string Purpose, string Email, int AuthVersion,
    string Language, DateTimeOffset ExpiresAt, DateTimeOffset? UsedAt);

public sealed class AccountSecurityStore(AdminStore admin,
    IDataProtectionProvider dataProtection, AccountMailConfiguration mail, IAccountMailDelivery delivery)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly IDataProtector protector = dataProtection.CreateProtector("SkinShop.AccountMailOutbox.v1");

    public static string Language(string? language)
    {
        if (language is null) return "fr";
        var value = language.Trim().ToLowerInvariant();
        return value is "fr" or "ar" or "en" ? value : throw new ApiProblem("invalid_language");
    }
    private static bool Eligible(AuthUser? auth) => auth is not null && auth.PasswordHash is not null
        && auth.User.Role == "customer" && auth.User.IsActive && auth.User.ArchivedAt is null;

    public async Task RequestVerificationAsync(CustomerIdentity identity, string? language)
    {
        var locale = Language(language);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var auth = await admin.FindAuthAsync(id: identity.Id, connection: connection, transaction: transaction);
            if (!Eligible(auth) || auth!.AuthVersion != identity.AuthVersion) throw new ApiProblem("account_required", 401);
            if (!auth.User.EmailVerified) await QueueTokenAsync(auth, "verify_email", locale, connection, transaction);
            await transaction.CommitAsync();
        }
    }
    public async Task ForgotPasswordAsync(ForgotPasswordRequest request)
    {
        var locale = Language(request.Language);
        if (string.IsNullOrWhiteSpace(request.Email) || request.Email.Length > 254 || request.Email.Any(char.IsControl))
            throw new ApiProblem("invalid_email");
        var email = request.Email.Trim().ToLowerInvariant();
        if (!System.Net.Mail.MailAddress.TryCreate(email, out var parsed) || parsed.Address != email) throw new ApiProblem("invalid_email");
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var auth = await admin.FindAuthAsync(email: email, connection: connection, transaction: transaction);
            if (Eligible(auth)) await QueueTokenAsync(auth!, "reset_password", locale, connection, transaction);
            // Requesting a link never changes a password, session or previous token.
            await transaction.CommitAsync();
        }
    }

    private const int MaxMailsPerHour = 3;

    public async Task QueueTokenAsync(AuthUser auth, string purpose, string? language,
        NpgsqlConnection connection, NpgsqlTransaction transaction, bool cooldown = true)
    {
        var locale = Language(language);
        if (cooldown)
        {
            await using var recent = new NpgsqlCommand("SELECT 1 FROM shop_account_tokens WHERE user_id=@user AND purpose=@purpose AND created_at > now()-interval '60 seconds' LIMIT 1", connection, transaction);
            recent.Parameters.AddWithValue("user", auth.User.Id); recent.Parameters.AddWithValue("purpose", purpose);
            if (await recent.ExecuteScalarAsync() is not null) return;
            // Hourly per-recipient cap across all purposes; silent so the generic response never reveals the account.
            await using var hourly = new NpgsqlCommand("SELECT count(*) FROM shop_account_tokens WHERE user_id=@user AND created_at > now()-interval '1 hour'", connection, transaction);
            hourly.Parameters.AddWithValue("user", auth.User.Id);
            if (Convert.ToInt64(await hourly.ExecuteScalarAsync()) >= MaxMailsPerHour) return;
        }
        var token = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
        var tokenId = Guid.NewGuid().ToString("N");
        await using (var insert = new NpgsqlCommand("INSERT INTO shop_account_tokens(id,user_id,purpose,token_hash,email_snapshot,auth_version,language,expires_at) VALUES(@id,@user,@purpose,@hash,@email,@version,@language,@expires)", connection, transaction))
        {
            insert.Parameters.AddWithValue("id", tokenId); insert.Parameters.AddWithValue("user", auth.User.Id);
            insert.Parameters.AddWithValue("purpose", purpose); insert.Parameters.AddWithValue("hash", Hash(token));
            insert.Parameters.AddWithValue("email", auth.User.Email); insert.Parameters.AddWithValue("version", auth.AuthVersion);
            insert.Parameters.AddWithValue("language", locale);
            insert.Parameters.AddWithValue("expires", DateTimeOffset.UtcNow.Add(purpose == "verify_email" ? TimeSpan.FromHours(24) : TimeSpan.FromMinutes(30)));
            await insert.ExecuteNonQueryAsync();
        }
        await QueueMailAsync(auth, purpose, locale, mail.ActionUrl(purpose, token, locale), tokenId, connection, transaction);
    }

    public async Task<AuthUser> VerifyEmailAsync(string? rawToken, CustomerIdentity? identity)
    {
        var hash = TokenHash(rawToken);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var (token, auth) = await RequireTokenAsync(hash, "verify_email", connection, transaction);
            if (identity is not null && identity.Id != auth.User.Id) throw new ApiProblem("account_identity_mismatch", 409);
            auth.User.EmailVerified = true;
            await admin.UpdateAsync(auth.User, auth.User.Version, auth.User.Id, "email_verified", connection, transaction, invalidateAuth: true);
            await InvalidateTokensAsync(token.UserId, connection, transaction);
            await transaction.CommitAsync();
            return auth with { AuthVersion = checked(auth.AuthVersion + 1) };
        }
    }
    public async Task ResetPasswordAsync(ResetPasswordRequest request, CustomerIdentity? identity)
    {
        if (request.Password is null || request.Password.Length is < 14 or > 128) throw new ApiProblem("password_length");
        if (request.Password != request.ConfirmPassword) throw new ApiProblem("password_mismatch");
        var hash = TokenHash(request.Token);
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            var (token, auth) = await RequireTokenAsync(hash, "reset_password", connection, transaction);
            if (identity is not null && identity.Id != auth.User.Id) throw new ApiProblem("account_identity_mismatch", 409);
            // The side channel proved possession of the account's current email.
            // Revoke every previous session before granting verified privileges.
            auth.User.EmailVerified = true;
            var passwordHash = new PasswordHasher<UserEntity>().HashPassword(auth.User, request.Password);
            await admin.UpdateAsync(auth.User, auth.User.Version, auth.User.Id, "password_reset", connection, transaction, passwordHash, invalidateAuth: true);
            await InvalidateTokensAsync(token.UserId, connection, transaction);
            await QueueMailAsync(auth with { AuthVersion = checked(auth.AuthVersion + 1) }, "password_changed", token.Language, null, null, connection, transaction);
            await transaction.CommitAsync();
        }
    }

    private static string Hash(string token) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
    private static string TokenHash(string? token)
    {
        if (token is not { Length: 43 } || token.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not '-' and not '_'))
            throw new ApiProblem("invalid_account_token");
        try { if (WebEncoders.Base64UrlEncode(WebEncoders.Base64UrlDecode(token)) != token) throw new ApiProblem("invalid_account_token"); }
        catch (FormatException) { throw new ApiProblem("invalid_account_token"); }
        return Hash(token);
    }
    private async Task<(AccountToken Token, AuthUser Auth)> RequireTokenAsync(string hash, string purpose,
        NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        AccountToken? token;
        await using (var lookup = new NpgsqlCommand("SELECT id,user_id,purpose,email_snapshot,auth_version,language,expires_at,used_at FROM shop_account_tokens WHERE token_hash=@hash", connection, transaction))
        {
            lookup.Parameters.AddWithValue("hash", hash);
            await using var reader = await lookup.ExecuteReaderAsync();
            token = await reader.ReadAsync() ? new(reader.GetString(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetInt32(4), reader.GetString(5), reader.GetFieldValue<DateTimeOffset>(6), reader.IsDBNull(7) ? null : reader.GetFieldValue<DateTimeOffset>(7)) : null;
        }
        if (token is null || token.Purpose != purpose || token.UsedAt is not null || token.ExpiresAt <= DateTimeOffset.UtcNow)
            throw new ApiProblem("invalid_account_token");
        var auth = await admin.FindAuthAsync(id: token.UserId, connection: connection, transaction: transaction);
        if (!Eligible(auth) || auth!.AuthVersion != token.AuthVersion || auth.User.Email != token.Email) throw new ApiProblem("invalid_account_token");
        return (token, auth);
    }
    private static async Task InvalidateTokensAsync(string userId, NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        await using var command = new NpgsqlCommand("UPDATE shop_account_tokens SET used_at=now() WHERE user_id=@user AND used_at IS NULL", connection, transaction);
        command.Parameters.AddWithValue("user", userId); await command.ExecuteNonQueryAsync();
    }
    private async Task QueueMailAsync(AuthUser auth, string kind, string language, string? actionUrl, string? tokenId,
        NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        var id = Guid.NewGuid().ToString("N");
        var (subject, body) = MailText(kind, language);
        var message = new AccountMailMessage(id, auth.User.Email, kind, language, subject, body, actionUrl, DateTimeOffset.UtcNow);
        var payload = protector.Protect(JsonSerializer.Serialize(new ProtectedAccountMail(message, auth.AuthVersion), Json));
        await using var insert = new NpgsqlCommand("INSERT INTO shop_account_mail_outbox(id,user_id,token_id,protected_payload) VALUES(@id,@user,@token,@payload)", connection, transaction);
        insert.Parameters.AddWithValue("id", id); insert.Parameters.AddWithValue("user", auth.User.Id);
        insert.Parameters.AddWithValue("token", NpgsqlDbType.Text, (object?)tokenId ?? DBNull.Value);
        insert.Parameters.AddWithValue("payload", payload); await insert.ExecuteNonQueryAsync();
    }
    private static (string Subject, string Body) MailText(string kind, string language) => (kind, language) switch
    {
        ("verify_email", "ar") => ("تأكيد بريدك الإلكتروني", "أكد بريدك الإلكتروني باستخدام الرابط. تنتهي صلاحية الرابط بعد 24 ساعة ويستخدم مرة واحدة. إذا لم تطلب إنشاء حساب، تجاهل هذه الرسالة."),
        ("verify_email", "en") => ("Verify your email address", "Confirm your email using the link. It expires in 24 hours and can be used once. If you did not request this account, ignore this message."),
        ("verify_email", _) => ("Vérifiez votre adresse e-mail", "Confirmez votre adresse avec le lien. Il expire dans 24 heures et ne peut être utilisé qu’une fois. Si vous n’avez pas demandé ce compte, ignorez ce message."),
        ("reset_password", "ar") => ("إعادة تعيين كلمة المرور", "استخدم الرابط لتحديد كلمة مرور جديدة. تنتهي صلاحيته بعد 30 دقيقة ويستخدم مرة واحدة. إذا لم تطلب ذلك، تجاهل هذه الرسالة؛ كلمة المرور لم تتغير."),
        ("reset_password", "en") => ("Reset your password", "Use the link to choose a new password. It expires in 30 minutes and can be used once. If you did not request this, ignore this message; your password has not changed."),
        ("reset_password", _) => ("Réinitialisez votre mot de passe", "Utilisez le lien pour choisir un nouveau mot de passe. Il expire dans 30 minutes et ne peut être utilisé qu’une fois. Si vous n’avez pas fait cette demande, ignorez ce message ; votre mot de passe n’a pas changé."),
        ("password_changed", "ar") => ("تم تغيير كلمة المرور", "تم تغيير كلمة مرور حسابك وإغلاق الجلسات السابقة. إذا لم تقم بذلك، أعد تعيين كلمة المرور واتصل بخدمة العملاء."),
        ("password_changed", "en") => ("Your password was changed", "Your account password was changed and previous sessions were revoked. If you did not do this, reset your password and contact customer service."),
        _ => ("Votre mot de passe a été modifié", "Le mot de passe de votre compte a été modifié et les sessions précédentes ont été fermées. Si vous n’êtes pas à l’origine de cette action, réinitialisez votre mot de passe et contactez le service client.")
    };

    public async Task<bool> DeliverNextAsync(CancellationToken cancellation)
    {
        string id, userId, payload; string? tokenId; int attempts;
        AccountMailMessage? message = null;
        var lease = Guid.NewGuid();
        var (connection, transaction) = await admin.BeginAsync();
        await using (connection) await using (transaction)
        {
            // A crashed final attempt or a provider's expired deduplication window
            // requires operator reconciliation, never a new automatic send key.
            await using (var reap = new NpgsqlCommand("UPDATE shop_account_mail_outbox SET state='failed',last_error_code='retry_window_exhausted',lease_id=NULL,lease_until=NULL WHERE state='pending' AND (lease_until IS NULL OR lease_until<=now()) AND (attempts>=5 OR first_attempt_at<now()-interval '23 hours')", connection, transaction))
                await reap.ExecuteNonQueryAsync(cancellation);
            await using (var lookup = new NpgsqlCommand("SELECT id,user_id,token_id,protected_payload,attempts FROM shop_account_mail_outbox WHERE state='pending' AND attempts<5 AND next_attempt_at<=now() AND (lease_until IS NULL OR lease_until<=now()) ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED", connection, transaction))
            {
                await using var reader = await lookup.ExecuteReaderAsync(cancellation);
                if (!await reader.ReadAsync(cancellation)) { await reader.DisposeAsync(); await transaction.CommitAsync(cancellation); return false; }
                id = reader.GetString(0); userId = reader.GetString(1); tokenId = reader.IsDBNull(2) ? null : reader.GetString(2);
                payload = reader.GetString(3); attempts = reader.GetInt32(4);
            }
            var state = "discarded";
            try
            {
                var envelope = JsonSerializer.Deserialize<ProtectedAccountMail>(protector.Unprotect(payload), Json) ?? throw new CryptographicException();
                var auth = await admin.FindAuthAsync(id: userId, connection: connection, transaction: transaction);
                var valid = Eligible(auth) && auth!.AuthVersion == envelope.AuthVersion && auth.User.Email == envelope.Message.To;
                if (valid && tokenId is not null)
                {
                    await using var token = new NpgsqlCommand("SELECT 1 FROM shop_account_tokens WHERE id=@id AND used_at IS NULL AND expires_at>now()", connection, transaction);
                    token.Parameters.AddWithValue("id", tokenId); valid = await token.ExecuteScalarAsync(cancellation) is not null;
                }
                if (valid) { state = "pending"; message = envelope.Message; }
            }
            catch (Exception error) when (error is CryptographicException or JsonException) { state = "failed"; }
            await using var claim = new NpgsqlCommand("UPDATE shop_account_mail_outbox SET state=@state,attempts=attempts+1,first_attempt_at=COALESCE(first_attempt_at,now()),lease_id=@lease,lease_until=now()+interval '2 minutes' WHERE id=@id", connection, transaction);
            claim.Parameters.AddWithValue("state", state); claim.Parameters.AddWithValue("lease", lease); claim.Parameters.AddWithValue("id", id);
            await claim.ExecuteNonQueryAsync(cancellation); await transaction.CommitAsync(cancellation);
        }
        if (message is null) return true;
        MailDeliveryResult result;
        try { result = await delivery.SendAsync(message, cancellation); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { result = new(false, true, "local_io"); }
        // Cancellation/crash before acknowledgement leaves a lease. A future worker
        // retries the same immutable payload/key, without holding the checkout lock.
        var (ackConnection, ackTransaction) = await admin.BeginAsync();
        await using (ackConnection) await using (ackTransaction)
        {
            var state = result.Accepted ? "delivered" : result.Retryable && attempts < 4 ? "pending" : "failed";
            await using var update = new NpgsqlCommand("UPDATE shop_account_mail_outbox SET state=@state,lease_id=NULL,lease_until=NULL,last_error_code=@code,provider_message_id=@provider,next_attempt_at=now()+make_interval(secs=>@delay),delivered_at=CASE WHEN @state='delivered' THEN now() ELSE NULL END WHERE id=@id AND lease_id=@lease AND state='pending'", ackConnection, ackTransaction);
            update.Parameters.AddWithValue("state", state); update.Parameters.AddWithValue("code", result.Code);
            update.Parameters.AddWithValue("provider", NpgsqlDbType.Text, (object?)result.ProviderId ?? DBNull.Value);
            update.Parameters.AddWithValue("delay", 10 * (1 << attempts)); update.Parameters.AddWithValue("id", id); update.Parameters.AddWithValue("lease", lease);
            await update.ExecuteNonQueryAsync(cancellation); await ackTransaction.CommitAsync(cancellation);
        }
        return true;
    }
}

public sealed class AccountMailWorker(AccountSecurityStore store) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                // SQL claims are short; provider I/O runs outside commerce transactions.
                for (var i = 0; i < 10 && !stoppingToken.IsCancellationRequested; i++)
                    if (!await store.DeliverNextAsync(stoppingToken)) break;
                await Task.Delay(TimeSpan.FromSeconds(1), stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (NpgsqlException) { await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken); }
        }
    }
}
