package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.*;
import java.util.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/inventory/bar")
public class BarController {
    private final TenantJdbc db;
    private final InventoryService inventory;
    private final OperationsIdempotency keys;


    public BarController(TenantJdbc db,InventoryService inventory,OperationsIdempotency keys) {
        this.db=db;
        this.inventory=inventory;
        this.keys=keys;
    }

    public record Line(@NotNull UUID itemId, @Min(1) @Max(1000000) BigDecimal bottles,
        @PositiveOrZero @Max(1000000000000L) BigDecimal consumedMl, @PositiveOrZero @Max(1000000000000L) BigDecimal countedMl,
        @PositiveOrZero @Max(1000000000000L) BigDecimal fullBottles, @PositiveOrZero @Max(1000000000000L) BigDecimal looseMl,
        @PositiveOrZero @Max(1000000000000L) BigDecimal wasteMl, @PositiveOrZero Integer version, UUID entryId, Long expectedMl) {}
    public record Batch(@NotNull UUID branchId, @NotNull LocalDate date, @NotNull String kind,
        @Size(max=500) String reason, @NotEmpty @Size(max=500) List<@NotNull @Valid Line> lines) {}

    private void access(Actor a,UUID branch) {
        inventory.requireEnabled(a);
        if(!a.can("BAR_VIEW")) a.require("BAR_COUNTER");
        inventory.requireBranch(a,branch);
    }

    @GetMapping
    public Object read(@RequestParam UUID branchId,@RequestParam LocalDate from,@RequestParam LocalDate to,
                       @RequestParam(defaultValue="false") boolean report) {
        Actor a=Actor.current();
        return db.tx(a,()->{
            access(a,branchId);
            if(report || !from.equals(to)) a.require("BAR_REPORT");
            if(to.isBefore(from)) throw new ApiException(422,"Check the report dates.");
            var items=stock(a.tenantId(),branchId,from,to);
            var entries=db.list("""
                select e.*,i.name,i.bottle_ml from bar_entries e join inventory_items i
                  on i.tenant_id=e.tenant_id and i.id=e.item_id
                where e.tenant_id=? and e.branch_id=? and e.business_date between ? and ?
                order by e.business_date desc,e.created_at desc,i.name
                """,a.tenantId(),branchId,from,to);
            // Only the movement between the two areas is visible to both.
            if(!a.can("BAR_VIEW")) {
                for(var item:items) item.keySet().retainAll(Set.of("id","name","active","bottle_ml","opening_ml","issued","returned","consumed_ml","waste_ml","loose_ml"));
            }
            if(!a.can("BAR_COUNTER")) {
                for(var item:items) item.keySet().removeAll(Set.of("opening_ml","consumed_ml","waste_ml","loose_ml","counter_adjustment_ml"));
                entries=entries.stream().filter(e->!"CLOSE".equals(e.get("kind"))).toList();
            }
            var adjustments=a.can("BAR_COUNTER")?db.list("""
                select j.*,i.name,i.bottle_ml from bar_counter_adjustments j join inventory_items i
                on i.tenant_id=j.tenant_id and i.id=j.item_id
                where j.tenant_id=? and j.branch_id=? and j.business_date between ? and ?
                order by j.business_date desc,j.created_at desc
                """,a.tenantId(),branchId,from,to):List.<Map<String,Object>>of();
            return Map.of("items",items,"entries",entries,"counterAdjustments",adjustments);
        });
    }

