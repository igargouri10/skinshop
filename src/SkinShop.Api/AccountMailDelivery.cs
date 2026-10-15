using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

public sealed record MailDeliveryResult(bool Accepted, bool Retryable, string Code, string? ProviderId = null);

public interface IAccountMailDelivery
{
    Task<MailDeliveryResult> SendAsync(AccountMailMessage message, CancellationToken cancellation);
}
public sealed class AccountMailDelivery(AccountMailConfiguration configuration, IHttpClientFactory clients) : IAccountMailDelivery
{
    public async Task<MailDeliveryResult> SendAsync(AccountMailMessage message, CancellationToken cancellation)
    {
        if (configuration.Mode == "local")
        {
            var destination = Path.Combine(configuration.DirectoryPath, message.Id + ".json");
            if (!File.Exists(destination))
            {
                var temporary = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    await File.WriteAllTextAsync(temporary, JsonSerializer.Serialize(message, new JsonSerializerOptions(JsonSerializerDefaults.Web)), cancellation);
                    try { File.Move(temporary, destination); }
                    catch (IOException) when (File.Exists(destination)) { /* Another lease already delivered the same message. */ }
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
            }
            return new(true, false, "local_written");
        }
        if (message.ActionUrl is not null && (!Uri.TryCreate(message.ActionUrl, UriKind.Absolute, out var action)
            || action.GetLeftPart(UriPartial.Authority) != configuration.PublicBaseUri.GetLeftPart(UriPartial.Authority)
            || action.AbsolutePath != "/account-action.html" || action.Query.Length != 0))
            return new(false, false, "mail_origin_changed");
        // No configurable destination: provider secrets cannot be redirected to an arbitrary host.
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.resend.com/emails");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", configuration.ApiKey);
        request.Headers.Add("Idempotency-Key", "skinshop-account/" + message.Id);
        request.Content = JsonContent.Create(new { from = configuration.From, to = new[] { message.To }, subject = message.Subject,
            text = message.Body + (message.ActionUrl is null ? "" : "\n\n" + message.ActionUrl) });
        try
        {
            using var response = await clients.CreateClient("account-mail").SendAsync(request, cancellation);
            var body = await response.Content.ReadAsStringAsync(cancellation);
            if (response.IsSuccessStatusCode)
            {
                using var json = JsonDocument.Parse(body);
                if (json.RootElement.ValueKind != JsonValueKind.Object || !json.RootElement.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.String || !Guid.TryParse(id.GetString(), out var providerId))
                    return new(false, true, "invalid_provider_response");
                return new(true, false, "provider_accepted", providerId.ToString("D"));
            }
            var concurrent = false;
            if (response.StatusCode == HttpStatusCode.Conflict)
            {
                try { using var json = JsonDocument.Parse(body); concurrent = json.RootElement.ValueKind == JsonValueKind.Object && json.RootElement.TryGetProperty("name", out var name) && name.ValueKind == JsonValueKind.String && name.GetString() == "concurrent_idempotent_requests"; }
                catch (JsonException) { /* Unknown conflict is terminal. Never replace a used key. */ }
            }
            var retryable = concurrent || response.StatusCode is HttpStatusCode.RequestTimeout or HttpStatusCode.TooManyRequests || (int)response.StatusCode >= 500;
            return new(false, retryable, "provider_http_" + (int)response.StatusCode);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested) { return new(false, true, "provider_timeout"); }
        catch (HttpRequestException) { return new(false, true, "provider_network"); }
        catch (JsonException) { return new(false, true, "invalid_provider_response"); }
    }
}
