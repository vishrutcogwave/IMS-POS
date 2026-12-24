package com.restaurant.pos;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;
import org.springframework.stereotype.Service;

@Service
final class ClosingReports {
    record Snapshot(String message,Map<String,List<List<Object>>> cash,Map<String,List<List<Object>>> stock) {}
    private final TenantJdbc db;
    private final ReportService reports;
    private final BarController bar;
    ClosingReports(TenantJdbc db,ReportService reports,BarController bar){
        this.db=db;this.reports=reports;this.bar=bar;
    }
    private static BigDecimal amount(Object v){return new BigDecimal(v.toString());}
    private static List<List<Object>> sheet(Map<String,List<List<Object>>> book,String name,Object... header){
        List<List<Object>> rows=new ArrayList<>();
        rows.add(List.of(header));book.put(name,rows);return rows;
    }
    static List<Map<String,Object>> coverActivity(TenantJdbc db,UUID tenant,UUID branch,LocalDate date){
        return db.list("""
                select o.name,ev.kind,ev.method,sum(ev.amount) as amount
                from cover_passes p join outlets o on o.tenant_id=p.tenant_id and o.id=p.outlet_id
                cross join lateral (
                    select 'Collection' as kind,p.payment_method as method,p.initial_amount as amount,p.created_at as stamp
                    union all select 'Redemption','Cover pass',r.amount_applied,r.applied_at
                        from cover_pass_redemptions r where r.tenant_id=p.tenant_id and r.cover_pass_id=p.id
                    union all select 'Reversal','Cover pass',-r.amount_applied,r.reversed_at
                        from cover_pass_redemptions r where r.tenant_id=p.tenant_id and r.cover_pass_id=p.id
                ) ev where p.tenant_id=? and o.branch_id=? and ev.stamp is not null
                    and pos_day(p.tenant_id,o.id,ev.stamp,o.timezone)=?
                group by o.id,o.name,ev.kind,ev.method order by o.name,ev.kind,ev.method
                """,tenant,branch,date);
    }
    Snapshot capture(UUID tenant,UUID branch,LocalDate date,Map<String,Object> totals){
        var info=db.one("select b.name,t.inventory_enabled,t.cover_charges_enabled from branches b join tenants t on t.id=b.tenant_id where b.tenant_id=? and b.id=?",tenant,branch);
        String name=info.get("name").toString();
        Map<String,List<List<Object>>> cash=new LinkedHashMap<>(),stock=new LinkedHashMap<>();
        var summary=sheet(cash,"Summary","Branch",name);
        summary.add(List.of("Business date",date.toString()));
        var bills=sheet(cash,"Cash Sheet","Outlet","Bill","Date","Time IST","Sale","Discount","Service charges","CGST","SGST","Tax","Round off","Grand total","Status");
        var payments=sheet(cash,"Payments","Outlet","Bill","Method","Amount");
        Map<String,BigDecimal> modes=new TreeMap<>();
        var charges=BigDecimal.ZERO;
        var outstanding=BigDecimal.ZERO;
        var sales=BigDecimal.ZERO;
        var discounts=BigDecimal.ZERO;
        var taxes=BigDecimal.ZERO;
        var rounding=BigDecimal.ZERO;
        for(var row:reports.closingCashSheet(tenant,branch,date)){
            bills.add(List.of(row.get("outlet"),row.get("bill_number"),row.get("date"),row.get("time"),
                row.get("sale"),row.get("discount"),row.get("charges"),row.get("cgst"),row.get("sgst"),
                row.get("tax"),row.get("rounding"),row.get("grand"),row.get("status")));
            charges=charges.add(amount(row.get("charges")));
            sales=sales.add(amount(row.get("sale")));
            discounts=discounts.add(amount(row.get("discount")));
            taxes=taxes.add(amount(row.get("tax")));
            rounding=rounding.add(amount(row.get("rounding")));
            if("Bill Pending".equals(row.get("status")))outstanding=outstanding.add(amount(row.get("grand")));
            if(row.get("payment_modes") instanceof Map<?,?> values)values.forEach((method,value)->{
                modes.merge(method.toString(),amount(value),BigDecimal::add);
                payments.add(List.of(row.get("outlet"),row.get("bill_number"),method,amount(value)));
            });
        }
        summary.add(List.of("Sales after discounts",sales));
        summary.add(List.of("Discounts",discounts));
        summary.add(List.of("Service charges",charges));
        summary.add(List.of("Tax",taxes));
        summary.add(List.of("Round off",rounding));
        summary.add(List.of("Total incl. pending",sales.add(charges).add(taxes).add(rounding)));
        summary.add(List.of("Outstanding on sheet",outstanding));
        summary.add(List.of("Net collections",totals.get("collected")));
        summary.add(List.of("NC bills",totals.get("nc_bills")));
        summary.add(List.of("Cancelled bills",totals.get("cancellations")));
        summary.add(List.of("All unpaid bills (count)",totals.get("unpaid_bills")));
        modes.forEach((key,value)->summary.add(List.of("Payment - "+key,value)));
        // Disabling new passes must not hide money already recorded for this business day.
        var activity=coverActivity(db,tenant,branch,date);
        if(!activity.isEmpty() || Boolean.TRUE.equals(info.get("cover_charges_enabled"))){
            var sheet=sheet(cash,"Cover activity","Outlet","Activity","Method","Amount");
            var collected=BigDecimal.ZERO;
            var redeemed=BigDecimal.ZERO;
            for(var row:activity){
                var value=amount(row.get("amount"));
                sheet.add(List.of(row.get("name"),row.get("kind"),row.get("method"),value));
                if("Collection".equals(row.get("kind"))) collected=collected.add(value);
                else redeemed=redeemed.add(value);
            }
            summary.add(List.of("Cover pass collections",collected));
            summary.add(List.of("Cover credit applied (net)",redeemed));
        }
        var kitchen=sheet(stock,"Kitchen","Item","Unit","Opening","Purchases","Supplier returns","Consumption","Wastage","Other adjustments","Closing");
        var main=sheet(stock,"Main Bar","Item","Bottle ml","Opening bottles","Purchased","Supplier returns","Issued","Counter returns","Adjustments","Closing bottles");
        var counter=sheet(stock,"Bar Counter","Item","Bottle ml","Opening ml","Received bottles","Returned bottles","Consumed ml","Waste ml","Adjustment ml","Closing ml","Full bottles","Loose ml","Count");
        if(Boolean.TRUE.equals(info.get("inventory_enabled"))){
            for(var r:db.list("""
                with m as (select inventory_item_id,quantity_delta q,movement_type typ,business_date<? prior
                  from inventory_movements where tenant_id=? and branch_id=? and business_date<=?)
                select i.name,i.base_unit,coalesce(sum(q) filter(where prior),0) opening,
                  coalesce(sum(q) filter(where not prior and typ='RECEIPT'),0) purchased,
                  coalesce(sum(-q) filter(where not prior and typ='PURCHASE_RETURN'),0) returned,
                  coalesce(sum(-q) filter(where not prior and typ in ('CONSUMPTION','REVERSAL')),0) used,
                  coalesce(sum(-q) filter(where not prior and typ in ('DAMAGE','WASTAGE','LOSS','EXPIRY')),0) waste,
                  coalesce(sum(q) filter(where not prior and typ not in ('RECEIPT','PURCHASE_RETURN','CONSUMPTION','REVERSAL','DAMAGE','WASTAGE','LOSS','EXPIRY')),0) adjusted,
                  coalesce(sum(q),0) closing from inventory_items i left join m on m.inventory_item_id=i.id
                  where i.tenant_id=? and i.bottle_ml is null group by i.id,i.name,i.base_unit order by i.name
                """,date,tenant,branch,date,tenant)){
                kitchen.add(List.of(r.get("name"),r.get("base_unit"),r.get("opening"),r.get("purchased"),r.get("returned"),
                    r.get("used"),r.get("waste"),r.get("adjusted"),r.get("closing")));
            }
            Set<Object> confirmed=new HashSet<>();
            for(var r:db.list("select item_id from bar_entries where tenant_id=? and branch_id=? and business_date=? and kind='CLOSE' and not draft",tenant,branch,date))
                confirmed.add(r.get("item_id"));
            for(var r:bar.stock(tenant,branch,date,date)){
                main.add(List.of(r.get("name"),r.get("bottle_ml"),r.get("store_open"),r.get("purchased"),r.get("supplier_returns"),
                    r.get("issued"),r.get("returned"),r.get("adjustments"),r.get("store_close")));
                long size=qty(r,"bottle_ml");
                long ml=qty(r,"opening_ml")+(qty(r,"issued")-qty(r,"returned"))*size-qty(r,"consumed_ml")-qty(r,"waste_ml")+qty(r,"counter_adjustment_ml");
                long loose=r.get("loose_ml")==null?ml%size:qty(r,"loose_ml");
                if(loose>ml||(ml-loose)%size!=0)loose=ml%size;
                counter.add(List.of(r.get("name"),size,r.get("opening_ml"),r.get("issued"),r.get("returned"),r.get("consumed_ml"),
                    r.get("waste_ml"),r.get("counter_adjustment_ml"),ml,(ml-loose)/size,loose,confirmed.contains(r.get("id"))?"Confirmed":"Unconfirmed"));
            }
        }
        String body=name+" | Business day "+date+"\nSales after discounts: "+sales+"\nNet collections: "+totals.get("collected")
            +"\nOutstanding on sheet: "+outstanding+"\nRunning orders: "+totals.get("running_orders")
            +"\nKitchen items: "+(kitchen.size()-1)+"\nBar items: "+(main.size()-1)
            +"\n\nSee Cash Sheet and Stock Report attached. Stock excludes drafts. Unconfirmed counts use posted movements.";
        sheet(stock,"Report","Branch",name).add(List.of("Business date",date.toString()));
        return new Snapshot(body,cash,stock);
    }
    private static long qty(Map<String,Object> row,String field){return ((Number)row.get(field)).longValue();}
}