    List<Map<String,Object>> stock(UUID tenant,UUID branchId,LocalDate from,LocalDate to) {
            return db.list("""
                with b as (select ?::uuid tenant, ?::uuid branch, ?::date f, ?::date z),
                movements as (
                  select m.inventory_item_id item_id,m.quantity_delta q,m.movement_type typ,
                    coalesce(e.business_date,m.business_date) movement_day
                  from inventory_movements m cross join b left join bar_entries e
                    on e.tenant_id=m.tenant_id and e.id=m.reference_id and m.reference_type in ('BAR_ISSUE','BAR_RETURN')
                  where m.tenant_id=b.tenant and m.branch_id=b.branch
                ), store as (
                  select item_id,sum(q) filter(where movement_day<f) opening,
                    sum(q) filter(where movement_day between f and z and typ='RECEIPT') purchased,
                    sum(-q) filter(where movement_day between f and z and typ='PURCHASE_RETURN') supplier_returns,
                    sum(q) filter(where movement_day between f and z and typ not in ('RECEIPT','PURCHASE_RETURN','BAR_ISSUE','BAR_RETURN')) adjustments,
                    sum(q) filter(where movement_day<=z) closing
                  from movements cross join b group by item_id
                ), counter as (
                  select e.item_id,
                    sum(case when kind='ISSUE' then bottles when kind='RETURN' then -bottles else 0 end)
                      filter(where business_date<f) opening_bottles,
                    sum(consumed_ml+waste_ml) filter(where business_date<f) used_before,
                    sum(bottles) filter(where business_date>=f and kind='ISSUE') issued,
                    sum(bottles) filter(where business_date>=f and kind='RETURN') returned,
                    sum(consumed_ml) filter(where business_date>=f) consumed,
                    sum(waste_ml) filter(where business_date>=f) wasted
                  from bar_entries e cross join b where e.tenant_id=b.tenant and e.branch_id=b.branch
                    and not e.draft and business_date<=z group by e.item_id
                ), corrections as (
                  select item_id,coalesce(sum(after_ml-before_ml) filter(where business_date<f),0) prior,
                    coalesce(sum(after_ml-before_ml) filter(where business_date between f and z),0) period
                  from bar_counter_adjustments cross join b
                  where tenant_id=b.tenant and branch_id=b.branch and business_date<=z group by item_id
                )
                select i.id,i.name,i.active,i.bottle_ml,i.minimum_bottles,
                  coalesce(s.opening,0) store_open,coalesce(s.purchased,0) purchased,
                  coalesce(s.supplier_returns,0) supplier_returns,coalesce(s.adjustments,0) adjustments,
                  coalesce(s.closing,0) store_close,
                  coalesce(c.opening_bottles,0)*i.bottle_ml-coalesce(c.used_before,0)+coalesce(j.prior,0) opening_ml,
                  coalesce(c.issued,0) issued,coalesce(c.returned,0) returned,
                  coalesce(c.consumed,0) consumed_ml,coalesce(c.wasted,0) waste_ml,coalesce(j.period,0) counter_adjustment_ml,
                  exists(select 1 from bar_entries e where e.tenant_id=b.tenant and e.branch_id=b.branch
                    and e.item_id=i.id and e.kind='CLOSE' and not e.draft and e.business_date=b.z) day_end_confirmed,
                  (select v.loose_ml from (
                    select e.loose_ml,e.business_date,e.updated_at stamp from bar_entries e
                     where e.tenant_id=b.tenant and e.branch_id=b.branch and e.item_id=i.id
                     and e.kind='CLOSE' and not e.draft and e.business_date<=b.z
                    union all select a.loose_ml,a.business_date,a.created_at from bar_counter_adjustments a
                     where a.tenant_id=b.tenant and a.branch_id=b.branch and a.item_id=i.id and a.business_date<=b.z
                  ) v order by v.business_date desc,v.stamp desc limit 1) loose_ml
                from inventory_items i cross join b left join store s on s.item_id=i.id left join counter c on c.item_id=i.id
                left join corrections j on j.item_id=i.id
                where i.tenant_id=b.tenant and i.bottle_ml is not null order by i.name
                """,tenant,branchId,from,to);
    }

    @PostMapping
    public Object post(@Valid @RequestBody Batch batch,@RequestHeader(value="Idempotency-Key",required=false) String key) {
        Actor a=Actor.current();
        return keys.execute(a,key,"POST /inventory/bar",batch,true,()->{
            access(a,batch.branchId());
            a.require("ISSUE".equals(batch.kind())?"BAR_VIEW":"BAR_COUNTER");
            a.require(switch(batch.kind()){
                case "DRAFT" -> "BAR_CONSUME";
                case "ISSUE","RETURN","CONFIRM","EDIT","RECEIVE" -> "BAR_"+batch.kind();
                case "UNDO" -> "BAR_EDIT";
                default -> throw new ApiException(422,"Unknown bar operation.");
            });
        },()->{
            LocalDate today=BusinessDayController.current(db,a.tenantId(),batch.branchId());
            if(batch.date().isBefore(today) && db.jdbc().queryForObject("select exists(select 1 from inventory_day_settings where tenant_id=? and branch_id=? and managed)",Boolean.class,a.tenantId(),batch.branchId())) a.require("DAY_CORRECT");
            if(batch.date().isAfter(today)) throw new ApiException(422,"Choose the current inventory business date or an earlier date.");
            if(Set.of("ISSUE","RETURN").contains(batch.kind()) && !batch.date().equals(today))
                throw new ApiException(422,"Use the current inventory business date for transfers. Refresh the page.");
            UUID loc=inventory.location(a,batch.branchId());
            String doc=batch.kind()+"-"+UUID.randomUUID().toString().substring(0,8).toUpperCase(Locale.ROOT);
            Set<UUID> seen=new HashSet<>();
            for(Line line:batch.lines().stream().sorted(Comparator.comparing(l->l.itemId().toString())).toList()){
                if(!seen.add(line.itemId())) throw new ApiException(422,"Select each bottle once.");
                save(a,loc,doc,batch,line);
            }
            return Map.of("saved",seen.size());
        });
    }

