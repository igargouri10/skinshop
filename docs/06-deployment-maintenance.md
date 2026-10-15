# Deployment, scalability, security and maintenance

Status: proposed production plan, **not a deployed production service**. Sources checked: **2026-10-08**, with account-security guidance checked 2026-10-12. The pilot implements PostgreSQL persistence, staff controls, guest/account COD, rewards and [email verification/recovery](17-email-verification-password-recovery.md). Mail delivery supports a Development-only private inbox and a prepared Resend adapter. [Milestone 19](19-staging-release.md) adds Docker staging, controlled migrations and production-mode release validation; live provider/infrastructure checks remain pending. Online gateways/refunds, upload scanning, real mail transport/retention and production recovery remain release work. Passing local tests does not prove production security, capacity or deployment readiness.

## 1. Where the platform will run

Start with a TypeScript web frontend and a **.NET 10 API modular monolith** backed by managed PostgreSQL. Separate modules for catalog, checkout, procurement, payments, rewards, reviews, returns and guidance keep business responsibilities clear while allowing one application deployment.

Use a provider-neutral managed Linux/container service behind HTTPS and a load balancer. Serve static web assets and public product images through a CDN/object-storage service. Keep PostgreSQL on a private network, with restricted API access. Store uploaded review media separately from the application disk. Run scheduled/background work for notifications, payment reconciliation and media processing, using durable job/outbox records and retry limits.

An initial pilot may use one API instance; production availability planning should evaluate at least two instances and database failover. API replicas must share persistent state, authentication key material where required, and concurrency-safe database rules. Redis may later help with shared caching/rate limits when measurements justify it. More replicas alone cannot repair slow database queries or incorrect payment/loyalty logic.

## 2. What happens with 1,000 users

Being online is different from making requests. If 1,000 active users each make one API request every 10 seconds, that is approximately **100 requests per second**. If each screen makes three calls, the same activity can mean 300 requests per second. A quiet open tab, catalog search, checkout transaction and video upload place different loads on the service. These examples are workload assumptions, not capacity guarantees.

Under excessive load, requests may wait longer, time out or fail. Unbounded work can exhaust CPU, memory, database connections or third-party quotas. Control demand with pagination, bounded request bodies, timeouts, cancellation and rate limits; move expensive work off request paths. Use indexed database queries and asynchronous I/O. Microsoft's ASP.NET Core performance guidance specifically covers asynchronous calls, pagination and efficient data access. [ASP.NET Core best practices](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/best-practices?view=aspnetcore-10.0)

Cache public catalog responses/assets with explicit expiry and invalidation. Always recalculate checkout prices, sourcing constraints and rewards server-side. Never cache private account/order/payment responses in a public CDN. Use transaction boundaries, unique constraints, optimistic concurrency/appropriate locks, idempotency keys and durable event processing to prevent duplicate orders, double point redemption and double refunds.

French is the confirmed default, with Arabic and English across web/admin/mobile and communications. Include locale in localized public-catalog/content cache keys; avoid serving one customer's selected language through a shared cache entry for another. Ship typed frontend messages and approved content/template versions with reproducible releases. Validate language/RTL and notification locale snapshots in staging when those flows exist. [Localization design](11-localization.md)

### Proposed targets to approve and measure

| Measure | Initial target | Measurement boundary |
| --- | --- | --- |
| Browsing API latency | p95 below 750 ms | Proposed NFR006 baseline: 50 requests/second from 1,000 active sessions for 30 minutes; measure network/page experience separately. |
| Checkout API latency | p95 below 2 seconds | Proposed NFR006 baseline; excludes external payment-provider latency. Quotes are part of this journey. |
| Unexpected error rate | Below 1% | Network failures, timeouts and unexpected server errors; valid business rejections are reported separately. |
| Availability | 99.9% per month | Customer-facing service checks; roughly 43 minutes of unavailable time in a 30-day month. Define exclusions and checkout-provider impact explicitly. |
| Recovery point objective (RPO) | At most 24 hours | Maximum acceptable loss of changes since the last recoverable backup; daily backups alone need monitoring and margin to achieve this. |
| Recovery time objective (RTO) | At most 4 hours | Time from declared incident to restored, verified service. |

These are planning targets, adjustable to budget and business risk. Losing up to a day's commerce data may be unacceptable: consider managed point-in-time recovery for a tighter RPO, and reconcile provider payments/COD records during recovery. No target is established by a framework choice.

