package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.*;
import java.util.*;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/business-day")
public class BusinessDayController {
    private final TenantJdbc db;
    private final InventoryService inventory;
    private final InventoryClosingMail mail;

    static final ZoneId IST=ZoneId.of("Asia/Kolkata");

    public BusinessDayController(TenantJdbc db,InventoryService inventory,InventoryClosingMail mail){
        this.db=db;this.inventory=inventory;this.mail=mail;
    }

    record Change(@NotNull UUID branchId,@NotNull String action,LocalDate date,
        @Pattern(regexp="(?:[01][0-9]|2[0-3]):[0-5][0-9]") String closingTime,
        @Size(max=1280) String recipient,Boolean managed,Boolean emailEnabled) {}

    static LocalDate next(LocalDate today,LocalDate last){
        return last==null || last.isBefore(today)?today:last.plusDays(1);
    }

    static LocalDate current(TenantJdbc db,UUID tenant,UUID branch){
        return db.jdbc().queryForObject("""
            select coalesce((select max(business_date) from branch_days where tenant_id=? and branch_id=?
               and exists(select 1 from inventory_day_settings where tenant_id=? and branch_id=? and managed)),
               (now() at time zone 'Asia/Kolkata')::date)
            """,LocalDate.class,tenant,branch,tenant,branch);
    }

    @GetMapping
    public Map<String,Object> read(@RequestParam UUID branchId,@RequestParam(defaultValue="false") boolean details){
        Actor a=Actor.current();
        return db.tx(a,()->{
            inventory.requireBranch(a,branchId);
            return state(a,branchId,details);
        });
    }

    private Map<String,Object> state(Actor a,UUID branch,boolean details){
        var data=db.one("""
            select b.id branch_id,b.name,coalesce(s.managed,false) managed,
              to_char(time '00:00'+make_interval(mins=>coalesce(s.closing_minutes,180)),'HH24:MI') closing_time,
              coalesce(s.email_enabled,false) email_enabled,coalesce(s.recipient,'') recipient,d.business_date last_day,d.deadline,d.opened_at,d.opened_by,
              d.closed_at,d.closed_by,coalesce(s.managed and d.closed_at is null and d.deadline>clock_timestamp(),false) as active
            from branches b left join inventory_day_settings s on s.tenant_id=b.tenant_id and s.branch_id=b.id
            left join lateral (select * from branch_days where tenant_id=b.tenant_id and branch_id=b.id order by business_date desc limit 1) d on true
            where b.tenant_id=? and b.id=?
            """,a.tenantId(),branch);
        boolean owner="OWNER".equals(a.role());
        if(!owner)data.remove("recipient");
        else data.put("email_configured",mail.configured());
        LocalDate today=LocalDate.now(IST);
        LocalDate last=data.get("last_day")==null?null:LocalDate.parse(data.get("last_day").toString());
        LocalDate start=next(today,last);
        data.put("business_date",Boolean.TRUE.equals(data.get("managed"))&&last!=null?last:today);
        data.put("next_date",start);
        data.put("may_start",!start.isAfter(today.plusDays(1)));
        if(details&&(owner||a.can("DAY_START")||a.can("DAY_CLOSE"))){
            data.put("history",db.list("""
                select business_date,opened_at,opened_by,closed_at,closed_by,mail_state from branch_days
                where tenant_id=? and branch_id=? order by business_date desc limit 30
                """,a.tenantId(),branch));
            if(Boolean.TRUE.equals(data.get("active"))&&a.can("DAY_CLOSE"))
            {
                data.put("summary",summary(a.tenantId(),branch,last));
                if(a.can("BAR_VIEW")&&a.can("BAR_COUNTER")&&Boolean.TRUE.equals(db.one("select inventory_enabled from tenants where id=?",a.tenantId()).get("inventory_enabled")))
                    data.put("balances",mail.balances(a.tenantId(),branch,last));
            }
        }
        return data;
    }

    @PostMapping("/test-email")
    public Map<String,String> testEmail(@RequestParam UUID branchId){
        Actor a=Actor.current();
        if(!"OWNER".equals(a.role()))throw new ApiException(403,"Only owners can send test emails.");
        var saved=db.tx(a,()->{
            inventory.requireBranch(a,branchId);
            return state(a,branchId,false);
        });
        mail.test(saved.get("name").toString(),saved.get("recipient").toString());
        return Map.of("status","SENT");
    }

