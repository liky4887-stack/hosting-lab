# Safe Local Setup & Environment-Based Adapter Guide

This guide explains how to run **Hosting Lab** safely on your own machine with synthetic data or connect authorized external backends (4 database slots + 1 site-hosting slot) using environment variables—without committing secrets to Git or pasting credentials into chat.

> **Provider terms & boundaries:** Never create multiple free accounts to evade quotas (see `research/botkeep-integration.md` and `research/multi-tenant-lab.md`). Keep all API keys and connection URLs in a secret manager or an untracked `.env` file (`.env` and `.env.*` are already in `.gitignore`).

---

## 1. Create a local access file (`0600`)

Hosting Lab requires `LAB_ACCESS_FILE` and refuses private routes (`503`) without it. It stores only **SHA-256 hashes** of high-entropy random keys (43–128 `base64url` characters), never plaintext passwords.

```sh
# 1. Generate a random owner key into your shell / secret manager (do not commit it)
OWNER_KEY=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")

# 2. Write the hashed account entry to a private 0600 file outside the repo
OWNER_KEY="$OWNER_KEY" node -e "
const fs = require('node:fs');
const crypto = require('node:crypto');
const hash = crypto.createHash('sha256').update(process.env.OWNER_KEY).digest('hex');
fs.writeFileSync(process.env.HOME + '/.hosting-lab-access.json', JSON.stringify([{ role: 'owner', sha256: hash }], null, 2), { mode: 0o600 });
"
```

Save `$OWNER_KEY` in your password/secret manager so you can sign in at `http://127.0.0.1:7300/session/login`.

To add a read-only tenant account later (for an existing tenant ID such as `north`), append `{ "role": "tenant", "tenant": "north", "sha256": "<sha256>" }` and restart.

---

## 2. Run in default local synthetic mode

No external accounts, database drivers, or network credentials are needed:

```sh
LAB_ACCESS_FILE="$HOME/.hosting-lab-access.json" \
LAB_DATA_DIR="$HOME/.hosting-lab-data" \
node server.mjs
```

- Listens strictly on `http://127.0.0.1:7300/` (do **not** expose this port directly to the public internet without TLS, a reverse proxy, and real identity management).
- Uses 4 local JSON shards (`store-1`..`store-4`) and local HTML origins (`origin-{1,2}.html`) inside `LAB_DATA_DIR`.
- Polls Botkeep's public, unauthenticated status feed (`https://status.botkeep.cloud/status.json`) every 120 seconds. Set `LAB_DISABLE_PROVIDER_POLL=1` to run completely offline.

---

## 3. Optional: configure the 5-slot HTTP adapter layer via env vars

`adapters.mjs` provides a credential-free configuration interface for the 4 database slots and 1 site-hosting slot. By default it uses `local-json` and `local-files`.

To opt into `env-http` mode on your own host, point each slot to an HTTPS endpoint (plain `http://` is permitted only for loopback hosts `127.0.0.1`, `localhost`, and `::1`) using environment variables stored in your secret manager or an untracked `.env`:

| Variable | Purpose | Required in `env-http` |
|---|---|---|
| `LAB_DB_ADAPTER` | `local-json` (default) or `env-http` | Yes (to opt in) |
| `LAB_STORE_1_URL` .. `LAB_STORE_4_URL` | Base URL for each DB shard wrapper (no embedded `user:pass@`, query string, or fragment) | Yes (all 4 when `LAB_DB_ADAPTER=env-http`) |
| `LAB_STORE_1_TOKEN` .. `LAB_STORE_4_TOKEN` | Optional bearer token (8–512 non-whitespace chars) sent in `Authorization: Bearer ...` | No |
| `LAB_HOST_ADAPTER` | `local-files` (default) or `env-http` | Yes (to opt in) |
| `LAB_SITE_HOST_URL` | Base URL for the site-hosting wrapper (no embedded credentials, query, or fragment) | Yes (when `LAB_HOST_ADAPTER=env-http`) |
| `LAB_SITE_HOST_TOKEN` | Optional bearer token sent in `Authorization: Bearer ...` | No |

Security guarantees enforced by `adapters.mjs`:

- Startup **fails closed** if `env-http` is selected with missing or invalid URLs/tokens.
- Error messages never echo raw URLs or token values.
- `GET /adapters/status` and `POST /adapters/probe` are **owner-only** (tenants receive `404`) and return redacted metadata only (`slot`, `kind`, `mode`, `configured`, `originHost`, `authConfigured`).
- Tokens and full URLs are never written to `provider.json`, `tenant-bindings.json`, logs, or backups/checkpoints.

### HTTP adapter wrapper contract

Because Hosting Lab has zero npm dependencies, each external service (Postgres, MySQL, MariaDB, Redis, or a static host) should sit behind a thin authorized wrapper implementing these endpoints:

- **Database shard wrapper (`store-1`..`store-4`):**
  - `GET /healthz` → `200 OK`
  - `GET /shards/:tenant/:collection[?month=YYYY-MM]` → `200 { "docs": [...] }` (every doc's `id` must route to that shard per `routeStore()` in `shard-format.mjs`)
  - `POST /shards/:tenant/:collection` → `201` storing the JSON document
- **Site-hosting wrapper (`site-host`):**
  - `GET /healthz` → `200 OK`
  - `GET /sites/:tenant` → `200` HTML shell containing `<!--LAB_CONTENT-->`

Note: `adapters.mjs` currently exposes config validation, read-only redacted status (`/adapters/status`), live health probing (`/adapters/probe`), and typed HTTP client methods; `server.mjs` still reads/writes local JSON shards and local HTML files until you explicitly wire a specific backend into your request path.

---

## 4. Health checks & backup/restore verification

- **Liveness:** `GET /healthz` → `200 { "ok": true }` (no session required)
- **Readiness:** `GET /readyz` → `200` only when `LAB_ACCESS_FILE` is loaded and a sweep completed **in the current process**, matches the live topology, is fresh, and had zero failed checks; otherwise `503`
- **Adapter status (owner only):** `GET /adapters/status` (metadata) and `POST /adapters/probe` (active `/healthz` checks)
- **Offline restore test** (destination directory must not already exist):

```sh
LAB_DATA_DIR=/path/to/new-lab-data node server.mjs restore latest.json.gz COMPANY OWNER/REPO data-checkpoints
```

---

## 5. Run the offline verification suite

```sh
node test.mjs
node --test test-operations.mjs
node --test test-provider.mjs
node --test test-recovery.mjs
node --test test-adapters.mjs
node ui/test-ui.mjs
```

---

## 6. Checklist before any real production deployment

1. Put Hosting Lab behind TLS and a real reverse proxy / identity provider; do not expose `127.0.0.1:7300` directly.
2. Keep secrets exclusively in your host's secret manager (never Git, chat, or browser-side forms).
3. Verify provider terms and written permissions before hosting third-party tenants or using multiple accounts.
4. Set RPO/RTO targets and schedule encrypted off-host backups with periodic restore drills.
