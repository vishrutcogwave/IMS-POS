export type ID = string;
export type Amount = number | string;
export type Permission = 'DAY_START' | 'DAY_CLOSE' | 'DAY_CORRECT' | 'OPEN_BILL' | 'DASHBOARD' | 'ORDER' | 'DISCOUNT' | 'BILL_MODIFY' | 'TRANSFER' | 'TRANSFER_ITEMS' | 'KITCHEN' | 'BILL' | 'CANCEL' | 'REPORT' | 'SETTINGS' | 'USERS' | 'PRINT' | 'PRINT_BILL' | 'REPRINT_KOT' | 'REPRINT_NC_KOT' | 'REPRINT_BILL' | 'PRINT_JOBS' | 'PRINT_TEST' | 'PRINT_RETRY' | 'INVENTORY' | 'INVENTORY_MANAGE' | 'INVENTORY_UPLOAD' | 'BAR_VIEW' | 'BAR_COUNTER' | 'BAR_ISSUE' | 'BAR_RECEIVE' | 'BAR_CONSUME' | 'BAR_CONFIRM' | 'BAR_RETURN' | 'BAR_WASTE' | 'BAR_EDIT' | 'BAR_STOCK_IMPORT' | 'BAR_REPORT' | 'PURCHASE' | 'PURCHASE_VIEW' | 'PURCHASE_CREATE' | 'PURCHASE_EDIT' | 'PURCHASE_APPROVE' | 'PURCHASE_RECEIVE' | 'PURCHASE_RETURN' | 'SUPPLIER_MANAGE' | 'QR_REQUESTS';
export type Role = 'OWNER' | 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN' | 'ACCOUNTANT';
export interface Tenant { id: ID; name: string; slug: string; inventory_enabled: boolean; kds_enabled: boolean; qr_ordering_enabled: boolean; cover_charges_enabled: boolean; round_off_enabled?: boolean; receipt_address?: string; tax_number?: string; phone?: string; receipt_footer?: string }
export interface User { id: ID; name: string; email: string; role: Role; permissions: Permission[]; permitted_actions?: Permission[] | null; discount_limit_percent?: Amount; discount_limit_type?: 'PERCENT' | 'AMOUNT'; discount_limit_value?: Amount; outlet_ids?: ID[]; active?: boolean }
export interface Branch { id: ID; name: string; address?: string; payment_methods?: string[] }
export interface PaymentMethodMaster { code: string; name: string; built_in: boolean }
export interface Outlet { id: ID; branch_id: ID; branch_name?: string; name: string; service_modes: string[]; payment_methods: string[]; payment_method_labels?: Record<string,string>; currency: string; timezone: string; default_print_pc?: string | null }
export interface Session { user: User; tenant: Tenant; branches?: Branch[]; outlets: Outlet[]; csrfToken: string }
export interface MenuGroup { id: ID; outlet_id: ID; name: string }
export interface Category { id: ID; outlet_id: ID; group_id: ID; group_ids?: ID[]; name: string; department: string; sort_order: number; available: boolean; image_id?: ID | null }
export const categoryGroupIds = (category: Category): ID[] => category.group_ids?.length ? category.group_ids : [category.group_id];
export interface PriceOption { name: string; price: Amount }
export interface MenuUnit { id: ID; outlet_id: ID; name: string }
export interface MenuTax extends MenuUnit { rate: Amount }
export interface MenuImportRow {
  row: number; name: string; category: string; group?: string; additionalCategories?: string[]; additionalGroups?: string[]; department: string; description: string;
  price: number | null; unit: string; tax: string; taxRate: number | null;
  available: boolean | null; variants: PriceOption[]; modifiers: PriceOption[];
}
export interface MenuImportPreview {
  items: number; groups: string[]; categories: string[]; units: string[]; taxes: string[];
  issues: { row: number; field: string; message: string }[];
}
export interface MenuItem { id: ID; outlet_id: ID; category_id: ID; category_ids?: ID[]; order_group_id?: ID; name: string; description: string; price: Amount; tax_rate: Amount; unit_id?: ID | null; tax_id?: ID | null; available: boolean; variants: PriceOption[]; modifiers: PriceOption[]; image_id?: ID | null }
export const itemCategoryIds = (item: MenuItem): ID[] => item.category_ids?.length ? item.category_ids : [item.category_id];
export interface PendingTableBill { id: ID; bill_number: string; status: string; total: Amount; balance_due: Amount }
export interface RestaurantTable { id: ID; outlet_id: ID; name: string; section: string; seats: number; section_order?: number; sort_order?: number; active_order_id?: ID | null; active_order_count?: number; order_status?: string; pending_bills?: PendingTableBill[] }
export interface TableImportPreview { total: number; create: number; existing: number; rows: { row: number; name: string; section: string; seats: number; status: 'CREATE' | 'EXISTS' }[]; issues: { row: number; name: string; message: string }[] }
export interface Printer { id: ID; outlet_id: ID; name: string; device_key: string; document_type: string; paper_width: number; copies: number; enabled: boolean; is_fallback: boolean; is_receipt: boolean; template: string; last_seen?: string; pc_id?: string | null }
export interface PrintRoute { id?: ID; outlet_id?: ID; category_id: ID; printer_id: ID }
export interface Steward { id: ID; branch_id: ID; name: string; active: boolean }
export interface OutletNamedMaster { id: ID; outlet_id: ID; name: string; active: boolean }
export interface DayEndEmailSetting { branch_id: ID; branch_name: string; recipients: string[]; scheduled: boolean; start_time: string; end_time: string }
export interface DayEndEmailDelivery { branch_id: ID; branch_name: string; start_date: string; end_date: string; start_at?: string; end_at?: string; trigger: 'MANUAL' | 'SCHEDULED'; status: 'SENDING' | 'SENT' | 'FAILED'; attempts: number; started_at?: string; sent_at?: string | null; last_error?: string }
export interface Catalog { stewards: Steward[]; ncDepartments: OutletNamedMaster[]; taxes: MenuTax[]; groups?: MenuGroup[]; categories: Category[]; items: MenuItem[]; tables: RestaurantTable[]; printers: Printer[]; routes: PrintRoute[]; outlet: Outlet }
export interface PrintPolicy { branch_id: ID; kot_on_send: boolean; nc_kot_on_send: boolean; bill_before_payment: boolean; receipt_after_settlement: boolean }
export interface Settings { stewards: Steward[]; ncDepartments: OutletNamedMaster[]; tenant: Tenant; branches: Branch[]; outlets: Outlet[]; paymentMethods: PaymentMethodMaster[]; groups: MenuGroup[]; users: User[]; rolePermissions: Record<Role, Permission[]>; permissionCatalog: Permission[]; units: MenuUnit[]; taxes: MenuTax[]; categories: Category[]; items: MenuItem[]; tables: RestaurantTable[]; printers: Printer[]; routes: PrintRoute[]; branchPrintPolicies: PrintPolicy[]; dayEndEmailSettings?: DayEndEmailSetting[]; dayEndEmailDeliveries?: DayEndEmailDelivery[]; emailConfigured?: boolean; platformContactEmail?: string }
export interface OrderItem { tax_id?: ID; id: ID; menu_item_id: ID; category_id?: ID; menu_group_id?: ID; menu_group_name?: string; name?: string; item_name?: string; non_chargeable?: boolean; quantity: number; sent_quantity: number; unit_price: Amount; price?: Amount; tax_rate?: Amount; total?: Amount; line_total?: Amount; variant?: string; modifiers?: (string | PriceOption)[]; notes?: string; status?: string; cancelled?: boolean; cancelled_quantity?: number; qr_request_line_id?: ID | null }
export interface Order { print_job_ids?: ID[]; bill_preview_auto_printed?: boolean; id: ID; outlet_id: ID; order_number: string; service_mode: string; table_id?: ID; table_name?: string; table_section?: string; covers: number; waiter_name?: string; customer_name?: string; customer_phone?: string; notes?: string; status: string; version: number; items: OrderItem[]; kots?: Kot[]; bills?: Bill[]; subtotal: Amount; discount: Amount; tax: Amount; total: Amount; created_at: string }
export interface Kot { shared_ticket?: boolean; id: ID; outlet_id: ID; order_status?: string; ready_announcement_seq?: number; nc_department_name?: string; nc_reason?: string; reason?: string; kot_number?: string; order_id: ID; order_number: string; table_name?: string; table_section?: string; service_mode: string; status: string; printer_name?: string; created_at: string; items: (OrderItem & { serving_table?: string; serving_section?: string; serving_order?: string; serving_number?: string; order_item_id?: ID; ready: boolean; active_quantity: number; order_item_cancelled: boolean })[] }
export interface Payment { method: string; amount: Amount; reference?: string }
export interface CoverPass { id: ID; pass_code: string; customer_name: string; expires_at?: string | null; initial_amount: Amount; remaining_amount: Amount; payment_method: string; status: 'ACTIVE' | 'REDEEMED' | 'CANCELLED'; created_at: string }

