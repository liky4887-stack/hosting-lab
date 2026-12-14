# مختبر الاستضافة | Hosting Lab

**أول خطوة: موقع واحد على سيرفر واحد.** هذه معاينة محلية لمحمصة أطلس، شركة وهمية. لا تسجيل أو طلبات أو مدفوعات أو بيانات شركات حقيقية.

## تشغيل المعاينة

Requires Node.js 22. In this folder, run `node server.mjs` and open `http://127.0.0.1:7200/` on the same computer. No package installation. Ctrl+C stops the preview. Run `node test.mjs` to start a separate local test instance and verify the six cases in `run-results.json`.

## Cache experiment

A single process loads the HTML and CSS when it starts. Normal CSS requests return a 2,153-byte body in this version. A conditional CSS request with the matching ETag returns 304 and no response body; outdated validators get fresh CSS. HTML does not use this cache. The comparison measures the response body only, not headers or round-trip latency. No Redis, CDN, or extra server. See [MDN HTTP Caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching).

## Sequence

1. Review this one-site preview locally. The private repository is source storage only, not a deployment. Do not enable Pages or connect a host based on this preview.
2. If scaling becomes a goal, benchmark an actual bottleneck first. Do not add a cache for tenant-sensitive or private data by default. Revisit persistent data and multi-tenant controls before any real onboarding.
3. [Earlier four-process lab research](research/multi-tenant-lab.md) describes a separate two-fixture experiment, not the first-site implementation. Its local benchmark is separate and cannot predict the capacity of this site or a real host.
