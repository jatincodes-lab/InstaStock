import type { BranchLocation, WarehouseLocation, Workspace } from "../Workspace";
import type { Product, ProductUnit } from "../ProductCatalog";
import type { OpeningStockRequest, OpeningStockSnapshot } from "../OpeningStock";
import type { StockAdjustmentRequest, StockMovementPage, StockOnHandSnapshot } from "../StockOnHand";

export type StockTransfer = {
  id: string; number: string; status: string; businessDate: string;
  sourceWarehouseId: string; sourceWarehouse: string; destinationWarehouseId: string; destinationWarehouse: string;
  createdAt: string;
  lines: Array<{ id: string; productId: string; product: string; sku: string; unit: string; allowsFraction: boolean; batchId: string | null; batch: string | null; quantity: number; shipped: number; received: number; cancelled: number; lost: number; inTransit: number }>;
  events?: Array<{ id: string; action: string; occurredAt: string; actor: string | null; summary: { reason?: string; lines?: Array<{ lineId: string; quantity: string }> } }>;
};
export type StockCountSummary = { id: string; number: string; status: "in_progress" | "submitted" | "approved" | "cancelled"; businessDate: string; warehouseId: string; warehouse: string; blindCount: boolean; startedAt: string; submittedAt: string | null; approvedAt: string | null; cancelledAt: string | null; version: number; lineCount: number; countedCount: number };
export type StockCount = StockCountSummary & { lines: Array<{ id: string; productId: string; product: string; sku: string; unit: string; allowsFraction: boolean; batchId: string | null; batch: string | null; expectedQuantity: string | null; countedQuantity: string | null; note: string | null; countedAt: string | null; hadMovement: boolean }> };
import type { Contact, ContactFilters, ContactInput } from "../Contacts";
export type ContactImportResult = {
  rowCount: number;
  importedCount: number;
  replayed: boolean;
  errors: Array<{ line: number; message: string }>;
};
import type { ProductCategory } from "../Categories";
import type { ProductImportPayloadRow, ProductImportUnitDefinition } from "../ProductImport";
import type { CategoryReportData, CategoryReportInput } from "../Reports";
import type { StockStatementData, StockStatementInput } from "../StockStatementReport";
import type { CustomerAnalysisData, CustomerAnalysisDetail, CustomerAnalysisInput } from "../CustomerAnalysisReport";
import type { SalesReportData, SalesReportInput } from "../SalesReport";
import type { PurchaseFilters, PurchaseOrder, PurchaseOrderInput, PurchasePage, PurchaseReceiptInput } from "../Purchases";
import type { DispatchInvoiceRow, SalesDispatchInput, SalesFilters, SalesInvoice, SalesLinePriceInput, SalesOrder, SalesOrderInput, SalesPage } from "../Sales";
import type { ReturnKind, ReturnSource, StockReturn, StockReturnInput, StockReturnRecord } from "../Returns";

export type InvoiceProfile = { legalName: string; address: string; city: string; state: string; postalCode: string; stateCode: string; email: string; phone: string; gstin: string; taxRegime: "regular" | "composition" | "unregistered"; invoicePrefix: string; footerNote: string };

export type Membership = {
  tenantId: string;
  name: string;
  role: string;
  tenantWide: boolean;
  branches: string[];
  warehouses: string[];
};

export type Session = {
  user: { id: string; email: string; mustChangePassword?: boolean };
  memberships: Membership[];
};

