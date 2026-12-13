using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Npgsql;

var passed = 0;
async Task Check(string name, Func<Task> action)
{
    try { await action(); passed++; Console.WriteLine("PASS " + name); }
    catch (Exception error) { Console.Error.WriteLine("FAIL " + name + " (" + error.GetType().Name + ")"); Environment.Exit(1); }
}
void Require(bool condition) { if (!condition) throw new Exception("Assertion failed"); }
Dictionary<string,string?> Settings(string mode = "resend") => new() {
    ["SkinShop:AccountMailMode"] = mode, ["SkinShop:PublicBaseUrl"] = "https://staging.example.invalid",
    ["SkinShop:ResendApiKey"] = "re_synthetic_never_sent", ["SkinShop:MailFrom"] = "test@example.invalid",
    ["SkinShop:AccountMailDirectory"] = Path.Combine(Path.GetTempPath(), "skinshop-private-unit-mail") };
AccountMailConfiguration Config(Dictionary<string,string?> values, string environment = "Production") => new(new ConfigurationBuilder().AddInMemoryCollection(values).Build(), new TestEnvironment { EnvironmentName = environment });
bool Rejected(Dictionary<string,string?> values, string environment = "Production") { try { _ = Config(values, environment); return false; } catch (InvalidOperationException) { return true; } }
var message = new AccountMailMessage(Guid.NewGuid().ToString("N"), "synthetic@example.invalid", "verify_email", "ar", "تحقق من البريد", "Synthetic private account message", "https://staging.example.invalid/account-action.html#token=synthetic", DateTimeOffset.UtcNow);
await Check("production accepts complete provider configuration and trusted HTTPS account links", () => { var c = Config(Settings()); Require(c.ActionUrl("verify_email", "test", "fr").StartsWith("https://staging.example.invalid/account-action.html#")); return Task.CompletedTask; });
foreach (var origin in new[] { "http://staging.example.invalid", "https://127.0.0.1", "https://user@staging.example.invalid", "https://staging.example.invalid/path", "https://staging.example.invalid?token=x", "https://staging.example.invalid#token=x" })
    await Check("production rejects unsafe public origin " + new Uri(origin).Scheme + "/" + new Uri(origin).Host, () => { var s = Settings(); s["SkinShop:PublicBaseUrl"] = origin; Require(Rejected(s)); return Task.CompletedTask; });
await Check("local mail cannot enable a staging or production runtime", () => { Require(Rejected(Settings("local"))); Require(Rejected(Settings("local"), "Staging")); return Task.CompletedTask; });
await Check("provider requires a private API key and a single valid sender", () => { foreach (var (key,value) in new[] { ("SkinShop:ResendApiKey", ""), ("SkinShop:MailFrom", "bad\r\nBcc:other@example.invalid"), ("SkinShop:AccountMailMode", "smtp") }) { var s=Settings(); s[key]=value; Require(Rejected(s)); } return Task.CompletedTask; });
await Check("provider request uses a fixed HTTPS destination and stable key/body without exposing metadata", async () => {
    var requests = new List<(string Url,string Key,string Body)>();
    var transport = new FakeHandler(async request => {
        Require(request.Headers.Authorization?.Parameter == "re_synthetic_never_sent");
        requests.Add((request.RequestUri!.AbsoluteUri, request.Headers.GetValues("Idempotency-Key").Single(), await request.Content!.ReadAsStringAsync()));
        return FakeHandler.Response(200, "{\"id\":\"c18b7191-9eda-48e3-912b-494d2e14f184\"}"); });
    var delivery = new AccountMailDelivery(Config(Settings()), new FakeClients(transport));
    Require((await delivery.SendAsync(message, CancellationToken.None)).Accepted); Require((await delivery.SendAsync(message, CancellationToken.None)).Accepted);
    Require(requests.Count == 2 && requests[0] == requests[1] && requests[0].Url == "https://api.resend.com/emails");
    using var body = JsonDocument.Parse(requests[0].Body); Require(body.RootElement.EnumerateObject().Count() == 4 && !requests[0].Body.Contains("authVersion"));
});
foreach (var (status,body,retry) in new[] { (429,"{}",true), (503,"{}",true), (401,"{}",false), (302,"{}",false), (409,"{\"name\":\"concurrent_idempotent_requests\"}",true), (409,"{\"name\":\"invalid_idempotent_request\"}",false), (200,"{}",true), (200,"[]",true), (200,"{\"id\":123}",true) })
    await Check("provider handles HTTP " + status + " without treating failure as delivery", async () => {
        var delivery = new AccountMailDelivery(Config(Settings()), new FakeClients(new FakeHandler(_ => Task.FromResult(FakeHandler.Response(status,body)))));
        var result = await delivery.SendAsync(message, CancellationToken.None); Require(!result.Accepted && result.Retryable == retry && result.ProviderId is null);
    });
