# Pending functionality

Updated: 2026-12-02

This is the working backlog for the current Stockroom app, based on the existing screens, API routes, and `PRODUCTION_READINESS_PLAN.md`. It records known gaps, not a guarantee that every possible business feature has been audited. Existing features can still need reliability or usability work.

## Core workflows

### 1. Product categories (implemented)

The category hierarchy, tenant-scoped API, product assignments, category counts and filters, product selectors, CSV product import, and category-aware stock/sales/purchase summaries are implemented. Reports use each product's current category, including for historical transactions.

#### Category screen

- Show a searchable, paginated tree with expandable category rows and indented subcategory rows.
- Include category name, type, product count, active/archived status, and row actions: add subcategory, edit, archive/reactivate.
- Provide category/subcategory and status filters. Search should match both levels and reveal a matching subcategory's parent.
- Show parent product counts as the total assigned to the parent and its descendants; show each subcategory's assigned product count.
- Support creating and editing both levels. Keep the first version to one subcategory level to match the reference and avoid ambiguous deep nesting.

#### Product and other screen impacts

- Product create/edit: optional category selector with parent and indented subcategory options; selecting a subcategory assigns that subcategory, whose parent is derived. Allow clearing the assignment to “Uncategorized.”
- Product catalog: show the category path and add a category filter; selecting a parent includes its subcategories, while selecting a subcategory filters to that exact subcategory.
- Product search/selection in purchase and sales forms: include category context in results and provide category filtering when the catalog is large. Category must not change stock, pricing, tax, batch, or reservation behavior.
- Product CSV import: resolve category and subcategory names within the tenant; show unknown or inactive paths as row-level errors. Implemented with preview and all-or-nothing commit.

#### Data, API, and lifecycle rules

- Create tenant-owned category records with an optional parent ID; enforce tenant-safe parent references and unique normalized sibling names.
- Use existing product permissions for category reads and writes. Category CRUD, product assignment, counts, and filters must always be tenant-scoped.
- A product may be assigned to a top-level category or one subcategory, or left uncategorized. Inactive categories cannot be newly assigned.
- Prevent archiving a category with active products assigned to it or active subcategories beneath it; require reassignment first. Keep archive/reactivate reversible and avoid hard deletion.
- Migration 010 converts each tenant's distinct non-empty legacy category into a top-level category and retains the original text for compatibility. Applied.
- The category ID and path returned by product APIs must be used consistently in product lists, product selectors, and category counts.

#### Completion checks

- Two tenants can use the same category names without seeing or assigning each other's categories.
- Duplicate sibling names with casing or whitespace differences are rejected; the same name under different parents is allowed.
- Parent/child filters and counts match assigned active products; archived categories remain visible in the archived filter and cannot be assigned to new products.
- Existing product categories survive migration, and products with no category remain uncategorized.
- Product create/edit, purchase/sales selection, stock views, and reports continue to work for products with and without categories.

### 2. Stock transfers between warehouses

- Create a transfer with source, destination, items, and quantities.
- Ship all or part of a transfer and track the quantity in transit.
- Receive all or part of the shipped quantity at the destination.
- Resolve lost, damaged, or mismatched quantities with an auditable reason.
- Preserve batch and cost details and enforce access to both locations.

### 3. Stock counts

- Start and resume a physical count for a warehouse or selected products.
- Capture counted quantity while preventing conflicting stock changes or handling them explicitly.
- Review variances and require the appropriate approval before posting.
- Post approved differences through the stock ledger with actor, reason, and source references.
- Recover abandoned counts safely and prevent duplicate posting.

Stock adjustments already exist. A count workflow should use that ledger path rather than editing stock balances directly.

### 4. Returns

- Supplier returns linked to received purchase quantities.
- Customer returns linked to dispatched sales quantities and original cost.
- Record sellable, damaged, or quarantined disposition and update stock correctly.
- Prevent returning more than the remaining returnable quantity; retain reversal and audit history.

## Workspace areas that are still placeholders

### 5. Team management

The Team navigation page currently falls through to the “coming next” screen. Build the member directory and UI for invitations, role and location access, and membership changes. Invitation API routes exist; verify the browser invitation acceptance and expiry experience before calling this complete.

### 6. Reports

The Reports page now includes permission-aware category summaries for:

- Current stock, valuation when permitted, and low stock.
- Issued sales invoices and posted purchase receipts with date and warehouse filters.
- Remaining reports include movement ledger, transfer/count variances after those workflows exist, and drill-down to source documents.

The app already has overview metrics and stock movement data; the reports page should build on those sources and reconcile to posted documents.

## Data movement and traceability

### 7. Import and export

- Product CSV import with template, preview, row validation, duplicate handling, and idempotent all-or-nothing commit is implemented. Apply migration 011 before enabling imports. Imports for contacts and other records remain pending.
- Bounded CSV exports for contacts, products, stock, and transactions, respecting location and cost permissions.
- Protect spreadsheet users from formula injection and handle encoding, delimiters, and newlines.

### 8. Audit history

- Provide an authorized, searchable history of sensitive edits and posted business documents.
- Include actor, time, reason, and source references while excluding credentials and session secrets.
- Link audit entries to the relevant contact, stock movement, purchase, sale, transfer, or count.

## Sales workflow enhancements previously requested

- Barcode scanning for product selection in large catalogs.
- Duplicate an order line.
- Per-order or per-line discount overrides, with permission and reason handling where required.
- Optional order notes, payment terms, and delivery date.

Searchable customer selection, batch selection where relevant, stock availability feedback, line removal with undo, pricing estimates, invoices, and invoice payments are already present; product selection still needs catalog search for large catalogs.

## Reliability and release work

- Verify tenant and warehouse permission boundaries, including search, aggregates, and exports.
- Add browser and database integration coverage for the persisted purchase, sales, and stock workflows; include retry, concurrency, and reconciliation cases.
- Complete deployment ownership, secret rotation, monitoring and alerting, encrypted backups, and restore drills.
- Update `PRODUCTION_READINESS_PLAN.md` as each item is verified; some of its progress notes predate the current API-backed modules.

## Suggested order

1. Product categories.
2. Stock transfers.
3. Stock counts and approved variance posting.
4. Supplier and customer returns.
5. Team management and Reports pages.
6. Import/export and audit history.
7. Deferred sales enhancements and release hardening.
