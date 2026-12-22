# Private Rig employee pilot (unmounted)

Employee sign-in uses one app-owned individual bearer code and one existing, privately brokered Frappe connector for eligible reads. This change adds no country, tenant, user, slot record, asset, secret, route mount, public Worker variable, or credentials. It is not a release or a real staff pilot. The public tour is independent and remains public. A Cloudflare Secret cannot specify a member or their permissions.

## Exact role boundaries

Fleet does not give a role every domain or every record. Exact items and native IDs are a second, independent condition. All 17 are represented as boundaries; some have no approved generic RD read path. No writes, approvals, reporting exports, company financial data, payroll, personnel records, or shared-bench mutations are implied.

| Role | Maximum extent in this initial read-only pilot |
| --- | --- |
| Operations Manager | Fleet, exact task analytics only. No synthetic task analytics, maintenance KPIs, or HSE readings. |
| Superintendent | Fleet, separately approved relevant rig records in supported domains. Owner noted broad approvals; no approval action or item is enabled here. |
| Safety Director | Fleet, exact classified HSE only. |
| Safety Officer | One assigned rig, exact classified HSE only. |
| Tool Pusher | One assigned rig, exact Pusher drilling workflow. |
| Night Pusher | Same workflow and assigned-rig boundary as Tool Pusher, separately identified and enrolled. |
| Driller | One assigned rig, exact records for the Driller's work, not approval or Pusher-wide data. |
| Mechanical Technician | Only assigned rigs and mechanical records. |
| Electrical Technician | Only assigned rigs and electrical records. |
| Mechanical Supervisor | Fleet, mechanical records only. |
| Electrical Supervisor | Fleet, electrical records only. |
| Rig Storeman | One assigned rig, exact rig stores only. Never Lahib, procurement, or transport. |
| Lahib Central Stores | Separate Lahib inventory, no generic RD grant in this pilot. |
| Truck Pusher | Separate transport equipment, no generic RD grant in this pilot. |
| Purchasing Manager | Separate procurement, no generic RD grant in this pilot. |
| Camp Boss | Separate camp oversight, no generic RD grant in this pilot. |
| Rig Camp Supervisor | Local camp workflow, no generic RD grant in this pilot. |

Pusher and drilling supervision use the same established drilling roles where the written workflow puts them together. Do not create an 18th account or separate role from the job phrase alone. Before adding any later specialized path, confirm its exact person, responsibility, supported native record and safe projection. Mixed points such as p07/p08/p09 use an independently maintained classification of the exact canonical item. A point label, employee label or requester-provided role never authorizes a record.

## Separation and prerequisites

- `createPrivateRigStaffReceiver`: privately invoked service matching the Worker relay's existing `https://rig-panels.internal/v1/...` destinations. It requires a verified service-binding/ingress identity, never a browser-supplied header or the URL string. It has a read-only view of member-code rows and no owner authenticator, code writer pool or owner path. The one connector handles allowlisted canonical GETs; ERP values remain outside this checkout and are not copied or changed.
- `createPrivateRigOwnerEnrollment`: separate platform-private owner-only ingress (or a private operator entry), with a server-verified issuer and a pinned owner identity and tenant. Mount nowhere that the public Worker can reach. The enrollment pool may insert once and audit together; no edits, rotations, deletes, session access, or credentials in logs. The app holds the same private lookup key on the two services without disclosing it to the public Worker. The owner input page/runner, platform-backed credentials and transport/authenticators are not provided by the fixture.
- Apply `ops/rig-app-access-postgres.sql`, then `ops/rig-app-enrollment-audit-postgres.sql` to a new approved disposable staging database. Use separate principals for migration, runtime and enrollment. Keep runtime verifier access SELECT-only and audit `INSERT` scoped to `(tenant,identity,event)` with only necessary returning-column/sequence privileges. No server migration on startup. Use separate identities, credentials and restricted network reachability. Host must prove trusted source attribution and edge/receiver rate budgets before real traffic. A Cloudflare Worker alone does not host the existing Node/PostgreSQL adapter as shipped. Confirm actual service binding to an authorized private ingress/service; do not equate the `.internal` request origin with a deployed service or an authenticated principal.
- Before personal-code use, verify the named pilot member and a small exact manifest, confirm real upstream identities, keep member/code joins private, and prove an owner-only member disable and active-session invalidation path in the target. This implementation only enrolls initially; it never replaces a code. The baseline model rejects inactive or stale revisions on every read, but no admin control for live disabling/rotation is shipped here. No permanent or real employee population until that lifecycle and secret transfer are proven. If the first isolated synthetic check is authorized, use only temporary fixtures and tear down after checking.

## Local-only proof

Install the optional test engine outside both repositories; it is not a deployment dependency:

```sh
mkdir -p /tmp/rig-local-pglite
npm install --prefix /tmp/rig-local-pglite --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.6.4
RIG_LOCAL_PGLITE_ENTRY=/tmp/rig-local-pglite/node_modules/@electric-sql/pglite/dist/index.js \
RIG_LOCAL_WORKER_ENTRY=/absolute/path/to/the-local-employee-Worker-candidate/worker/rig-records.mjs \
node --test test-rig-private-employee-candidate.mjs test-rig-app-code-private-transport.mjs \
  test-rig-member-views.mjs test-rig-app-code-read-service.mjs test-rig-personal-code.mjs \
  test-rig-frappe-read.mjs test-rig-slot-bindings.mjs
```

This executes SQL migrations and the actual owner/receiver/registry work on disposable embedded PostgreSQL. Local Worker binding, company owner identity, native connector and company records are fixtures. The optional Worker run checks public signed-out denial, session cookie and JSON boundary, exact roster, logout and denial after logout. It is not a managed PostgreSQL, Cloudflare or Frappe configuration check.

## Owner-paste binding shape

The owner can paste the employee's individual password itself into Cloudflare. Use a name from the privately approved `RIG_EMPLOYEE_CODE_NNN` map and type **Secret**, never plain `vars`. The private provisioning service consumes that exact value from its own Worker secret binding or a scoped Secrets Store binding. `createPrivateRigCloudflareEnrollment` is the private hook: infrastructure verifies the pinned owner, tenant and the enrollment purpose before reading any binding; the hook writes only the verifier and audit row through the enrollment principal. It accepts both an injected environment string and the binding's asynchronous `get()` interface. It reads only the explicitly mapped names, never simply enumerates the environment. The staff receiver validates the same password through the stored verifier, and the public Worker never holds a directory of staff passwords. Install the Cloudflare-facing hook and its private transport before treating a Secret entry as configured access. A name alone never enrolls a person.

Strict role mode uses the fixed labels in `rigRoleSecretNames`. Each binding authorizes a role principal only after its exact private read scope is configured. It never silently grants every rig to a local role, creates an account for a separate workflow, or identifies which human used a shared role code. Values must be 24 random letters/digits. The `.internal` transport name, current legacy Worker, prior connector and app configuration are not the destination for these values. Only an approved owner-controlled provisioning service may consume them. Readiness is per approved binding: exact value reapplied is unchanged; a different value for an existing member, duplicate value, invalid input or missing binding is not a successful installation. This path does not rotate or revoke an existing code on changing/removing a secret from Cloudflare; a separately verified private disable/rotate control remains necessary before genuine staff launch.

Platform reference: https://developers.cloudflare.com/workers/configuration/secrets/ and https://developers.cloudflare.com/secrets-store/integrations/workers/ . The local test runs both binding forms, reads no unrelated values, and logs in with the exact fixture value from the Cloudflare-shaped input through the Worker. It does not install a Cloudflare service or use an actual secret.