await Check("network ambiguity remains retryable with the original message key", async () => { var delivery = new AccountMailDelivery(Config(Settings()), new FakeClients(new FakeHandler(_ => throw new HttpRequestException()))); Require((await delivery.SendAsync(message,CancellationToken.None)).Retryable); });

if (args.Contains("--fixture-certificate"))
{
    var directory = Environment.GetEnvironmentVariable("SKINSHOP_TEST_DIRECTORY") ?? throw new Exception();
    Require(Path.GetFullPath(directory).Contains(Path.Combine(".tooling", "test-runs"), StringComparison.OrdinalIgnoreCase));
    using var rsa = RSA.Create(2048); var request = new CertificateRequest("CN=SkinShop disposable fixture", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
    using var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(7));
    await File.WriteAllBytesAsync(Path.Combine(directory,"fixture.pfx"), cert.Export(X509ContentType.Pfx, "synthetic-certificate-only"));
}
if (args.Contains("--database"))
{
    var connection = Environment.GetEnvironmentVariable("SKINSHOP_TEST_CONNECTION") ?? throw new Exception();
    var identity = new NpgsqlConnectionStringBuilder(connection);
    Require(System.Text.RegularExpressions.Regex.IsMatch(identity.Database ?? "", "^skinshop_test_[0-9a-f]{32}$") && identity.Host == "127.0.0.1" && identity.Username == "skinshop_app");
    await using var source = NpgsqlDataSource.Create(connection); var admin = new AdminStore(source);
    var directory = Environment.GetEnvironmentVariable("SKINSHOP_TEST_DIRECTORY") ?? throw new Exception();
    var local = Settings("local"); local["SkinShop:PublicBaseUrl"]="http://127.0.0.1:5081"; local["SkinShop:AccountMailDirectory"]=Path.Combine(directory,"mail-fixtures");
    var config = Config(local,"Development"); var protection = DataProtectionProvider.Create(new DirectoryInfo(Path.Combine(directory,"fixture-keys")));
    async Task<string> Queue(IAccountMailDelivery delivery) {
        var security = new AccountSecurityStore(admin,protection,config,delivery); var store = new AccountStore(admin,source,security);
        var auth = await store.RegisterAsync(new("Synthetic","Delivery lease", $"lease-{Guid.NewGuid():N}@example.invalid", "Synthetic-fixture-password!", "fr")); return auth!.User.Id;
    }
    async Task<object?> Scalar(string sql, string user) { await using var command=source.CreateCommand(sql); command.Parameters.AddWithValue("user",user); return await command.ExecuteScalarAsync(); }
    await Check("mail network wait does not hold the commerce transaction lock", async () => {
        var fake = new ControlledDelivery(); var user = await Queue(fake); var security = new AccountSecurityStore(admin,protection,config,fake);
        var send = security.DeliverNextAsync(CancellationToken.None); await fake.Entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
        var lockTask = admin.BeginAsync(); var winner = await Task.WhenAny(lockTask,Task.Delay(2000)); fake.Release.TrySetResult();
        var (db,tx) = await lockTask; await tx.DisposeAsync(); await db.DisposeAsync(); await send;
        Require(winner == lockTask); Require((string?)await Scalar("SELECT state FROM shop_account_mail_outbox WHERE user_id=@user", user) == "delivered");
        Require(await Scalar("SELECT lease_id FROM shop_account_mail_outbox WHERE user_id=@user",user) is DBNull);
    });
    await Check("retryable delivery retains the same payload and a durable bounded attempt count", async () => {
        var fake = new ImmediateDelivery(new(false,true,"synthetic_transient")); var user=await Queue(fake); var security=new AccountSecurityStore(admin,protection,config,fake);
        await security.DeliverNextAsync(CancellationToken.None); Require((string?)await Scalar("SELECT state FROM shop_account_mail_outbox WHERE user_id=@user",user)=="pending");
        await Scalar("UPDATE shop_account_mail_outbox SET next_attempt_at=now() WHERE user_id=@user RETURNING id",user);
        fake.Result=new(true,false,"provider_accepted",Guid.NewGuid().ToString()); await security.DeliverNextAsync(CancellationToken.None);
        Require(fake.Messages.Count==2 && fake.Messages[0]==fake.Messages[1]); Require((int)(await Scalar("SELECT attempts FROM shop_account_mail_outbox WHERE user_id=@user",user))! == 2);
    });
    await Check("expired final leases fail closed rather than sending beyond the retry budget", async () => {
        var fake=new ImmediateDelivery(new(true,false,"synthetic")); var user=await Queue(fake);
        await Scalar("UPDATE shop_account_mail_outbox SET attempts=5,lease_id=gen_random_uuid(),lease_until=now()-interval '1 second',first_attempt_at=now() WHERE user_id=@user RETURNING id",user);
        await new AccountSecurityStore(admin,protection,config,fake).DeliverNextAsync(CancellationToken.None);
        Require(fake.Messages.Count==0 && (string?)await Scalar("SELECT state FROM shop_account_mail_outbox WHERE user_id=@user",user)=="failed");
    });
    await Check("expired provider deduplication windows require reconciliation instead of automatic resending", async () => {
        var fake=new ImmediateDelivery(new(true,false,"synthetic")); var user=await Queue(fake);
        await Scalar("UPDATE shop_account_mail_outbox SET attempts=1,first_attempt_at=now()-interval '24 hours' WHERE user_id=@user RETURNING id",user);
        await new AccountSecurityStore(admin,protection,config,fake).DeliverNextAsync(CancellationToken.None);
        Require(fake.Messages.Count==0 && (string?)await Scalar("SELECT state FROM shop_account_mail_outbox WHERE user_id=@user",user)=="failed");
    });
}
Console.WriteLine($"{passed} deployment/email checks passed. External email transport was mocked; no email was sent.");

