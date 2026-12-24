package com.restaurant.pos;

import java.math.BigDecimal;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Currency;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

@Service
public class CatalogService {
    private final TenantJdbc db;
    private final AuthService auth;
    private final PasswordEncoder passwords;
    private final DayEndEmailService dayEndEmail;
    private final FixedTableQrService fixedTableQr;
    public CatalogService(TenantJdbc db, AuthService auth, PasswordEncoder passwords) { this(db, auth, passwords, null, null); }
    @Autowired
    public CatalogService(TenantJdbc db, AuthService auth, PasswordEncoder passwords, DayEndEmailService dayEndEmail, FixedTableQrService fixedTableQr) {
        this.db = db; this.auth = auth; this.passwords = passwords; this.dayEndEmail = dayEndEmail; this.fixedTableQr = fixedTableQr;
    }

    public Map<String, Object> catalog(Actor actor, UUID outletId) {
        if (!actor.can("ORDER") && !actor.can("BILL") && !actor.can("KITCHEN") && !actor.can("PRINT") && !actor.can("QR_REQUESTS")) {
            throw new ApiException(403, "You do not have permission to view this catalog.");
        }
        return db.tx(actor, () -> catalogInside(actor, outletId));
    }
    private Map<String, Object> catalogInside(Actor actor, UUID outletId) {
        db.outlet(actor, outletId);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("ncDepartments", db.list("select id,outlet_id,name,active from nc_departments where tenant_id=? and outlet_id=? order by name,id", actor.tenantId(), outletId));
        result.put("stewards", db.list("select s.id,s.branch_id,s.name,s.active from stewards s join outlets o on o.tenant_id=s.tenant_id and o.branch_id=s.branch_id where s.tenant_id=? and o.id=? order by s.name,s.id", actor.tenantId(), outletId));
        Map<String,Object> catalogOutlet = db.one("select o.*,b.name as branch_name,b.payment_methods as branch_payment_methods from outlets o join branches b on b.tenant_id=o.tenant_id and b.id=o.branch_id where o.tenant_id=? and o.id=?", actor.tenantId(), outletId);
        catalogOutlet.put("payment_methods", catalogOutlet.remove("branch_payment_methods"));
        Map<String,String> methodLabels = new LinkedHashMap<>();
        for (Map<String,Object> method : paymentMethods(actor)) methodLabels.put((String)method.get("code"), (String)method.get("name"));
        catalogOutlet.put("payment_method_labels", methodLabels);
        result.put("outlet", catalogOutlet);
        result.put("groups", db.list("select id,outlet_id,name from menu_groups where tenant_id=? and outlet_id=? order by name,id", actor.tenantId(), outletId));
        result.put("categories", db.list("""
                select c.*,(select image.entity_id from menu_images image where image.tenant_id=c.tenant_id and image.outlet_id=c.outlet_id and image.entity_type='CATEGORY' and image.entity_id=c.id) as image_id,
                (select array_agg(cg.group_id order by (cg.group_id=c.group_id) desc,cg.group_id) from category_menu_groups cg where (cg.tenant_id,cg.outlet_id,cg.category_id)=(c.tenant_id,c.outlet_id,c.id)) as group_ids
                from categories c where c.tenant_id=? and c.outlet_id=? order by c.sort_order,c.name
                """, actor.tenantId(), outletId));
        result.put("items", db.list("""
                select m.id,m.tenant_id,m.outlet_id,m.category_id,m.name,m.description,m.price,m.tax_rate,m.available,
                m.variants,m.modifiers,m.unit_id,m.tax_id,(select image.entity_id from menu_images image where image.tenant_id=m.tenant_id and image.outlet_id=m.outlet_id and image.entity_type='ITEM' and image.entity_id=m.id) as image_id,
                (select array_agg(mc.category_id order by (mc.category_id=m.category_id) desc,mc.category_id) from menu_item_categories mc where mc.tenant_id=m.tenant_id and mc.outlet_id=m.outlet_id and mc.menu_item_id=m.id) as category_ids
                from menu_items m where m.tenant_id=? and m.outlet_id=? order by m.name
                """, actor.tenantId(), outletId));
        result.put("units", db.list("select id,outlet_id,name from menu_units where tenant_id=? and outlet_id=? order by name", actor.tenantId(), outletId));
        result.put("taxes", db.list("select id,outlet_id,name,rate from menu_taxes where tenant_id=? and outlet_id=? order by name", actor.tenantId(), outletId));
        List<Map<String, Object>> tables = db.list("""
                select t.*,
                  (select o.id from orders o where o.tenant_id=t.tenant_id and o.outlet_id=t.outlet_id and o.table_id=t.id and o.status in ('OPEN','BILL_PENDING') order by o.created_at desc,o.id desc limit 1) as active_order_id,
                  (select o.status from orders o where o.tenant_id=t.tenant_id and o.outlet_id=t.outlet_id and o.table_id=t.id and o.status in ('OPEN','BILL_PENDING') order by o.created_at desc,o.id desc limit 1) as order_status,
                  (select count(*) from orders o where o.tenant_id=t.tenant_id and o.outlet_id=t.outlet_id and o.table_id=t.id and o.status in ('OPEN','BILL_PENDING')) as active_order_count
                from restaurant_tables t where t.tenant_id=? and t.outlet_id=?
                order by t.section_order, t.section, t.sort_order,
                  regexp_replace(t.name, '[0-9]+$', ''),
                  coalesce(nullif(substring(t.name from '([0-9]+)$'), '')::integer, 0), t.name
                """, actor.tenantId(), outletId);
        Map<String, List<Map<String, Object>>> pendingBillsByTable = new HashMap<>();
        for (Map<String, Object> bill : db.list("""
                select o.table_id, b.id, b.number as bill_number, b.status, b.total,
                  b.total
                    - coalesce((select sum(p.amount) from payments p where p.tenant_id=b.tenant_id and p.bill_id=b.id and p.reversed_at is null),0)
                    - coalesce((select sum(x.delta) from bill_adjustments x where x.tenant_id=b.tenant_id and x.bill_id=b.id),0) as balance_due
                from bills b
                join orders o on o.tenant_id=b.tenant_id and o.outlet_id=b.outlet_id and o.id=b.order_id
                where b.tenant_id=? and b.outlet_id=? and o.table_id is not null
                  and (b.status='OPEN' or (b.status='PAID' and
                    b.total
                      - coalesce((select sum(p.amount) from payments p where p.tenant_id=b.tenant_id and p.bill_id=b.id and p.reversed_at is null),0)
                      - coalesce((select sum(x.delta) from bill_adjustments x where x.tenant_id=b.tenant_id and x.bill_id=b.id),0) > 0.005))
                order by o.table_id, b.created_at, b.number
                """, actor.tenantId(), outletId)) {
            Object tableId = bill.remove("table_id");
            pendingBillsByTable.computeIfAbsent(String.valueOf(tableId), ignored -> new ArrayList<>()).add(bill);
        }
        for (Map<String, Object> table : tables) {
            table.put("pending_bills", pendingBillsByTable.getOrDefault(String.valueOf(table.get("id")), List.of()));
        }
        result.put("tables", tables);
        result.put("printers", db.list("select * from printers where tenant_id=? and outlet_id=? order by name", actor.tenantId(), outletId));
        result.put("routes", db.list("select r.*,c.name as category_name,p.name as printer_name from category_routes r join categories c on c.tenant_id=r.tenant_id and c.outlet_id=r.outlet_id and c.id=r.category_id join printers p on p.tenant_id=r.tenant_id and p.outlet_id=r.outlet_id and p.id=r.printer_id where r.tenant_id=? and r.outlet_id=? order by c.sort_order,c.name", actor.tenantId(), outletId));
        return result;
    }

