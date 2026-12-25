import { pcPrinting, type ClaimedJob, type PrintResult } from './pcPrinting';
import type { AddItem, Bill, BillChargeMaster, BillGroup, Branch, Catalog, CoverPass, CreateOrder, CustomerPageContent, Dashboard, DateRange, ID, Kot, MenuImportPreview, MenuImportRow, Order, Payment, PaymentQrTargets, PrintJob, PrintPolicy, Report, ReportType, RoutingPreview, Session, Settings, SetupInputs, SetupKind, Steward, TableBillOption, TableImportPreview, Tenant } from './types';

export class ApiError extends Error {
  constructor(message: string, public status = 0, public code = 'NETWORK_ERROR', public requestId?: string,
    public fieldErrors: Record<string, string> = {}, public method?: string, public path?: string) {
    super(message); this.name = 'ApiError';
  }
  get uncertain() { return this.status === 0 || this.status >= 500; }
}
let csrfToken = '';
let expired: (() => void) | undefined;
let lastUserActivityAt = Date.now();
if (typeof window !== 'undefined') {
  const markUserActivity = () => { lastUserActivityAt = Date.now(); };
  for (const event of ['pointerdown', 'keydown', 'touchstart', 'input', 'scroll']) {
    window.addEventListener(event, markUserActivity, { capture: true, passive: true });
  }
}
// Memory only. An identical mutation retains its key until a definitive response.
const pendingKeys = new Map<string, string>();
export function configureSession(token: string, onExpired?: () => void) { csrfToken = token; expired = onExpired; }
export function clearSession() { csrfToken = ''; pendingKeys.clear(); }
function query(params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => { if (value !== undefined && value !== '') q.set(key, String(value)); });
  return `?${q.toString()}`;
}
async function request<T>(path: string, method = 'GET', body?: unknown, extraHeaders?: Record<string, string>, download = false): Promise<T> {
  const write = method !== 'GET';
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  const localPc = pcPrinting()?.pcId;
  const signature = `${method}:${path}:${localPc ?? ''}:${serialized ?? ''}`;
  const headers: Record<string, string> = { Accept: download ? 'text/csv' : 'application/json', ...extraHeaders };

  if (localPc) headers['X-Local-Print-PC'] = localPc;
  if (Date.now() - lastUserActivityAt < 60_000) headers['X-User-Activity'] = 'true';
  if (write) headers['Content-Type'] = 'application/json';
  if (write) {
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    if (!pendingKeys.has(signature)) pendingKeys.set(signature, crypto.randomUUID());
    headers['Idempotency-Key'] = pendingKeys.get(signature)!;
  }
  let response: Response;
  try { response = await fetch(`/api${path}`, { method, body: serialized, headers, credentials: 'include' }); }
  catch { throw new ApiError(`The server could not be reached for ${method} ${path}. A submitted action may have been accepted. Retry the same request before starting another.`, 0, 'NETWORK_ERROR', undefined, {}, method, path); }
  if (!response.ok) {
    if (response.status < 500) pendingKeys.delete(signature);
    const problem = await response.json().catch(() => ({})) as { message?: string; code?: string; requestId?: string; fieldErrors?: Record<string, string> };
    if (response.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/onboard')) expired?.();
    throw new ApiError(problem.message || `Request failed (${response.status}).`, response.status, problem.code, problem.requestId, problem.fieldErrors, method, path);
  }
  try {
    const value = download ? await response.blob() : response.status === 204 ? undefined : await response.json();
    pendingKeys.delete(signature);
    return value as T;
  } catch { throw new ApiError(`The response for ${method} ${path} was interrupted. Retry the same request to recover its result.`, 0, 'NETWORK_ERROR', undefined, {}, method, path); }
}
async function uploadMenuImage(type: 'ITEM' | 'CATEGORY', id: ID, outletId: ID, file: File) {
  const form = new FormData(); form.append('file',file,file.name);
  const response=await fetch(`/api/settings/menu-images/${type}/${id}${query({outletId})}`,{
    method:'PUT',credentials:'include',body:form,
    headers:{Accept:'application/json',...(csrfToken?{'X-CSRF-Token':csrfToken}:{}),...(Date.now()-lastUserActivityAt<60_000?{'X-User-Activity':'true'}:{})},
  });
  if(!response.ok) {
    const problem=await response.json().catch(()=>({})) as {message?:string;requestId?:string};
    throw new ApiError(problem.message || `Image upload failed (${response.status}).`,response.status,'UPLOAD_FAILED',problem.requestId,{},'PUT',`/settings/menu-images/${type}/${id}`);
  }
  return response.json() as Promise<{ok:boolean;sizeBytes:number;contentType:string}>;
}
async function uploadCustomerPageImage(outletId: ID, file: File) {
  const form = new FormData(); form.append('file', file, file.name);
  const response = await fetch(`/api/settings/customer-page/images${query({outletId})}`, {
    method: 'POST', credentials: 'include', body: form,
    headers: { Accept: 'application/json', ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...(Date.now() - lastUserActivityAt < 60_000 ? { 'X-User-Activity': 'true' } : {}) },
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({})) as { message?: string; requestId?: string };
    throw new ApiError(problem.message || `Image upload failed (${response.status}).`, response.status, 'UPLOAD_FAILED', problem.requestId, {}, 'POST', '/settings/customer-page/images');
  }
  return response.json() as Promise<CustomerPageContent>;
}
const versionReason = (version: number, reason: string) => ({ version, reason });
type BillOptions = { discountType: 'AMOUNT' | 'PERCENT'; discountValue: number; extraChargeIds: ID[] };
const billOptions = ({discountType, discountValue, extraChargeIds}: BillOptions) => ({
  discountType, discountValue, extraCharges: extraChargeIds.map(masterId => ({masterId})),
});
export type BranchPrintState = {
  paired: boolean;
  online: boolean;
  jobs: Array<{ id: ID; reference_id?: ID; document_type: string; status: 'QUEUED' | 'SENT_TO_PRINTER' | 'FAILED' | 'NEEDS_REVIEW'; error?: string }>;
};
export const api = {
  printPcStatus: (outlet: ID, orderId?: ID) =>
    request<BranchPrintState>(`/print-device/outlets/${outlet}/status${query({ orderId })}`),
  createPrintPairing: (branch: ID) => request<{ code: string }>(`/print-device/branches/${branch}/pairing`, 'POST', {}),
  login: (body: { tenantSlug: string; email: string; password: string }) => request<Session>('/auth/login', 'POST', body),
  me: () => request<Session>('/auth/me'),
  logout: () => request<{ ok: boolean }>('/auth/logout', 'POST', {}),
  onboard: (body: { businessName: string; slug: string; name: string; email: string; password: string }, key: string) => request<{ slug: string }>('/auth/onboard', 'POST', body, { 'X-Onboarding-Key': key }),
  profile: (name: string) => request<unknown>('/auth/profile', 'PATCH', { name }),
  password: (currentPassword: string, newPassword: string) => request<unknown>('/auth/password', 'POST', { currentPassword, newPassword }),
  catalog: (outletId: ID) => request<Catalog>(`/catalog${query({ outletId })}`),
  settings: () => request<Settings>('/settings'),
  paymentQrTargets: () => request<PaymentQrTargets>('/settings/payment-qr-targets'),
  saveNamedMaster: (kind: 'stewards' | 'nc-departments', body: { outletId?: ID; branchId?: ID; name: string; active: boolean }, id?: ID) =>
    request<Steward>('/settings/' + kind + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body),
  business: (body: { name: string; receiptAddress: string; taxNumber: string; phone: string; receiptFooter: string; roundOffEnabled: boolean }) => request<Tenant>('/settings/business', 'PATCH', body),
  saveMenuMaster: (kind: 'units' | 'taxes', body: { outletId: ID; name: string; rate?: number }, id?: ID) =>
    request<{ id: ID }>('/settings/menu-masters/' + kind + (id ? '/' + id : ''), id ? 'PUT' : 'POST', body),
  deleteMaster: (kind: string, id: ID, outletId?: ID, branchId?: ID) =>
    request<{ ok: boolean }>(`/settings/masters/${kind}/${id}${query({ outletId, branchId })}`, 'DELETE'),
  previewMenuImport: (outletId: ID, rows: MenuImportRow[]) =>
    request<MenuImportPreview>('/settings/items/import/preview', 'POST', { outletId, rows }),
  confirmMenuImport: (outletId: ID, rows: MenuImportRow[]) =>
    request<{ imported: number }>('/settings/items/import/confirm', 'POST', { outletId, rows }),
  outletPrices: (body: { outletId: ID; changes: { itemId: ID; expectedPrice?: number; price?: number; expectedAvailable?: boolean; available?: boolean }[] }) =>
    request<{ updated: number }>('/settings/items/prices', 'PUT', body),
  saveSetup: <K extends SetupKind>(kind: K, body: SetupInputs[K], id?: ID) => request<{ id?: ID; ok?: boolean }>(`/settings/${kind}${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', body),
  previewTableImport: (outletId: ID, rows: { name: string; section: string; seats: number }[]) =>
    request<TableImportPreview>('/settings/tables/import/preview', 'POST', { outletId, rows }),
  confirmTableImport: (outletId: ID, rows: { name: string; section: string; seats: number }[]) =>
    request<{ created: number; existing: number; total: number }>('/settings/tables/import/confirm', 'POST', { outletId, rows }),
  uploadMenuImage,
  customerPage: (outletId: ID) => request<CustomerPageContent>(`/settings/customer-page${query({outletId})}`),
  saveCustomerPageLinks: (outletId: ID, instagramUrl: string, facebookUrl: string, whatsappUrl: string) => request<CustomerPageContent>(`/settings/customer-page${query({outletId})}`, 'PUT', { instagramUrl, facebookUrl, whatsappUrl }),
  uploadCustomerPageImage,
  deleteCustomerPageImage: (outletId: ID, imageId: ID) => request<CustomerPageContent>(`/settings/customer-page/images/${imageId}${query({outletId})}`, 'DELETE'),
  reorderCustomerPageImages: (outletId: ID, imageIds: ID[]) => request<CustomerPageContent>(`/settings/customer-page/images/order${query({outletId})}`, 'PUT', { imageIds }),
  customerPageImageUrl: (token: string, imageId: ID, outletId?: ID) => token === 'preview'
    ? `/api/settings/customer-page/images/${imageId}${query({outletId})}`
    : `/api/qr/public/${encodeURIComponent(token)}/customer-page/images/${imageId}`,
  deleteMenuImage: (type: 'ITEM' | 'CATEGORY', id: ID, outletId: ID) => request<{ok:boolean}>(`/settings/menu-images/${type}/${id}${query({outletId})}`,'DELETE'),
  menuImageUrl: (type: 'ITEM' | 'CATEGORY', id: ID, outletId: ID) => `/api/menu-images/${type}/${id}${query({outletId})}`,
  addPaymentMethod: (name: string) => request<{ id: ID; code: string; name: string }>('/settings/payment-methods', 'POST', { name }),
  saveBranchPaymentMethods: (branchId: ID, paymentMethods: string[]) => request<Branch>(`/settings/branches/${branchId}/payment-methods`, 'PUT', { paymentMethods }),
  savePrintPolicy: (branchId: ID, policy: Omit<PrintPolicy, 'branch_id'>) =>
    request<PrintPolicy>(`/settings/branches/${branchId}/print-policy`, 'PUT', {
      kotOnSend: policy.kot_on_send, ncKotOnSend: policy.nc_kot_on_send,
      billBeforePayment: policy.bill_before_payment, receiptAfterSettlement: policy.receipt_after_settlement,
    }),
  deleteStructure: (kind: 'branches' | 'outlets', id: ID) => request<{ ok: boolean }>(`/settings/${kind}/${id}`, 'DELETE'),
  testClosingEmail:(branchId:string)=>request<{status:string}>('/business-day/test-email'+query({branchId}),'POST',{}),
  qrCodes: (outletId: ID) => request<any[]>(`/qr/codes${query({ outletId })}`),
  qrCodeLink: (id: ID) => request<{ url: string }>(`/qr/codes/${id}/link`),
  fixedTableQrs: (outletId: ID) => request<{ tables: { tableId: ID; name: string; section: string; url: string }[]; disabled: string[] }>('/qr/codes/fixed', 'POST', { outletId }),
  createQrCode: (outletId: ID, tableId: ID) => request<{ id: ID; tableId: ID; url: string }>('/qr/codes','POST',{ outletId,tableId }),
  disableQrCode: (id: ID) => request<{ ok: boolean }>(`/qr/codes/${id}`,'DELETE'),
  enableQrCode: (id: ID) => request<{ ok: boolean }>(`/qr/codes/${id}/enable`,'POST'),
  qrRequests: (outletId: ID) => request<any[]>(`/qr/requests${query({ outletId })}`),
  handleQrRequest: (id: ID, action: 'ACCEPT'|'REJECT'|'COMPLETE', stewardId?: ID, reason?: string) => request<any>(`/qr/requests/${id}`,'POST',{action,stewardId,reason}),
  routes: (outletId: ID, routes: { categoryId: ID; printerId: ID }[]) => request<{ ok: boolean }>('/settings/routes', 'PUT', { outletId, routes }),
  orders: (outletId: ID) => request<Order[]>(`/orders${query({ outletId, status: 'active' })}`),
  order: (id: ID) => request<Order>(`/orders/${id}`),
  createOrder: (body: CreateOrder) => request<Order>('/orders', 'POST', body),
  addItem: (id: ID, body: AddItem) => request<Order>(`/orders/${id}/items`, 'POST', body),
  addOpenCategory: (id: ID, body: { version: number; groupId: ID; categoryId: ID; name: string; rate: number; taxId: ID | null; quantity: number; notes: string }) => request<Order>(`/orders/${id}/open-category-items`, 'POST', body),
  editOrder: (id: ID, body: { version: number; notes?: string; customerName?: string; discount?: number }) => request<Order>(`/orders/${id}`, 'PATCH', body),
  editItem: (id: ID, itemId: ID, body: { version: number; quantity: number; notes?: string }) => request<Order>(`/orders/${id}/items/${itemId}`, 'PATCH', body),
  cancelItem: (id: ID, itemId: ID, version: number, reason?: string, quantity?: number) => request<Order>(`/orders/${id}/items/${itemId}/cancel`, 'POST', { version, reason, quantity }),
  transferItems: (id: ID, body: {version: number; tableId: ID; destinationOrderId?: ID; destinationVersion?: number; items: {itemId: ID; quantity: number}[]; reason: string; printSlip: boolean}) =>
    request<Order>(`/orders/${id}/transfer-items`, 'POST', body),
  transfer: (id: ID, version: number, tableId: ID, reason: string) => request<Order>(`/orders/${id}/transfer`, 'POST', { version, tableId, reason }),
  cancelOrder: (id: ID, version: number, reason: string) => request<Order>(`/orders/${id}/cancel`, 'POST', versionReason(version, reason)),
  send: (id: ID, version: number, nc?: { ncDepartmentId: ID; ncReason: string }) =>
    request<Order>(`/orders/${id}/send`, 'POST', { version, ...nc }),
  openBillTaxes: (outletId: ID) => request<import("./types").MenuTax[]>(`/open-bills/taxes${query({ outletId })}`),
  openBill: (body: object) => request<Bill>("/open-bills", "POST", body),
  editOpenBill: (id: ID, version: number, reason: string, manualItems: object[]) => request<Bill>(`/bills/${id}/items`, "PUT", { version, reason, manualItems }),
  createBills: (id: ID, version: number, groups?: BillGroup[], ncBill = false, billing?: { discountType: 'AMOUNT' | 'PERCENT'; discountValue: number; extraChargeIds: ID[] }) => request<Order>(`/orders/${id}/bills`, 'POST', { version, groups, ncBill, ...(billing ? { discountType: billing.discountType, discountValue: billing.discountValue, extraCharges: billing.extraChargeIds.map(masterId => ({ masterId })) } : {}) }),
  kots: (outletId: ID) => request<Kot[]>(`/kots${query({ outletId })}`),
  kotStatus: (id: ID, status: string) => request<Kot>(`/kots/${id}/status`, 'POST', { status }),
  kotItemReady: (kotId: ID, kotItemId: ID) => request<Kot>(`/kots/${kotId}/items/${kotItemId}/ready`, 'POST', {}),
  announceKotReady: (kotId: ID) => request<Kot>(`/kots/${kotId}/announce-ready`, 'POST', {}),
  voidKotItems: (id: ID, body: { version: number; orderId: ID; orderItemIds: ID[]; quantity: number; reason: string }) =>
    request<Order>(`/kots/${id}/void-items`, 'POST', body),
  cancelKot: (id: ID, reason: string) => request<Kot>(`/kots/${id}/cancel`, 'POST', { reason }),
  reprintKot: (id: ID, reason: string) => request<PrintJob>(`/kots/${id}/reprint`, 'POST', { reason }),
  bills: (outletId: ID) => request<Bill[]>(`/bills${query({ outletId })}`),
  bill: (id: ID) => request<Bill>(`/bills/${id}`),
  billChargeMasters: (outletId: ID) => request<BillChargeMaster[]>(`/settings/bill-charges${query({ outletId })}`),
  saveBillChargeMaster: (outletId: ID, body: { name: string; rate: number; active: boolean }, id?: ID) => request<BillChargeMaster>(`/settings/bill-charges${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', { outletId, ...body }),
  deleteBillChargeMaster: (outletId: ID, id: ID) => request<{ status: 'DELETED' | 'DEACTIVATED' }>(`/settings/bill-charges/${id}${query({ outletId })}`, 'DELETE', {}),
  saveAndReprintBill: (id: ID, version: number, billing: BillOptions, expectedTotal: number) =>
    request<Bill>(`/bills/${id}/save-and-reprint`, 'POST', { version, ...billOptions(billing), expectedTotal }),
  settle: (id: ID, version: number, payments: Payment[], cashTendered?: number, billing?: BillOptions, coverPasses?: { code: string; amount: number }[]) =>
    request<Bill>(`/bills/${id}/settle`, 'POST', { version, payments, ...(cashTendered !== undefined ? { cashTendered } : {}), ...(billing ? billOptions(billing) : {}), ...(coverPasses?.length ? { coverPasses } : {}) }),
  verifyCoverPass: (outletId: ID, code: string) => request<CoverPass>('/cover-passes/verify', 'POST', { outletId, code }),
  coverPasses: (outletId: ID) => request<CoverPass[]>(`/cover-passes${query({ outletId })}`),
  createCoverPass: (body: { outletId: ID; customerName: string; mobile: string; email?: string; amount: number; paymentMethod: string; expiresAt?: string }) => request<CoverPass>('/cover-passes', 'POST', body),
  correctBillPayment: (id: ID, version: number, payments: Payment[], reason: string, cashTendered?: number) =>
    request<Bill>(`/bills/${id}/correct-payment`, 'POST', { payment: { version, payments, cashTendered }, reason }),
  reverseBill: (id: ID, version: number, reason: string, refundReference: string, reopen: boolean) =>
    request<Bill>(`/bills/${id}/reverse`, 'POST', { version, reason, refundReference, reopen }),
  cancelBill: (id: ID, version: number, reason: string) => request<Bill>(`/bills/${id}/cancel`, 'POST', versionReason(version, reason)),
  reopenBillForEdit: (id: ID, version: number, reason: string) => request<Bill>(`/bills/${id}/reopen-for-edit`, 'POST', versionReason(version, reason)),
  modifyBill: (id: ID, version: number, reason: string, discount: number) => request<Bill>(`/bills/${id}/modify`, 'POST', { version, reason, discount }),
  modifyBillItems: (id: ID, version: number, reason: string, items: { billItemId?: ID; menuItemId: ID; categoryId?: ID; groupId?: ID; quantity: number; variant: string; modifiers: string[] }[]) =>
    request<Bill>(`/bills/${id}/items`, 'PUT', { version, reason, items }),
  adjustBillBalance: (id: ID, version: number, reason: string, method: string, reference: string, confirmed: boolean) =>
    request<Bill>(`/bills/${id}/adjustment`, 'POST', { version, reason, method, reference, confirmed }),
  reprintBill: (id: ID, reason: string) => request<PrintJob>(`/bills/${id}/reprint`, 'POST', { reason }),
  printBillPreview: (id: ID, reason: string) => request<PrintJob>(`/bills/${id}/print-preview`, 'POST', { reason }),
  claimLocalPrint: (outletId: ID) => request<{ jobs: ClaimedJob[] }>(`/printing/local/claim${query({ outletId })}`, 'POST', {}),
  acknowledgeLocalPrint: (id: ID, claimToken: string, result: PrintResult) =>
    request<unknown>(`/printing/jobs/${id}/ack`, 'POST', { claimToken, status: result.status, error: result.status === 'PRINTED' ? '' : result.message }),
  jobs: (outletId: ID) => request<PrintJob[]>(`/printing/jobs${query({ outletId })}`),
  testPrinter: (id: ID) => request<PrintJob>(`/printing/printers/${id}/test`, 'POST', {}),
  retryJob: (id: ID, reason: string) => request<PrintJob>(`/printing/jobs/${id}/retry`, 'POST', { reason }),
  preview: (outletId: ID, items: { menuItemId: ID; quantity: number }[]) => request<RoutingPreview>('/printing/preview', 'POST', { outletId, items }),
  dashboard: (branchId: ID | 'ALL', range: DateRange) => request<Dashboard>(`/dashboard${query({ branchId, ...range })}`),
  report: (type: ReportType, branchId: ID | 'ALL', outletId: ID | undefined, range: DateRange, page: number, size = 25, filters?: { search?: string; department?: string }) => request<Report>(`/reports/${type}${query({ branchId, outletId, ...range, page, size, ...filters })}`),
  tableBillTables: (branchId: ID | 'ALL', outletId?: ID) => request<TableBillOption[]>(`/reports/table-bills/tables${query({ branchId, outletId })}`),
  tableBills: (branchId: ID | 'ALL', outletId: ID | undefined, tableId: ID, range: DateRange, fromTime: string, toTime: string, page: number, size = 25, search?: string) =>
    request<Report>(`/reports/table-bills/data${query({ branchId, outletId, tableId, ...range, fromTime, toTime, page, size, search })}`),
  businessDay:(branchId:string,details=false)=>request<import('./BusinessDay').Day>('/business-day'+query({branchId,details:String(details)})),
  changeDay:(body:unknown)=>request<import('./BusinessDay').Day>('/business-day','POST',body),
  barStock: (branchId: ID, from:string, to:string, report=false) => request<import('./Bar').Snapshot>('/inventory/bar'+query({branchId,from,to,report:String(report)})),
  postBar: (body:unknown) => request<{saved:number}>('/inventory/bar','POST',body),
  counterStock: (branchId:ID) => request<import('./counterStockWorkbook').CounterSnapshot>('/inventory/bar/counter-stock'+query({branchId})),
  previewCounterStock: (body:unknown) => request<{changes:import('./counterStockWorkbook').CounterChange[]}>('/inventory/bar/counter-stock/preview','POST',body),
  applyCounterStock: (body:unknown) => request<{saved:number}>('/inventory/bar/counter-stock','POST',body),
  inventory: (branchId: ID) => request<{ items: { id: ID; name: string; base_unit: string; active: boolean; has_history:boolean; bottle_ml?:number; minimum_bottles:number; stock: number }[]; locationId: ID; branchId: ID }>(`/inventory${query({ branchId })}`),
  importOpeningStock: (branchId: ID, rows: import('./stockWorkbook').OpeningStockRow[], area:'KITCHEN'|'MAIN_BAR') => request<{ imported: number }>('/inventory/opening-stock/import', 'POST', { branchId, rows, area }),
  saveInventoryItem: (body: { bottleMl?:number; minimumBottles?:number; name: string; baseUnit: string; active: boolean }, id?: ID) => request<{ id: ID }>(`/inventory/items${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', body),
  inventoryRecipes: (outletId: ID) => request<{ menuItems: { id: ID; name: string; available: boolean }[]; recipes: { id: ID; menu_item_id: ID; menu_item_name: string; active: boolean; lines: { inventoryItemId: ID; name: string; unit: string; quantity: number }[] }[] }>(`/inventory/recipes${query({ outletId })}`),
  saveInventoryRecipe: (body: { outletId: ID; menuItemId: ID; active: boolean; lines: { inventoryItemId: ID; quantity: number }[] }) => request<{ id: ID; ok: boolean }>('/inventory/recipes', 'PUT', body),
  adjustInventory: (body: { branchId: ID; inventoryItemId: ID; quantity: number; direction: 'INCREASE' | 'DECREASE'; reason: string; movementType?: string }) => request<{ id: ID; stock: number }>('/inventory/adjustments', 'POST', body),
  inventoryConsumptions: (branchId: ID, from?: string, to?: string, offset = 0) => request<{ rows: { id: ID; outlet_id: ID; outlet_name: string; menu_item_id: ID; menu_item_name: string; menu_quantity: number; note: string; business_at: string; business_date:string; status: string; reversal_reason: string; ingredients: { item: string; quantity: number; unit: string }[] }[] }>(`/inventory/consumptions${query({ branchId, from, to, offset })}`),
  inventoryMovements: (branchId: ID, from?: string, to?: string, offset = 0) => request<{ rows: { id: ID; inventory_item_id: ID; outlet_id?: ID; outlet_name?: string; movement_type: string; quantity_delta: number; unit_cost: number; reference_type: string; reference_id: ID; reason: string; created_at: string; business_date:string; item_name: string; base_unit: string; bottle_ml?:number; return_number?: string; return_reference?: string; supplier_name?: string; purchase_order_number?: string }[] }>(`/inventory/movements${query({ branchId, from, to, offset })}`),
  postInventoryConsumption: (body: { outletId: ID; menuItemId: ID; menuQuantity: number; note: string; businessAt?: string }) => request<{ id: ID; status: string; businessAt: string }>('/inventory/consumptions', 'POST', body),
  undoInventoryConsumption: (id: ID, reason: string) => request<{ id: ID; status: string }>(`/inventory/consumptions/${id}/undo`, 'POST', { reason }),
  editInventoryConsumption: (id: ID, body: { menuQuantity: number; reason: string; note?: string }) => request<{ id: ID; status: string; menuQuantity: number }>(`/inventory/consumptions/${id}`, 'PUT', body),
  inventorySuppliers: (branchId: ID) => request<{ suppliers: { id: ID; name: string; contact_name: string; phone: string; email: string; tax_number: string; notes: string; active: boolean }[] }>(`/inventory/suppliers${query({ branchId })}`),
  saveInventorySupplier: (branchId: ID, body: { name: string; contactName: string; phone: string; email: string; taxNumber: string; notes: string; active: boolean }, id?: ID) => request<{ id: ID }>(`/inventory/suppliers${id ? `/${id}` : ''}${query({ branchId })}`, id ? 'PUT' : 'POST', body),
  deleteInventorySupplier: (branchId: ID, id: ID) => request<{ status: 'DELETED' | 'DEACTIVATED' }>(`/inventory/suppliers/${id}${query({ branchId })}`, 'DELETE', {}),
  inventoryPurchases: (branchId: ID, offset = 0, from?: string, to?: string) => request<{ orders: { id: ID; order_number: string; status: string; notes: string; created_at: string; business_date:string; supplier_id: ID; supplier_name: string; lines: { id: ID; inventoryItemId: ID; item: string; bottleMl?:number; unit: string; ordered: number; received: number; returned: number; returnable: number; unitCost: number }[] }[] }>(`/inventory/purchases${query({ branchId, offset, from, to })}`),
  createInventoryPurchase: (body: { branchId: ID; supplierId: ID; notes: string; lines: { inventoryItemId: ID; quantity: number; unitCost: number }[] }) => request<{ id: ID; orderNumber: string; status: string }>('/inventory/purchases', 'POST', body),
  updateInventoryPurchase: (id: ID, body: { supplierId: ID; notes: string; lines: { inventoryItemId: ID; quantity: number; unitCost: number }[] }) => request<{ id: ID; status: string }>(`/inventory/purchases/${id}`, 'PUT', body),
  approveInventoryPurchase: (id: ID) => request<{ id: ID; status: string }>(`/inventory/purchases/${id}/approve`, 'POST', {}),
  receiveInventoryPurchase: (id: ID, lines: { purchaseLineId: ID; quantity: number }[], reference: string, notes: string) => request<{ id: ID; status: string }>(`/inventory/purchases/${id}/receive`, 'POST', { lines, reference, notes }),
  returnInventoryPurchase: (id: ID, lines: { purchaseLineId: ID; quantity: number }[], reference: string, notes: string) => request<{ id: ID; returnNumber: string; status: string }>(`/inventory/purchases/${id}/returns`, 'POST', { lines, reference, notes }),
};
