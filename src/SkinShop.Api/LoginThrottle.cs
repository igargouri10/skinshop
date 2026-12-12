using Microsoft.Extensions.Caching.Memory;

// Per-account failed-login throttle layered on top of the per-IP rate limiter. State is in memory and per process:
// a restart or additional replica resets it, so it complements rather than replaces the IP limits.
public sealed class LoginThrottle(IMemoryCache cache)
{
    public const int MaxFailures = 5;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(15);
    public static readonly TimeSpan Lockout = TimeSpan.FromMinutes(15);
    private sealed class Entry { public int Failures; public DateTimeOffset WindowStart; public DateTimeOffset? LockedUntil; }
    private readonly object gate = new();

    // Keyed on (submitted email, client IP), whether or not an account exists, so the response never reveals
    // account existence AND a stranger cannot lock a victim's account from their own IP: a lockout only ever
    // affects logins coming from the same IP that caused the failures. The victim, on a different IP, is unaffected.
    private static string Key(string scope, string email, string ip) =>
        "login-throttle:" + scope + ":" + email.Trim().ToLowerInvariant() + ":" + ip;

    public bool IsLockedOut(string scope, string email, string ip)
    {
        lock (gate)
            return cache.TryGetValue(Key(scope, email, ip), out Entry? entry) && entry!.LockedUntil > DateTimeOffset.UtcNow;
    }

    public void RecordFailure(string scope, string email, string ip)
    {
        var now = DateTimeOffset.UtcNow;
        var key = Key(scope, email, ip);
        lock (gate)
        {
            if (!cache.TryGetValue(key, out Entry? entry) || entry!.LockedUntil <= now || now - entry.WindowStart > Window)
                entry = new Entry { WindowStart = now };
            entry.Failures++;
            if (entry.Failures >= MaxFailures) entry.LockedUntil = now + Lockout;
            cache.Set(key, entry, now + (entry.LockedUntil is null ? Window : Lockout) - now);
        }
    }

    public void Reset(string scope, string email, string ip)
    {
        lock (gate) cache.Remove(Key(scope, email, ip));
    }
}
