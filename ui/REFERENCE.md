# Hosting Lab screen inventory

Original server-rendered markup and CSS, based on the layout of the 36 Fieldday Coded 1.3 screens. The application uses Arabic RTL, system type, original symbols and network diagrams and Hosting Lab data. It does not bundle any vendor code, images, typefaces, source archive or demo content. The vendor's sample screenshots and the archive's source dimensions were read as reference, without running the archive or installing its dependencies. The result is a close structural adaptation, not a pixel-identical port or a replication of the vendor's unrelated product behavior.

| # | Reference | Hosting Lab path | Main structural match and mapped data | Behavior that does not carry over |
|---|---|---|---|---|
| 1 | Today | `/` | Header actions, 240px sidebar, four KPIs, operating lanes, topology panel and two alert cards | No drag scheduling, live van positions or sample AI |
| 2 | Schedule | `/lab/schedule` | Seven column expiry overview and narrow detail rail | Read-only expiry; not a weekly grid of bookings |
| 3 | Jobs board | `/lab/jobs` | Five-column board, pipeline controls for configured company | No drag mutation; only real local pipeline actions |
| 4 | Job detail | `/lab/job-detail` | Detail/summary with verification list and timeline rail | Last stored run only, no parts, labour or photos |
| 5 | New job | `/lab/new-job` | Wide form and summary column | Add a synthetic company, not booking or asset upload |
| 6 | Quote builder | `/lab/quote` | Three option cards, highlighted centre and lower summary | Two real simulated capacity modes, third marked unavailable |
| 7 | Estimates | `/lab/estimates` | Five top stats and service list | Current state, no estimate pipeline |
| 8 | Live map | `/lab/map` | Broad topology card and narrower component rail | Logical, not geographic; no fake coordinates |
| 9 | Customers | `/lab/customers` | Directory rows and create action | Local companies only; no contact import |
| 10 | Customer profile | `/lab/profile` | Profile/hero and side activity | Tenant services, snapshots and real local archive action |
| 11 | Messages | `/lab/messages` | Three panes: alerts, focus and slot context | Read-only; no sending or external messages |
| 12 | Maintenance plans | `/lab/plans` | Three capacity cards and lower continuity panel | No billing or recurring appointments |
| 13 | Invoices | `/lab/invoices` | Four summary cards, snapshots, dated checkpoint controls | No invoices or accounting |
| 14 | Invoice editor | `/lab/invoice-editor` | Document and details rail | Download local gzip, no browser editing or payment |
| 15 | Payments | `/lab/payments` | Dark primary status card, secondary card, generation list | Latest stored restore state only, no transactions |
| 16 | Price book | `/lab/price-book` | Category rail and detail list | Local services, no prices |
| 17 | Team & vans | `/lab/team` | Three-column component card grid | Real local monitor; no employee or fleet records |
| 18 | Timesheets | `/lab/hours` | KPI strip, numeric display and detail panel | Last latency only, no hours ledger |
| 19 | Van stock | `/lab/stock` | Slot rail plus resource rows | Simulated RAM/disk, no inventory counts |
| 20 | Reports | `/lab/reports` | Metric cards and grouped measurements | No invented time series, data from current process only |
| 21 | Activity | `/lab/activity` | Feed plus alert-source rail | Present alerts and most recent run, no notification settings |
| 22 | Settings | `/lab/settings` | Narrow settings rail and two-up grouped settings | Existing verified local binding flows; no provider login |
| 23 | Sign in | `/lab/sign-in` | Two-panel design with brand and dark side panel | Mock screen only (no credential fields); real key-based auth on the local server lives at `/session/login` (`access.mjs`) |
| 24 | Onboarding | `/lab/onboarding` | Step strip, form area and setup summary | Real local company and pipeline actions only |
| 25 | Book online | `/lab/booking` | Wide heading, local service chooser and action panel | No appointment or provider inventory |
| 26 | Pay invoice | `/lab/pay` | Large primary number and secondary action panel | Company archive download, no payment field |
| 27 | Live tracking | `/lab/tracking` | Phone, large topology illustration and status card | Static topology, not a geolocation map |
| 28 | My day | `/lab/my-day` | Phone, dark current card, lower activity and tabs | Hosting services/alerts only |
| 29 | Route | `/lab/route` | Phone, map-like panel and route stops | Logical route only |
| 30 | Job | `/lab/mobile-job` | Phone, graphic header, status and check list | No job-site photography, calls or navigation |
| 31 | Parts & photos | `/lab/parts` | Phone, storage rows and related screen action | No camera, uploader or parts inventory |
| 32 | Finish & sign | `/lab/finish` | Phone, circular result marker and proof card | No signature, payment receipt or customer message |
| 33 | Clock in | `/lab/clock` | Phone, large ring and metric card | Last local latency only; no fabricated timer |
| 34 | Chat | `/lab/chat` | Phone, alert bubbles | Read-only, no composer or chat backend |
| 35 | Scan part | `/lab/scan` | Phone, dark scan-shaped illustration and slot IDs | Illustrative only; no camera permission, scanning or upload |
| 36 | On-site quote | `/lab/mobile-quote` | Phone, stacked three options and two supported capacity modes | No third tier, prices or checkout |

`/infrastructure` still renders the Settings screen and serves the same JSON; `/alerts` still renders Activity and serves the same JSON. `/controller/status`, service APIs, POST handlers, files and customer-hosted pages are unchanged. Experimental operator routes never affect live resources. New public output uses only deliberately fictional fixture content; it does not import the server or access its data.

Run: `node test.mjs`, `node --test test-operations.mjs`, `node --test test-provider.mjs`, `node --test test-recovery.mjs`, `node --test test-adapters.mjs`, and `node ui/test-ui.mjs` for all rendered screen IDs, link targets, HTML escaping and absence of public server references. `node ui/public-build.mjs NEW_DIRECTORY` builds the 36 empty/default pages and duplicate 36 pages with opt-in sample data. For this project's existing public deployment, preserve the existing `storefront.html` and `.nojekyll` as separately managed files. Do not deploy the private repository.
