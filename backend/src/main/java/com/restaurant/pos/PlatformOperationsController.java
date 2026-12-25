package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.time.LocalDate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/platform")
public class PlatformOperationsController {
    private final PlatformController platform;
    private final TenantJdbc db;
    private final PasswordEncoder passwords;

    private static final String INVENTORY_RESET_SELECTION = """
        with bounds as (
          select ?::uuid tenant_id, ?::date date_from, (?::date + 1) date_to
        ), purchase_orders_to_delete as (
          select p.id from inventory_purchase_orders p cross join bounds b
          where p.tenant_id=b.tenant_id and p.business_date>=b.date_from and p.business_date<b.date_to
        ), consumptions_to_delete as (
          select c.id from inventory_consumptions c cross join bounds b
          where c.tenant_id=b.tenant_id and (
            (c.business_date>=b.date_from and c.business_date<b.date_to)
            or exists(select 1 from inventory_movements m where m.tenant_id=c.tenant_id and m.reference_id=c.id
              and m.reference_type in ('CONSUMPTION','CONSUMPTION_EDIT','CONSUMPTION_REVERSAL')
              and m.business_date>=b.date_from and m.business_date<b.date_to)
          )
        ), receipts_to_delete as (
          select r.id from inventory_receipts r cross join bounds b
          where r.tenant_id=b.tenant_id and (
            (r.business_date>=b.date_from and r.business_date<b.date_to)
            or r.purchase_order_id in (select id from purchase_orders_to_delete)
            or exists(select 1 from inventory_movements m where m.tenant_id=r.tenant_id and m.reference_id=r.id
              and m.reference_type='PURCHASE_RECEIPT' and m.business_date>=b.date_from and m.business_date<b.date_to)
          )
        ), returns_to_delete as (
          select r.id from inventory_purchase_returns r cross join bounds b
          where r.tenant_id=b.tenant_id and (
            (r.business_date>=b.date_from and r.business_date<b.date_to)
            or r.purchase_order_id in (select id from purchase_orders_to_delete)
            or exists(select 1 from inventory_movements m where m.tenant_id=r.tenant_id and m.reference_id=r.id
              and m.reference_type='PURCHASE_RETURN' and m.business_date>=b.date_from and m.business_date<b.date_to)
          )
        ), bar_to_delete as (
          select e.id from bar_entries e cross join bounds b
          where e.tenant_id=b.tenant_id and e.business_date>=b.date_from and e.business_date<b.date_to
        ), counter_adjustments_to_delete as (
          select j.id from bar_counter_adjustments j cross join bounds b
          where j.tenant_id=b.tenant_id and j.business_date>=b.date_from and j.business_date<b.date_to
        ), movements_to_delete as (
          select m.id from inventory_movements m cross join bounds b
          where m.tenant_id=b.tenant_id and (
            (m.reference_type not in ('BAR_ISSUE','BAR_RETURN') and m.business_date>=b.date_from and m.business_date<b.date_to)
            or (m.reference_type in ('BAR_ISSUE','BAR_RETURN') and m.reference_id in (select id from bar_to_delete))
            or (m.reference_type in ('CONSUMPTION','CONSUMPTION_EDIT','CONSUMPTION_REVERSAL')
                and m.reference_id in (select id from consumptions_to_delete))
            or (m.reference_type='PURCHASE_RECEIPT' and m.reference_id in (select id from receipts_to_delete))
            or (m.reference_type='PURCHASE_RETURN' and m.reference_id in (select id from returns_to_delete))
          )
        )
        """;

    // Linked requests follow the order, including orders spanning midnight.
    private static final String RESET_QR_IDS = """
        select r.id from qr_service_requests r
        join outlets x on x.tenant_id=r.tenant_id and x.id=r.outlet_id
        left join orders o on o.tenant_id=r.tenant_id and o.id=r.order_id
        where r.tenant_id=?
          and coalesce(o.created_at,r.created_at) >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone)
          and coalesce(o.created_at,r.created_at) < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)
        """;

    // Day actions have no outlet. Match the recorded business date, including early starts.
    private static final String DAY_AUDIT_FILTER = """
        tenant_id=? and entity_type='BRANCH' and action in ('BUSINESS_DAY_START','BUSINESS_DAY_CLOSE')
        and (details->>'date') between ?::text and ?::text
        """;

