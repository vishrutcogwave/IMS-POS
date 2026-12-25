package com.restaurant.pos;

import org.springframework.web.bind.annotation.*;
import java.math.BigDecimal;
import java.util.*;

@RestController
@RequestMapping("/api/cover-passes")
public class CoverPassController {
    private final TenantJdbc db;
    private final OperationsSupport support;
    private final OperationsIdempotency keys;

    public CoverPassController(TenantJdbc db, OperationsSupport support, OperationsIdempotency keys) {
        this.db=db;
        this.support=support;
        this.keys=keys;
    }

    static void enabled(TenantJdbc db, Actor a) {
        if (!Boolean.TRUE.equals(db.one("select cover_charges_enabled from tenants where id=? for share", a.tenantId()).get("cover_charges_enabled")))
            throw new ApiException(403,"Cover charges are disabled.");
    }

    private void access(Actor a, UUID outlet) {
        db.outlet(a,outlet);
        enabled(db,a);
    }

    @GetMapping
    public Object list(@RequestParam UUID outletId) {
        Actor a=Actor.current();
        a.require("BILL");
        return db.tx(a,()->{
            access(a,outletId);
            return db.list("""
                select id,pass_code,email_status,customer_name,initial_amount,remaining_amount,payment_method,status,created_at,expires_at
                from cover_passes where tenant_id=? and outlet_id=? order by created_at desc limit 200
                """,a.tenantId(),outletId);
        });
    }

    public record CoverPassRequest(
        @jakarta.validation.constraints.NotNull UUID outletId,
        @jakarta.validation.constraints.NotBlank @jakarta.validation.constraints.Size(max=128) String customerName,
        @jakarta.validation.constraints.NotBlank @jakarta.validation.constraints.Size(max=32) String mobile,
        @jakarta.validation.constraints.Email @jakarta.validation.constraints.Size(max=128) String email,
        @jakarta.validation.constraints.NotNull @jakarta.validation.constraints.Positive @jakarta.validation.constraints.Digits(integer=10,fraction=2) BigDecimal amount,
        @jakarta.validation.constraints.NotBlank @jakarta.validation.constraints.Size(max=30) String paymentMethod,
        @jakarta.validation.constraints.Future java.time.OffsetDateTime expiresAt) {}

    @PostMapping
    public Object create(@jakarta.validation.Valid @RequestBody CoverPassRequest req,
                         @RequestHeader(value="Idempotency-Key",required=false) String key) {
        Actor a=Actor.current();
        a.require("BILL");
        return keys.execute(a,key,"POST /cover-passes",req,true,()->access(a,req.outletId()),()->{
            var outlet=support.outlet(a,req.outletId());
            if (!((List<?>)outlet.get("payment_methods")).contains(req.paymentMethod()) || "Cover pass".equals(req.paymentMethod()))
                throw new ApiException(422,"Select a configured payment method.");
            UUID id=UUID.randomUUID();
            String code="CP-"+UUID.randomUUID().toString().replace("-","").substring(0,16).toUpperCase(Locale.ROOT);
            String email=req.email()==null?"":req.email().strip();
            if(!email.isEmpty() && (email.contains(",") || email.contains("\r") || email.contains("\n")))
                throw new ApiException(422,"Enter one customer email address.");
            var pass=db.one("""
                insert into cover_passes (id,tenant_id,outlet_id,branch_id,pass_code,customer_name,mobile,email,
                    initial_amount,remaining_amount,payment_method,expires_at,created_by,email_status,email_requested_at)
                values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,case when ? then now() end)
                returning id,pass_code,email_status,customer_name,initial_amount,remaining_amount,payment_method,status,created_at,expires_at
                """,id,a.tenantId(),req.outletId(),UUID.fromString(outlet.get("branch_id").toString()),code,req.customerName().strip(),
                req.mobile().strip(),email,req.amount(),req.amount(),req.paymentMethod(),req.expiresAt(),a.name(),
                email.isEmpty()?"NONE":"PENDING",!email.isEmpty());
            db.audit(a,req.outletId(),"COVER_ISSUE","COVER_PASS",id,"",Map.of("amount",req.amount(),"method",req.paymentMethod()));
            return pass;
        });
    }

    @PostMapping("/{passId}/resend")
    public Object resend(@PathVariable UUID passId,@RequestBody Delivery request) {
        Actor a=Actor.current();
        a.require("BILL");
        return db.tx(a,()->{
            if(request.outletId()==null) throw new ApiException(422,"Select an outlet.");
            access(a,request.outletId());
            int queued=db.update("""
                update cover_passes set email_status='PENDING',email_requested_at=now()
                where tenant_id=? and outlet_id=? and id=? and status='ACTIVE' and remaining_amount>0
                and (expires_at is null or expires_at>now()) and email_status in ('FAILED','SENT')
                and email<>'' and (email_requested_at is null or email_requested_at<=now()-interval '60 seconds')
                """,a.tenantId(),request.outletId(),passId);
            if(queued==0) throw new ApiException(409,"Refresh the pass and wait a minute before resending an active pass.");
            db.audit(a,request.outletId(),"COVER_RESEND","COVER_PASS",passId,"",Map.of());
            return Map.of("email_status","PENDING");
        });
    }
    public record Delivery(UUID outletId) {}

    @PostMapping("/verify")
    public Object verify(@RequestBody Lookup lookup) {
        Actor a=Actor.current();
        a.require("BILL");
        return db.tx(a,()->{
            if(lookup.outletId()==null || lookup.code()==null) throw new ApiException(422,"Enter a cover pass.");
            access(a,lookup.outletId());
            return db.one("""
                select id,pass_code,customer_name,initial_amount,remaining_amount,payment_method,status,created_at,expires_at
                from cover_passes where tenant_id=? and outlet_id=? and pass_code=? and status='ACTIVE'
                    and remaining_amount>0 and (expires_at is null or expires_at>clock_timestamp())
                """,a.tenantId(),lookup.outletId(),lookup.code().strip().toUpperCase(Locale.ROOT));
        });
    }
    public record Lookup(UUID outletId,String code) {}
}