    public Map<String, Object> settings(Actor actor) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            List<Map<String, Object>> outlets = auth.accessibleOutlets(actor);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("tenant", db.one("select id,slug,name,receipt_address,tax_number,phone,receipt_footer,round_off_enabled,cover_charges_enabled from tenants where id=?", actor.tenantId()));
            result.put("branches", db.list("select b.* from branches b where b.tenant_id=? and (?='OWNER' or exists (select 1 from outlets o join user_outlets u on u.tenant_id=o.tenant_id and u.outlet_id=o.id and u.user_id=? where o.tenant_id=b.tenant_id and o.branch_id=b.id)) order by b.name", actor.tenantId(), actor.role(), actor.userId()));
            result.put("outlets", outlets);
            result.put("paymentMethods", paymentMethods(actor));
            result.put("branchPrintPolicies", db.list("""
                    select p.branch_id,p.kot_on_send,p.nc_kot_on_send,p.bill_before_payment,p.receipt_after_settlement
                    from branch_print_policies p
                    where p.tenant_id=? and (?='OWNER' or exists (
                      select 1 from outlets o join user_outlets u on u.tenant_id=o.tenant_id and u.outlet_id=o.id
                      where o.tenant_id=p.tenant_id and o.branch_id=p.branch_id and u.user_id=?))
                    """, actor.tenantId(), actor.role(), actor.userId()));
            result.put("users", visibleUsers(actor));
            Map<String, List<String>> rolePermissions = new LinkedHashMap<>();
            for (String role : List.of("OWNER", "MANAGER", "CASHIER", "WAITER", "KITCHEN", "ACCOUNTANT")) {
                rolePermissions.put(role, Actor.rolePermissions(role));
            }
            result.put("rolePermissions", rolePermissions);
            result.put("permissionCatalog", Actor.assignablePermissions());
            for (String kind : List.of("groups", "categories", "items", "tables", "printers", "routes", "units", "taxes", "ncDepartments")) result.put(kind, new ArrayList<Map<String, Object>>());
            result.put("stewards", db.list("select s.id,s.branch_id,s.name,s.active from stewards s where s.tenant_id=? and exists (select 1 from outlets o where o.tenant_id=s.tenant_id and o.branch_id=s.branch_id) and (?='OWNER' or not exists (select 1 from outlets o where o.tenant_id=s.tenant_id and o.branch_id=s.branch_id and not exists (select 1 from user_outlets u where u.tenant_id=o.tenant_id and u.outlet_id=o.id and u.user_id=?))) order by s.branch_id,s.name,s.id", actor.tenantId(), actor.role(), actor.userId()));
            for (Map<String, Object> outlet : outlets) {
                Map<String, Object> catalog = catalogInside(actor, UUID.fromString(outlet.get("id").toString()));
                for (String kind : List.of("groups", "categories", "items", "tables", "printers", "routes", "units", "taxes", "ncDepartments")) {
                    @SuppressWarnings("unchecked") List<Map<String, Object>> target = (List<Map<String, Object>>) result.get(kind);
                    @SuppressWarnings("unchecked") List<Map<String, Object>> rows = (List<Map<String, Object>>) catalog.get(kind);
                    target.addAll(rows);
                }
            }
            if ("OWNER".equals(actor.role())) {
                result.put("emailConfigured", dayEndEmail.emailConfigured());
                result.put("platformContactEmail", db.one("select email from platform_contact where singleton").get("email"));
                result.put("dayEndEmailSettings", db.list("""
                        select b.id as branch_id,b.name as branch_name,coalesce(s.recipients,'[]'::jsonb) as recipients,
                          coalesce(s.scheduled,false) as scheduled,coalesce(s.start_time,time '21:00') as start_time,
                          coalesce(s.end_time,time '13:00') as end_time
                        from branches b left join day_end_email_settings s on s.tenant_id=b.tenant_id and s.branch_id=b.id
                        where b.tenant_id=? order by b.name,b.id
                        """, actor.tenantId()));
                result.put("dayEndEmailDeliveries", db.list("""
                        select d.branch_id,b.name as branch_name,d.start_date,d.end_date,d.start_at,d.end_at,d.trigger,d.status,d.attempts,d.started_at,d.sent_at,d.last_error
                        from day_end_email_deliveries d join branches b on b.tenant_id=d.tenant_id and b.id=d.branch_id
                        where d.tenant_id=? order by d.start_date desc,d.end_date desc,d.started_at desc limit 30
                        """, actor.tenantId()));
            } else {
                result.put("emailConfigured", false);
                result.put("platformContactEmail", "");
                result.put("dayEndEmailSettings", List.of());
                result.put("dayEndEmailDeliveries", List.of());
            }
            return result;
        });
    }

    public Map<String,Object> paymentQrTargets(Actor actor) {
        actor.require("BILL");
        return db.tx(actor, () -> {
            List<Map<String,Object>> rows = db.list(
                    "select target from tenant_payment_qr_targets where tenant_id=? and method_code='UPI'", actor.tenantId());
            return Map.of("upiId", rows.isEmpty() ? "" : rows.getFirst().get("target"));
        });
    }

    public Map<String,Object> printPolicy(Actor actor, UUID branchId, CatalogDtos.PrintPolicy input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            db.one("select id from branches where tenant_id=? and id=?", actor.tenantId(), branchId);
            if (!"OWNER".equals(actor.role()) && !db.list("""
                    select o.id from outlets o
                    where o.tenant_id=? and o.branch_id=? and not exists (
                      select 1 from user_outlets u where u.tenant_id=o.tenant_id and u.outlet_id=o.id and u.user_id=?)
                    limit 1
                    """, actor.tenantId(), branchId, actor.userId()).isEmpty()) {
                throw new ApiException(403, "Branch-wide print settings require access to every outlet in the branch.");
            }
            db.update("""
                    insert into branch_print_policies(tenant_id,branch_id,kot_on_send,nc_kot_on_send,bill_before_payment,receipt_after_settlement,updated_at)
                    values(?,?,?,?,?,?,now())
                    on conflict(tenant_id,branch_id) do update set kot_on_send=excluded.kot_on_send,
                      nc_kot_on_send=excluded.nc_kot_on_send,bill_before_payment=excluded.bill_before_payment,
                      receipt_after_settlement=excluded.receipt_after_settlement,updated_at=now()
                    """, actor.tenantId(), branchId, input.kotOnSend(), input.ncKotOnSend(), input.billBeforePayment(), input.receiptAfterSettlement());
            db.audit(actor, null, "PRINT_POLICY_UPDATE", "BRANCH", branchId, "", Map.of(
                    "kotOnSend", input.kotOnSend(), "ncKotOnSend", input.ncKotOnSend(),
                    "billBeforePayment", input.billBeforePayment(), "receiptAfterSettlement", input.receiptAfterSettlement()));
            return db.one("select branch_id,kot_on_send,nc_kot_on_send,bill_before_payment,receipt_after_settlement from branch_print_policies where tenant_id=? and branch_id=?",
                    actor.tenantId(), branchId);
        });
    }

    public Map<String, Object> deleteMaster(Actor actor, String kind, UUID id, UUID outletId, UUID branchId) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            String table = switch (kind) {
                case "groups" -> "menu_groups";
                case "categories" -> "categories";
                case "items" -> "menu_items";
                case "tables" -> "restaurant_tables";
                case "units" -> "menu_units";
                case "taxes" -> "menu_taxes";
                case "stewards" -> "stewards";
                case "nc-departments" -> "nc_departments";
                default -> throw new ApiException(404, "Master not found.");
            };
            int removed;
            if ("stewards".equals(kind)) {
                if (branchId == null) throw new ApiException(400, "Select a branch to manage this steward.");
                db.one("select id from branches where tenant_id=? and id=?", actor.tenantId(), branchId);
                if (!"OWNER".equals(actor.role()) && !db.list("select o.id from outlets o where o.tenant_id=? and o.branch_id=? and not exists (select 1 from user_outlets u where u.tenant_id=o.tenant_id and u.outlet_id=o.id and u.user_id=?) limit 1", actor.tenantId(), branchId, actor.userId()).isEmpty())
                    throw new ApiException(403, "Branch-wide stewards require access to every outlet in the branch.");
                removed = db.update("delete from stewards where tenant_id=? and branch_id=? and id=?", actor.tenantId(), branchId, id);
            } else {
                if (outletId == null) throw new ApiException(400, "Select an outlet to manage this master.");
                db.outlet(actor, outletId);
                if ("items".equals(kind)) db.update("delete from menu_images where tenant_id=? and outlet_id=? and entity_type='ITEM' and entity_id=?",actor.tenantId(),outletId,id);
                if ("categories".equals(kind)) db.update("delete from menu_images where tenant_id=? and outlet_id=? and entity_type='CATEGORY' and entity_id=?",actor.tenantId(),outletId,id);
                removed = db.update("delete from " + table + " where tenant_id=? and outlet_id=? and id=?", actor.tenantId(), outletId, id);
            }
            if (removed == 0) throw new ApiException(404, "Master not found in the selected scope.");
            db.audit(actor, "stewards".equals(kind) ? null : outletId, "MASTER_DELETE", table.toUpperCase(Locale.ROOT), id, "", kind.equals("stewards") ? Map.of("branch_id", branchId) : Map.of());
            return Map.of("ok", true);
        });
    }

    public Map<String, Object> deleteBranch(Actor actor, UUID id) {
        actor.require("SETTINGS"); owner(actor);
        return db.tx(actor, () -> {
            if (db.list("select id from branches where tenant_id=? and id=? for update", actor.tenantId(), id).isEmpty())
                throw new ApiException(404, "Branch not found.");
            if (!db.list("select id from outlets where tenant_id=? and branch_id=? limit 1", actor.tenantId(), id).isEmpty())
                throw new ApiException(409, "Delete or move this branch's outlets before deleting the branch.");
            if (!db.list("select 1 from branch_bill_counters where tenant_id=? and branch_id=? limit 1", actor.tenantId(), id).isEmpty()
                    || !db.list("select 1 from print_pcs where tenant_id=? and branch_id=? limit 1", actor.tenantId(), id).isEmpty()
                    || !db.list("select 1 from print_pc_pairings where tenant_id=? and branch_id=? limit 1", actor.tenantId(), id).isEmpty())
                throw new ApiException(409, "This branch has billing or printer history and cannot be deleted.");
            db.update("delete from branches where tenant_id=? and id=?", actor.tenantId(), id);
            db.audit(actor, null, "BRANCH_DELETE", "BRANCH", id, "", Map.of());
            return Map.of("ok", true);
        });
    }

    public Map<String, Object> deleteOutlet(Actor actor, UUID id) {
        actor.require("SETTINGS"); owner(actor);
        return db.tx(actor, () -> {
            Map<String,Object> outlet = db.one("select id from outlets where tenant_id=? and id=? for update", actor.tenantId(), id);
            for (String table : new String[]{"orders", "kots", "bills", "print_jobs"}) {
                if (!db.list("select 1 from " + table + " where tenant_id=? and outlet_id=? limit 1", actor.tenantId(), id).isEmpty())
                    throw new ApiException(409, "This outlet has order, bill, kitchen, or print history and cannot be deleted.");
            }
            db.update("delete from category_routes where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from branch_printer_settings where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from menu_images where tenant_id=? and outlet_id=?",actor.tenantId(),id);
            db.update("delete from menu_items where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from categories where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from menu_groups where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from restaurant_tables where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from printers where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from menu_units where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from menu_taxes where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from nc_departments where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from document_counters where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("update audit_log set outlet_id=null where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from user_outlets where tenant_id=? and outlet_id=?", actor.tenantId(), id);
            db.update("delete from outlets where tenant_id=? and id=?", actor.tenantId(), id);
            db.audit(actor, null, "OUTLET_DELETE", "OUTLET", id, "", outlet);
            return Map.of("ok", true);
        });
    }

    private List<Map<String, Object>> visibleUsers(Actor actor) {
        return db.list("select u.id,u.tenant_id,u.name,u.email,u.role,u.active,u.created_at,u.permitted_actions,u.discount_limit_percent,u.discount_limit_type,u.discount_limit_value,coalesce((select jsonb_agg(x.outlet_id order by x.outlet_id) from user_outlets x where x.tenant_id=u.tenant_id and x.user_id=u.id),'[]'::jsonb) as outlet_ids from users u where u.tenant_id=? and (?='OWNER' or (u.role<>'OWNER' and exists (select 1 from user_outlets x where x.tenant_id=u.tenant_id and x.user_id=u.id) and not exists (select 1 from user_outlets x where x.tenant_id=u.tenant_id and x.user_id=u.id and not exists (select 1 from user_outlets mine where mine.tenant_id=x.tenant_id and mine.user_id=? and mine.outlet_id=x.outlet_id)))) order by u.name",
                actor.tenantId(), actor.role(), actor.userId());
    }
    private Map<String, Object> user(Actor actor, UUID id) {
        return db.one("select u.id,u.tenant_id,u.name,u.email,u.role,u.active,u.created_at,u.permitted_actions,u.discount_limit_percent,u.discount_limit_type,u.discount_limit_value,coalesce((select jsonb_agg(x.outlet_id order by x.outlet_id) from user_outlets x where x.tenant_id=u.tenant_id and x.user_id=u.id),'[]'::jsonb) as outlet_ids from users u where u.tenant_id=? and u.id=?", actor.tenantId(), id);
    }

    public Map<String, Object> business(Actor actor, CatalogDtos.Business input) {
        actor.require("SETTINGS"); owner(actor);
        if (input.coverChargesEnabled() != null)
            throw new ApiException(403, "Only platform administrators can change Cover Charges.");
        return db.tx(actor, () -> {
            db.update("update tenants set name=?,receipt_address=?,tax_number=?,phone=?,receipt_footer=?,round_off_enabled=coalesce(?,round_off_enabled) where id=?",
                    input.name().strip(), input.receiptAddress().strip(), input.taxNumber().strip(), input.phone().strip(), input.receiptFooter().strip(), input.roundOffEnabled(), actor.tenantId());
            db.audit(actor, null, "BUSINESS_UPDATE", "TENANT", actor.tenantId(), "", Map.of());
            return db.one("select * from tenants where id=?", actor.tenantId());
        });
    }
    public Map<String, Object> branch(Actor actor, CatalogDtos.Branch input) {
        actor.require("SETTINGS"); owner(actor);
        return db.tx(actor, () -> {
            UUID id = UUID.randomUUID();
            var subscription = db.one("select subscription_max_branches from tenants where id=? for update", actor.tenantId());
            if (subscription.get("subscription_max_branches") instanceof Number limit) {
                Long existing = db.jdbc().queryForObject("select count(*) from branches where tenant_id=?", Long.class, actor.tenantId());
                if (existing >= limit.longValue()) throw new ApiException(422, "This subscription has reached its branch limit.");
            }
            db.update("insert into branches(id,tenant_id,name,address) values (?,?,?,?)", id, actor.tenantId(), input.name().strip(), input.address().strip());
            db.audit(actor, null, "BRANCH_CREATE", "BRANCH", id, "", Map.of());
            return db.one("select * from branches where tenant_id=? and id=?", actor.tenantId(), id);
        });
    }
    public Map<String, Object> updateBranch(Actor actor, UUID id, CatalogDtos.Branch input) {
        actor.require("SETTINGS"); owner(actor);
        return db.tx(actor, () -> {
            Map<String, Object> branch = db.one("""
                    update branches set name=?, address=? where tenant_id=? and id=?
                    returning id, name, address
                    """, input.name().strip(), input.address().strip(), actor.tenantId(), id);
            db.audit(actor, null, "BRANCH_UPDATE", "BRANCH", id, "", Map.of());
            return branch;
        });
    }

    public Map<String, Object> updatePrices(Actor actor, CatalogDtos.OutletPrices input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            Set<UUID> seen = new HashSet<>();
            int changed = 0;
            for (var change : input.changes()) {
                if (!seen.add(change.itemId())) throw new ApiException(422, "Each menu item can appear only once.");
                var current = db.one("""
                        select price,available,name,coalesce((select sum((m->>'price')::numeric)
                            from jsonb_array_elements(modifiers) m),0) as extras
                        from menu_items where tenant_id=? and outlet_id=? and id=? for update
                        """, actor.tenantId(), input.outletId(), change.itemId());
                BigDecimal price = (BigDecimal) current.get("price");
                boolean available = Boolean.TRUE.equals(current.get("available"));
                boolean changesPrice = change.price() != null;
                boolean changesAvailability = change.available() != null;
                if (changesPrice != (change.expectedPrice() != null) || changesAvailability != (change.expectedAvailable() != null) || (!changesPrice && !changesAvailability))
                    throw new ApiException(422,"For each selected item, provide both the current and new value for every field being changed.");
                boolean priceConflict=changesPrice && price.compareTo(change.expectedPrice()) != 0;
                boolean availabilityConflict=changesAvailability && available != change.expectedAvailable();
                if (priceConflict || availabilityConflict) {
                    // Price-only requests can be retried safely after a lost response.
                    // Availability changes must still reject stale state to avoid
                    // silently overwriting an operator's newer availability choice.
                    boolean alreadyApplied=changesPrice && !changesAvailability
                            && price.compareTo(change.price()) == 0;
                    if (alreadyApplied) continue;
                    if (priceConflict) throw new ApiException(409, "Price changed for " + current.get("name") + ". Refresh and preview prices again.");
                    throw new ApiException(409,"Availability changed for " + current.get("name") + ". Refresh and apply your change again.");
                }
                BigDecimal nextPrice = changesPrice ? change.price() : price;
                boolean nextAvailable = changesAvailability ? change.available() : available;
                if (changesPrice && nextPrice.add((BigDecimal) current.get("extras")).compareTo(new BigDecimal("9999999999.99")) > 0) {
                    throw new ApiException(422, "Base price plus modifiers is too high for " + current.get("name") + ".");
                }
                if(price.compareTo(nextPrice)!=0 || available!=nextAvailable) {
                    db.update("update menu_items set price=?,available=? where tenant_id=? and outlet_id=? and id=?",
                            nextPrice,nextAvailable,actor.tenantId(),input.outletId(),change.itemId());
                    String event=changesPrice && changesAvailability ? "ITEM_MASTER_UPDATE" : changesPrice ? "ITEM_PRICE_UPDATE" : "ITEM_AVAILABILITY_UPDATE";
                    db.audit(actor,input.outletId(),event,"MENU_ITEM",change.itemId(),"",
                            Map.of("oldPrice",price,"newPrice",nextPrice,"oldAvailable",available,"newAvailable",nextAvailable));
                    changed++;
                }
            }
            return Map.of("updated", changed);
        });
    }

    public Map<String, Object> outlet(Actor actor, UUID id, CatalogDtos.Outlet input) {
        actor.require("SETTINGS");
        unique(input.serviceModes(), "service modes");
        ZoneId.of(input.timezone()); Currency.getInstance(input.currency());
        if (!"INR".equals(input.currency())) throw new ApiException(422, "This restaurant edition currently supports INR only.");
        if (id == null) owner(actor);
        return db.tx(actor, () -> {
            UUID saved = id == null ? UUID.randomUUID() : id;
            if ("OWNER".equals(actor.role())) db.one("select id from tenants where id=? for update", actor.tenantId());
            Map<String, Object> previous = null;
            if (id != null) {
                previous = lockOutlet(actor, id);
                if (!input.branchId().toString().equals(previous.get("branch_id"))) {
                    if (!"OWNER".equals(actor.role())) throw new ApiException(403, "Only an owner can move an outlet between branches.");
                    if (!db.list("""
                            select u.id from user_outlets a join users u on u.tenant_id=a.tenant_id and u.id=a.user_id
                            where a.tenant_id=? and a.outlet_id=? and u.role<>'OWNER' limit 1
                            """, actor.tenantId(), id).isEmpty()) {
                        throw new ApiException(409, "Remove branch user assignments from this outlet before moving it.");
                    }
                }
                List<Map<String, Object>> active = db.list("select service_mode from orders where tenant_id=? and outlet_id=? and status in ('DRAFT','OPEN','BILL_PENDING')", actor.tenantId(), id);
                for (Map<String, Object> order : active) if (!input.serviceModes().contains(order.get("service_mode"))) throw new ApiException(409, "A service mode cannot be removed while it has active orders.");
                if (!active.isEmpty() && (!input.currency().equals(previous.get("currency"))
                        || !input.timezone().equals(previous.get("timezone")))) {
                    throw new ApiException(409, "Finish active orders before changing currency or timezone.");
                }
            }
            db.one("select id from branches where tenant_id=? and id=?", actor.tenantId(), input.branchId());
            if (id == null) {
                db.update("insert into outlets(id,tenant_id,branch_id,name,service_modes,currency,timezone) values (?,?,?,?,?::text[],?,?)",
                        saved, actor.tenantId(), input.branchId(), input.name().strip(), textArray(input.serviceModes()), input.currency(), input.timezone());
            } else {
                db.update("update outlets set branch_id=?,name=?,service_modes=?::text[],currency=?,timezone=? where tenant_id=? and id=?",
                        input.branchId(), input.name().strip(), textArray(input.serviceModes()), input.currency(), input.timezone(), actor.tenantId(), id);
            }
            db.audit(actor, saved, id == null ? "OUTLET_CREATE" : "OUTLET_UPDATE", "OUTLET", saved, "", Map.of());
            return db.one("select * from outlets where tenant_id=? and id=?", actor.tenantId(), saved);
        });
    }

    public Map<String,Object> createPaymentMethod(Actor actor, CatalogDtos.PaymentMethod input) {
        actor.require("SETTINGS"); owner(actor);
        String name = input.name().strip().replaceAll("\\s+", " ");
        String code = name.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]+", "_").replaceAll("^_+|_+$", "");
        if (code.length() < 2 || code.length() > 30 || !code.matches("[A-Z][A-Z0-9_]*")) throw new ApiException(422, "Use a payment name that forms a 2–30 character code, such as Google Pay or NEFT.");
        if (Set.of("CASH", "CARD", "UPI").contains(code)) throw new ApiException(409, "Cash, Card and UPI are already available as built-in methods.");
        return db.tx(actor, () -> {
            if (!db.list("select id from payment_method_masters where tenant_id=? and (code=? or lower(name)=lower(?))", actor.tenantId(), code, name).isEmpty()) throw new ApiException(409, "That payment method already exists.");
            UUID id = UUID.randomUUID();
            int inserted = db.update("insert into payment_method_masters(id,tenant_id,code,name) values(?,?,?,?) on conflict do nothing", id, actor.tenantId(), code, name);
            if (inserted == 0) throw new ApiException(409, "That payment method already exists.");
            db.audit(actor, null, "PAYMENT_METHOD_CREATE", "PAYMENT_METHOD", id, "", Map.of("code", code, "name", name));
            return Map.of("id", id, "code", code, "name", name);
        });
    }

    public Map<String,Object> branchPaymentMethods(Actor actor, UUID branchId, CatalogDtos.BranchPaymentMethods input) {
        actor.require("SETTINGS"); owner(actor);
        unique(input.paymentMethods(), "payment methods");
        return db.tx(actor, () -> {
            db.one("select id from branches where tenant_id=? and id=? for update", actor.tenantId(), branchId);
            for (Map<String,Object> outlet : db.list("select id from outlets where tenant_id=? and branch_id=? order by id", actor.tenantId(), branchId)) {
                db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))", actor.tenantId()+":operations:"+outlet.get("id"));
            }
            if (!db.list("select o.id from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=? and x.branch_id=? and o.status in ('DRAFT','OPEN','BILL_PENDING') limit 1", actor.tenantId(), branchId).isEmpty()) throw new ApiException(409, "Finish active orders in this branch before changing its accepted payment methods.");
            Set<String> allowed = new HashSet<>(Set.of("CASH", "CARD", "UPI"));
            for (Map<String,Object> row : paymentMethods(actor)) allowed.add((String) row.get("code"));
            if (!allowed.containsAll(input.paymentMethods())) throw new ApiException(422, "Choose only built-in or configured payment methods.");
            db.update("update branches set payment_methods=?::text[] where tenant_id=? and id=?", textArray(input.paymentMethods()), actor.tenantId(), branchId);
            db.audit(actor, null, "BRANCH_PAYMENT_METHODS_UPDATE", "BRANCH", branchId, "", Map.of("paymentMethods", input.paymentMethods()));
            return db.one("select id,name,address,payment_methods from branches where tenant_id=? and id=?", actor.tenantId(), branchId);
        });
    }

    private List<Map<String,Object>> paymentMethods(Actor actor) {
        List<Map<String,Object>> methods = new ArrayList<>();
        methods.add(Map.of("code", "CASH", "name", "Cash", "built_in", true));
        methods.add(Map.of("code", "CARD", "name", "Card", "built_in", true));
        methods.add(Map.of("code", "UPI", "name", "UPI", "built_in", true));
        methods.addAll(db.list("select code,name,false as built_in from payment_method_masters where tenant_id=? order by name,code", actor.tenantId()));
        return methods;
    }

    public Map<String, Object> createUser(Actor actor, CatalogDtos.CreateUser input) {
        actor.require("USERS"); owner(actor);
        if ("OWNER".equals(input.role())) throw new ApiException(422, "Choose a branch role for the new login.");
        AuthService.validatePassword(input.password());
        String hash = passwords.encode(input.password());
        return db.tx(actor, () -> {
            // Serialize account creation with other membership changes and subscription updates.
            var subscription = db.one("select subscription_max_users from tenants where id=? for update", actor.tenantId());
            if (subscription.get("subscription_max_users") instanceof Number limit) {
                Long existing = db.jdbc().queryForObject("select count(*) from users where tenant_id=?", Long.class, actor.tenantId());
                if (existing >= limit.longValue()) throw new ApiException(422, "This subscription allows " + limit + " user accounts. Ask the platform administrator to increase the limit.");
            }
            validateAssignments(actor, input.role(), input.outletIds(), input.permissions());
            UUID id = UUID.randomUUID();
            String discountLimitType=discountLimitType(input.discountLimitType(),input.discountLimitPercent());
            BigDecimal discountLimitValue=discountLimitValue(input.discountLimitValue(),input.discountLimitPercent(),input.discountLimitType());
            validateDiscountLimit(discountLimitType,discountLimitValue);
            BigDecimal legacyPercent="PERCENT".equals(discountLimitType)?discountLimitValue:BigDecimal.ZERO;
            db.update("insert into users(id,tenant_id,name,email,password_hash,role,permitted_actions,discount_limit_percent,discount_limit_type,discount_limit_value) values (?,?,?,?,?,?,?::text[],?,?,?)",
                    id, actor.tenantId(), input.name().strip(), AuthService.normalizeEmail(input.email()), hash, input.role(), input.permissions() == null ? null : textArray(input.permissions()),legacyPercent,discountLimitType,discountLimitValue);
            assign(actor, id, input.outletIds());
            db.audit(actor, null, "USER_CREATE", "USER", id, "", Map.of("role", input.role(), "outletIds", input.outletIds()));
            return user(actor, id);
        });
    }
    public Map<String, Object> updateUser(Actor actor, UUID id, CatalogDtos.UpdateUser input) {
        actor.require("USERS"); owner(actor);
        return db.tx(actor, () -> {
            db.one("select id from tenants where id=? for update", actor.tenantId());
            Map<String, Object> before = db.one("select id,role,active from users where tenant_id=? and id=? for update", actor.tenantId(), id);
            validateAssignments(actor, input.role(), input.outletIds(), input.permissions());
            String discountLimitType=discountLimitType(input.discountLimitType(),input.discountLimitPercent());
            BigDecimal discountLimitValue=discountLimitValue(input.discountLimitValue(),input.discountLimitPercent(),input.discountLimitType());
            validateDiscountLimit(discountLimitType,discountLimitValue);
            BigDecimal legacyPercent="PERCENT".equals(discountLimitType)?discountLimitValue:BigDecimal.ZERO;
            if ("OWNER".equals(input.role()) && !"OWNER".equals(before.get("role"))) {
                throw new ApiException(422, "A branch login cannot be promoted to property owner.");
            }
            List<UUID> oldAssignments = db.list("select outlet_id from user_outlets where tenant_id=? and user_id=?", actor.tenantId(), id).stream().map(row -> UUID.fromString(row.get("outlet_id").toString())).toList();
            if (actor.userId().equals(id) && (!input.role().equals(before.get("role")) || !input.active()
                    || !new HashSet<>(oldAssignments).equals(new HashSet<>(input.outletIds())))) {
                throw new ApiException(409, "You cannot change your own role, access or active status.");
            }
            if ("OWNER".equals(before.get("role")) && Boolean.TRUE.equals(before.get("active"))
                    && (!"OWNER".equals(input.role()) || !input.active())) {
                Number count = (Number) db.one("select count(*) as count from users where tenant_id=? and role='OWNER' and active=true", actor.tenantId()).get("count");
                if (count.longValue() <= 1) throw new ApiException(409, "At least one active owner is required.");
            }
            db.update("update users set name=?,email=?,role=?,active=?,permitted_actions=?::text[],discount_limit_percent=?,discount_limit_type=?,discount_limit_value=? where tenant_id=? and id=?",
                    input.name().strip(), AuthService.normalizeEmail(input.email()), input.role(), input.active(), input.permissions() == null ? null : textArray(input.permissions()), legacyPercent, discountLimitType, discountLimitValue, actor.tenantId(), id);
            db.update("delete from user_outlets where tenant_id=? and user_id=?", actor.tenantId(), id);
            assign(actor, id, input.outletIds());
            auth.revoke(actor.tenantId(), id);
            db.audit(actor, null, "USER_UPDATE", "USER", id, "All sessions revoked", Map.of("role", input.role(), "active", input.active(), "outletIds", input.outletIds()));
            return user(actor, id);
        });
    }
    private void validateAssignments(Actor actor, String role, List<UUID> outlets, List<String> permissions) {
        if (permissions != null && ("OWNER".equals(role) || !Actor.assignablePermissions().containsAll(permissions))) {
            throw new ApiException(422, "Choose supported permissions for this branch login.",
                    Map.of("permissions", "Choose permissions from the available staff permission list. Owner access and the internal print-agent permission cannot be assigned."));
        }
        if (permissions != null) unique(permissions, "permissions");
        if ("OWNER".equals(role)) owner(actor);
        unique(outlets, "outlet assignments");
        if (!"OWNER".equals(role) && outlets.isEmpty()) throw new ApiException(422, "Non-owner users need at least one assigned outlet.");
        Set<Object> branches = new HashSet<>();
        for (UUID id : outlets) {
            db.outlet(actor, id);
            branches.add(db.one("select branch_id from outlets where tenant_id=? and id=?", actor.tenantId(), id).get("branch_id"));
        }
        if (!"OWNER".equals(role) && branches.size() > 1) {
            throw new ApiException(422, "Assign outlets from one branch.", Map.of("outletIds", "Choose outlets in the same branch."));
        }
    }
    private String discountLimitType(String requested,BigDecimal legacyPercent) {
        if(requested!=null) return requested;
        return "PERCENT";
    }
    private BigDecimal discountLimitValue(BigDecimal requested,BigDecimal legacyPercent,String requestedType) {
        if(requested!=null) return requested;
        if(requestedType!=null) throw new ApiException(422,"Enter a value for this login’s discount limit.");
        return legacyPercent==null?BigDecimal.ZERO:legacyPercent;
    }
    private void validateDiscountLimit(String type,BigDecimal value) {
        if(type==null || !(type.equals("PERCENT") || type.equals("AMOUNT")) || value==null || value.compareTo(BigDecimal.ZERO)<0 || (type.equals("PERCENT") && value.compareTo(new BigDecimal("100"))>0))
            throw new ApiException(422,"Enter a discount limit of 0–100% or a non-negative amount.");
    }
    private void assign(Actor actor, UUID user, List<UUID> outlets) {
        for (UUID outlet : outlets) db.update("insert into user_outlets(tenant_id,user_id,outlet_id) values (?,?,?)", actor.tenantId(), user, outlet);
    }

    public Map<String, Object> group(Actor actor, UUID id, CatalogDtos.Group input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            String name = input.name().strip();
            UUID saved = id == null ? UUID.randomUUID() : id;
            if (!db.list("select id from menu_groups where tenant_id=? and outlet_id=? and lower(name)=lower(?) and id<>?",
                    actor.tenantId(), input.outletId(), name, saved).isEmpty()) {
                throw new ApiException(409, "This outlet already has a group with that name.", Map.of("name", "Use a different group name."));
            }
            Map<String,Object> group = id == null
                    ? db.one("insert into menu_groups(id,tenant_id,outlet_id,name) values (?,?,?,?) returning *",
                            saved, actor.tenantId(), input.outletId(), name)
                    : db.one("update menu_groups set name=? where tenant_id=? and outlet_id=? and id=? returning *",
                            name, actor.tenantId(), input.outletId(), saved);
            db.audit(actor, input.outletId(), id == null ? "MENU_GROUP_CREATE" : "MENU_GROUP_UPDATE", "MENU_GROUP", saved, "", Map.of());
            return group;
        });
    }

    private UUID defaultGroup(Actor actor, UUID outlet) {
        var groups = db.list("select id from menu_groups where tenant_id=? and outlet_id=? and lower(name)='general'",
                actor.tenantId(), outlet);
        Map<String,Object> group = groups.isEmpty() ? group(actor, null, new CatalogDtos.Group(outlet, "General")) : groups.get(0);
        return UUID.fromString(group.get("id").toString());
    }

    public Map<String, Object> category(Actor actor, UUID id, CatalogDtos.Category input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            UUID saved = id == null ? UUID.randomUUID() : id;
            Map<String,Object> previous = id == null ? Map.of() : entity(actor, "categories", id, input.outletId(), true);
            UUID groupId = input.groupId();
            if (groupId == null) {
                groupId = id == null ? defaultGroup(actor, input.outletId()) : UUID.fromString(previous.get("group_id").toString());
            }
            db.one("select id from menu_groups where tenant_id=? and outlet_id=? and id=?", actor.tenantId(), input.outletId(), groupId);
            List<UUID> groupIds=input.groupIds();
            if(groupIds==null) {
                groupIds=new ArrayList<>();
                if(id!=null) for(var row:db.list("select group_id from category_menu_groups where tenant_id=? and outlet_id=? and category_id=?",actor.tenantId(),input.outletId(),id))
                    groupIds.add(UUID.fromString(row.get("group_id").toString()));
                if(!groupIds.contains(groupId)) groupIds.add(groupId);
            }
            if(new HashSet<>(groupIds).size()!=groupIds.size() || !groupIds.contains(groupId))
                throw new ApiException(422,"Select the primary group and each additional group once.");
            for(UUID selected:groupIds) db.one("select id from menu_groups where tenant_id=? and outlet_id=? and id=?",actor.tenantId(),input.outletId(),selected);
            boolean available = input.available() != null ? input.available() : id == null || Boolean.TRUE.equals(previous.get("available"));
            if (id == null) db.update("insert into categories(id,tenant_id,outlet_id,name,department,sort_order,group_id,available) values (?,?,?,?,?,?,?,?)",
                    saved, actor.tenantId(), input.outletId(), input.name().strip(), input.department().strip(), input.sortOrder(), groupId, available);
            else {

                db.update("update categories set name=?,department=?,sort_order=?,group_id=?,available=? where tenant_id=? and outlet_id=? and id=?",
                        input.name().strip(), input.department().strip(), input.sortOrder(), groupId, available, actor.tenantId(), input.outletId(), id);
            }
            db.update("delete from category_menu_groups where tenant_id=? and outlet_id=? and category_id=?",actor.tenantId(),input.outletId(),saved);
            for(UUID selected:groupIds) db.update("insert into category_menu_groups(tenant_id,outlet_id,category_id,group_id) values(?,?,?,?)",actor.tenantId(),input.outletId(),saved,selected);
            db.audit(actor, input.outletId(), id == null ? "CATEGORY_CREATE" : "CATEGORY_UPDATE", "CATEGORY", saved, "", Map.of("available", available));
            return entity(actor, "categories", saved, input.outletId(), false);
        });
    }
    public Map<String, Object> item(Actor actor, UUID id, CatalogDtos.Item input) {
        actor.require("SETTINGS");
        List<Map<String, Object>> variants = options(input.variants()), modifiers = options(input.modifiers());
        BigDecimal highestBase = input.price();
        for (CatalogDtos.Option variant : input.variants()) highestBase = highestBase.max(variant.price());
        BigDecimal maxUnit = highestBase;
        for (CatalogDtos.Option modifier : input.modifiers()) maxUnit = maxUnit.add(modifier.price());
        if (maxUnit.compareTo(new BigDecimal("9999999999.99")) > 0) throw new ApiException(422, "Combined item and modifier price exceeds the supported amount.");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            List<UUID> categoryIds=input.categoryIds()==null?List.of(input.categoryId()):input.categoryIds();
            if(new HashSet<>(categoryIds).size()!=categoryIds.size() || !categoryIds.contains(input.categoryId()))
                throw new ApiException(422,"Choose unique categories and include the primary category.");
            for(UUID categoryId:categoryIds) entity(actor,"categories",categoryId,input.outletId(),false);
            if (input.unitId() != null) {
                db.one("select id from menu_units where tenant_id=? and outlet_id=? and id=?", actor.tenantId(), input.outletId(), input.unitId());
            }
            BigDecimal taxRate = input.taxId() == null ? input.taxRate() : (BigDecimal) db.one(
                    "select rate from menu_taxes where tenant_id=? and outlet_id=? and id=?",
                    actor.tenantId(), input.outletId(), input.taxId()).get("rate");
            UUID saved = id == null ? UUID.randomUUID() : id;
            if (id == null) db.update("insert into menu_items(id,tenant_id,outlet_id,category_id,name,description,price,tax_rate,available,variants,modifiers,unit_id,tax_id) values (?,?,?,?,?,?,?,?,?,?::jsonb,?::jsonb,?,?)",
                    saved, actor.tenantId(), input.outletId(), input.categoryId(), input.name().strip(), input.description().strip(), input.price(), taxRate, input.available(), db.json(variants), db.json(modifiers), input.unitId(), input.taxId());
            else {
                entity(actor, "menu_items", id, input.outletId(), true);
                db.update("update menu_items set category_id=?,name=?,description=?,price=?,tax_rate=?,available=?,variants=?::jsonb,modifiers=?::jsonb,unit_id=?,tax_id=? where tenant_id=? and outlet_id=? and id=?",
                        input.categoryId(), input.name().strip(), input.description().strip(), input.price(), taxRate, input.available(), db.json(variants), db.json(modifiers), input.unitId(), input.taxId(), actor.tenantId(), input.outletId(), id);
            }
            db.update("delete from menu_item_categories where tenant_id=? and outlet_id=? and menu_item_id=?",actor.tenantId(),input.outletId(),saved);
            for(UUID categoryId:categoryIds) db.update("insert into menu_item_categories(tenant_id,outlet_id,menu_item_id,category_id) values(?,?,?,?)",actor.tenantId(),input.outletId(),saved,categoryId);
            db.audit(actor, input.outletId(), id == null ? "ITEM_CREATE" : "ITEM_UPDATE", "MENU_ITEM", saved, "", Map.of("categoryIds",categoryIds));
            return entity(actor, "menu_items", saved, input.outletId(), false);
        });
    }
    static List<Map<String, Object>> options(List<CatalogDtos.Option> options) {
        Set<String> names = new HashSet<>();
        List<Map<String, Object>> normalized = new ArrayList<>();
        for (CatalogDtos.Option option : options) {
            String name = option.name().strip();
            if (name.isEmpty() || !names.add(name.toLowerCase(Locale.ROOT))) throw new ApiException(422, "Variant and modifier names must be nonblank and unique.");
            if (option.price() == null || option.price().signum() < 0 || option.price().scale() > 2
                    || option.price().compareTo(new BigDecimal("9999999999.99")) > 0) throw new ApiException(422, "Invalid variant or modifier price.");
            normalized.add(Map.of("name", name, "price", option.price()));
        }
        return normalized;
    }

    public Map<String, Object> table(Actor actor, UUID id, CatalogDtos.Table input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            UUID saved = id == null ? UUID.randomUUID() : id;
            if (id == null) {
                String section = input.section() == null || input.section().isBlank() ? "Tables" : input.section().strip();
                Map<String,Object> order = tableOrder(actor, input.outletId(), section);
                db.update("insert into restaurant_tables(id,tenant_id,outlet_id,name,section,seats,section_order,sort_order) values (?,?,?,?,?,?,?,?)",
                        saved, actor.tenantId(), input.outletId(), input.name().strip(), section, input.seats(), order.get("sectionOrder"), order.get("sortOrder"));
                if (fixedTableQr != null) fixedTableQr.onTableCreated(actor, input.outletId(), saved);
            }
            else {
                entity(actor, "restaurant_tables", id, input.outletId(), true);
                if (!db.list("select id from orders where tenant_id=? and outlet_id=? and table_id=? and status in ('DRAFT','OPEN','BILL_PENDING')", actor.tenantId(), input.outletId(), id).isEmpty()) {
                    throw new ApiException(409, "An occupied table cannot be edited. Settle or transfer its order first.");
                }
                db.update("update restaurant_tables set name=?,section=?,seats=? where tenant_id=? and outlet_id=? and id=?",
                        input.name().strip(), input.section() == null || input.section().isBlank() ? "Tables" : input.section().strip(), input.seats(), actor.tenantId(), input.outletId(), id);
            }
            db.audit(actor, input.outletId(), id == null ? "TABLE_CREATE" : "TABLE_UPDATE", "TABLE", saved, "", Map.of());
            return entity(actor, "restaurant_tables", saved, input.outletId(), false);
        });
    }

    public Map<String,Object> previewTableImport(Actor actor, CatalogDtos.TableImport input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            return tableImportPreviewInside(actor, input);
        });
    }

    public Map<String,Object> confirmTableImport(Actor actor, CatalogDtos.TableImport input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            Map<String,Object> preview = tableImportPreviewInside(actor, input);
            @SuppressWarnings("unchecked") List<Map<String,Object>> issues = (List<Map<String,Object>>) preview.get("issues");
            if (!issues.isEmpty()) throw new ApiException(422, "Fix the table workbook issues before importing.");

            Map<String,Map<String,Object>> existing = new LinkedHashMap<>();
            for (Map<String,Object> row : db.list("select id,name,section,seats from restaurant_tables where tenant_id=? and outlet_id=?", actor.tenantId(), input.outletId())) {
                existing.put(String.valueOf(row.get("name")).toLowerCase(Locale.ROOT), row);
            }
            Map<String,Integer> sectionOrders = new LinkedHashMap<>();
            Map<String,Integer> nextTableOrders = new HashMap<>();
            int created = 0, matched = 0;
            for (CatalogDtos.TableImportRow raw : input.rows()) {
                String name = raw.name().strip(), section = raw.section().strip();
                String sectionKey = section.toLowerCase(Locale.ROOT);
                int sectionOrder = sectionOrders.computeIfAbsent(sectionKey, ignored -> sectionOrders.size());
                int sortOrder = nextTableOrders.merge(sectionKey, 1, Integer::sum) - 1;
                Map<String,Object> found = existing.get(name.toLowerCase(Locale.ROOT));
                if (found == null) {
                    UUID id = UUID.randomUUID();
                    db.update("insert into restaurant_tables(id,tenant_id,outlet_id,name,section,seats,section_order,sort_order) values (?,?,?,?,?,?,?,?)",
                            id, actor.tenantId(), input.outletId(), name, section, raw.seats(), sectionOrder, sortOrder);
                    if (fixedTableQr != null) fixedTableQr.onTableCreated(actor, input.outletId(), id);
                    db.audit(actor, input.outletId(), "TABLE_CREATE", "TABLE", id, "Bulk table import", Map.of("name", name, "section", section));
                    created++;
                } else {
                    UUID id = UUID.fromString(String.valueOf(found.get("id")));
                    db.update("update restaurant_tables set section_order=?,sort_order=? where tenant_id=? and outlet_id=? and id=?",
                            sectionOrder, sortOrder, actor.tenantId(), input.outletId(), id);
                    matched++;
                }
            }
            db.audit(actor, input.outletId(), "TABLE_BULK_IMPORT", "OUTLET", input.outletId(), "", Map.of("created", created, "existing", matched));
            return Map.of("created", created, "existing", matched, "total", input.rows().size());
        });
    }

    private Map<String,Object> tableImportPreviewInside(Actor actor, CatalogDtos.TableImport input) {
        Map<String,Map<String,Object>> existing = new HashMap<>();
        for (Map<String,Object> row : db.list("select id,name,section,seats from restaurant_tables where tenant_id=? and outlet_id=?", actor.tenantId(), input.outletId())) {
            existing.put(String.valueOf(row.get("name")).toLowerCase(Locale.ROOT), row);
        }
        Set<String> seen = new HashSet<>();
        List<Map<String,Object>> issues = new ArrayList<>();
        List<Map<String,Object>> rows = new ArrayList<>();
        int create = 0, matches = 0;
        for (int i=0; i<input.rows().size(); i++) {
            CatalogDtos.TableImportRow raw = input.rows().get(i);
            String name = raw.name().strip(), section = raw.section().strip();
            String key = name.toLowerCase(Locale.ROOT), sectionKey = section.toLowerCase(Locale.ROOT);
            String issue = "";
            if (!seen.add(key)) issue = "This table name appears more than once in the workbook.";
            Map<String,Object> found = existing.get(key);
            if (issue.isEmpty() && found != null && !sectionKey.equals(String.valueOf(found.get("section")).toLowerCase(Locale.ROOT)))
                issue = "This name already exists in a different section; existing tables will not be moved between sections by import.";
            String status = "CREATE";
            if (!issue.isEmpty()) issues.add(Map.of("row", i+2, "name", name, "message", issue));
            else if (found != null) { status = "EXISTS"; matches++; }
            else create++;
            rows.add(Map.of("row", i+2, "name", name, "section", section, "seats", raw.seats(), "status", status));
        }
        return Map.of("total", input.rows().size(), "create", create, "existing", matches, "rows", rows, "issues", issues);
    }

    private Map<String,Object> tableOrder(Actor actor, UUID outletId, String section) {
        List<Map<String,Object>> sectionRows = db.list("select section_order,sort_order from restaurant_tables where tenant_id=? and outlet_id=? and lower(section)=lower(?) order by sort_order desc limit 1",
                actor.tenantId(), outletId, section);
        if (!sectionRows.isEmpty()) return Map.of("sectionOrder", sectionRows.getFirst().get("section_order"), "sortOrder", ((Number)sectionRows.getFirst().get("sort_order")).intValue()+1);
        Map<String,Object> max = db.one("select coalesce(max(section_order),-1) as section_order from restaurant_tables where tenant_id=? and outlet_id=?", actor.tenantId(), outletId);
        return Map.of("sectionOrder", ((Number)max.get("section_order")).intValue()+1, "sortOrder", 0);
    }

    public Map<String, Object> printer(Actor actor, UUID id, CatalogDtos.Printer input) {
        actor.require("SETTINGS");
        if (input.paperWidth() != 58 && input.paperWidth() != 80) throw new ApiException(422, "Paper width must be 58 or 80 mm.");
        boolean kot = List.of("KOT", "BOTH").contains(input.documentType());
        boolean bill = List.of("BILL", "BOTH").contains(input.documentType());
        if ((input.isFallback() && (!kot || !input.enabled())) || (input.isReceipt() && (!bill || !input.enabled()))) {
            throw new ApiException(422, "Fallback and receipt printers must be enabled and support their document type.");
        }
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            UUID saved = id == null ? UUID.randomUUID() : id;
            if (id != null) {
                Map<String, Object> before = entity(actor, "printers", id, input.outletId(), true);
                if ((!kot || !input.enabled()) && !db.list("select category_id from category_routes where tenant_id=? and outlet_id=? and printer_id=?", actor.tenantId(), input.outletId(), id).isEmpty()) {
                    throw new ApiException(409, "Reassign kitchen routes before disabling this printer or removing KOT support.");
                }
                boolean hasPending = !db.list("select id from print_jobs where tenant_id=? and outlet_id=? and printer_id=? and status in ('PENDING','CLAIMED','FAILED','UNCERTAIN') limit 1", actor.tenantId(), input.outletId(), id).isEmpty();
                if (hasPending && (!input.enabled() || !input.deviceKey().equals(before.get("device_key")) || !input.documentType().equals(before.get("document_type")))) {
                    throw new ApiException(409, "Resolve outstanding print jobs before changing this device or its capabilities.");
                }
            }
            // Replace the singleton mapping rather than rely on a unique-index failure.
            if (input.isFallback()) db.update("update printers set is_fallback=false where tenant_id=? and outlet_id=? and is_fallback=true and id<>?", actor.tenantId(), input.outletId(), saved);

            if (id == null) db.update("insert into printers(id,tenant_id,outlet_id,name,device_key,document_type,paper_width,copies,enabled,is_fallback,is_receipt,template) values (?,?,?,?,?,?,?,?,?,?,?,?)",
                    saved, actor.tenantId(), input.outletId(), input.name().strip(), input.deviceKey(), input.documentType(), input.paperWidth(), input.copies(), input.enabled(), input.isFallback(), input.isReceipt(), input.template());
            else db.update("update printers set name=?,device_key=?,document_type=?,paper_width=?,copies=?,enabled=?,is_fallback=?,is_receipt=?,template=? where tenant_id=? and outlet_id=? and id=?",
                    input.name().strip(), input.deviceKey(), input.documentType(), input.paperWidth(), input.copies(), input.enabled(), input.isFallback(), input.isReceipt(), input.template(), actor.tenantId(), input.outletId(), id);
            db.audit(actor, input.outletId(), id == null ? "PRINTER_CREATE" : "PRINTER_UPDATE", "PRINTER", saved, "", Map.of());
            return entity(actor, "printers", saved, input.outletId(), false);
        });
    }
    public Map<String, Object> routes(Actor actor, CatalogDtos.Routes input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            lockOutlet(actor, input.outletId());
            Set<UUID> seen = new HashSet<>();
            for (CatalogDtos.Route route : input.routes()) {
                if (!seen.add(route.categoryId())) throw new ApiException(422, "Each category can have only one kitchen route.");
                entity(actor, "categories", route.categoryId(), input.outletId(), false);
                Map<String, Object> printer = entity(actor, "printers", route.printerId(), input.outletId(), true);
                if (!Boolean.TRUE.equals(printer.get("enabled")) || !List.of("KOT", "BOTH").contains(printer.get("document_type"))) throw new ApiException(422, "Kitchen routes require an enabled KOT-capable printer.");
            }
            db.update("delete from category_routes where tenant_id=? and outlet_id=? and pc_id=''", actor.tenantId(), input.outletId());
            for (CatalogDtos.Route route : input.routes()) db.update("insert into category_routes(tenant_id,outlet_id,category_id,printer_id) values (?,?,?,?)", actor.tenantId(), input.outletId(), route.categoryId(), route.printerId());
            db.audit(actor, input.outletId(), "ROUTES_UPDATE", "OUTLET", input.outletId(), "", Map.of("routes", input.routes()));
            return Map.of("ok", true);
        });
    }

    public Map<String,Object> windowsPrinterRoutes(Actor actor, CatalogDtos.WindowsRoutes input) {
        return windowsPrinterRoutes(actor, input, null);
    }

    public Map<String,Object> branchWindowsPrinterRoutes(Actor actor, UUID branch, CatalogDtos.BranchWindowsRoutes input) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            var outlets = db.list("select id from outlets where tenant_id=? and branch_id=? order by id", actor.tenantId(), branch);
            if (outlets.isEmpty()) throw new ApiException(404, "This branch has no outlets.");
            var categoryOutlets = new HashMap<UUID, UUID>();
            for (var outlet : outlets) {
                UUID outletId = UUID.fromString(outlet.get("id").toString());
                db.outlet(actor, outletId);
                for (var category : db.list("select id from categories where tenant_id=? and outlet_id=?", actor.tenantId(), outletId)) {
                    categoryOutlets.put(UUID.fromString(category.get("id").toString()), outletId);
                }
            }
            unique(input.kot().stream().map(CatalogDtos.WindowsKotRoute::categoryId).toList(), "KOT categories");
            var used = new HashSet<>(input.bills());
            for (var route : input.kot()) {
                if (!categoryOutlets.containsKey(route.categoryId())) throw new ApiException(422, "Choose KOT categories from this branch.");
                used.add(route.alias());
            }
            String fallback = input.defaultPrinter().alias();
            if (used.contains(fallback) || !used.equals(new HashSet<>(input.printers().stream().map(CatalogDtos.WindowsPrinter::alias).toList()))) {
                throw new ApiException(422, "Choose assigned printers from the connected Windows list.");
            }
            var printers = new ArrayList<>(input.printers());
            printers.add(input.defaultPrinter());
            for (var outlet : outlets) {
                UUID outletId = UUID.fromString(outlet.get("id").toString());
                var routes = input.kot().stream().filter(route -> outletId.equals(categoryOutlets.get(route.categoryId()))).toList();
                windowsPrinterRoutes(actor, new CatalogDtos.WindowsRoutes(outletId, input.pcId(), input.makeDefault(),
                        printers, routes, input.bills()), fallback);
            }
            return Map.of("ok", true);
        });
    }

    private Map<String,Object> windowsPrinterRoutes(Actor actor, CatalogDtos.WindowsRoutes input, String fallback) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            UUID outlet = input.outletId();
            Map<String,Object> location = lockOutlet(actor, outlet);
            unique(input.printers().stream().map(CatalogDtos.WindowsPrinter::alias).toList(), "printer aliases");
            unique(input.bills(), "bill printers");
            Set<String> used = new HashSet<>(input.bills());
            input.kot().forEach(route -> used.add(route.alias()));
            if (fallback == null && (used.isEmpty() || !used.equals(new HashSet<>(input.printers().stream().map(CatalogDtos.WindowsPrinter::alias).toList())))) {
                throw new ApiException(422, "Choose at least one printer and select it from the connected Windows list.");
            }
            Map<String,UUID> ids = new HashMap<>();
            String pc = input.pcId();
            db.update("update printers set is_receipt=false where tenant_id=? and outlet_id=? and pc_id=? and is_receipt",
                    actor.tenantId(), outlet, pc);
            if (fallback == null || input.makeDefault()) db.update("update outlets set default_print_pc=? where tenant_id=? and id=? and (default_print_pc is null or ?)",
                    pc, actor.tenantId(), outlet, input.makeDefault());
            if (fallback != null) {
                db.update("update printers set is_fallback=false where tenant_id=? and outlet_id=? and pc_id=? and is_fallback",
                        actor.tenantId(), outlet, pc);
            }
            for (var selected : input.printers()) {
                List<Map<String,Object>> current = db.list("select id from printers where tenant_id=? and outlet_id=? and pc_id=? and device_key=?",
                        actor.tenantId(), outlet, pc, selected.alias());
                if (current.size() > 1) throw new ApiException(409, "Remove duplicate aliases before switching to Windows printer selection.");
                boolean bill = input.bills().contains(selected.alias());
                UUID id;
                if (current.isEmpty()) {
                    id = UUID.randomUUID();
                    String label = selected.name().strip();
                    if (label.length() > 100 || !db.list("select id from printers where tenant_id=? and outlet_id=? and name=?",
                            actor.tenantId(), outlet, label).isEmpty()) {
                        label = label.substring(0, Math.min(label.length(), 85)) + " [" + selected.alias().substring(4, 12) + "]";
                    }
                    db.update("insert into printers(id,tenant_id,outlet_id,name,device_key,document_type,is_receipt,pc_id) values (?,?,?,?,?,'BOTH',?,?)",
                            id, actor.tenantId(), outlet, label, selected.alias(), bill, pc);
                } else {
                    id = UUID.fromString(current.get(0).get("id").toString());
                    db.update("update printers set document_type='BOTH',enabled=true,is_receipt=? where tenant_id=? and outlet_id=? and id=?",
                            bill, actor.tenantId(), outlet, id);
                }
                if (selected.alias().equals(fallback)) {
                    db.update("update printers set is_fallback=true where tenant_id=? and outlet_id=? and id=?",
                            actor.tenantId(), outlet, id);
                }
                ids.put(selected.alias(), id);
            }
            unique(input.kot().stream().map(CatalogDtos.WindowsKotRoute::categoryId).toList(), "KOT categories");
            db.update("delete from category_routes where tenant_id=? and outlet_id=? and pc_id=?", actor.tenantId(), outlet, pc);
            for (var route : input.kot()) {
                entity(actor, "categories", route.categoryId(), outlet, false);
                db.update("insert into category_routes(tenant_id,outlet_id,category_id,printer_id,pc_id) values (?,?,?,?,?)",
                        actor.tenantId(), outlet, route.categoryId(), ids.get(route.alias()), pc);
            }
            db.update("""
                    insert into branch_printer_settings(tenant_id,branch_id,outlet_id,pc_id,settings)
                    values (?,?,?,?,?::jsonb)
                    on conflict (tenant_id,branch_id,outlet_id,pc_id)
                    do update set settings=excluded.settings,updated_at=now()
                    """, actor.tenantId(), UUID.fromString(location.get("branch_id").toString()), outlet, pc,
                    db.json(Map.of("printers", input.printers(), "kot", input.kot(), "bills", input.bills())));
            db.audit(actor, outlet, "PC_PRINTER_ROUTES_UPDATE", "OUTLET", outlet, "", Map.of("pcId", pc, "makeDefault", input.makeDefault()));
            return Map.of("ok", true);
        });
    }

    public Map<String,Object> removeBranchPrinterAssignment(Actor actor, UUID branch, UUID printerId) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            var printer = db.one("select p.* from printers p join outlets o on o.tenant_id=p.tenant_id and o.id=p.outlet_id where p.tenant_id=? and o.branch_id=? and p.id=?",
                    actor.tenantId(), branch, printerId);
            UUID outletId = UUID.fromString(printer.get("outlet_id").toString());
            db.outlet(actor, outletId);
            if (Boolean.TRUE.equals(printer.get("is_fallback")) && printer.get("pc_id") != null) {
                throw new ApiException(422, "Windows default is used when an assignment is empty.");
            }
            if (!(printer.get("pc_id") instanceof String pc)) return removePrinterAssignment(actor, outletId, printerId);
            var targets = db.list("select p.id,p.outlet_id from printers p join outlets o on o.tenant_id=p.tenant_id and o.id=p.outlet_id where p.tenant_id=? and o.branch_id=? and p.pc_id=? and p.device_key=? and not p.is_fallback order by p.outlet_id",
                    actor.tenantId(), branch, pc, printer.get("device_key"));
            for (var target : targets) {
                removePrinterAssignment(actor, UUID.fromString(target.get("outlet_id").toString()), UUID.fromString(target.get("id").toString()));
            }
            return Map.of("ok", true);
        });
    }

    public Map<String,Object> removePrinterAssignment(Actor actor, UUID outlet, UUID printerId) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            Map<String,Object> location = lockOutlet(actor, outlet);
            Map<String,Object> printer = entity(actor, "printers", printerId, outlet, true);
            String alias = printer.get("device_key").toString();
            db.update("delete from category_routes where tenant_id=? and outlet_id=? and printer_id=?",
                    actor.tenantId(), outlet, printerId);
            db.update("update printers set is_receipt=false,is_fallback=false where tenant_id=? and outlet_id=? and id=?",
                    actor.tenantId(), outlet, printerId);
            if (printer.get("pc_id") instanceof String pc) {
                UUID branch = UUID.fromString(location.get("branch_id").toString());
                db.update("""
                    update branch_printer_settings set settings=jsonb_build_object(
                        'printers',coalesce((select jsonb_agg(p) from jsonb_array_elements(settings->'printers') p where p->>'alias'<>?), '[]'::jsonb),
                        'kot',coalesce((select jsonb_agg(k) from jsonb_array_elements(settings->'kot') k where k->>'alias'<>?), '[]'::jsonb),
                        'bills',coalesce((select jsonb_agg(to_jsonb(b)) from jsonb_array_elements_text(settings->'bills') b where b<>?), '[]'::jsonb)
                    ),updated_at=now() where tenant_id=? and branch_id=? and outlet_id=? and pc_id=?
                    """, alias, alias, alias, actor.tenantId(), branch, outlet, pc);
                db.update("delete from branch_printer_settings where tenant_id=? and branch_id=? and outlet_id=? and pc_id=? and settings->'printers'='[]'::jsonb",
                        actor.tenantId(), branch, outlet, pc);
            }
            db.audit(actor, outlet, "PRINTER_ASSIGNMENT_REMOVE", "PRINTER", printerId, "", Map.of("alias", alias));
            return Map.of("ok", true);
        });
    }

    private Map<String, Object> lockOutlet(Actor actor, UUID id) {
        db.outlet(actor, id);
        return db.one("select * from outlets where tenant_id=? and id=? for update", actor.tenantId(), id);
    }
    private Map<String, Object> entity(Actor actor, String table, UUID id, UUID outlet, boolean lock) {
        // Only internal hard-coded identifiers are accepted; never concatenate user SQL.
        if (!Set.of("categories", "menu_items", "restaurant_tables", "printers").contains(table)) throw new IllegalArgumentException("Unknown catalog entity");
        String fields = table.equals("menu_items")
                ? "id,tenant_id,outlet_id,category_id,name,description,price,tax_rate,available,variants,modifiers,unit_id,tax_id"
                : "*";
        return db.one("select " + fields + " from " + table + " where tenant_id=? and outlet_id=? and id=?" + (lock ? " for update" : ""), actor.tenantId(), outlet, id);
    }
    private static void owner(Actor actor) {
        if (!"OWNER".equals(actor.role())) throw new ApiException(403, "Only an owner can perform this organization-wide action.");
    }
    private static void unique(List<?> values, String label) {
        if (new HashSet<>(values).size() != values.size()) throw new ApiException(422, "Duplicate " + label + " are not allowed.");
    }
    private static String textArray(List<String> values) {
        // Values have been restricted to fixed enum strings at the JSON boundary.
        return "{" + String.join(",", values) + "}";
    }
}
