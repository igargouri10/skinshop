# Docker staging and account email

Prepared 2026-10-14. This milestone packages the existing ASP.NET Core/TypeScript application for staging and adds Resend transport. It does not create hosting, DNS, a merchant account or a public deployment. No real email was sent during automated verification.

## Implemented release boundary

- A multi-stage Dockerfile compiles the locked TypeScript and .NET dependencies. Public base images are pinned by digest. The final image runs as the unprivileged `app` user; the build context excludes local data and secrets.
- Compose binds staging to host loopback port 5082 for an HTTPS ingress proxy. The root filesystem is read-only, temporary storage is ephemeral and the authentication key ring uses a persistent volume. PostgreSQL is an external private service.
- Normal Staging/Production startup verifies applied migration checksums; it neither migrates the database nor creates administrators or demonstration products. Explicit `--migrate` and `--bootstrap-admin` jobs perform setup separately.
- Production requires a trusted public HTTPS origin, explicit allowed host, trusted proxy IPs, Resend sender/key and a private PFX certificate encrypting the persistent Data Protection keys. Local mailbox mode is Development-only. `/health/live` checks process liveness; `/health/ready` checks the database migration ledger with a short deadline. Health probes use the configured Host header.
- `scripts/package-staging.ps1` creates a new immutable release directory and SHA-256 manifest. Existing release directories cannot be overwritten. The published application, static assets and migrations are checked together.

## Account mail design

```mermaid
sequenceDiagram
    participant C as Customer
    participant A as Account API
    participant D as PostgreSQL outbox
    participant W as Mail worker
    participant R as Resend
    C->>A: Register or request recovery
    A->>D: Commit protected message and expiring token
    A-->>C: Generic response
    W->>D: Claim message with short transaction and lease
    D-->>W: Encrypted payload and stable message ID
    W->>R: HTTPS send with stable idempotency key
    R-->>W: Accepted ID or classified failure
    W->>D: Acknowledge only matching lease
```

External network I/O happens outside the commerce transaction lock. A lease lasts two minutes. Retryable timeouts, rate limits and provider failures retain the original payload and idempotency key, with bounded exponential retries (at most five attempts). Messages outside a 23-hour retry window or with exhausted leases fail for manual reconciliation. Resend retains idempotency keys for 24 hours; this is bounded retry protection, not an unlimited exactly-once guarantee. Staff must reconcile provider acceptance before manually resending an ambiguous failed message. Never reset its payload/key blindly.

Provider acceptance is stored in the existing `delivered` outbox state; it means **accepted by the transport**, not delivered to an inbox. Bounce/complaint webhooks, operational alerts and automated retention are still pending. Messages already in flight may arrive after a token is invalidated; the server still refuses expired, consumed or revoked tokens. Provider API errors, credentials and message bodies are not returned to customers. A changed public origin rejects queued action links for the old origin.

## Connect a staging environment

1. Supply a Linux Docker host/registry, a private PostgreSQL database, a staging hostname and HTTPS ingress. Verify a sender domain in Resend and issue a restricted sending API key. Configure SPF/DKIM and review the provider's retention and processing terms. Do not paste credentials into chat or source control.
2. Copy `deploy/staging.env.example` to ignored `deploy/staging.env`. Set an immutable image reference, hostname, verified sender, initial administrator email and the exact proxy IPs as seen by Kestrel. The ingress must replace incoming forwarded headers, restrict upstream access and preserve the public Host. The loopback published port is intended for an ingress on the same host; adapt networking explicitly for another topology.
3. Create private files in ignored `deploy/secrets/` with restrictive host ACLs: `runtime-connection.txt`, `migration-connection.txt`, `resend-key.txt`, `key-encryption.pfx`, `certificate-password.txt`, `bootstrap-password.txt`. File contents are values, without extra quotes. Compose mounts them under `/run/secrets`; ASP.NET KeyPerFile reads the targeted configuration names. On Linux, grant read access to the image's `app` UID (1654) using a host ACL/group, keeping the parent secret directory restricted. File-backed Compose mounts preserve host permissions; a root-only file can prevent the unprivileged app from starting. Compose file-backed secrets are not an encrypted secret vault: protect the host and use the host platform's secret manager in production.
4. Use separate migration and runtime PostgreSQL roles. The migration role owns schema objects; the runtime role needs schema USAGE, table SELECT/INSERT/UPDATE/DELETE and sequence USAGE/SELECT, plus future-object default privileges granted by the migration owner. Revoke schema CREATE and database creation/superuser privileges from runtime. Require TLS with full certificate/hostname verification and private networking. Validate actual grants against the provider before starting the application; local tests use an isolated fixture role and do not establish production-role separation.
5. Provision a dedicated Data Protection PFX with a private key and a strong password through the platform's certificate/secret process. It encrypts stored authentication keys and is separate from the ingress TLS certificate. Back up the key volume, certificate and password securely alongside database recovery material. Do not use the short-lived synthetic test certificate. Certificate rotation must preserve the ability to decrypt old keys; the initial implementation requires a planned migration before replacing this certificate.

Use PowerShell 7 for the project scripts. Secret files must contain only their value, without a trailing newline. Run from the repository root after filling the private configuration:

