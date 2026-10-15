using System.Net;
using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Npgsql;

public static class ProductionHosting
{
    public static void Configure(WebApplicationBuilder builder, string keyPath)
    {
        var protection = builder.Services.AddDataProtection().PersistKeysToFileSystem(new DirectoryInfo(keyPath)).SetApplicationName("SkinShop");
        if (builder.Environment.IsDevelopment()) return;
        var certificatePath = builder.Configuration["SkinShop:DataProtectionCertificatePath"];
        if (string.IsNullOrWhiteSpace(certificatePath)) throw new InvalidOperationException("Configure a private key-encryption certificate before staging or production startup.");
        var certificate = X509CertificateLoader.LoadPkcs12FromFile(certificatePath, builder.Configuration["SkinShop:DataProtectionCertificatePassword"], X509KeyStorageFlags.EphemeralKeySet);
        if (!certificate.HasPrivateKey) throw new InvalidOperationException("The Data Protection certificate must include its private key.");
        protection.ProtectKeysWithCertificate(certificate);
        var proxies = (builder.Configuration["SkinShop:TrustedProxies"] ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (proxies.Length == 0 || proxies.Any(p => !IPAddress.TryParse(p, out _))) throw new InvalidOperationException("Configure explicit trusted proxy IP addresses for this environment.");
        var hosts = (builder.Configuration["AllowedHosts"] ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (hosts.Length == 0 || hosts.Any(h => h.Contains('*')) || !Uri.TryCreate(builder.Configuration["SkinShop:PublicBaseUrl"], UriKind.Absolute, out var origin)
            || !hosts.Contains(origin.Host, StringComparer.OrdinalIgnoreCase)) throw new InvalidOperationException("AllowedHosts must contain the public email-link host and must not contain wildcards.");
        builder.Services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            options.ForwardLimit = 1; options.KnownProxies.Clear(); options.KnownIPNetworks.Clear();
            foreach (var proxy in proxies) options.KnownProxies.Add(IPAddress.Parse(proxy));
        });
        builder.Services.AddHttpsRedirection(options => options.HttpsPort = 443);
    }

    public static async Task<IResult> ReadyAsync(NpgsqlDataSource source, CancellationToken cancellation)
    {
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation); deadline.CancelAfter(TimeSpan.FromSeconds(2));
            await using var command = source.CreateCommand("SELECT count(*) FROM shop_schema_migrations WHERE version IN ('002_admin_runtime.sql','003_account_mail_leases.sql')");
            return Convert.ToInt64(await command.ExecuteScalarAsync(deadline.Token)) == 2 ? Results.Ok(new { status = "ready" }) : Results.StatusCode(503);
        }
        catch (Exception error) when (error is NpgsqlException or OperationCanceledException) { return Results.StatusCode(503); }
    }
}