    @PostMapping
    public Map<String,Object> change(@Valid @RequestBody Change c){
        Actor a=Actor.current();
        UUID tenant=a.tenantId(),branch=c.branchId();
        return db.tx(a,()->{
            inventory.requireBranch(a,branch);
            db.one("select id from branches where tenant_id=? and id=? for no key update",tenant,branch);
            db.list("select managed from inventory_day_settings where tenant_id=? and branch_id=? for update",tenant,branch);
            var data=state(a,branch,false);
            boolean managed=Boolean.TRUE.equals(data.get("managed"));
            boolean open=data.get("opened_at")!=null && data.get("closed_at")==null;
            if("SETTINGS".equals(c.action())){
                if(!"OWNER".equals(a.role()))throw new ApiException(403,"Only owners can configure business days.");
                if(c.closingTime()==null||c.managed()==null||c.recipient()==null)throw new ApiException(422,"Check the business day settings.");
                if(open&&(!c.managed()||!c.closingTime().equals(data.get("closing_time"))))
                    throw new ApiException(409,"Close the active day before changing its schedule.");
                if(!c.managed()&&managed&&data.get("last_day")!=null&&LocalDate.parse(data.get("last_day").toString()).isAfter(LocalDate.now(IST)))
                    throw new ApiException(409,"Wait until the calendar reaches the last opened date.");
                if(c.managed()&&db.jdbc().queryForObject("select exists(select 1 from outlets where tenant_id=? and branch_id=? and timezone not in ('Asia/Kolkata','Asia/Calcutta'))",Boolean.class,tenant,branch))
                    throw new ApiException(422,"Business day management requires IST outlets.");
                String recipient=InventoryClosingMail.addresses(c.recipient());
                boolean send=c.emailEnabled()==null?!recipient.isEmpty():c.emailEnabled();
                if(send && recipient.isEmpty())throw new ApiException(422,"Add a recipient for closing reports.");
                if(!send||!c.managed()||!recipient.equals(data.get("recipient")))
                    db.update("update branch_days set report_body=null,mail_state='OFF' where tenant_id=? and branch_id=? and mail_state in ('PENDING','FAILED')",tenant,branch);
                db.update("""
                    insert into inventory_day_settings(tenant_id,branch_id,managed,closing_minutes,recipient,email_enabled,next_day)
                    values(?,?,?,?,?,?,current_date) on conflict(tenant_id,branch_id) do update
                    set managed=excluded.managed,closing_minutes=excluded.closing_minutes,recipient=excluded.recipient,email_enabled=excluded.email_enabled
                    """,tenant,branch,c.managed(),LocalTime.parse(c.closingTime()).toSecondOfDay()/60,recipient,send);
                db.audit(a,null,"BUSINESS_DAY_SETTINGS","BRANCH",branch,"",Map.of("enabled",c.managed(),"time",c.closingTime()));
            }else if("RETRY".equals(c.action())){
                if(!"OWNER".equals(a.role()))throw new ApiException(403,"Only owners can retry closing reports.");
                if(!managed||!Boolean.TRUE.equals(data.get("email_enabled"))||!mail.configured())
                    throw new ApiException(409,"Enable and configure closing email before retrying.");
                var failed=db.list("""
                    select report_body from branch_days where tenant_id=? and branch_id=? and business_date=?
                      and closed_at is not null and mail_state='FAILED' for update
                    """,tenant,branch,c.date());
                if(failed.isEmpty())throw new ApiException(409,"Only failed deliveries can be retried.");
                if(failed.getFirst().get("report_body")==null)
                    mail.queue(tenant,branch,c.date(),()->summary(tenant,branch,c.date()));
                db.update("""
                    update branch_days set attempts=0,mail_state='PENDING',mail_at=null
                    where tenant_id=? and branch_id=? and business_date=? and report_body is not null
                    """,tenant,branch,c.date());
                db.audit(a,null,"CLOSING_EMAIL_RETRY","BRANCH",branch,"",Map.of("date",c.date().toString()));
            }else{
                if(!managed||c.date()==null)throw new ApiException(409,"Enable business day management and choose a date.");
                if("START".equals(c.action())){
                    a.require("DAY_START");
                    if(open||!c.date().equals(data.get("next_date"))||!Boolean.TRUE.equals(data.get("may_start")))
                        throw new ApiException(409,"Day already open or date unavailable. Refresh before starting.");
                    var deadline=c.date().plusDays(1).atTime(LocalTime.parse(data.get("closing_time").toString())).atZone(IST).toOffsetDateTime();
                    db.update("insert into branch_days(tenant_id,branch_id,business_date,opened_by,deadline) values(?,?,?,?,?)",
                        tenant,branch,c.date(),a.name(),deadline);
                }else if("CLOSE".equals(c.action())){
                    a.require("DAY_CLOSE");
                    if(!open||!c.date().toString().equals(data.get("last_day")))throw new ApiException(409,"This day is no longer open.");
                    close(tenant,branch,c.date(),a.name(),false);
                }else throw new ApiException(422,"Unknown business day action.");
                db.audit(a,null,"BUSINESS_DAY_"+c.action(),"BRANCH",branch,"",Map.of("date",c.date().toString()));
            }
            return state(a,branch,true);
        });
    }

