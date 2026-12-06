ALTER TABLE order_items
    ADD COLUMN qr_request_line_id uuid;

-- Link unambiguous existing QR lines so removals after this migration are
-- reflected for already accepted requests too. Ambiguous duplicate items remain
-- unlinked rather than risking the wrong guest line being marked declined.
DO $$
DECLARE current_tenant uuid;
BEGIN
    FOR current_tenant IN SELECT id FROM tenants LOOP
        PERFORM set_config('app.tenant_id', current_tenant::text, true);

        UPDATE order_items oi
        SET qr_request_line_id = ql.id
        FROM qr_service_requests r
        JOIN qr_request_lines ql ON ql.tenant_id=r.tenant_id AND ql.request_id=r.id
        WHERE oi.tenant_id=current_tenant
          AND r.tenant_id=current_tenant
          AND r.request_type='ORDER'
          AND r.status IN ('ACCEPTED','COMPLETED')
          AND r.order_id=oi.order_id
          AND oi.menu_item_id=ql.menu_item_id
          AND oi.name=ql.name
          AND oi.quantity=ql.quantity
          AND oi.variant=ql.variant
          AND oi.modifiers=ql.modifiers
          AND oi.notes=ql.notes
          AND oi.qr_request_line_id IS NULL
          AND (SELECT count(*) FROM order_items other
               WHERE other.tenant_id=oi.tenant_id AND other.order_id=oi.order_id
                 AND other.menu_item_id=oi.menu_item_id AND other.name=oi.name
                 AND other.quantity=oi.quantity AND other.variant=oi.variant
                 AND other.modifiers=oi.modifiers AND other.notes=oi.notes
                 AND other.qr_request_line_id IS NULL)=1
          AND (SELECT count(*) FROM qr_request_lines other
               JOIN qr_service_requests request ON request.tenant_id=other.tenant_id AND request.id=other.request_id
               WHERE other.tenant_id=oi.tenant_id AND request.order_id=oi.order_id
                 AND request.request_type='ORDER' AND request.status IN ('ACCEPTED','COMPLETED')
                 AND other.menu_item_id=oi.menu_item_id AND other.name=oi.name
                 AND other.quantity=oi.quantity AND other.variant=oi.variant
                 AND other.modifiers=oi.modifiers AND other.notes=oi.notes)=1;
    END LOOP;

    PERFORM set_config('app.tenant_id', '', true);
END $$;

ALTER TABLE order_items
    ADD CONSTRAINT order_items_qr_request_line_fk
    FOREIGN KEY (tenant_id, qr_request_line_id)
    REFERENCES qr_request_lines(tenant_id, id);

CREATE UNIQUE INDEX order_items_qr_request_line_unique
    ON order_items(tenant_id, qr_request_line_id)
    WHERE qr_request_line_id IS NOT NULL;

ALTER TABLE qr_request_lines
    ADD COLUMN declined_quantity integer NOT NULL DEFAULT 0
        CHECK (declined_quantity BETWEEN 0 AND quantity),
    ADD COLUMN decline_reason text NOT NULL DEFAULT '';