    private static long whole(BigDecimal value) {
        if(value==null || value.stripTrailingZeros().scale()>0)
            throw new ApiException(422,"Enter whole numbers for bar quantities.");
        return value.longValueExact();
    }

    private void save(Actor a,UUID loc,String doc,Batch b,Line l) {
        UUID tenant=a.tenantId(),branch=b.branchId(),item=l.itemId();
        String reason=Objects.toString(b.reason(),"").strip();
        inventory.lockStock(a,loc,item);
        var bottle=db.one("select bottle_ml,active from inventory_items where tenant_id=? and id=? and bottle_ml is not null for share",tenant,item);
        int capacity=((Number)bottle.get("bottle_ml")).intValue();
        if(b.kind().equals("RECEIVE")){
            int n=db.update("""
                update bar_entries set received_by=?,received_at=now() where tenant_id=? and branch_id=? and item_id=?
                and business_date=? and id=? and kind='ISSUE' and received_at is null
                """,a.name(),tenant,branch,item,b.date(),l.entryId());
            if(n!=1) throw new ApiException(409,"Issue missing or already acknowledged.");
            db.audit(a,null,"BAR_RECEIVE","BAR_ENTRY",l.entryId(),reason,l);
            return;
        }
        var balance=db.one("""
            select coalesce(sum(case kind when 'ISSUE' then bottles::bigint*? when 'RETURN' then -bottles::bigint*?
                else -consumed_ml-waste_ml end) filter(where not draft and (kind<>'CLOSE' or business_date<>?)),0)
                +coalesce((select sum(after_ml-before_ml) from bar_counter_adjustments
                  where tenant_id=? and branch_id=? and item_id=? and business_date<=?),0) ml,
                bool_or(business_date>?) or exists(select 1 from bar_counter_adjustments
                  where tenant_id=? and branch_id=? and item_id=? and business_date>?) later,
                bool_or(draft and business_date<?) pending
            from bar_entries where tenant_id=? and branch_id=? and item_id=?
            """,capacity,capacity,b.date(),tenant,branch,item,b.date(),b.date(),tenant,branch,item,b.date(),b.date(),tenant,branch,item);
        if(Boolean.TRUE.equals(balance.get("later")) || Boolean.TRUE.equals(balance.get("pending")))
            throw new ApiException(409,"Close earlier drafts first. Only the latest business day can be changed.");
        long available=((Number)balance.get("ml")).longValue();
        var rows=db.list("select * from bar_entries where tenant_id=? and branch_id=? and item_id=? and business_date=? and kind='CLOSE' for update",tenant,branch,item,b.date());
        var old=rows.isEmpty()?Map.<String,Object>of():rows.get(0);
        UUID id=old.isEmpty()?UUID.randomUUID():UUID.fromString(old.get("id").toString());
        if(b.kind().equals("UNDO")) {
            if(reason.isEmpty()) throw new ApiException(422,"Give a reason for undoing day-end.");
            if(old.isEmpty() || !Boolean.FALSE.equals(old.get("draft")) ||
                    !Objects.equals(old.get("version"),l.version()))
                throw new ApiException(409,"Day-end changed or is already open. Refresh before undoing.");
            if(l.expectedMl()==null || l.expectedMl()!=available)
                throw new ApiException(409,"Counter stock changed. Refresh before undoing.");
            // A draft has no effect on stock. Retain its count for review and the original in audit.
            db.update("""
                update bar_entries set draft=true,reason=?,staff=?,updated_at=now(),version=version+1
                where tenant_id=? and id=?
                """,reason,a.name(),tenant,id);
        } else if(b.kind().equals("ISSUE") || b.kind().equals("RETURN")){
            if(Boolean.FALSE.equals(old.get("draft"))) throw new ApiException(409,"This bottle has already been closed today.");
            if(!old.isEmpty()){
                // Invalidate stale draft counts and force the reviewer to see the new transfer.
                db.update("update bar_entries set version=version+1,counted_ml=null,loose_ml=null,consumed_ml=0,waste_ml=0,updated_at=now() where tenant_id=? and id=?",tenant,id);
                id=UUID.randomUUID();
            }
            boolean issue=b.kind().equals("ISSUE");
            if(issue && !Boolean.TRUE.equals(bottle.get("active"))) throw new ApiException(422,"This bottle is inactive.");
            if(l.bottles()==null || l.bottles().stripTrailingZeros().scale()>0) throw new ApiException(422,"Enter whole bottles.");
            if(!issue){
                var prior=db.list("""
                    select loose_ml from (
                      select loose_ml,business_date,updated_at stamp from bar_entries where tenant_id=? and branch_id=? and item_id=?
                        and kind='CLOSE' and not draft
                      union all select loose_ml,business_date,created_at from bar_counter_adjustments
                        where tenant_id=? and branch_id=? and item_id=?
                    ) q order by business_date desc,stamp desc limit 1
                    """,tenant,branch,item,tenant,branch,item);
                long loose=prior.isEmpty() || prior.get(0).get("loose_ml")==null ? available%capacity
                    : ((Number)prior.get(0).get("loose_ml")).longValue();
                if(available-loose<(long)capacity*l.bottles().intValueExact())
                    throw new ApiException(409,"Insufficient unopened bottles at counter.");
            }
            BigDecimal delta=issue?l.bottles().negate():l.bottles();
            inventory.ensureAvailable(a,loc,item,delta);
            String type="BAR_"+b.kind();
            inventory.movement(a,null,branch,loc,item,type,delta,type,id,reason,BigDecimal.ZERO);
            db.update("""
                insert into bar_entries(tenant_id,id,branch_id,item_id,document_no,business_date,kind,bottles,reason,staff,created_by)
                values(?,?,?,?,?,?,?,?,?,?,?)
                """,tenant,id,branch,item,doc,b.date(),b.kind(),l.bottles(),reason,a.name(),a.userId());
        } else {
            if(l.expectedMl()!=null && l.expectedMl()!=available)
                throw new ApiException(409,"Counter stock changed. Refresh before closing.");
            boolean edit=b.kind().equals("EDIT"), draft=b.kind().equals("DRAFT");
            boolean confirmed=Boolean.FALSE.equals(old.get("draft"));
            if(edit!=confirmed || !Objects.equals(old.getOrDefault("version",0),Objects.requireNonNullElse(l.version(),0)))
                throw new ApiException(409,"Day-end entry changed. Refresh and check the latest values.");
            long waste=whole(Objects.requireNonNullElse(l.wasteMl(),BigDecimal.ZERO));
            if(waste!=((Number)old.getOrDefault("waste_ml",0)).longValue()) a.require("BAR_WASTE");
            if((edit || waste>0) && reason.isEmpty()) throw new ApiException(422,"Give a reason for waste or corrections.");
            // Keep accepting V65 counts from open clients while restoring both older entry methods.
            boolean split=l.fullBottles()!=null || l.looseMl()!=null;
            if((split?1:0)+(l.consumedMl()!=null?1:0)+(l.countedMl()!=null?1:0)!=1)
                throw new ApiException(422,"Enter either consumption or physical closing stock.");
            Long counted=null, loose=null;
            if(split){
                loose=whole(l.looseMl());
                counted=whole(l.fullBottles())*capacity+loose;
            } else if(l.countedMl()!=null) {
                counted=whole(l.countedMl());
            }
            long consumed=counted==null?whole(l.consumedMl()):available-waste-counted;
            if(consumed<0 || consumed+waste>available)
                throw new ApiException(409,"Check consumption, waste and closing stock against available ml.");
            // Preserve a V65 bottle breakdown when confirming or editing an unchanged count.
            if(!split && old.get("loose_ml") instanceof Number priorLoose
                    && old.get("counted_ml") instanceof Number priorCount
                    && priorCount.longValue()==available-waste-consumed){
                counted=priorCount.longValue();
                loose=priorLoose.longValue();
            }
            if(old.isEmpty()){
                db.update("""
                    insert into bar_entries(tenant_id,id,branch_id,item_id,document_no,business_date,kind,draft,consumed_ml,waste_ml,counted_ml,loose_ml,reason,staff,created_by)
                    values(?,?,?,?,?,?,'CLOSE',?,?,?,?,?,?,?,?)
                    """,tenant,id,branch,item,doc,b.date(),draft,consumed,waste,counted,loose,reason,a.name(),a.userId());
            } else {
                db.update("""
                    update bar_entries set draft=?,consumed_ml=?,waste_ml=?,counted_ml=?,loose_ml=?,reason=?,staff=?,updated_at=now(),version=version+1
                    where tenant_id=? and id=?
                    """,draft,consumed,waste,counted,loose,reason,a.name(),tenant,id);
            }
        }
        db.audit(a,null,"BAR_"+b.kind(),"BAR_ENTRY",id,reason,Map.of("before",old,"line",l,"branchId",branch,"date",b.date().toString()));
    }
}