sealed class TestEnvironment : IWebHostEnvironment {
    public string EnvironmentName {get;set;}="Production"; public string ApplicationName {get;set;}="SkinShop.Tests";
    public string ContentRootPath {get;set;}=Path.GetTempPath(); public IFileProvider ContentRootFileProvider {get;set;}=new NullFileProvider();
    public string WebRootPath {get;set;}=Path.Combine(Path.GetTempPath(),"wwwroot"); public IFileProvider WebRootFileProvider {get;set;}=new NullFileProvider();
}
sealed class FakeHandler(Func<HttpRequestMessage,Task<HttpResponseMessage>> action) : HttpMessageHandler {
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken cancellation)=>action(request);
    public static HttpResponseMessage Response(int status,string content)=>new((HttpStatusCode)status) {Content=new StringContent(content,Encoding.UTF8,"application/json")};
}
sealed class FakeClients(HttpMessageHandler handler) : IHttpClientFactory { public HttpClient CreateClient(string name)=>new(handler,disposeHandler:false); }
sealed class ControlledDelivery : IAccountMailDelivery {
    public TaskCompletionSource Entered {get;}=new(TaskCreationOptions.RunContinuationsAsynchronously); public TaskCompletionSource Release {get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
    public async Task<MailDeliveryResult> SendAsync(AccountMailMessage message,CancellationToken cancellation) { Entered.TrySetResult(); await Release.Task.WaitAsync(cancellation); return new(true,false,"synthetic_accepted",Guid.NewGuid().ToString()); }
}
sealed class ImmediateDelivery(MailDeliveryResult result) : IAccountMailDelivery {
    public MailDeliveryResult Result {get;set;}=result; public List<AccountMailMessage> Messages {get;}=[];
    public Task<MailDeliveryResult> SendAsync(AccountMailMessage message,CancellationToken cancellation) { Messages.Add(message); return Task.FromResult(Result); }
}