export type PlanTier = { key: "free" | "starter" | "business"; name: string; monthlyPrice: number; annualPrice: number; teamMembers: number; activeProducts: number | null; monthlyInvoices: number | null; branches: number; warehouses: number };
export type PlanUsage = { activeMembers: number; activeProducts: number; invoicesThisMonth: number; activeBranches: number; activeWarehouses: number };
export type NotificationResource = "branches" | "warehouses" | "activeProducts" | "monthlyInvoices" | "teamMembers";
export type WorkspaceNotification = {
  id: string; category: "plan_usage" | "stock_sales"; title: string; description: string; actionLabel: string;
  severity: "info" | "warning"; createdAt: string; readAt: string | null;
  action: { type: "plan"; resource: NotificationResource } | { type: "stock"; warehouseId: string } |
    { type: "dispatch"; orderId: string; warehouseId: string } | { type: "sales" } | { type: "renewal" };
};
export type WorkspaceNotificationFeed = { notifications: WorkspaceNotification[]; unreadCount: number };
export type UpgradeRequest = { id: string; tenantId: string; workspace: string; currentPlan: string; requestedPlan: string; status: "new" | "contacted" | "offer_sent" | "upgraded" | "closed"; message: string; adminNotes: string; requester: string; createdAt: string; updatedAt: string; usage: PlanUsage };
export type PlatformAdminWorkspace = { archivedFrom: string | null; id: string; name: string; status: string; plan: string; ownerEmail: string | null; createdAt: string; usage: PlanUsage };
export type PlatformAdminUser = { name:string|null; privileged:boolean; id: string; email: string; status: string; createdAt: string; lastLogin: string | null; failedLogins30d: number; activeSessions: number; googleConnected: boolean; memberships: Array<{ tenantId: string; workspace: string; role: string }> };
export type PlatformAdminPayment = { id: string; tenant_id: string; workspace: string; owner_email: string | null; plan_key: "starter" | "business"; amount: number; currency: "INR"; status: "created" | "paid" | "refunded"; created_at: string; paid_at: string | null; period_start: string | null; period_end: string | null; razorpay_order_id: string; razorpay_payment_id: string | null };
export type PlatformAdminPaymentSummary = { captured_amount: string; paid_count: number; pending_count: number; refunded_count: number };

export type TeamMember = {
  id: string; userId?: string; canEdit?: boolean; name: string; email: string; mobile: string | null;
  role: string; roleName?: string; status: "active" | "suspended" | "removed"; createdAt?: string;
  branches: string[]; warehouses: string[]; mustChangePassword?: boolean;
};
export type TeamRole = { key: string; name: string; permissions: string[]; protected?: boolean };
export type TeamInvitation = { id: string; email: string; role: string; createdAt: string; expiresAt: string; status: "pending" | "accepted" | "revoked" | "expired" };

export type AccountSecurity = {
  email: string;
  passwordEnabled: boolean;
  googleConnected: boolean;
  googleEmail: string | null;
};

export class AuthError extends Error {
  status: number;
  code: string;
  retryAfter: string | null;
  fields: Record<string, string>;
}