export interface PaymentQrTargets { upiId: string }
export interface CustomerPageImage { id: ID; sort_order: number; content_type: string; size_bytes: number }
export interface CustomerPageContent { instagramUrl: string; facebookUrl: string; whatsappUrl: string; images: CustomerPageImage[] }
export interface BillChargeMaster { id: ID; outlet_id: ID; name: string; rate: Amount | null; amount?: Amount | null; active: boolean }
export interface BillExtraCharge { masterId: ID; name: string; rate?: Amount | null; amount: Amount }
export interface Bill { print_job_ids?: ID[]; receipt_auto_printed?: boolean; id: ID; non_chargeable?: boolean; bill_number: string; order_id: ID; order_number?: string; status: string; version: number; subtotal: Amount; discount: Amount; tax: Amount; tax_breakdown?: {rate:Amount;componentRate:Amount;cgst:Amount;sgst:Amount}[]; total: Amount; round_off_amount?: Amount; rounding?: Amount; rounding_enabled?: boolean; extra_charges?: BillExtraCharge[]; balance_due?: Amount; change?: Amount; reversal?: { reason: string; refund_reference: string; created_at: string }; created_at: string; settled_at?: string; items?: (OrderItem & { bill_item_id?: ID })[]; payments?: Payment[]; adjustments?: { id: ID; delta: Amount; method: string; reference?: string; reason: string; created_at: string }[]; tenant?: Tenant; outlet?: Outlet; order?: Order; receipt_address?: string; tax_number?: string; receipt_footer?: string }
export interface PrintJob { id: ID; printer_name?: string; device_key?: string; status: string; document_type?: string; job_type?: string; reference?: string; attempts: number; created_at: string; error?: string; last_error?: string }
export interface RoutingPreview { groups: { printer: Printer | string; items: { name?: string; menuItemId?: ID; menu_item_id?: ID; quantity: number }[] }[]; unmapped: (MenuItem | string)[] }
export interface PaymentModeTotal { method: string; total: Amount; payment_count?: number; bill_count?: number }
export interface Dashboard { sales: Amount; subtotal?: Amount; discount?: Amount; tax?: Amount; billCount: number; averageBill: Amount; activeTables: number; activeOrders: number; payments: PaymentModeTotal[]; topItems: { name: string; quantity: number; total: Amount }[]; topCategories: { name: string; total: Amount }[]; branches: { name: string; total: Amount }[]; daily: { date: string; total: Amount }[] }
export const reportTypes = ['daily-sales', 'item-sales', 'category-sales', 'group-sales', 'branch-sales', 'outlet-sales', 'chance-sheet', 'cover-charges', 'round-off', 'service-charges', 'payment-details', 'table-bills', 'kot-register', 'nc-kots', 'nc-department-totals', 'kot-cancellations', 'bill-reprints', 'open-bills', 'bill-cancellations', 'bill-modifications', 'table-activity', 'item-transfers', 'tax-settlement'] as const;
export type ReportType = typeof reportTypes[number];
export interface Report { paymentModes?: PaymentModeTotal[]; outletSummary?: Record<string, unknown>[]; paymentSummary?: Record<string, unknown>[]; departments?: string[]; rows: Record<string, unknown>[]; totalElements: number; page: number; size: number; totals: Record<string, Amount> }
export interface TableBillOption { table_id: ID; table_name: string; table_section: string; outlet_id: ID; outlet_name: string }
export interface DateRange { from: string; to: string }
export interface CreateOrder { outletId: ID; serviceMode: string; tableId?: ID; covers: number; notes: string; customerName: string; waiterName?: string; stewardId?: ID }
export interface AddItem { version: number; menuItemId: ID; categoryId?: ID; groupId?: ID; quantity: number; variant: string; modifiers: string[]; notes: string }
export interface BillGroup { items: { itemId: ID; quantity: number }[] }
export interface BranchInput { name: string; address: string }
export interface OutletInput { branchId: ID; name: string; serviceModes: string[]; paymentMethods?: string[]; currency: string; timezone: string }
export interface UserInput { name: string; email: string; password?: string; role: Role; outletIds: ID[]; active?: boolean; permissions?: Permission[]; discountLimitPercent?: number; discountLimitType?: 'PERCENT' | 'AMOUNT'; discountLimitValue?: number }
export interface CategoryInput { outletId: ID; groupId?: ID; groupIds?: ID[]; name: string; department: string; sortOrder: number; available?: boolean }
export interface ItemInput { outletId: ID; categoryId: ID; categoryIds?: ID[]; name: string; description: string; price: number; taxRate: number; unitId?: ID | null; taxId?: ID | null; available: boolean; variants: PriceOption[]; modifiers: PriceOption[] }
export interface TableInput { outletId: ID; name: string; section: string; seats: number }
export interface PrinterInput { outletId: ID; name: string; deviceKey: string; documentType: string; paperWidth: number; copies: number; enabled: boolean; isFallback: boolean; isReceipt: boolean; template: string }
export interface SetupInputs { branches: BranchInput; outlets: OutletInput; users: UserInput; groups: { outletId: ID; name: string }; categories: CategoryInput; items: ItemInput; tables: TableInput; printers: PrinterInput }
export type SetupKind = keyof SetupInputs;
export type SetupEntity = Branch | Outlet | User | MenuGroup | Category | MenuItem | RestaurantTable | Printer;