Load-test staging with synthetic data and a representative mix of search/filter, item viewing, guest/account quote, order and admin actions once implemented. Start with NFR006's proposed 50 requests/second baseline for 30 minutes, then evaluate the illustrative 100 requests/second workload, higher ramps, spikes and soak tests. Measure p95, errors, CPU/memory, database pool/locks/slow queries and queue delay. Find the saturation point and keep a proposed 30% capacity margin below it. Repeat with realistic catalog/order volumes and cold caches. Use payment mocks or contract-approved sandbox traffic, not uncontrolled calls to a live provider.

Scale API instances when application resources saturate; tune queries/indexes and database capacity when the database saturates. Record the tested infrastructure, software revision, data volume and workload. Only those results can answer whether this particular installation can support 1,000 users.

## 3. Reproducible build and release

Reproducibility means another developer or CI runner can build the same reviewed release from a recorded source revision and declared inputs. It does not mean production secrets belong in Git.

- Pin an exact .NET SDK in `global.json`, Node/package-manager versions and dependency versions. Commit JavaScript and applicable NuGet lock files; use locked restores in CI. Document intentional updates. Microsoft explains SDK selection and exact matching; npm documents `npm ci` installation from a committed lock file. [global.json](https://learn.microsoft.com/en-us/dotnet/core/tools/global-json), [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/)
- Use a minimal multi-stage container build, run as a non-root user and pin reviewed base-image digests. Scan dependencies/images and rebuild with approved security patches. Docker documents that tags can change and digests identify a particular image version. [Docker build best practices](https://docs.docker.com/build/building/best-practices/)
- Build once in CI; label with commit/release ID and artifact digest, then promote the same immutable artifact from staging to production. Preserve build logs, checks and release notes.
- Declare infrastructure/configuration in versioned templates. Document domains, environment settings and service dependencies in setup instructions. Use a secret manager and separate development, staging and production credentials.
- Version database migrations alongside code. Use a reviewed migration script/bundle and a controlled deployment identity; the running API should have narrower database privileges. Microsoft recommends reviewing migration scripts before production use. [EF Core applying migrations](https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/applying)

### Staging-to-production procedure

1. Complete the production features and security/load/recovery checks. Approve payment/courier contracts, privacy/return policies, customer support contacts and operational ownership. Choose a hosting region/provider/budget; provision staging and production independently.
2. Configure private PostgreSQL, encrypted media storage, secret management, registry, monitoring, email delivery and HTTPS. Restrict management access and enroll administrators in MFA. Use synthetic staging customers and approved test products.
3. In CI, restore locked dependencies, type-check/build, run appropriate domain/API/database/UI tests, run security scans and build the immutable artifacts. Block release on required failures.
4. Deploy to staging, apply the reviewed migrations and verify complete flows: guest/account order, rewards, sourcing, external payment return/verification, COD, admin fulfillment, cancellation/refund, reviews and returns. Test failure/retry behavior, ownership boundaries and backup restoration.
5. Take and verify a recoverable production backup before a schema change. Apply a backward-compatible migration through one controlled job, with lock/timeout handling. Prefer additive schema changes; defer destructive changes until all old application versions are retired.
6. Deploy the reviewed artifact gradually or through a blue/green release. Check readiness, route a small traffic share, inspect errors/latency/transactions and increase traffic when gates pass. Drain in-flight requests during replacement.
7. Enable public DNS/HTTPS and external synthetic checks. Perform approved end-to-end release validation, including provider verification and refund handling where supported. Record release ID, schema version, responsible owner and rollback instructions.

No cloud resource, merchant account, live transaction or production secret is created by this plan. Hosting choice and implementation are later delivery work.

### Rollback and recovery

Keep the previous application artifact deployable against the current schema. On regression, stop rollout and route traffic to that compatible artifact. Do not run a destructive down migration to undo a release: it can delete orders and conflict with writes made since deployment. Prefer a forward fix; database restoration is an incident decision because it can discard newer data and requires commerce reconciliation.

Configure automated encrypted backups, retention and a copy isolated from application credentials. Monitor backup completion and age; restore into an isolated environment and verify data/application behavior. PostgreSQL documents SQL dumps, filesystem backups and continuous archiving/PITR as distinct approaches. Select the managed provider's documented recovery method and test it. [PostgreSQL backup and restore](https://www.postgresql.org/docs/current/backup.html)

Readiness indicates whether a replica can accept traffic; liveness indicates whether its process should be restarted. Keep them separate so a database outage does not cause every replica to restart repeatedly. Configure bounded dependency probes, protect diagnostic detail and test failover/instance termination. ASP.NET Core supports separate readiness/liveness checks. The prototype's `/health/live` is only a process-level demonstration. [ASP.NET Core health checks](https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/health-checks?view=aspnetcore-10.0)

## 4. Security and payment-data exposure

Use the **OWASP ASVS 5.0** requirements to build an explicit, testable security checklist for the production application. Treat applicable Level 2 controls as a proposed verification baseline, with documented scope and evidence; do not label the prototype ASVS-compliant. ASVS provides requirements and a basis for testing technical controls. [OWASP ASVS](https://owasp.org/projects/asvs)

Production controls to implement and verify:

- Established authentication components; secure password hashing, verification/recovery flows, protected sessions, session revocation and login throttling. Use admin MFA and separate admin/support roles. Enforce authorization and order ownership on every API operation, including guest access through limited, expiring verification links.
- HTTPS, secure cookie attributes, CSRF defenses for cookie-authenticated state changes, restricted CORS and appropriate content-security headers. Validate inputs, parameterize database access and encode user content. Never trust a frontend price, customer ID, reward balance or admin flag.
- Strict media file type/size/count limits; check actual content, quarantine and scan/process uploads, strip unnecessary metadata and serve approved media from a separate storage origin. Require moderation/reporting controls before publishing user media.
- Backend-only provider credentials, restricted secrets and database roles, encrypted storage/backups, redacted logs, dependency patching and audit records for staff/payment/fulfillment changes. Avoid collecting personal data that the shop does not need.
- Hosted checkout: the customer's card number/CVV goes to the approved payment provider. The shop stores provider references and only approved masked metadata. Never retain PAN, CVV, PIN or banking passwords in application storage/logs/media. PCI SSC prohibits storing CVV after authorization even when encrypted. [PCI SSC CVV FAQ](https://www.pcisecuritystandards.org/faqs/are-merchants-allowed-to-request-card-verification-codes-values-from-cardholders/)

Hosted checkout reduces what a database compromise can expose, but attackers could still steal customer contact/order data, access merchant credentials or alter a compromised website to mislead customers. Security reduces risk; it cannot promise no breach. Review the actual checkout integration and merchant PCI responsibilities with the provider before launch.

### Incident playbook

Assign an incident owner and escalation contacts. On a serious outage or suspected breach: record the timeline and preserve relevant logs; contain affected access/components; pause risky checkout/admin operations if needed; revoke sessions and rotate exposed credentials; determine affected records/payments with the provider; restore or patch in a verified environment; reconcile orders/payments/rewards before resuming writes. Have the responsible legal/business reviewer determine applicable notifications and communicate accurately with affected customers. Perform a root-cause review and track corrective actions.

## 5. Maintenance after launch

| Cadence | Operational work |
| --- | --- |
| Daily/continuous | Alert on uptime, latency, unexpected errors, failed jobs, backup failures, security signals and provider outages. Reconcile paid orders, refunds and COD collections; inspect sourcing delays and support queues. |
| Weekly | Review incidents/slow queries/capacity and costs; triage dependencies/security patches, suspicious activity and media moderation. Check supplier availability and unfulfilled special orders. |
| Monthly | Apply reviewed routine updates, verify an isolated backup restore, review staff access, test critical user flows and review guidance evidence/product mappings. Check the service targets and recurring failures. |
| Quarterly | Exercise rollback/failover/incident recovery, repeat representative load tests, review security/privacy/return policies, provider contracts and retention, and plan capacity changes. |
| Per release | Link requirements to changed behavior/tests; review migrations, security impact, monitoring and rollback compatibility; verify staging flows and preserve release evidence. Check French/Arabic/English coverage, RTL and changed content/template approvals. |

Urgent security updates and evidence/product-safety corrections are handled when discovered, not postponed until the next scheduled review. Assign an owner to every operational task; a platform without an operating owner is not ready for real commerce.

## Sourcing and refund milestone — 2026-10-12

[Milestone 18](18-sourcing-cancellations-refunds.md) adds per-item sourcing, a 48-calendar-hour staff flag, partial cancellation with retained delivery/minimum exception and protected customer agreement, paid external-reimbursement records, cumulative point adjustments and a signed negative wallet. Original accepted economics remain immutable. Customer reference alone grants no access. UUID/version/CSRF/ownership guards and atomic applied-or-closed recovery protect repeated operations. External money movement, customer return eligibility, notifications, carrier evidence and production capacity remain outside this local slice.