export function createAuthClient(options?: {
  fetchImpl?: typeof fetch;
  readCsrf?: () => string;
}): {
  session(): Promise<Session | null>;
  permissions(tenantId: string): Promise<string[]>;
  team(tenantId: string): Promise<{ members: TeamMember[]; roles: TeamRole[]; permissions: Array<{ key: string; description: string }>; canManage: boolean }>;
  createTeamMember(tenantId: string, input: { name: string; email: string; mobile: string; password: string; role: string; branches: string[]; warehouses: string[] }): Promise<TeamMember>;
  updateTeamMember(tenantId: string, membershipId: string, input: { role: string; branches: string[]; warehouses: string[]; status: "active" | "suspended" }): Promise<TeamMember>;
  removeTeamMember(tenantId: string, membershipId: string): Promise<void>;
  updateRolePermissions(tenantId: string, role: string, permissions: string[]): Promise<TeamRole>;
  invitations(tenantId: string): Promise<TeamInvitation[]>;
  createInvitation(tenantId: string, input: { email: string; role: string; branches: string[]; warehouses: string[] }): Promise<void>;
  invitationAction(tenantId: string, invitationId: string, action: "resend" | "revoke"): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  accountSecurity(): Promise<AccountSecurity>;
  startGoogleLink(): Promise<string>;
  unlinkGoogle(): Promise<void>;
  login(email: string, password: string, rememberMe?: boolean): Promise<Session>;
  signup(input: { email: string; password: string; companyName?: string }): Promise<Session>;
  googleSignupPending(): Promise<{ pending: boolean; email?: string }>;
  completeGoogleSignup(input?: { companyName?: string }): Promise<Session>;
  workspace(tenantId: string): Promise<Workspace>;
  renameWorkspace(tenantId: string, businessName: string): Promise<string>;
  salesDiscountSettings(tenantId: string): Promise<{ defaultDiscountPercent: string; canManage: boolean; canReadPrices: boolean }>;
  updateSalesDiscountSettings(tenantId: string, defaultDiscountPercent: string): Promise<{ defaultDiscountPercent: string; canManage: boolean; canReadPrices: boolean }>;
  createBranch(tenantId: string, input: { name: string; code?: string; address?: string }): Promise<BranchLocation>;
  createWarehouse(tenantId: string, branchId: string, input: { name: string; code?: string; address?: string }): Promise<WarehouseLocation>;
  setBranchActive(tenantId: string, branchId: string, active: boolean): Promise<BranchLocation>;
  setWarehouseActive(tenantId: string, branchId: string, warehouseId: string, active: boolean): Promise<WarehouseLocation>;
  contacts(tenantId: string, filters?: Partial<ContactFilters>): Promise<{ contacts: Contact[]; total: number; limit: number; offset: number }>;
  importContacts(tenantId: string, csv: string, idempotencyKey?: string): Promise<ContactImportResult>;
  createContact(tenantId: string, input: ContactInput): Promise<Contact>;
  updateCustomerInvoiceState(tenantId: string, contactId: string, input: { state: string; stateCode: string }): Promise<void>;
  updateContact(tenantId: string, contactId: string, input: ContactInput): Promise<Contact>;
  setContactActive(tenantId: string, contactId: string, active: boolean): Promise<Contact>;
  purchases(tenantId: string, filters?: Partial<PurchaseFilters>): Promise<PurchasePage>;
  purchaseOrder(tenantId: string, orderId: string): Promise<PurchaseOrder>;
  createPurchaseOrder(tenantId: string, input: PurchaseOrderInput & { idempotencyKey: string }): Promise<PurchaseOrder>;
  updatePurchaseOrder(tenantId: string, orderId: string, input: PurchaseOrderInput): Promise<PurchaseOrder>;
  setPurchaseOrderStatus(tenantId: string, orderId: string, status: "confirmed" | "cancelled" | "closed"): Promise<PurchaseOrder>;
  receivePurchaseOrder(tenantId: string, orderId: string, input: PurchaseReceiptInput): Promise<{ id: string; documentNumber: string; replay: boolean }>;
  returnSources(tenantId: string, kind: ReturnKind): Promise<ReturnSource[]>;
  returns(tenantId: string, kind: ReturnKind): Promise<StockReturnRecord[]>;
  createReturn(tenantId: string, input: StockReturnInput): Promise<StockReturn>;
  reverseReturn(tenantId: string, returnId: string, input: { idempotencyKey: string; reason: string }): Promise<StockReturn>;
  sales(tenantId: string, filters?: Partial<SalesFilters>): Promise<SalesPage>;
  salesOrder(tenantId: string, orderId: string): Promise<SalesOrder>;
  createSalesOrder(tenantId: string, input: SalesOrderInput & { idempotencyKey: string }): Promise<SalesOrder>;
  updateSalesOrder(tenantId: string, orderId: string, input: SalesOrderInput): Promise<SalesOrder>;
  setSalesOrderStatus(tenantId: string, orderId: string, status: "confirmed" | "cancelled" | "closed"): Promise<SalesOrder>;
  dispatchSalesOrder(tenantId: string, orderId: string, input: SalesDispatchInput): Promise<{ id: string; documentNumber: string; replay: boolean }>;
  invoiceProfile(tenantId: string): Promise<{ profile: InvoiceProfile | null; canManage: boolean }>;
  updateInvoiceProfile(tenantId: string, profile: InvoiceProfile): Promise<{ profile: InvoiceProfile; canManage: boolean }>;
  salesInvoices(tenantId: string, orderId: string): Promise<{ dispatches: DispatchInvoiceRow[]; canIssue: boolean; canRecordPayments: boolean }>;
  setSalesLinePrices(tenantId: string, orderId: string, input: SalesLinePriceInput): Promise<{ updated: number }>;
  previewSalesInvoice(tenantId: string, orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string }): Promise<string>;
  issueSalesInvoice(tenantId: string, orderId: string, input: { idempotencyKey: string; dispatchId: string; issuedOn: string; dueOn?: string; expectedTotal?: string }): Promise<SalesInvoice>;
  salesInvoice(tenantId: string, invoiceId: string): Promise<SalesInvoice>;
  recordInvoicePayment(tenantId: string, invoiceId: string, input: { idempotencyKey: string; amount: string; method: string; paidOn: string; reference?: string }): Promise<SalesInvoice>;
  reverseInvoicePayment(tenantId: string, invoiceId: string, paymentId: string, reason: string): Promise<SalesInvoice>;
  products(tenantId: string): Promise<{ products: Product[]; units: ProductUnit[] }>;
  importProducts(tenantId: string, input: { idempotencyKey: string; rows: ProductImportPayloadRow[]; unitDefinitions: ProductImportUnitDefinition[] }): Promise<{ importedCount: number; products: Product[]; replayed: boolean }>;
  categoryReport(tenantId: string, input: CategoryReportInput): Promise<CategoryReportData>;
  stockStatementReport(tenantId: string, input: StockStatementInput): Promise<StockStatementData>;
  customerAnalysisReport(tenantId: string, input: CustomerAnalysisInput): Promise<CustomerAnalysisData>;
  salesReport(tenantId: string, input: SalesReportInput): Promise<SalesReportData>;
  customerAnalysisDetail(tenantId: string, customerId: string, input: Pick<CustomerAnalysisInput, "warehouseId" | "from" | "to"> & { paymentOffset?: number }): Promise<CustomerAnalysisDetail>;
  productCategories(tenantId: string): Promise<{ categories: ProductCategory[]; canManage: boolean }>;
  createProductCategory(tenantId: string, input: { name: string; parentId?: string | null }): Promise<ProductCategory>;
  updateProductCategory(tenantId: string, categoryId: string, input: { name: string; parentId: string | null; status: "active" | "archived" }): Promise<ProductCategory>;
  createProduct(tenantId: string, product: {
    sku: string;
    name: string;
    unit: string;
    trackBatches: boolean;
    taxTreatment?: "taxable" | "exempt" | "nil-rated" | "non-gst";
    hsnCode?: string;
    gstRate?: number;
    cess?: number;
    categoryId?: string | null;
  }): Promise<Product>;
  updateProduct(tenantId: string, productId: string, input: {
    sku: string;
    name: string;
    unit: string;
    trackBatches: boolean;
    warehouseId: string;
    reorderPoint: number | null;
    taxTreatment?: "taxable" | "exempt" | "nil-rated" | "non-gst" | null;
    hsnCode?: string;
    gstRate?: number;
    cess?: number;
    categoryId?: string | null;
  }): Promise<Product>;
  deleteProduct(tenantId: string, productId: string): Promise<void>;
  overviewMetrics(tenantId: string, warehouseId?: string, trendDays?: 14 | 30 | 90): Promise<{
    salesThisMonth: string | null;
    paymentsThisMonth: string | null;
    outstandingInvoices: string | null;
    stockValue: string | null;
    productsCount: number | null;
    lowStockCount: number | null;
    toReceiveCount: number | null;
    toDispatchCount: number | null;
    salesTrend: Array<{ date: string; sales: string; payments: string }>;
    branches: Array<{ id: string; name: string; sales: string; lowStock: number; toReceive: number; toDispatch: number }>;
    recentActivity: Array<{ id: string; event: string; quantity: string; product: string; warehouse: string; branch: string; actor: string; at: string }>;
    attention: {
      lowStock: Array<{ id: string; name: string; warehouseId?: string; warehouse: string; branch: string; quantity: string; reorderPoint: string }>;
      toReceive: Array<{ id: string; number: string; party: string; warehouse: string; pendingLines?: number; date: string | null }>;
      toDispatch: Array<{ id: string; number: string; party: string; warehouse: string; pendingLines?: number; date: string | null }>;
      unpaidInvoices: Array<{ id: string; orderId?: string; number: string; party: string; balanceDue: string; date: string | null; overdue: boolean }>;
    };
  }>;
  overviewDay(tenantId: string, warehouseId: string | undefined, date: string): Promise<Array<{
    id: string; invoiceId: string; orderId: string; customer: string; warehouse: string; invoiceNumber: string;
    issuedOn: string; amount: string; kind: "sales" | "payments"; method: string | null; reference: string | null;
  }>>;
  overviewTrend(tenantId: string, warehouseId?: string, trendDays?: 14 | 30 | 90): Promise<Array<{ date: string; sales: string; payments: string }>>;
  updateProductTax(tenantId: string, productId: string, input: { taxTreatment: "taxable" | "exempt" | "nil-rated" | "non-gst"; hsnCode?: string; gstRate?: number; cess?: number }): Promise<Product>;
  openingStock(tenantId: string, warehouseId: string): Promise<OpeningStockSnapshot>;
  postOpeningStock(tenantId: string, warehouseId: string, input: OpeningStockRequest): Promise<OpeningStockSnapshot & { documentId: string; documentNumber: string }>;
  stockOnHand(tenantId: string, warehouseId: string): Promise<StockOnHandSnapshot>;
  stockMovements(tenantId: string, warehouseId: string, cursor?: string): Promise<StockMovementPage>;
  auditEvents(tenantId: string, filters?: { cursor?: string; from?: string; to?: string; action?: string; entityType?: string; actor?: string; q?: string }): Promise<{ events: Array<{ id: string; action: string; entityType: string; entityId: string | null; occurredAt: string; actor: string; summary: Record<string, unknown> }>; nextCursor: string | null }>;
  tenantPlan(tenantId: string): Promise<{ invoiceResetOn: string; plans: PlanTier[]; plan: PlanTier; usage: PlanUsage; canRequest: boolean; checkoutAvailable?: boolean; paidThrough?: string | null; billingTimezone?: string; renewalQueued?: boolean; nextPlan?: PlanTier["key"] | null; billingState?: "active" | "grace" | "expired" | "base"; graceEndsAt?: string | null; lastPaidPlan?: PlanTier["key"] | null; renewalEnd?: string | null; history?: { id: string; razorpay_order_id?: string; razorpay_payment_id?: string | null; plan_key: "starter" | "business"; amount: number; status: "created" | "paid" | "refunded"; created_at: string; paid_at: string | null; period_start: string | null; period_end: string | null; replaced: boolean; refund_review: boolean }[]; request: { id: string; plan: string; status: string; createdAt: string } | null }>;
  notifications(tenantId: string): Promise<WorkspaceNotificationFeed>;
  markNotificationsRead(tenantId: string, ids: string[]): Promise<WorkspaceNotificationFeed>;
  markAllNotificationsRead(tenantId: string): Promise<WorkspaceNotificationFeed>;
  requestUpgrade(tenantId: string, planKey: "starter" | "business", message?: string): Promise<{ request: { id: string; plan: string; status: string; createdAt: string } }>;
  createPlanPaymentOrder(tenantId: string, planKey: "starter" | "business", message?: string, quote?: { expectedAmount: number; expectedStart: string | null }): Promise<{ key_id: string; order_id: string; amount: number; currency: "INR" }>;
  verifyPlanPayment(tenantId: string, payment: { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }): Promise<{ verified: true }>;
  reconcilePlanPayments(tenantId: string, orderId?: string): Promise<{ status: "none" | "pending" | "checking" | "failed" | "paid" | "refunded" | "review"; activated: boolean }>;
  platformAdminSession(): Promise<{ id: string; email: string }>;
  platformAdminOverview(): Promise<{ workspaces: number; active_workspaces: number; active_users: number; open_requests: number; new_requests: number; free_workspaces: number; starter_workspaces: number; business_workspaces: number }>;
  platformAdminPlans(): Promise<PlanTier[]>;
  platformReport(name:string,offset:number,workspace?:string,signal?:AbortSignal):Promise<Record<string,unknown>[]>;
  platformAdminWorkspaces(filters?: Record<string,string|number>,signal?:AbortSignal): Promise<PlatformAdminWorkspace[]>;
  revokeUserSessions(id:string):Promise<{revoked:true}>;
  platformAdminUsers(filters?: { q?: string; limit?: number; offset?: number }): Promise<PlatformAdminUser[]>;
  platformAdminUpgradeRequests(filters?: { q?: string; status?: string; limit?: number; offset?: number }): Promise<UpgradeRequest[]>;
  platformAdminActivity(filters?: { limit?: number; offset?: number }): Promise<Array<{ id: string; admin_user_id: string; admin_email: string; tenant_id: string | null; workspace: string | null; action: string; entity_type: string; entity_id: string | null; details: Record<string, unknown>; occurred_at: string }>>;
  platformAdminPayments(filters?: { q?: string; status?: string; from?: string; to?: string; limit?: number; offset?: number }): Promise<{ payments: PlatformAdminPayment[]; summary: PlatformAdminPaymentSummary }>;
  platformAdminSetPlan(tenantId: string, planKey: PlanTier["key"]): Promise<{ plan: string }>;
  platformAdminSetWorkspaceStatus(tenantId:string,status:string,reason:string): Promise<{status:string}>;
  platformAdminUpdateUpgradeRequest(requestId: string, status: UpgradeRequest["status"], adminNotes?: string): Promise<{ id: string; status: string; adminNotes: string }>;
  transfers(tenantId: string): Promise<{ transfers: StockTransfer[]; hasMore: boolean }>;
  transfer(tenantId: string, transferId: string): Promise<StockTransfer>;
  createTransfer(tenantId: string, input: { sourceWarehouseId: string; destinationWarehouseId: string; businessDate: string; lines: Array<{ productId: string; batchId: string | null; quantity: string }>; idempotencyKey: string }): Promise<{ id: string; replay: boolean }>;
  transferAction(tenantId: string, transferId: string, action: "ship" | "receive" | "cancel" | "discrepancy", input: Record<string, unknown>): Promise<{ id: string; status: string }>;
  stockCounts(tenantId: string): Promise<{ counts: StockCountSummary[]; hasMore: boolean }>;
  stockCount(tenantId: string, countId: string): Promise<StockCount>;
  createStockCount(tenantId: string, input: { idempotencyKey: string; warehouseId: string; businessDate: string; productIds: string[]; blindCount: boolean }): Promise<{ id: string; replay: boolean }>;
  saveStockCount(tenantId: string, countId: string, input: { expectedVersion: number; entries: Array<{ lineId: string; countedQuantity: string | null; note: string | null }> }): Promise<{ id: string; version: number }>;
  stockCountAction(tenantId: string, countId: string, action: "submit" | "approve" | "reopen" | "cancel"): Promise<{ id: string; status: string; replay?: boolean }>;
  postStockAdjustment(tenantId: string, warehouseId: string, input: StockAdjustmentRequest): Promise<{ documentId: string; documentNumber: string; reason: string }>;
  logout(): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  confirmPasswordReset(token: string, newPassword: string): Promise<void>;
};