    private static final String RESET_TRANSACTION_AUDIT_MATCH = """
        l.tenant_id=? and l.outlet_id=x.id and x.tenant_id=l.tenant_id and (
          (l.entity_type='QR_REQUEST' and l.entity_id in (""" + RESET_QR_IDS + """
          )) or exists (
            select 1 from orders o
            where o.tenant_id=l.tenant_id and o.outlet_id=l.outlet_id
              and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone)
              and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)
              and (l.entity_id=o.id or l.details->>'order_id'=o.id::text
                or (l.entity_type='BILL' and l.entity_id in (select b.id from bills b where b.tenant_id=o.tenant_id and b.order_id=o.id))
                or (l.entity_type='KOT' and l.entity_id in (select k.id from kots k where k.tenant_id=o.tenant_id and k.order_id=o.id))
                or (l.entity_type='KOT_ITEM' and l.entity_id in (select ki.id from kot_items ki join kots k on k.tenant_id=ki.tenant_id and k.id=ki.kot_id where k.tenant_id=o.tenant_id and k.order_id=o.id))
              )
          )
          or (
            l.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone)
            and l.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)
            and (
              (l.entity_type='BILL' and not exists(select 1 from bills b where b.tenant_id=l.tenant_id and b.id=l.entity_id))
              or (l.entity_type='ORDER' and not exists(select 1 from orders o where o.tenant_id=l.tenant_id and o.id=l.entity_id))
              or (l.entity_type='ORDER_ITEM' and not exists(select 1 from order_items i where i.tenant_id=l.tenant_id and i.id=l.entity_id))
              or (l.entity_type='KOT' and not exists(select 1 from kots k where k.tenant_id=l.tenant_id and k.id=l.entity_id))
              or (l.entity_type='KOT_ITEM' and not exists(select 1 from kot_items i where i.tenant_id=l.tenant_id and i.id=l.entity_id))
              or (l.entity_type='QR_REQUEST' and not exists(select 1 from qr_service_requests r where r.tenant_id=l.tenant_id and r.id=l.entity_id))
            )
          )
        )
        """;

    public PlatformOperationsController(PlatformController platform, TenantJdbc db, PasswordEncoder passwords) {
        this.platform = platform;
        this.db = db;
        this.passwords = passwords;
    }

    record Contact(@NotBlank @Email @Size(max = 254) String email, @NotBlank @Size(max = 40) String phone) {}
    record Profile(@NotBlank @Size(max = 160) String name, @NotNull @Size(max = 500) String address,
                   @NotNull @Size(max = 40) String phone, @NotNull @Size(max = 80) String taxNumber) {}
    record Account(@Email @Size(max = 254) String username, Boolean active, boolean resetPassword,
                   @NotBlank @Size(max = 500) String reason) {}
    record TransactionRange(@NotNull LocalDate from, @NotNull LocalDate to) {}
    record TransactionReset(@NotNull LocalDate from, @NotNull LocalDate to,
                            @NotBlank @Size(max = 500) String reason,
                            @NotBlank @Size(max = 100) String confirmSlug) {}
    record NumberingReset(@NotBlank @Size(max = 500) String reason,
                          @NotBlank @Size(max = 100) String confirmSlug) {}

    @GetMapping("/contact")
    Map<String, Object> contact(@RequestHeader(value = "Authorization", required = false) String token) {
        platform.session(token);
        return db.one("select email, phone from platform_contact where singleton");
    }

    @PutMapping("/contact")
    Map<String, Object> contact(@RequestHeader(value = "Authorization", required = false) String token,
                                @Valid @RequestBody Contact value) {
        platform.session(token);
        return db.one("""
            with updated as (
                update platform_contact set email=?, phone=? where singleton returning email, phone
            ), logged as (
                insert into platform_audit(operator_email,action,reason)
                select ?, 'CONTACT_UPDATE', 'Updated platform support details' from updated returning id
            )
            select updated.* from updated cross join logged
            """, value.email().strip(), value.phone().strip(), platform.operatorEmail());
    }

