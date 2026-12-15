# Botkeep integration — verified public facts and what Hosting Lab connects to

Measured 2026-12-15 against Botkeep's public pages. Every claim below names its
source. Account access was not used and no credential was created or stored.

## What is connected now (implemented, tested)

**Public service-status document — `https://status.botkeep.cloud/status.json`**

- No authentication: the status page links it openly (`<a href="/status.json">`
  on `https://status.botkeep.cloud/`). Observed live 2026-12-15 ~10:19 UTC.
- Observed shape: `generatedAt` (epoch seconds), `maxAgeSeconds` (180),
  `publicationFresh` (bool), `components[]` with `id`, `nameEn`/`nameIt`,
  `scope` (`http`, `wings`, `configuration`, `admission`, `readiness`,
  `manual`), `status` (observed: `operational`, `degraded`, `unavailable`,
  `unknown`, `retired`), `latencyMs`, `checkedAt`; `incidents[]` with
  `phase`/`impact`/titles; `history.days` (~779 days) and `history.recent`
  (minute resolution).
- Observed coverage: 6 platform components (Website, Panel frontend, Platform
  API, Sign-in configuration, Server creation, Server management) and 20
  hosting nodes (Wings), plus retired entries that stay in the feed.
- Live reading at fetch time: 24 components operational, 0 in
  issues/maintenance, 4 without verified data, 0 active incidents; staff
  publication marked fresh.
- Hosting Lab polls it every 120 s (`provider-status.mjs`), persists the last
  valid document, and applies the document's own `maxAgeSeconds`: older data is
  shown as stale, a failed fetch keeps the last good document with its age, and
  neither is ever shown as healthy. Unrecognized component states are clamped
  to "unknown", retired components are excluded from the overall score.

## What public sources support but is NOT connected

**Scoped personal API keys** — `https://botkeep.cloud/privacy` (updated
2026-12-07), §3 "Plan and promotional data": keys are stored as hashes;
metadata includes name, creation, expiry, revocation, explicit permissions and
selected server/project access; "existing read-only keys do not gain write
access"; keys grant no staff access, payment actions or saved secret values.

- No public documentation of API endpoints was found (`/docs/api` does not
  exist; `https://botkeep.cloud/docs` lists only deployment guides). So no
  per-company telemetry client is built: there is no verified endpoint to call.
- Next step when the owner approves: one read-only key per company scoped to
  that company's servers, used for workload state, resource usage, plan limits
  and backup age only; the key value goes to the operator's secret store, never
  the repo, the UI or logs. Until then the account cards stay "unavailable".

**Uptime Kuma as a hosted monitoring app** — `https://botkeep.cloud/docs/hosting`
("Websites and services"): Botkeep offers Uptime Kuma as a service profile.
That is the natural external uptime probe for a future deployment; Hosting Lab
now exposes `/healthz` (liveness) and `/readyz` (access file + latest saved
sweep with zero failed checks) as probe targets that fail closed.

## Constraints that shape the design

- **No uptime SLA** — `https://botkeep.cloud/faq`: "24/7" is continuous
  operation, not an availability promise; the beta has no uptime SLA without a
  separate written agreement. The lab therefore treats provider status as
  informational, never as proof a company workload is up.
- **Redeploys are not zero-downtime** — same FAQ: redeploy restarts the server
  and does not pull GitHub changes.
- **Shared resource pool** — `https://botkeep.cloud/docs/hosting`: one pool of
  RAM/CPU/storage across workloads; stopped instances keep their allocation;
  databases (Redis/PostgreSQL/MySQL/MariaDB) occupy normal server slots;
  MongoDB is not enabled.
- **One account per person** — `https://botkeep.cloud/terms` and the privacy
  notice's duplicate-account controls: multiple free accounts to evade quotas
  are prohibited. Any future per-company monitoring must use separate scopes or
  keys the provider sanctions, not extra accounts.
- **Panel internals** — the privacy notice names Pterodactyl/Wings for hosting
  infrastructure and OVH Object Storage for backups; consistent with the
  `wings` scope in the status feed.
- **Free tier** — standard free offer is one workload slot and no SLA (per the
  public plan/FAQ pages); plan budgets are validated server-side before changes
  are accepted.

## Boundaries kept

- No Botkeep account was opened, mirrored or modified; no browser session was
  used against the panel.
- No company (tenant) data, credentials or billing information leaves the lab.
- The public status feed describes Botkeep's platform, not any company
  workload; the UI says so next to the data.
