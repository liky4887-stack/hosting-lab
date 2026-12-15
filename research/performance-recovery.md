# Hosting Lab: performance and recovery review

December 15, 2026. Keep the four-store topology. Add one recovery job worker to the existing owner operations page. It takes the most expensive work observed out of the HTTP event loop and proves that a local data checkpoint can actually be restored. It is not a hosted chatbot, a provider backup product, or a production recovery plan.

## What the previous release already did

- Four local JSON shards, routed by a hash of collection and ID; aggregate site reads fan out to all four on a miss. Cache hits still check four file stamps; when a required shard fails, the site can return fallback with HTTP 200, so the new metrics count it as degraded instead of fast success.
- Monthly buckets within each JSON file and a month filter; neither avoids file reads or JSON parsing. Optional in-memory replica of site content with a 500 ms modeled publication delay, not the normal site read path or a durable replica. Four bot references are placeholders, not four running bots. Botkeep's public status integration is separate.
- A rendered HTML snapshot (not a database backup), individual shard checkpoints, and a downloadable all-four-shard company archive. A clean-host fixture restore already existed. The former gzip ran synchronously, under all four shard locks and inside an HTTP request.

## What changed

1. One durable local worker: accepted requests persist before the 202 response; at most one company job at a time; in-flight requests for the same company coalesce. An interrupted job starts a new attempt when the process restarts. The capture time is recorded separately from restore time. The worker offloads validation and compression from HTTP, then runs the regular restore command in an isolated empty directory. The restore compares each staged shard, both reconstructed site files, and reconstructed configuration with the expected contents. A failed job leaves the prior verified export in place. A checksum mismatch stops a download. No job uploads anything or restores over live data.
2. On the existing owner screen, show status, checkpoint/verification times, trial restore duration, a verified download, and p50/p95 by cache hit, miss, bypass and degraded, with queue p95 and sample counts. Samples are local, in memory, and bounded. No new tenant controls.

## What the bench found

One Linux box, Node 22, same fixture and method on both versions; 2,400 fake event rows over 24 months, four fake site rows, 4.78 MB across four real local files. The client measured full loopback HTTP responses. `node research/bench-recovery.mjs [path-to-checkout]` reproduces it. The starting revision was `727bb127679ef0dfbfafce1bb229737b65c3ee8c`.

- Starting code: warm site p50 2.29 ms; cache bypass 27.70 ms. A query returning one month's 100 rows was 27.78 ms p50 vs 49.83 ms for all 2,400. That difference includes filtering, sorting, and response body size; it is not proof of disk partition pruning.
- With eight concurrent warm reads (96 samples each condition), starting p95 was 16.68 ms alone and 245.55 ms when overlapping an on-demand checkpoint download. With worker offload, the same comparison was 21.09 ms and 31.16 ms. The checkpoint itself did not get faster in this sample: median 165.47 ms vs 217.54 ms. The change protects the site, not maximum export throughput. This benchmark covers direct export, not full background recovery RTO.
- A clean temporary restore recovered 2,400 expected rows and four site rows. A write after the capture and a test bot binding were absent as intended. Loopback timing is not Botkeep, real traffic, load-balancer/network behavior, or disaster recovery performance.

## Decision gates

| Consider | Decide based on |
|---|---|
| Date/range queries | If users often ask for a narrow time slice, try pagination, a tenant+date index, and an explain plan against one real staging database before partitioning. Look for fewer pages/files scanned, not a smaller response alone. Partition on time only if retention or query pruning justifies it. |
| Read replica | Consider only when indexed/paginated reads still saturate the primary and the read workload can accept a measured lag budget. Use the primary for read-your-writes, and reject or route away from a stale replica. A replica propagates writes or deletes and does not replace a backup. |
| Fifth primary shard | Defer until a measured write or storage limit remains after simpler fixes and common reads route to one or a few shards. Changing modulo 4 to 5 moves most existing keys, and fan-out to five can worsen tail latency. An always-growing date key can concentrate writes on the newest range. Rehearse any future migration and rollback on fake data. |
| Recovery on a second device | Set tolerated data loss and downtime with the operator. Choose a separate authorized destination with encryption, access controls and version retention; run scheduled off-host restore drills plus checksum and content checks. Test reapplying access/tenant bindings separately. No tested copy on a real company machine is established here. |

## Sources verified for this review

- [Google SRE, Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/): latency distributions, traffic, errors and saturation.
- [PostgreSQL, Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html): pruning depends on query predicates and planning; too many partitions have cost.
- [PostgreSQL, Hot Standby](https://www.postgresql.org/docs/current/hot-standby.html): replay delay can make a standby read differ from the primary.
- [MongoDB, Choose a Shard Key](https://www.mongodb.com/docs/manual/core/sharding-choose-a-shard-key/): monotonic keys can concentrate inserts, and non-targeted operations can broadcast.
- [AWS Well-Architected, Periodic recovery](https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/rel_backing_up_data_periodic_recovery_testing_data.html): verify backups with restore tests and compare to recovery point and time objectives.
- [Google SRE, Data Integrity](https://sre.google/sre-book/data-integrity/): snapshot and point-in-time recovery protect against different failures.
- [AWS Compute, Building in resiliency](https://aws.amazon.com/blogs/compute/building-well-architected-serverless-applications-building-in-resiliency-part-2/): guard duplicate processing with idempotency and track task state.
