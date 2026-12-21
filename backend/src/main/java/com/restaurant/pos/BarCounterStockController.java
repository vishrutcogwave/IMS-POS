package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.LocalDate;
import java.util.*;
import org.springframework.web.bind.annotation.*;

/** Count corrections are separate from transfers and never change Main Bar stock. */
@RestController
@RequestMapping("/api/inventory/bar/counter-stock")
public class BarCounterStockController {
    private final TenantJdbc db;
    private final InventoryService inventory;
    private final BarController bar;
    private final OperationsIdempotency keys;
    public BarCounterStockController(TenantJdbc db, InventoryService inventory, BarController bar, OperationsIdempotency keys) {
        this.db=db; this.inventory=inventory; this.bar=bar; this.keys=keys;
    }
    public record Line(@NotNull UUID itemId, @NotBlank @Size(max=64) String revision, @NotNull @Min(1) @Max(100000) Long bottleMl,
        @NotNull @Min(0) @Max(1000000) Long fullBottles, @NotNull @Min(0) @Max(99999) Long looseMl) {}
    public record Batch(@NotNull UUID branchId, @NotNull LocalDate date, @Size(max=500) String reason,
        @NotEmpty @Size(max=500) List<@NotNull @Valid Line> lines) {}

    private void access(Actor a,UUID branch) {
        inventory.requireEnabled(a); a.require("BAR_COUNTER"); a.require("BAR_STOCK_IMPORT");
        inventory.requireBranch(a,branch);
    }
    private String revision(UUID tenant,UUID branch,UUID item) {
        return db.jdbc().queryForObject("""
            select md5(coalesce(string_agg(v,'|' order by v),''))
            from (
              select 'e:'||id||':'||version||':'||coalesce(received_at::text,'') v from bar_entries
                where tenant_id=? and branch_id=? and item_id=?
              union all select 'a:'||id from bar_counter_adjustments where tenant_id=? and branch_id=? and item_id=?
            ) q
            """,String.class,tenant,branch,item,tenant,branch,item);
    }
    @GetMapping
    public Object download(@RequestParam UUID branchId) {
        Actor a=Actor.current();
        return db.tx(a,()->{
            access(a,branchId);
            LocalDate date=BusinessDayController.current(db,a.tenantId(),branchId);
            UUID loc=inventory.location(a,branchId);
            for(var item:db.list("select id from inventory_items where tenant_id=? and bottle_ml is not null order by id",a.tenantId()))
                inventory.lockStock(a,loc,UUID.fromString(item.get("id").toString()));
            var rows=new ArrayList<Map<String,Object>>();
            for(var i:bar.stock(a.tenantId(),branchId,date,date)) {
                UUID id=UUID.fromString(i.get("id").toString());
                long size=num(i,"bottle_ml"), ml=num(i,"opening_ml")+(num(i,"issued")-num(i,"returned"))*size
                    -num(i,"consumed_ml")-num(i,"waste_ml")+num(i,"counter_adjustment_ml");
                if(ml<0) throw new ApiException(409,"Counter balance is negative. Reconcile stock first.");
                long loose=i.get("loose_ml")==null?ml%size:num(i,"loose_ml");
                if(loose>=size || loose>ml || (ml-loose)%size!=0) loose=ml%size;
                var row=new LinkedHashMap<String,Object>();
                row.put("itemId",id); row.put("name",i.get("name")); row.put("bottleMl",size);
                row.put("fullBottles",(ml-loose)/size); row.put("looseMl",loose); row.put("totalMl",ml);
                row.put("active",i.get("active")); row.put("revision",revision(a.tenantId(),branchId,id));
                rows.add(row);
            }
            return Map.of("branchId",branchId,"date",date,"items",rows);
        });
    }
    private long num(Map<String,Object> row,String key) { return ((Number)row.get(key)).longValue(); }
    @PostMapping("/preview")
    public Object preview(@Valid @RequestBody Batch b) {
        Actor a=Actor.current();
        return db.tx(a,()->{access(a,b.branchId());return process(a,b,false);});
    }
    @PostMapping
    public Object apply(@Valid @RequestBody Batch b,@RequestHeader(value="Idempotency-Key",required=false) String key) {
        Actor a=Actor.current();
        return keys.execute(a,key,"POST /inventory/bar/counter-stock",b,true,
            ()->access(a,b.branchId()),()->process(a,b,true));
    }
    private Object process(Actor a,Batch b,boolean save) {
        UUID tenant=a.tenantId(),branch=b.branchId();
        // Serialize with day close and all stock transfers for these items.
        db.one("select id from branches where tenant_id=? and id=? for no key update",tenant,branch);
        db.list("select managed from inventory_day_settings where tenant_id=? and branch_id=? for update",tenant,branch);
        LocalDate date=BusinessDayController.current(db,tenant,branch);
        if(!date.equals(b.date())) throw new ApiException(409,"Business date changed. Download a fresh workbook.");
        if(Boolean.TRUE.equals(db.jdbc().queryForObject("""
            select exists(select 1 from inventory_day_settings s where s.tenant_id=? and s.branch_id=? and s.managed
              and not exists(select 1 from branch_days d where d.tenant_id=s.tenant_id and d.branch_id=s.branch_id
                and d.business_date=? and d.closed_at is null and d.deadline>clock_timestamp()))
            """,Boolean.class,tenant,branch,date)))
            throw new ApiException(409,"Start the business day before updating counter stock.");
        if(save&&(b.reason()==null||b.reason().strip().length()<3))
            throw new ApiException(422,"Give a stock adjustment reason (at least 3 characters).");
        UUID loc=inventory.location(a,branch);
        var sorted=new ArrayList<>(b.lines()); sorted.sort(Comparator.comparing(l->l.itemId().toString()));
        var seen=new HashSet<UUID>(); var changes=new ArrayList<Map<String,Object>>();
        for(Line l:sorted) {
            UUID item=l.itemId();
            if(!seen.add(item)) throw new ApiException(422,"Duplicate bottle in workbook.");
            inventory.lockStock(a,loc,item);
            var master=db.list("select name,bottle_ml,active from inventory_items where tenant_id=? and id=? and bottle_ml is not null for share",tenant,item);
            if(master.isEmpty()||!Boolean.TRUE.equals(master.get(0).get("active"))) throw new ApiException(409,"Bottle is missing or inactive. Download a fresh workbook.");
            long size=num(master.get(0),"bottle_ml");
            if(l.bottleMl()!=size) throw new ApiException(422,"Bottle size changed or was edited. Download a fresh workbook.");
            if(l.looseMl()>=size) throw new ApiException(422,"Loose ml must be less than the bottle size.");
            if(!revision(tenant,branch,item).equals(l.revision())) throw new ApiException(409,"Stock changed for "+master.get(0).get("name")+". Download a fresh workbook.");
            if(Boolean.TRUE.equals(db.jdbc().queryForObject("""
                select exists(select 1 from bar_entries where tenant_id=? and branch_id=? and item_id=?
                  and (business_date>? or (business_date=? and kind='CLOSE')))
                  or exists(select 1 from bar_counter_adjustments where tenant_id=? and branch_id=? and item_id=? and business_date>?)
                """,Boolean.class,tenant,branch,item,date,date,tenant,branch,item,date)))
                throw new ApiException(409,"A day-end or later entry exists for this bottle. Resolve it before adjusting stock.");
            long before=db.jdbc().queryForObject("""
                select coalesce((select sum(case kind when 'ISSUE' then bottles::bigint*?
                  when 'RETURN' then -bottles::bigint*? else -consumed_ml-waste_ml end)
                  from bar_entries where tenant_id=? and branch_id=? and item_id=? and not draft),0)
                  +coalesce((select sum(after_ml-before_ml) from bar_counter_adjustments
                  where tenant_id=? and branch_id=? and item_id=?),0)
                """,Long.class,size,size,tenant,branch,item,tenant,branch,item);
            long after=l.fullBottles()*size+l.looseMl();
            if(before==after) continue;
            changes.add(Map.of("itemId",item,"name",master.get(0).get("name"),"beforeMl",before,"afterMl",after,"differenceMl",after-before));
            if(save) {
                UUID id=UUID.randomUUID();
                db.update("""
                    insert into bar_counter_adjustments(tenant_id,id,branch_id,item_id,business_date,before_ml,after_ml,loose_ml,reason,staff,created_by)
                    values(?,?,?,?,?,?,?,?,?,?,?)
                    """,tenant,id,branch,item,date,before,after,l.looseMl(),b.reason().strip(),a.name(),a.userId());
                db.audit(a,null,"BAR_STOCK_ADJUST","BAR_COUNTER_ADJUSTMENT",id,b.reason().strip(),
                    Map.of("branchId",branch,"itemId",item,"date",date.toString(),"beforeMl",before,"afterMl",after));
            }
        }
        return Map.of("changes",changes,"saved",save?changes.size():0);
    }
}
