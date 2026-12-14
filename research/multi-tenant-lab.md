# Hosting Lab | Architecture and roadmap

Decision record, 15 December 2026. This is a local proof of concept, not a live hosting service.

## Recommendation

Keep the four-process experiment and the two synthetic tenant sites. Use the repository for versioned source and evidence only. First make the access boundary and measurement reproducible; then test synthetic persistence. Keep uploads, running customer programs, commercial hosting, external deployment, and real company information out of scope.

| Option | Fits now? | Tradeoff |
|---|---|---|
| Four loopback processes, two fixed fixtures | Yes | Real HTTP boundaries and simple tests on one machine; no production authentication, durability or resource isolation. |
| One managed static service | Only for a future cleared public explainer | Low complexity, but browser-only simulation cannot demonstrate server-side tenant authorization. |
| Shared runtime for a first-party multi-company app | Later, synthetic only at first | Lower cost, but requires verified tenant membership and data access enforcement on every request. |
| Separate runtime boundaries for customer apps | Not this milestone | Stronger separation costs more and needs provider permission, secure workload isolation and operations. Distinct services or accounts alone do not establish an isolation boundary. |

## What exists today

1. The browser selects a fake company and calls the gateway. The fake identity must match the requested fixture, or the request returns 401 or 403 with no record data.
2. The fixture renderer resolves a fixed catalog entry through the registry and loads only that fixture. The gateway does not trust a client path as a file selector.
3. Metrics record measured request count and timing; the dashboard reports gateway processing, while the standalone test records client round-trip latency. Test results are in `run-results.json`. This is no evidence of production throughput.
4. All four processes are on one machine and rely on loopback and a shared per-run marker. The selector can intentionally choose either fake identity, so it is not authentication, a security review, or a workload sandbox.

### Update, same day (second slice)

The panel now wires each synthetic site through a local distributor and cache to four named per-account JSON stores, mirroring the trial layout (one site host, four database slots) without any provider contact. Provider accounts exist only as clearly disconnected placeholders in the dashboard: no stored credentials, no connection, no claim about real capacity. Store health is checked per routed read; a broken store serves a local fallback and is recorded as a failure, never another account's data. Data-path numbers are local measurements only.

## Next milestones and gates

- **Reproducibility:** Keep an offline one-command verification wrapper as the next change. Preserve 4/4 service health, both authorized cases, both anonymous denials, both cross-tenant denials, and benchmark consistency. Keep the two fixture sites while decisions are still reversible.
- **Synthetic persistence:** Use fake records only. Add server-verified tenant membership before routing requests and require tenant context in storage operations. Use independent access checks and negative tests for reads and writes before adding caching or background jobs. If using a pooled relational store later, treat tenant-scoped policies as defense in depth alongside service authorization. Avoid adding read replicas or sharding without measuring a bottleneck.
- **Real hosting decision:** Ask which product is intended: a shared app serving multiple companies, managed static sites, or a platform running their code. These are distinct trust and cost models. Before moving beyond synthetic fixtures, resolve provider permission, audience, identity, data handling, isolation, quotas, recovery, abuse response, and budget. Do not treat a namespace or a separate process as sufficient isolation for untrusted workloads.

## Source notes

- [OWASP Multi-Tenant Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multi_Tenant_Security_Cheat_Sheet.html): establish verified tenant context, bind it to identity, and propagate it to data and service boundaries.
- [AWS SaaS Lens: Silo, Pool, and Bridge Models](https://docs.aws.amazon.com/wellarchitected/latest/saas-lens/silo-pool-and-bridge-models.html): shared, dedicated and mixed resources are distinct tradeoffs, not a fixed progression.
- [AWS SaaS Lens: Preventing cross tenant access](https://docs.aws.amazon.com/wellarchitected/latest/saas-lens/preventing-cross-tenant-access.html): illustrate scoping runtime access to tenant context even when infrastructure is shared.
- [Microsoft Azure Architecture Center: Related Resources for Multitenancy](https://learn.microsoft.com/en-us/azure/architecture/guide/multitenant/related-resources): references for federated identity and alternative management/deployment models.
- [Kubernetes Multi-tenancy](https://kubernetes.io/docs/concepts/security/multi-tenancy/): namespaces are logical management units; network policy and workload isolation require separate design.
- [Botkeep Terms](https://botkeep.cloud/terms), sections 3, 5 and 8: one current Free server slot, standalone database also occupies a slot, no multi-account quota evasion, and written permission for resale/commercial redistribution. A single paid plan does not waive those conditions.
- [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits): Pages is not allowed as free hosting for commercial SaaS or an online business. This project uses source control only.

Provider allocation, pricing and availability can change. No live provisioning or production readiness was verified or implied by the local test.

## Current implementation supersedes the earlier experiment

The default app has no customer tenants and shows five disconnected infrastructure slots. The two synthetic companies are test-only. Per-record sharding with four local stores, per-company aggregate cache, synthetic alerts, independent checkpoint restores, and complete per-company gzip checkpoints are covered in the current test suite. Source and fixed fixtures can be versioned; customer repositories are not connected and operational data stays outside Git. The reference is now modeled with per-tenant worker/cache limits, an optional delayed in-memory site-content read replica, on-disk monthly buckets, and per-record sharding. These are local mechanisms, not infrastructure upgrades or four external database servers. A dedicated private GitHub branch was cloned to restore one synthetic archive with the original host shut down. No external deployment or production readiness is claimed here.
