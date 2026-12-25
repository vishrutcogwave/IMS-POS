ALTER TABLE users DROP CONSTRAINT users_permitted_actions;
ALTER TABLE users ADD CONSTRAINT users_permitted_actions CHECK (
  permitted_actions IS NULL OR (role <> 'OWNER' AND cardinality(permitted_actions)>0 AND permitted_actions <@ ARRAY[
    'DASHBOARD','ORDER','DISCOUNT','BILL_MODIFY','OPEN_BILL','TRANSFER','TRANSFER_ITEMS','KITCHEN','BILL','CANCEL','REPORT','SETTINGS','USERS','PRINT',
    'PRINT_BILL','REPRINT_KOT','REPRINT_NC_KOT','REPRINT_BILL','PRINT_JOBS','PRINT_TEST','PRINT_RETRY',
    'INVENTORY','INVENTORY_MANAGE','PURCHASE','PURCHASE_VIEW','PURCHASE_CREATE','PURCHASE_EDIT',
    'PURCHASE_APPROVE','PURCHASE_RECEIVE','PURCHASE_RETURN','SUPPLIER_MANAGE','QR_REQUESTS','BAR_VIEW','BAR_COUNTER','INVENTORY_UPLOAD',
    'BAR_ISSUE','BAR_RECEIVE','BAR_CONSUME','BAR_CONFIRM','BAR_RETURN','BAR_WASTE','BAR_EDIT','BAR_REPORT','BAR_STOCK_IMPORT',
    'DAY_START','DAY_CLOSE','DAY_CORRECT']::text[])
);

-- Keep one original per QR request line. A split retains the link for partial declines.
ALTER TABLE order_items ADD COLUMN transfer_fragment boolean NOT NULL DEFAULT false;
DROP INDEX order_items_qr_request_line_unique;
CREATE UNIQUE INDEX order_items_qr_request_line_unique ON order_items(tenant_id,qr_request_line_id)
 WHERE qr_request_line_id IS NOT NULL AND NOT transfer_fragment;
CREATE INDEX transfer_ticket_line ON kot_items(tenant_id,order_item_id);
