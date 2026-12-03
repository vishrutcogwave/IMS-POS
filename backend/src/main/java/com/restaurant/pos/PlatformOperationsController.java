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
            Map<String,Object> property=db.one("select slug from tenants where id=? for update",tenant);
            if(!property.get("slug").equals(value.confirmSlug())) throw new ApiException(422,"Type the exact Property ID to confirm this transaction reset.");
            lockTenantOutlets(tenant);
            Map<String,Object> counts=transactionCounts(tenant,value.from(),value.to());
            long orders=((Number)counts.get("orders")).longValue();
            if(orders>0) {
                // Preserve the self-reference integrity of print job retry chains. Jobs that printed
                // these transaction documents are removed; unrelated print history stays intact.
                db.update("""
                    update print_jobs child set original_job_id=null
                    where child.tenant_id=? and child.original_job_id in (
                      select parent.id from print_jobs parent where parent.tenant_id=? and parent.reference_id in (
                        select b.id from bills b where b.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=b.tenant_id and o.id=b.order_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))
                        union select k.id from kots k where k.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=k.tenant_id and o.id=k.order_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))
                      )
                    )
                    """,tenant,tenant,tenant,value.from(),value.to(),tenant,value.from(),value.to());
                db.update("""
                    delete from print_jobs j where j.tenant_id=? and j.reference_id in (
                      select b.id from bills b where b.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=b.tenant_id and o.id=b.order_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))
                      union select k.id from kots k where k.tenant_id=? and exists (select 1 from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=k.tenant_id and o.id=k.order_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))
                    )
                    """,tenant,tenant,value.from(),value.to(),tenant,value.from(),value.to());
                db.update("delete from payments p where p.tenant_id=? and p.bill_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from bill_adjustments a where a.tenant_id=? and a.bill_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from bill_items i where i.tenant_id=? and i.bill_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from kot_items i where i.tenant_id=? and i.kot_id in (select k.id from kots k join orders o on o.tenant_id=k.tenant_id and o.id=k.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where k.tenant_id=? and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone))",tenant,tenant,value.from(),value.to());
                db.update("delete from kots k using orders o, outlets x where k.tenant_id=? and o.tenant_id=k.tenant_id and o.id=k.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone)",tenant,value.from(),value.to());
                db.update("delete from bills b using orders o, outlets x where b.tenant_id=? and o.tenant_id=b.tenant_id and o.id=b.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone)",tenant,value.from(),value.to());
                db.update("delete from order_items i using orders o, outlets x where i.tenant_id=? and o.tenant_id=i.tenant_id and o.id=i.order_id and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone)",tenant,value.from(),value.to());
                db.update("delete from orders o using outlets x where o.tenant_id=? and x.tenant_id=o.tenant_id and x.id=o.outlet_id and o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone)",tenant,value.from(),value.to());
            }
            String auditReason=value.reason().strip()+"; business dates "+value.from()+" to "+value.to()+"; orders="+orders+", bills="+counts.get("bills")+", payments="+counts.get("payments")+", KOTs="+counts.get("kots");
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

    private Map<String,Object> transactionCounts(UUID tenant, LocalDate from, LocalDate to) {
        String range="o.created_at >= (cast(? as date)::timestamp at time zone x.timezone) and o.created_at < ((cast(? as date)+1)::timestamp at time zone x.timezone)";
        long orders=((Number)db.one("select count(*) n from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where o.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long bills=((Number)db.one("select count(*) n from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long payments=((Number)db.one("select count(*) n from payments p join bills b on b.tenant_id=p.tenant_id and b.id=p.bill_id join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where p.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long kots=((Number)db.one("select count(*) n from kots k join orders o on o.tenant_id=k.tenant_id and o.id=k.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where k.tenant_id=? and "+range,tenant,from,to).get("n")).longValue();
        long printJobs=((Number)db.one("select count(*) n from print_jobs j where j.tenant_id=? and j.reference_id in (select b.id from bills b join orders o on o.tenant_id=b.tenant_id and o.id=b.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where b.tenant_id=? and "+range+" union select k.id from kots k join orders o on o.tenant_id=k.tenant_id and o.id=k.order_id join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id where k.tenant_id=? and "+range+")",tenant,tenant,from,to,tenant,from,to).get("n")).longValue();
        return new java.util.LinkedHashMap<>(Map.of("orders",orders,"bills",bills,"payments",payments,"kots",kots,"printJobs",printJobs));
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
                                    @RequestParam(required = false) UUID subject) {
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
            order by e.changed_at desc, e.id desc limit 200
            """, tenant, tenant, subject, subject);
    }

    private void audit(UUID tenant, UUID subject, String action, String reason) {
        db.update("insert into platform_audit(tenant_id,subject_id,operator_email,action,reason) values (?,?,?,?,?)",
                tenant, subject, platform.operatorEmail(), action, reason);
    }
}
