# Pending functionality

Updated: 2026-12-05

This list was checked against the current screens, API routes, and database migrations. It separates unfinished user-facing workflows from release verification. Migration 019 for stock counts was applied to the configured database.

## Already implemented

| Area | Current state |
|---|---|
| Inventory | Products, categories, CSV product import, opening stock, stock on hand, adjustments, transfers, and stock counts with draft, review, approval, and recount flows |
| Sales and purchasing | Purchase orders and receiving; sales orders, dispatch, invoices, payments, and discount settings |
| Returns | Customer and supplier returns against posted dispatches/receipts, cumulative quantity caps, sellable/quarantine/damaged disposition, valuation movements, audit events, and one-time compensating reversals |
| Dashboards | Permission-aware dashboards for the built-in roles; dashboard location labels and fixed navigation |
| Team | Member management, role/location access, invitation issue/resend/revoke |
| Reports | Category reports and stock statement with date-range filters, search, and CSV export |

## Pending functionality

| Priority | Area | What is still pending | Next step |
|---|---|---|---|
| P4 | Invitation acceptance | Invitation creation and management exist, and the API has an accept route. The browser flow for opening an invitation link, validating its token, and joining or creating the account is missing. | Add the /accept-invitation screen and handle expired, revoked, reused, and existing-account invitations. |
| P1 | Audit history screen | Important actions write audit events, but users cannot search or browse the history in the app. | Add a permission-scoped audit page with filters and links to source documents. |
| P2 | Operational reports | Category reports and stock statement exist. A dedicated movement ledger report and summary/drill-down reports for count variances and transfer discrepancies are still missing. | Add warehouse/date filters and links from totals and variances to their source documents. |
| P2 | Returned stock inspection | Quarantine and damaged returns are tracked outside sellable stock. A permissioned inspection workflow to reclassify, release, or write off held quantities is not included yet. | Add audited disposition changes after the warehouse quality process is agreed. |
| P2 | CSV coverage | Product CSV import and stock statement CSV export exist. Contact imports and broader product, contact, purchase, and sales exports are not available. | Add the requested imports/exports with permission checks, bounded results, and spreadsheet formula protection. |
| P3 | Sales order conveniences | Core sales, invoice, and payment flows exist. Duplicate-line action, order notes, payment terms, and delivery date are not implemented; line-level discount overrides should be confirmed as a business requirement. | Confirm which fields staff need, then add only the selected fields to the API and order form. |
| P3 | Barcode and large-count ergonomics | Product search exists. Barcode scanning and recurring/cycle-count scheduling are not implemented. Stock counts currently cap a request at 500 products and 1,000 product/batch rows. | Add only if catalog size or warehouse workflows require it; otherwise keep the current limits. |
| Release gate | Verification and operations | The previous production-readiness plan predates several completed modules. Current tenant/location isolation, concurrent posting and ledger reconciliation, browser/device coverage, monitoring, and backup/restore readiness need a current release review. | Refresh the readiness plan and record evidence for each release gate. |

## Notes

- Stock transfers and stock counts are implemented; they are not pending core workflows.
- Team management is implemented. Invitation acceptance in the browser is the remaining invitation gap.
- Automated tests and browser/device checks were not run as part of this backlog review.
