# Private ERP coverage for Rig Platform

The canonical ERP record remains the source of truth. This branch adds a typed private `Rig ERP Reference` custom definition and an opt-in service routine, not a second ledger or permission engine. The routine reads one exact selected native record, stores a field-allowlisted reference in ERP, confirms it by readback, then passes only that projection to an independently verified private mirror. Nothing schedules or calls it automatically. The new collection is excluded from the existing GitHub CSV and its Hosting Lab collection view is owner-only.

- Invoices and maintenance stock movements remain native Sales Invoice and Stock Entry documents, with their native child rows and accounting and inventory behavior. The projection covers basic header and item metadata, and references the real Customer, Item, Price List, Item Price, Warehouse, and Account records. It does not post or submit anything.
- A File projection stores metadata only. File URLs, bytes, access rules and authorization remain in the original File service. Audit references identify the canonical Version record; they do not mirror the change payload or synthesize audit history.
- User, Role and permission references document selected facts. They never include credential fields or grant access. Frappe remains responsible for authentication, permissions and user lifecycle.

Before installer or sync integration is enabled, verify a dedicated owner-only access route to the ERP type and tenant's private mirror, including that the broad existing Cloudflare ERP proxy cannot read it using its shared API identity. Do not repurpose or rotate current credentials. No new field or record from these collections belongs in the public GitHub CSV. If ERP private access cannot be proved, leave the service inactive. The schema definition function is available for a future gated candidate installer; this branch does not install the type, add a live intake endpoint, activate sync, write transactions, or backfill records.

## Category acceptance matrix

The verified live custom set is 22 definitions (20 parents plus 2 Daily Report child tables). The proposed private `Rig ERP Reference` extends this to 23, only after approval and installation of this one custom definition. Installing the native application is out of scope. Selected canonical records would be written by Hosting Lab to this custom type. No production route calls the component today.

| Category | Private fields / relationships projected by Hosting Lab | Native behavior or remaining gap |
| --- | --- | --- |
| Invoices | Sales Invoice identity, customer, posting date, currency, totals, item lines and account/warehouse links | Invoice submission, taxes, accounts receivable and ledger posting stay native. This component does not originate an invoice. |
| Customers | Customer name, group, territory, default price list | Contacts, addresses and identity policy are outside the projection. |
| Items | Item code, name, group, stock UOM and stock flag | Item lifecycle, stock quantities and valuation remain native. |
| Price lists and item prices | Price list, currency, buying/selling flags and per-item/UOM rates | Pricing rules, precedence, tax and permission checks stay native. |
| Stock movements | Stock Entry purpose, company, posting date, warehouses and typed item lines | Submit, cancel, stock ledger and accounting effects stay native. |
| Warehouses | Warehouse hierarchy, company and group information | Stock balances and warehouse permissions stay native. |
| Accounts | Account name, hierarchy, company and classification | Account balances and GL entries stay native. |
| Attachments | File name, private flag, linked record and field | No file URLs, rendered files, bytes or copying attachment access rules. |
| Audit history | Version ID and pointer to its native record | No raw before/after or identity trace in the mirror; history is created and retained natively. |
| Users | Enabled state and assigned native role links | No credentials, session state, profiles, account creation or activation. |
| Permissions | Selected Role, User Permission and Custom DocPerm relationship fields | Frappe evaluates effective permissions; references do not grant rights. |

A release cannot claim that all writes pass through Hosting Lab until the Cloudflare Worker uses an individually authenticated scoped path, the old broad resource proxy is off, and authorized record entry through Hosting Lab is verified against ERP followed by exact staging, selected Supabase shard and approved CSV reads. Public CSV may contain only its approved fields, never the private projection. Do not create the fake proof record before those prerequisites and an exact cleanup path are verified.