    @GetMapping("/tenants/{tenant}/profile")
    Map<String, Object> profile(@RequestHeader(value = "Authorization", required = false) String token,
                                @PathVariable UUID tenant) {
        platform.session(token);
        return db.asTenant(tenant, () -> db.one("""
            select id, name, slug, receipt_address as address, phone, tax_number, created_at,
                   (select count(*) from branches where tenant_id=t.id) as branch_count,
                   (select count(*) from outlets where tenant_id=t.id) as outlet_count,
                   (select count(*) from users where tenant_id=t.id) as user_count
            from tenants t where id=?
            """, tenant));
    }

    @GetMapping("/tenants/{tenant}/transactions/reset-preview")
    Map<String, Object> transactionResetPreview(@RequestHeader(value = "Authorization", required = false) String token,
                                                 @PathVariable UUID tenant, @Valid @ModelAttribute TransactionRange range) {
        platform.session(token);
        validateRange(range.from(), range.to());
        return db.asTenant(tenant, () -> {
            db.one("select id from tenants where id=?", tenant);
            Map<String,Object> counts=transactionCounts(tenant,range.from(),range.to());
            counts.put("from",range.from().toString()); counts.put("to",range.to().toString());
            return counts;
        });
    }

    @PostMapping("/tenants/{tenant}/transactions/reset")
    Map<String, Object> transactionReset(@RequestHeader(value = "Authorization", required = false) String token,
                                         @PathVariable UUID tenant, @Valid @RequestBody TransactionReset value) {
        platform.session(token);
        validateRange(value.from(),value.to());
        if(value.from().isAfter(value.to())) throw new ApiException(422,"Start date must be on or before end date.");
        return db.asTenant(tenant, () -> {
            db.jdbc().queryForObject("select set_config('app.transaction_reset','yes',true)",String.class);
            Map<String,Object> property=db.one("select slug from tenants where id=? for update",tenant);
            if(!property.get("slug").equals(value.confirmSlug())) throw new ApiException(422,"Type the exact Property ID to confirm this transaction reset.");
            lockTenantOutlets(tenant);
            // Serialize the reset with issue, receive and day-end posting in every branch.
            for(var branch:db.list("select id from branches where tenant_id=? order by id",tenant))
                db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))",tenant+":inventory-branch-migrate:"+branch.get("id"));
            // Keep day boundaries stable from the first count through the final delete.
            // Opening and closing acquire the same branch settings lock.
            db.list("select branch_id from inventory_day_settings where tenant_id=? order by branch_id for update",tenant);
            Map<String,Object> counts=transactionCounts(tenant,value.from(),value.to());
            long orders=((Number)counts.get("orders")).longValue();
            // Run before dependent transaction rows are removed. The same query
            // also cleans orphaned audit entries from earlier reset versions.
            db.update("delete from audit_log l using outlets x where "+RESET_TRANSACTION_AUDIT_MATCH,
                    tenant,tenant,value.from(),value.to(),value.from(),value.to(),value.from(),value.to());
            if(orders>0) {
                // Preserve the self-reference integrity of print job retry chains. Jobs that printed
                // these transaction documents are removed; unrelated print history stays intact.
                db.update("""
                    update print_jobs child set original_job_id=null
                    where child.tenant_id=? and child.original_job_id in (
                      select parent.id from print_jobs parent where parent.tenant_id=? and parent.reference_id in (
                        select b.id from bills b where b.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=b.tenant_id and o.id=b.order_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))
                        union select k.id from kots k where k.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=k.tenant_id and o.id=k.order_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))
                      )
                    )
                    """,tenant,tenant,tenant,value.from(),value.to(),tenant,value.from(),value.to());
                db.update("""
                    delete from print_jobs j where j.tenant_id=? and j.reference_id in (
                      select b.id from bills b where b.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=b.tenant_id and o.id=b.order_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))
                      union select k.id from kots k where k.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=k.tenant_id and o.id=k.order_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))
                    )
                    """,tenant,tenant,value.from(),value.to(),tenant,value.from(),value.to());
                db.update("delete from payments p where p.tenant_id=? and p.bill_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from bill_adjustments a where a.tenant_id=? and a.bill_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from bill_items i where i.tenant_id=? and i.bill_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from kot_items i where i.tenant_id=? and i.kot_id in (select k.id from kots k join orders o on o.tenant_id=k.tenant_id and o.id=k.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where k.tenant_id=? and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from kots k using orders o, outlets x where k.tenant_id=? and o.tenant_id=k.tenant_id and o.id=k.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)",tenant,value.from(),value.to());
                db.update("""
                    with removed as (
                        delete from cover_pass_redemptions r using bills b, orders o, outlets x
                        where r.tenant_id=? and b.tenant_id=r.tenant_id and b.id=r.bill_id
                          and o.tenant_id=b.tenant_id and o.id=b.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id
                          and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone)
                          and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)
                        returning cover_pass_id,amount_applied,reversed_at
                    )
                    update cover_passes p set remaining_amount=remaining_amount+t.amount,status='ACTIVE',redeemed_at=null
                    from (select cover_pass_id,sum(amount_applied) as amount from removed
                          where reversed_at is null group by cover_pass_id) t
                    where p.tenant_id=? and p.id=t.cover_pass_id
                    """,tenant,value.from(),value.to(),tenant);
            }
            db.update("""
                with removed as (
                    delete from cover_passes p using outlets x where p.tenant_id=? and x.tenant_id=p.tenant_id and x.id=p.outlet_id
                    and pos_day(p.tenant_id,x.id,p.created_at,x.timezone) between ?::date and ?::date
                    and not exists(select 1 from cover_pass_redemptions r where r.tenant_id=p.tenant_id and r.cover_pass_id=p.id)
                    returning p.id
                ), keys as (
                    delete from request_keys where tenant_id=? and operation='POST /cover-passes'
                        and response->>'id' in (select id::text from removed)
                )
                delete from audit_log where tenant_id=? and entity_type='COVER_PASS' and entity_id in (select id from removed)
                """,tenant,value.from(),value.to(),tenant,tenant);
            if(orders>0) {
                db.update("delete from bills b using orders o, outlets x where b.tenant_id=? and o.tenant_id=b.tenant_id and o.id=b.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)",tenant,value.from(),value.to());
                // order_items points to qr_request_lines, so remove the POS items
                // before their QR source lines. The service requests in turn point
                // to orders, and must be removed before those order records.
                db.update("""
                    delete from request_keys r using orders o, outlets x
                    where r.tenant_id=? and o.tenant_id=r.tenant_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id
                      and r.operation='POST /orders/'||o.id::text||'/transfer-items'
                      and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone)
                      and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)
                    """,tenant,value.from(),value.to());
                db.update("delete from order_items i using orders o, outlets x where i.tenant_id=? and o.tenant_id=i.tenant_id and o.id=i.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)",tenant,value.from(),value.to());
            }
            db.update("delete from qr_request_lines where request_id in ("+RESET_QR_IDS+") and tenant_id=?",tenant,value.from(),value.to(),tenant);
            db.update("delete from qr_service_requests where id in ("+RESET_QR_IDS+") and tenant_id=?",tenant,value.from(),value.to(),tenant);
            if(orders>0) {
                db.update("delete from orders o using outlets x where o.tenant_id=? and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)",tenant,value.from(),value.to());
            }
            if(inventoryResetCount(counts)>0) resetInventoryTransactions(tenant,value.from(),value.to());
            // Run last. POS and QR selections above depend on the original overnight boundaries.
            int dayEvents=db.update("delete from audit_log where "+DAY_AUDIT_FILTER,tenant,value.from().toString(),value.to().toString());
            int days=db.update("delete from branch_days where tenant_id=? and business_date between ? and ?",tenant,value.from(),value.to());
            counts.put("businessDays",days);
            counts.put("businessDayEvents",dayEvents);
            String auditReason=value.reason().strip()+"; days="+days+", day events="+dayEvents+"; business dates "+value.from()+" to "+value.to()+"; orders="+orders+", bills="+counts.get("bills")+", payments="+counts.get("payments")+", KOTs="+counts.get("kots")+", transaction audit entries="+counts.get("transactionAuditEntries")+", QR requests="+counts.get("qrRequests")+", inventory POs="+counts.get("inventory_purchase_orders")+", receipts="+counts.get("inventory_receipts")+", returns="+counts.get("inventory_purchase_returns")+", consumptions="+counts.get("inventory_consumptions")+", movements="+counts.get("inventory_movements")+", bar entries="+counts.get("bar_entries");
            audit(tenant,tenant,"TRANSACTION_RESET",auditReason.substring(0,Math.min(500,auditReason.length())));
            counts.put("from",value.from().toString()); counts.put("to",value.to().toString()); counts.put("reset",true);
            return counts;
        });
    }

    @PostMapping("/tenants/{tenant}/numbering/reset")
    Map<String,Object> numberingReset(@RequestHeader(value = "Authorization", required = false) String token,
                                      @PathVariable UUID tenant, @Valid @RequestBody NumberingReset value) {
        platform.session(token);
        return db.asTenant(tenant, () -> {
            Map<String,Object> property=db.one("select slug from tenants where id=? for update",tenant);
            if(!property.get("slug").equals(value.confirmSlug())) throw new ApiException(422,"Type the exact Property ID to confirm the numbering reset.");
            lockTenantOutlets(tenant);
            db.update("""
                insert into branch_bill_counters(tenant_id,branch_id,kind,value,generation)
                select b.tenant_id,b.id,k.kind,0,2 from branches b cross join (values ('BILL'),('NC-BILL')) k(kind) where b.tenant_id=?
                on conflict (tenant_id,branch_id,kind) do update set value=0,generation=branch_bill_counters.generation+1
                """,tenant);
            db.update("""
                insert into document_counters(tenant_id,outlet_id,kind,value,generation)
                select o.tenant_id,o.id,'KOT',0,2 from outlets o where o.tenant_id=?
                on conflict (tenant_id,outlet_id,kind) do update set value=0,generation=document_counters.generation+1
                """,tenant);
            String auditReason=value.reason().strip()+"; next branch bill and outlet KOT numbers start at 1; historical documents retained";
            audit(tenant,tenant,"DOCUMENT_NUMBERING_RESET",auditReason.substring(0,Math.min(500,auditReason.length())));
            return Map.of("reset",true,"message","New bill and KOT number series are ready. Existing records remain unchanged.");
        });
    }

    private void validateRange(LocalDate from, LocalDate to) {
        if(from==null || to==null || from.isAfter(to)) throw new ApiException(422,"Choose a valid start and end date.");
    }

    private void lockTenantOutlets(UUID tenant) {
        for(Map<String,Object> row:db.list("select id from outlets where tenant_id=? order by id",tenant)) {
            db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))",tenant+":operations:"+row.get("id"));
        }
    }

    private Map<String,Object> inventoryTransactionCounts(UUID tenant,LocalDate from,LocalDate to) {
        return db.one(INVENTORY_RESET_SELECTION+"""
            select
              (select count(*) from purchase_orders_to_delete) inventory_purchase_orders,
              (select count(*) from inventory_purchase_order_lines l where l.tenant_id=? and l.purchase_order_id in (select id from purchase_orders_to_delete)) inventory_purchase_order_lines,
              (select count(*) from receipts_to_delete) inventory_receipts,
              (select count(*) from returns_to_delete) inventory_purchase_returns,
              (select count(*) from inventory_purchase_return_lines l where l.tenant_id=? and l.purchase_return_id in (select id from returns_to_delete)) inventory_purchase_return_lines,
              (select count(*) from consumptions_to_delete) inventory_consumptions,
              (select count(*) from inventory_consumption_lines l where l.tenant_id=? and l.consumption_id in (select id from consumptions_to_delete)) inventory_consumption_lines,
              (select count(*) from bar_to_delete) bar_entries, (select count(*) from counter_adjustments_to_delete) bar_counter_adjustments,
              (select count(*) from movements_to_delete) inventory_movements
            """,tenant,from,to,tenant,tenant,tenant);
    }

    private long inventoryResetCount(Map<String,Object> counts) {
        return List.of("inventory_purchase_orders","inventory_receipts","inventory_purchase_returns","inventory_consumptions","bar_entries","bar_counter_adjustments","inventory_movements")
            .stream().mapToLong(key -> ((Number)counts.get(key)).longValue()).sum();
    }

    private void resetInventoryTransactions(UUID tenant,LocalDate from,LocalDate to) {
        // Receipt headers have no line-level receipt quantities. Rebuild the received
        // quantities from the surviving receipt movement ledger before deleting it.
        db.update(INVENTORY_RESET_SELECTION+"""
            update inventory_purchase_order_lines l
            set received_quantity=coalesce((
              select sum(m.quantity_delta) from inventory_receipts r
              join inventory_movements m on m.tenant_id=r.tenant_id and m.reference_type='PURCHASE_RECEIPT' and m.reference_id=r.id
              where r.tenant_id=l.tenant_id and r.purchase_order_id=l.purchase_order_id and m.inventory_item_id=l.inventory_item_id
                and r.id not in (select id from receipts_to_delete)
            ),0)
            where l.tenant_id=? and l.purchase_order_id in (
              select r.purchase_order_id from inventory_receipts r join receipts_to_delete selected on selected.id=r.id
              except select id from purchase_orders_to_delete
            )
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            update inventory_purchase_orders p
            set status=case
              when not exists(select 1 from inventory_purchase_order_lines l where l.tenant_id=p.tenant_id and l.purchase_order_id=p.id and l.received_quantity<l.ordered_quantity) then 'RECEIVED'
              when exists(select 1 from inventory_purchase_order_lines l where l.tenant_id=p.tenant_id and l.purchase_order_id=p.id and l.received_quantity>0) then 'PARTIAL'
              else 'APPROVED' end
            where p.tenant_id=? and p.status in ('PARTIAL','RECEIVED') and p.id in (
              select r.purchase_order_id from inventory_receipts r join receipts_to_delete selected on selected.id=r.id
              except select id from purchase_orders_to_delete
            )
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_movements m where m.tenant_id=? and m.id in (select id from movements_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from audit_log where tenant_id=? and entity_type='BAR_ENTRY' and entity_id in (select id from bar_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from audit_log where tenant_id=? and entity_type='BAR_COUNTER_ADJUSTMENT'
              and entity_id in (select id from counter_adjustments_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from bar_counter_adjustments where tenant_id=? and id in (select id from counter_adjustments_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from bar_entries where tenant_id=? and id in (select id from bar_to_delete)
            """,tenant,from,to,tenant);
        if(Boolean.TRUE.equals(db.jdbc().queryForObject("""
            select exists(
              select 1 from (
                select counted_ml,before_ml,delta, sum(delta) over (partition by branch_id,item_id order by business_date,created_at,id) balance
                from (
                  select e.id,e.branch_id,e.item_id,e.business_date,e.created_at,e.counted_ml,null::bigint before_ml,
                    case e.kind when 'ISSUE' then e.bottles::bigint*i.bottle_ml
                    when 'RETURN' then -e.bottles::bigint*i.bottle_ml else -e.consumed_ml-e.waste_ml end delta
                  from bar_entries e join inventory_items i on i.tenant_id=e.tenant_id and i.id=e.item_id
                  where e.tenant_id=? and not e.draft
                  union all select id,branch_id,item_id,business_date,created_at,null,before_ml,after_ml-before_ml
                    from bar_counter_adjustments where tenant_id=?
                ) e
              ) ledger where balance<0 or counted_ml<>balance or (before_ml is not null and before_ml<>balance-delta)
              union all
              select 1 from inventory_movements m join inventory_items i on i.tenant_id=m.tenant_id and i.id=m.inventory_item_id
              where m.tenant_id=? and i.bottle_ml is not null group by m.branch_id,m.inventory_item_id having sum(m.quantity_delta)<0)
            """,Boolean.class,tenant,tenant,tenant))) throw new ApiException(409,"Reset would invalidate later bar balances or physical counts. Include the dependent dates.");
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_consumption_lines l where l.tenant_id=? and l.consumption_id in (select id from consumptions_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_consumptions c where c.tenant_id=? and c.id in (select id from consumptions_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_purchase_return_lines l where l.tenant_id=? and l.purchase_return_id in (select id from returns_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_purchase_returns r where r.tenant_id=? and r.id in (select id from returns_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_receipts r where r.tenant_id=? and r.id in (select id from receipts_to_delete)
            """,tenant,from,to,tenant);
        db.update(INVENTORY_RESET_SELECTION+"""
            delete from inventory_purchase_orders p where p.tenant_id=? and p.id in (select id from purchase_orders_to_delete)
            """,tenant,from,to,tenant);
    }

    private Map<String,Object> transactionCounts(UUID tenant, LocalDate from, LocalDate to) {
        String range="o.created_at >= pos_boundary(x.tenant_id,x.branch_id,?::date,x.timezone) and o.created_at < pos_boundary(x.tenant_id,x.branch_id,?::date+1,x.timezone)";
        long orders=((Number)db.one("select count(*) n from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long bills=((Number)db.one("select count(*) n from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long payments=((Number)db.one("select count(*) n from payments p join bills b on b.tenant_id=p.tenant_id and b.id=p.bill_id join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where p.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long kots=((Number)db.one("select count(*) n from kots k join orders o on o.tenant_id=k.tenant_id and o.id=k.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where k.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long printJobs=((Number)db.one("select count(*) n from print_jobs j where j.tenant_id=? and j.reference_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and "+range+" union select k.id from kots k join orders o on o.tenant_id=k.tenant_id and o.id=k.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where k.tenant_id=? and "+range+")",tenant,tenant,from,to,tenant,from,to).get("n")).longValue();
        long qrRequests=((Number)db.one("select count(*) n from ("+RESET_QR_IDS+") selected",tenant,from,to).get("n")).longValue();
        long qrRequestLines=((Number)db.one("select count(*) n from qr_request_lines where request_id in ("+RESET_QR_IDS+") and tenant_id=?",tenant,from,to,tenant).get("n")).longValue();
        long transactionAuditEntries=((Number)db.one(
                "select count(*) n from audit_log l join outlets x on x.tenant_id=l.tenant_id and x.id=l.outlet_id where "+RESET_TRANSACTION_AUDIT_MATCH,
                tenant,tenant,from,to,from,to,from,to).get("n")).longValue();
        Map<String,Object> counts=new java.util.LinkedHashMap<>(Map.of("orders",orders,"bills",bills,"payments",payments,"kots",kots,"printJobs",printJobs,"qrRequests",qrRequests,"qrRequestLines",qrRequestLines,"transactionAuditEntries",transactionAuditEntries));
        var coverCounts=db.one("""
            with selected as (
                select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id
                join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and
            """+range+"""
            )
            select (select count(*) from cover_pass_redemptions where tenant_id=? and bill_id in (select id from selected)) as redemptions,
                count(*) as passes from cover_passes p join outlets x on x.tenant_id=p.tenant_id and x.id=p.outlet_id
                where p.tenant_id=? and pos_day(p.tenant_id,x.id,p.created_at,x.timezone) between ?::date and ?::date
                and not exists(select 1 from cover_pass_redemptions r where r.tenant_id=p.tenant_id and r.cover_pass_id=p.id
                    and r.bill_id not in (select id from selected))
            """,tenant,from,to,tenant,tenant,from,to);
        counts.put("coverPasses",coverCounts.get("passes"));
        counts.put("coverRedemptions",coverCounts.get("redemptions"));
        var days=db.one("""
            select count(*) total,count(*) filter(where closed_at is null) unclosed
            from branch_days where tenant_id=? and business_date between ? and ?
            """,tenant,from,to);
        counts.put("businessDays",days.get("total"));
        counts.put("openBusinessDays",days.get("unclosed"));
        counts.put("businessDayEvents",db.one("select count(*) n from audit_log where "+DAY_AUDIT_FILTER,
            tenant,from.toString(),to.toString()).get("n"));
        counts.putAll(inventoryTransactionCounts(tenant,from,to));
        return counts;
    }

    @PutMapping("/tenants/{tenant}/profile")
    Map<String, Object> profile(@RequestHeader(value = "Authorization", required = false) String token,
                                @PathVariable UUID tenant, @Valid @RequestBody Profile value) {
        platform.session(token);
        return db.asTenant(tenant, () -> {
            Map<String, Object> result = db.one("""
                update tenants set name=?,receipt_address=?,phone=?,tax_number=? where id=? returning id, name
                """, value.name().strip(), value.address().strip(), value.phone().strip(), value.taxNumber().strip(), tenant);
            audit(tenant, tenant, "RESTAURANT_UPDATE", "Updated restaurant profile");
            return result;
        });
    }

    @GetMapping("/tenants/{tenant}/accounts")
    List<Map<String, Object>> accounts(@RequestHeader(value = "Authorization", required = false) String token,
                                       @PathVariable UUID tenant) {
        platform.session(token);
        return db.asTenant(tenant, () -> db.list("""
            select id, email as username, name, role, active from users
            where tenant_id=? order by name, id
            """, tenant));
    }

    @PutMapping("/tenants/{tenant}/accounts/{user}")
    Map<String, Object> account(@RequestHeader(value = "Authorization", required = false) String token,
                                @PathVariable UUID tenant, @PathVariable UUID user,
                                @Valid @RequestBody Account value) {
        platform.session(token);
        boolean rename = value.username() != null;
        boolean changeStatus = value.active() != null;
        if ((rename ? 1 : 0) + (changeStatus ? 1 : 0) + (value.resetPassword() ? 1 : 0) != 1 ||
                (rename && value.username().isBlank())) {
            throw new ApiException(422, "Choose exactly one account change.");
        }
        return db.asTenant(tenant, () -> {
            db.one("select id from tenants where id=? for update", tenant);
            Map<String, Object> current = db.one("select role from users where tenant_id=? and id=? for update", tenant, user);
            if (Boolean.FALSE.equals(value.active()) && "OWNER".equals(current.get("role")) &&
                    db.list("select id from users where tenant_id=? and id<>? and role='OWNER' and active limit 1", tenant, user).isEmpty()) {
                throw new ApiException(422, "The restaurant needs at least one active owner.");
            }
            String action;
            String temporary = null;
            if (rename) {
                String username = AuthService.normalizeEmail(value.username());
                if (!db.list("select id from users where tenant_id=? and email=? and id<>?", tenant, username, user).isEmpty()) {
                    throw new ApiException(409, "That username is already in use for this restaurant.");
                }
                db.update("update users set email=? where tenant_id=? and id=?", username, tenant, user);
                action = "ACCOUNT_USERNAME";
            } else if (changeStatus) {
                db.update("update users set active=? where tenant_id=? and id=?", value.active(), tenant, user);
                action = value.active() ? "ACCOUNT_ENABLE" : "ACCOUNT_DISABLE";
            } else {
                temporary = AuthService.randomToken();
                db.update("update users set password_hash=? where tenant_id=? and id=?", passwords.encode(temporary), tenant, user);
                action = "ACCOUNT_PASSWORD_RESET";
            }
            db.update("delete from auth_sessions where tenant_id=? and user_id=?", tenant, user);
            audit(tenant, user, action, value.reason().strip());
            return temporary == null ? Map.of("ok", true) : Map.of("temporaryPassword", temporary);
        });
    }

    @GetMapping("/audit")
    List<Map<String, Object>> audit(@RequestHeader(value = "Authorization", required = false) String token,
                                    @RequestParam(required = false) UUID tenant,
                                    @RequestParam(required = false) UUID subject, @RequestParam(defaultValue = "0") int offset) {
        platform.session(token);
        return db.list("""
            with entries as (
                select 'operation-' || id as id, tenant_id, subject_id, operator_email, action, reason, changed_at
                from platform_audit
                union all
                select 'subscription-' || id, tenant_id, tenant_id, operator_email, 'SUBSCRIPTION_UPDATE', reason, changed_at
                from platform_subscription_history
            )
            select e.*, t.name as restaurant from entries e left join tenants t on t.id=e.tenant_id
            where (cast(? as uuid) is null or e.tenant_id=?) and (cast(? as uuid) is null or e.subject_id=?)
            order by e.changed_at desc, e.id desc limit 200 offset ?
            """, tenant, tenant, subject, subject, Math.max(0,offset));
    }

    private void audit(UUID tenant, UUID subject, String action, String reason) {
        db.update("insert into platform_audit(tenant_id,subject_id,operator_email,action,reason) values (?,?,?,?,?)",
                tenant, subject, platform.operatorEmail(), action, reason);
    }
}
