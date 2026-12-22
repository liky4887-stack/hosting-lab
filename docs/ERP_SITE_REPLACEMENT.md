# Replace the ERPNext site without replacing Hosting Lab

Hosting Lab uses the Fiaid ERP URL and token, not the Frappe Cloud dashboard login. It does not discover new sites. Changing the link to a blank site does not restore data. A new auto-numbered record can reuse an existing identifier, which the unchanged staging, Supabase, and export pipelines may then treat as the same record.

## Before touching the active link

1. Keep the current site and current link running. Take and verify a complete Frappe backup (database, public files, private files, and site config). Store these privately. See [Frappe Cloud migration](https://docs.frappe.io/cloud/sites/migrate-an-existing-site) and [site backups](https://docs.frappe.io/cloud/sites/backups). The staging/Supabase copies and GitHub CSV are partial read models, not a restore image.
2. Restore into an authorized replacement ERPNext site. Use the same required apps and compatible versions as the current site; don't install the optional native Rig Platform app for this topology. A fresh schema-only mimic is not a substitute for restoring the database and files.
3. Provision the approved replacement token on the replacement site. Don't copy a token into chat or Git. Check both sites with independent, site-scoped credentials. Quiesce writes under an approved maintenance window and run the preflight against stable snapshots, or recheck immediately before an approved cutover; reads across a changing site are not a consistent snapshot.

```sh
# Inject credentials from an approved secret store. Do not paste values into the command line.
# ERP_CURRENT_URL, ERP_CURRENT_API_KEY, ERP_CURRENT_API_SECRET
# ERP_REPLACEMENT_URL, ERP_REPLACEMENT_API_KEY, ERP_REPLACEMENT_API_SECRET
node erp-replacement-preflight.mjs
```

The preflight only sends HTTPS GETs and refuses redirects. It checks token sign-in, 22 custom DocType shapes (including both Daily Report child definitions), and exact full records for the 20 parent types, including nested Daily Report children. It exits nonzero on mismatches, unreadable data, duplicate IDs, or the row-limit boundary being exceeded. Its output contains only type names, comparison results, and counts. No URL, IDs, record content, credentials or exports are printed. It does not validate standard ERP transactions, attachments themselves, all ERP data, write permissions, or environments other than the two ERP endpoints.

## Separate, approved cutover

- Verify restored standard ERP masters, roles and user permissions, files (including private access), and actual write permissions on the separately authorized replacement site. Confirm an exact rollback route. The unchanged public frontend Worker currently points directly at the old ERP host; validate and approve its compatible destination change separately before moving users. Do not remove the old site or its credentials during this check.
- Cut over the Hosting Lab Fiaid link through the existing owner flow, not by routing around its authentication. Confirm all consumers use the intended new ERP site and preserve the existing Supabase and CSV destinations. Validate safe post-cutover read and an independently authorized write with cleanup before declaring the swap complete. Verify the new ERP link, downstream data and backups before separately deciding what to do with the old site.
- If the old site is already gone and there is no verified Frappe backup, stop. Neither the mirror nor the CSV can recover full ERP parity. Do not link a blank site and let new IDs overwrite old mirror entries.

## Replacement schema support runner

If a replacement needs the custom definitions checked, use `node mimic-rig-doctypes.mjs` with the pinned DocType directory (`RIG_DOCTYPE_ROOT`). The default is a read-only plan. Automatic token selection reads only the exact replacement origin's separately provisioned entry in `ERP_REPLACEMENT_LINKS_JSON` from the approved secret source. `--manual` explicitly selects additional `ERP_REPLACEMENT_API_KEY` and `ERP_REPLACEMENT_API_SECRET` inputs instead. No existing pipeline token is a fallback. Use separate scoped operator credentials to compare both sites, not their existing configured service credentials.

Only apply the installer when authorized for that candidate. `--apply` additionally requires the verified current and replacement dashboard site IDs (`ERP_CURRENT_PROVIDER_SITE_ID`, `ERP_REPLACEMENT_PROVIDER_SITE_ID`), all current aliases (`ERP_CURRENT_ORIGINS_JSON`), and the exact approved candidate origin (`ERP_REPLACEMENT_APPROVED_ORIGIN`). These inputs are operator assertions; the runner does not provision or administer the Frappe Cloud account. The support routine checks missing dependencies first, retries bounded recoverable errors, reads back a possibly successful write before retrying, and refuses to report readiness if any type fails. It does not overwrite drifted types, restore records, redirect the active link, or switch a frontend host. A failed run may leave newly created schemas on the candidate; resume only against that same verified candidate.