    private Map<String,Object> summary(UUID tenant,UUID branch,LocalDate date){
        var result=db.one("""
            with x as (select id from outlets where tenant_id=? and branch_id=?),
              d as (select pos_boundary(tenant_id,branch_id,business_date,'Asia/Kolkata') as opened_at,coalesce(closed_at,deadline) finish from branch_days where tenant_id=? and branch_id=? and business_date=?)
            select
              (select count(*) from orders where tenant_id=? and outlet_id in (select id from x) and status in ('OPEN','BILL_PENDING')) running_orders,
              (select count(*) from bills where tenant_id=? and outlet_id in (select id from x) and status='OPEN') unpaid_bills,
              (select count(*) from kots where tenant_id=? and outlet_id in (select id from x) and status in ('PENDING','PREPARING','SENT')) pending_kots,
              (select count(*) from qr_service_requests where tenant_id=? and outlet_id in (select id from x) and status='PENDING') pending_qr,
              (select count(*) from bar_entries where tenant_id=? and branch_id=? and draft) inventory_drafts,
              coalesce(sum(total) filter(where created_at>=opened_at and created_at<finish and status<>'CANCELLED' and not non_chargeable),0) billed,
              coalesce(sum(total) filter(where settled_at>=opened_at and settled_at<finish and status='PAID' and not non_chargeable),0) collected,
              coalesce(sum(discount) filter(where created_at>=opened_at and created_at<finish and status<>'CANCELLED'),0) discounts,
              count(*) filter(where created_at>=opened_at and created_at<finish and status='CANCELLED') cancellations,
              count(*) filter(where created_at>=opened_at and created_at<finish and non_chargeable) nc_bills
            from bills cross join d where tenant_id=? and outlet_id in (select id from x)
            """,tenant,branch,tenant,branch,date,tenant,tenant,tenant,tenant,tenant,branch,tenant);
        // Count historical collections even if the administrator disabled issuance during the day.
        if(Boolean.TRUE.equals(db.one("""
            select exists(select 1 from cover_passes p join outlets o on o.tenant_id=p.tenant_id and o.id=p.outlet_id
                where p.tenant_id=? and o.branch_id=?) as has_passes
            """,tenant,branch).get("has_passes"))){
            var net=OperationsMoney.amount(result.get("collected"));
            for(var row:ClosingReports.coverActivity(db,tenant,branch,date)){
                var amount=OperationsMoney.amount(row.get("amount"));
                net="Collection".equals(row.get("kind")) ? net.add(amount) : net.subtract(amount);
            }
            result.put("collected",net);
        }
        return result;
    }

    private void close(UUID tenant,UUID branch,LocalDate day,String staff,boolean automatic){
        int rows=db.update("""
            update branch_days set closed_at=least(clock_timestamp(),deadline),
              closed_by=case when clock_timestamp()>=deadline then 'Automatic' else ? end
            where tenant_id=? and branch_id=? and business_date=? and closed_at is null
              and (not ? or deadline<=clock_timestamp())
            """,staff,tenant,branch,day,automatic);
        if(rows!=1)return;
        mail.queue(tenant,branch,day,()->summary(tenant,branch,day));
    }

    @Scheduled(fixedDelay=15000)
    public void autoClose(){
        for(var t:db.list("select id from tenants")){
            UUID tenant=UUID.fromString(t.get("id").toString());
            try{
                var due=db.asTenant(tenant,()->db.list("select branch_id,business_date from branch_days where tenant_id=? and closed_at is null and deadline<=now()",tenant));
                for(var d:due){
                    UUID branch=UUID.fromString(d.get("branch_id").toString());
                    try { db.asTenant(tenant,()->{
                        db.one("select managed from inventory_day_settings where tenant_id=? and branch_id=? for update",tenant,branch);
                        close(tenant,branch,LocalDate.parse(d.get("business_date").toString()),"Automatic",true);
                        return true;
                    }); } catch(Exception ex){LoggerFactory.getLogger(getClass()).error("Day closing failed for branch {}",branch,ex);}
                }
            }catch(Exception ex){LoggerFactory.getLogger(getClass()).error("Day closing failed for {}",tenant,ex);}
        }
    }
}