```powershell
docker build --tag skinshop:staging-RELEASE_ID .
docker compose --env-file deploy/staging.env -f deploy/compose.staging.yml config --quiet
docker compose --env-file deploy/staging.env -f deploy/compose.staging.yml --profile setup run --rm migrate
# Apply and verify runtime-role grants after the migration job.
docker compose --env-file deploy/staging.env -f deploy/compose.staging.yml --profile setup run --rm bootstrap
docker compose --env-file deploy/staging.env -f deploy/compose.staging.yml up -d api
```

Set `SKINSHOP_IMAGE` to the same reviewed image before these commands. Store the bootstrap password securely and remove its host file when no longer needed; recreate a protected file only for an explicitly needed bootstrap job. Use provider tooling for encrypted backups and perform a restore rehearsal before accepting customers. Do not expose PostgreSQL or port 5082 publicly. Do not run `docker compose config` without `--quiet` in shared logs when real configuration is present.

Before promotion, validate registration → real verification mail → verification → account checkout, recovery/revoked sessions, guest COD, staff fulfillment, partial cancellation and customer agreement on the public HTTPS staging origin with synthetic customers. Verify email sender authentication, provider failure handling, health checks, logs, alerts, backup restoration and a measured load test. Run a vulnerability review and configure operational access/MFA. Record the tested image digest and migration ledger. Roll back application images only when schema compatibility is established; never blindly reverse database migrations or delete key volumes.

## Executed verification and limits

The published Windows .NET release passed manifest verification, migration replay, explicit bootstrap with no demonstration catalog, fail-closed unsafe configuration, protected admin access, allowed-host enforcement, trusted HTTPS proxy behavior, secure cookies, static assets, database readiness and encrypted key persistence. Twenty transport/configuration checks and four disposable-database mail lease/retry checks passed. All provider requests were mocked. A test-client issue was corrected: Node fetch rewrites Host, so ingress checks use HTTP requests with an explicit Host header.

Docker Compose configuration parses successfully. Docker Desktop initially encountered a Windows `dockerInference` runtime endpoint error. Its temporary `run` folder was preserved under a timestamped backup name, without resetting images or volumes. On continuation the engine responded (29.3.1), and the pinned Linux image built successfully.

Validated local image: `skinshop:staging-20261014-r1`, local image ID `sha256:b14ea76dbb7f086c8abba277d9636bd2d9a47630fc1dc61f79772ace68cb89a3`. This is a local image identity, not an image published to a registry. Record the registry digest separately when pushing an approved release.

The automated container check uses a UUID-labelled disposable PostgreSQL 18.6 container and an internal-only Docker network. A Node HTTP client runs inside that network, exercising the app through an explicitly trusted proxy address without permitting external email. The check applies/replays migrations, bootstraps a synthetic administrator using a restricted runtime role, verifies the empty catalog, HTML/JavaScript, secure cookies, protected admin routes, allowed hosts, HTTPS redirection, encrypted persistent keys and container restart. The runtime is non-root, read-only, drops all capabilities and enables no-new-privileges. PostgreSQL is not exposed to the host.

A custom-format database dump restores into a separate disposable database; fingerprints of the administrator and migration records match and the catalog remains empty. This is a fixture restoration rehearsal, not a backup of real orders or evidence of a production recovery time. It does not test provider-managed backups, storage loss, a second host or real infrastructure secrets. All test containers, anonymous database volumes, key volume and network are removed only after checking their generated ownership labels. The reusable application image remains available locally.

The first container probe attempted to access a published host port on the internal-only network and was refused. The probe now uses an internal HTTP client, preserving the network's egress isolation. Public HTTPS ingress and live provider delivery remain separate validation gates; the container test does not claim to verify those external services.

For repeatable checks:

```powershell
.\scripts\verify.ps1
# Separate container verification, once the local Docker engine is healthy:
docker build --tag skinshop:verification .
$env:SKINSHOP_CONTAINER_IMAGE = 'skinshop:verification'
npm.cmd run test:container
```

The container test requires the compiled `tests/SkinShop.Deployment.Tests` helper, Node and Docker. That helper generates only a short-lived synthetic certificate; the CI container job builds it explicitly. The repository includes a CI template that builds the image and runs these checks, but no remote repository or connected runner is configured. Remaining commercial gates include live infrastructure/secrets, real catalog and customer service details, approved return operations/policies, monitoring and production restore/load/security evidence. Online payments and app-store releases remain separate scope.

## Primary references

- [Resend email API](https://resend.com/docs/api-reference/emails/send-email) and [idempotency retention and conflicts](https://resend.com/docs/dashboard/emails/idempotency-keys).
- [ASP.NET Core trusted proxy configuration](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/proxy-load-balancer?view=aspnetcore-10.0) and [Data Protection configuration](https://learn.microsoft.com/en-us/aspnet/core/security/data-protection/configuration/overview?view=aspnetcore-10.0).
- [Docker Desktop runtime endpoint issue report](https://github.com/docker/desktop-feedback/issues/625). This community report matches the symptom; it is not proof that every occurrence has the same cause.
