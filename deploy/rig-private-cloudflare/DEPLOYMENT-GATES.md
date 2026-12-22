# Private Cloudflare wiring (local candidate)

Nothing here sets up a production deployment. Release the registry, receiver and owner provisioner as separate Workers, with `workers_dev = false`, `preview_urls = false`, no custom domains / routes, and only the named entrypoint bound. The default handler is a non-sensitive 404. Existing public front Worker changes are limited to its records feature and leave tour assets and legacy secrets as-is. The front records relay requires the `fetch_redirect_error` compatibility flag to continue rejecting redirects; pin and test this before it is enabled. Do not enable the records feature flag before its lease and denial checks pass.

| Binding | Where | Expected source |
| --- | --- | --- |
| `RIG_EMPLOYEE_RUNTIME` | private receiver only | Registry named service `RigAuthRuntime`; no verifier writes or role management |
| `RIG_EMPLOYEE_ENROLLMENT` | owner private provisioning only | Registry named service `RigAuthEnrollment`; verifier installation and disable only |
| `RIG_AUTH_SQLITE` | registry Worker only | SQLite Durable Object declared in the same Worker by migration; no external database credentials |
| `RIG_PRIVATE_ROLE_CONFIG` | independently scoped to each private service | Company-approved exact tenant/slot/record scope as scoped configuration; never public Git |
| `RIG_REGISTRY_INDEX_KEY` | independently scoped to each private service | Same newly provisioned registry lookup key in private Secrets Store; never legacy or connector credential |
| `RIG_NATIVE_EXACT_CONNECTOR` | private receiver only | Approved existing Hosting Lab/Frappe read broker, accepts only verified tenant and exact documented rig read; returns canonical document, never its connector credentials |
| `RIG_OWNER_CONTROL_PLANE` | owner provisioner only | Private verified owner control plane; attests deployment change context and owner for this tenant. Must not trust request headers or user-selected principals |
| `RIG_PINNED_OWNER` | owner provisioner only | Actual operator identity from the approved Cloudflare control-plane deployment |
| `RIG_EMPLOYEE_CODE_NNN` | owner provisioner only | Unique owner-pasted Cloudflare Secret, 24 alphanumeric characters; exact approved role and pinned scopes only |

`RIG_SCOPED_PANELS` is the front Worker's private binding to the named receiver entrypoint. Browser HTTP has no path to the owner provisioner. The provider edge must confirm named-entrypoint reachability from only the authorized service. The test adapter uses a coarse shared backend budget in addition to the existing front limiter. Do not accept browser IP or identity through a client-controlled header. Provision real per-source attribution ahead of fleet use; never increase the front rate limit without measured approval. Measure the selected plan's runtime and limits for native verifier work; if unsuitable, run the existing Node receiver on the authorized private Hosting Lab backend rather than waiving its crypto/profile or spending on an unapproved plan.

The registry now uses an authentication-only SQLite Durable Object. It has no external database signup or connection and must never receive business records; the private company role manifest and existing native ERP/Hosting Lab stores stay separate. Cloudflare documents SQLite-backed Durable Objects on Workers Free (https://developers.cloudflare.com/durable-objects/platform/pricing/). Verify the live plan, quota, rollback and control plane before installation. Release is blocked until the narrow role scope, the unchanged native read broker, and owner-attested binding-configuration triggers are verified. The included local control-plane and connector in the workerd test are fixtures, not production implementations. Validate rollback and owner-only disable/session invalidation on the company registry before any live credential; do not enable unsupported role labels or remove their fail-closed behavior.

## Local runtime proof

Use Miniflare 5.20261217.1 and esbuild installed outside the checkout. Set `RIG_LOCAL_MINIFLARE_ENTRY`, `RIG_LOCAL_ESBUILD`, `RIG_LOCAL_WORKER_ENTRY` to the local module, binary, and checked-out front worker candidate respectively, then run `node --test test-rig-cloudflare-workerd-local.mjs`. The test starts the actual local Cloudflare runtime, uses an actual SQLite Durable Object, service bindings to three private named entrypoints and synthetic ERP/owner adapters. Do not deploy any test fixture. `test-rig-durable-object-auth.mjs` also exercises SQLite persistence/no plaintext and record projection with Node 22.
