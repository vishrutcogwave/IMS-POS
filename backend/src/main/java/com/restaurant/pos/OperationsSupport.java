package com.restaurant.pos;

import org.springframework.stereotype.Component;
import java.math.BigDecimal;
import java.util.*;

@Component
public class OperationsSupport {
    record NumberedDocument(String number, int series) {}
    final TenantJdbc db;
    public OperationsSupport(TenantJdbc db) { this.db=db; }
    static UUID id(Object value) { return UUID.fromString(value.toString()); }
    static UUID id(Map<String,Object> row) { return id(row.get("id")); }
    static String text(Object value) { return value == null ? "" : value.toString(); }
    static int integer(Object value) { return ((Number)value).intValue(); }
    @SuppressWarnings("unchecked")
    static Map<String,Object> object(Object value) { return new LinkedHashMap<>((Map<String,Object>)value); }
    @SuppressWarnings("unchecked")
    static List<Map<String,Object>> objects(Object value) { return value == null ? List.of() : (List<Map<String,Object>>)value; }
    static void reason(String reason) { if(reason==null || reason.isBlank() || reason.length()>2000) throw new ApiException(422,"A reason is required (maximum 2000 characters)"); }
    static void version(Map<String,Object> row, Integer version) {
        if(version==null || integer(row.get("version"))!=version) throw new ApiException(409,"The record changed. Refresh before trying again.");
    }
    static void open(Map<String,Object> order) { if(!Set.of("DRAFT","OPEN").contains(text(order.get("status")))) throw new ApiException(409,"Only a draft or open order can be edited"); }
    public Map<String,Object> outlet(Actor a,UUID outlet) {
        db.outlet(a,outlet);
        Map<String,Object> row = db.one("select o.*,b.payment_methods as branch_payment_methods from outlets o join branches b on b.tenant_id=o.tenant_id and b.id=o.branch_id where o.tenant_id=? and o.id=?",a.tenantId(),outlet);
        row.put("payment_methods", row.remove("branch_payment_methods"));
        Map<String,String> methodLabels = new LinkedHashMap<>();
        methodLabels.put("CASH", "Cash"); methodLabels.put("CARD", "Card"); methodLabels.put("UPI", "UPI");
        for (Map<String,Object> method : db.list("select code,name from payment_method_masters where tenant_id=?", a.tenantId())) methodLabels.put((String)method.get("code"), (String)method.get("name"));
        row.put("payment_method_labels", methodLabels);
        return row;
    }
    // A single outlet advisory lock precedes order/table/bill/KOT row locks. This also
    // serializes table creation and transfer, including an initially empty target table.
    void lockOutlet(Actor a,UUID outlet) {
        db.outlet(a,outlet);
        db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))",a.tenantId()+":operations:"+outlet);
    }
    public Map<String,Object> order(Actor a,UUID id,boolean lock) {
        Map<String,Object> row=db.one("select * from orders where tenant_id=? and id=?",a.tenantId(),id);
        UUID outlet=id(row.get("outlet_id")); db.outlet(a,outlet);
        if(lock) { lockOutlet(a,outlet); row=db.one("select * from orders where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,id); }
        return row;
    }
    public Map<String,Object> bill(Actor a,UUID id,boolean lock) {
        Map<String,Object> row=db.one("select * from bills where tenant_id=? and id=?",a.tenantId(),id);
        UUID outlet=id(row.get("outlet_id")); db.outlet(a,outlet);
        Map<String,Object> order=order(a,id(row.get("order_id")),lock);
        if(!outlet.equals(id(order.get("outlet_id")))) throw new ApiException(404,"Bill not found");
        if(lock) row=db.one("select * from bills where tenant_id=? and outlet_id=? and order_id=? and id=? for update",a.tenantId(),outlet,id(order),id);
        return row;
    }
    public Map<String,Object> kot(Actor a,UUID id,boolean lock) {
        Map<String,Object> row=db.one("select * from kots where tenant_id=? and id=?",a.tenantId(),id);
        UUID outlet=id(row.get("outlet_id")); db.outlet(a,outlet);
        Map<String,Object> order=order(a,id(row.get("order_id")),lock);
        if(!outlet.equals(id(order.get("outlet_id")))) throw new ApiException(404,"Ticket not found");
        if(lock) row=db.one("select * from kots where tenant_id=? and outlet_id=? and order_id=? and id=? for update",a.tenantId(),outlet,id(order),id);
        return row;
    }
    public Map<String,Object> printer(Actor a,UUID id) {
        Map<String,Object> row=db.one("select * from printers where tenant_id=? and id=?",a.tenantId(),id);
        db.outlet(a,id(row.get("outlet_id"))); return row;
    }
    public Map<String,Object> job(Actor a,UUID id,boolean lock) {
        Map<String,Object> row=db.one("select * from print_jobs where tenant_id=? and id=?",a.tenantId(),id);
        UUID outlet=id(row.get("outlet_id")); db.outlet(a,outlet);
        if(lock) row=db.one("select * from print_jobs where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,id);
        return row;
    }
    List<Map<String,Object>> lines(Actor a,Map<String,Object> order,boolean active) {
        UUID outlet=id(order.get("outlet_id")); db.outlet(a,outlet);
        return db.list("select i.* from order_items i join orders o on o.tenant_id=i.tenant_id and o.id=i.order_id where i.tenant_id=? and o.tenant_id=? and o.outlet_id=? and i.order_id=?"+(active?" and not i.cancelled":"")+" order by i.id",a.tenantId(),a.tenantId(),outlet,id(order));
    }
    Map<String,Object> line(Actor a,Map<String,Object> order,UUID lineId) {
        UUID outlet=id(order.get("outlet_id")); db.outlet(a,outlet);
        return db.one("select i.* from order_items i join orders o on o.tenant_id=i.tenant_id and o.id=i.order_id where i.tenant_id=? and o.tenant_id=? and o.outlet_id=? and i.order_id=? and i.id=? for update of i",a.tenantId(),a.tenantId(),outlet,id(order),lineId);
    }
    void bump(Actor a,Map<String,Object> order) {
        db.update("update orders set version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",a.tenantId(),id(order.get("outlet_id")),id(order));
    }
    String number(Actor a,UUID outlet,String kind) {
        db.outlet(a,outlet);
        Map<String,Object> row=db.one("insert into document_counters(tenant_id,outlet_id,kind,value) values(?,?,?,1) on conflict(tenant_id,outlet_id,kind) do update set value=document_counters.value+1 where document_counters.tenant_id=? and document_counters.outlet_id=? returning value",a.tenantId(),outlet,kind,a.tenantId(),outlet);
        return kind+"-"+String.format(java.util.Locale.ROOT,"%06d",((Number)row.get("value")).longValue());
    }
    NumberedDocument kotNumber(Actor a, UUID outlet) {
        db.outlet(a,outlet);
        Map<String,Object> row=db.one("""
            insert into document_counters(tenant_id,outlet_id,kind,value) values(?,?,'KOT',1)
            on conflict(tenant_id,outlet_id,kind) do update set value=document_counters.value+1
            returning value,generation
            """,a.tenantId(),outlet);
        return new NumberedDocument("KOT-"+String.format(java.util.Locale.ROOT,"%06d",((Number)row.get("value")).longValue()),integer(row.get("generation")));
    }
    NumberedDocument billNumber(Actor actor, UUID outlet, boolean nc) {
        UUID branch=id(db.one("select branch_id from outlets where tenant_id=? and id=? for share",actor.tenantId(),outlet).get("branch_id"));
        String kind=nc?"NC-BILL":"BILL";
        var row=db.one("""
            insert into branch_bill_counters(tenant_id,branch_id,kind,value) values(?,?,?,1)
            on conflict(tenant_id,branch_id,kind) do update set value=branch_bill_counters.value+1
            returning value,generation
            """,actor.tenantId(),branch,kind);
        return new NumberedDocument(kind+"-"+row.get("value"),integer(row.get("generation")));
    }

    Map<String,Object> menu(Actor a,UUID outlet,UUID menuId) {
        return menu(a,outlet,menuId,null);
    }
    Map<String,Object> menu(Actor a,UUID outlet,UUID menuId,UUID categoryId) {
        db.outlet(a,outlet);
        var rows=db.list("""
            select m.*,c.id as selected_category_id,c.name as category_name,c.available as category_available
            from menu_items m join menu_item_categories mc on mc.tenant_id=m.tenant_id and mc.outlet_id=m.outlet_id and mc.menu_item_id=m.id
            join categories c on c.tenant_id=mc.tenant_id and c.outlet_id=mc.outlet_id and c.id=mc.category_id
            where m.tenant_id=? and m.outlet_id=? and m.id=? and c.id=coalesce(?::uuid,m.category_id)
            """,a.tenantId(),outlet,menuId,categoryId);
        if(rows.isEmpty()) throw new ApiException(422,"This item is not assigned to the selected category.");
        Map<String,Object> menu=new LinkedHashMap<>(rows.getFirst());
        menu.put("category_id",menu.get("selected_category_id"));
        return menu;
    }
    void assertDiscount(Actor a,Map<String,Object> order) {
        OperationsMoney.price(lines(a,order,true),OperationsMoney.amount(order.get("discount")));
    }
    void assertDiscountIncrease(Actor a,BigDecimal subtotal,BigDecimal current,BigDecimal requested) {
        if(requested.compareTo(current)<=0) return;
        a.require("DISCOUNT");
        if("OWNER".equals(a.role())) return;
        Map<String,Object> configured=db.one("select discount_limit_type,discount_limit_value from users where tenant_id=? and id=?",a.tenantId(),a.userId());
        String type=String.valueOf(configured.get("discount_limit_type"));
        BigDecimal limit=OperationsMoney.amount(configured.get("discount_limit_value"));
        BigDecimal allowed=type.equals("AMOUNT")?OperationsMoney.money(limit):OperationsMoney.money(subtotal.multiply(limit).divide(new BigDecimal("100"),2,java.math.RoundingMode.HALF_UP));
        if(requested.compareTo(allowed)>0) {
            String limitText=type.equals("AMOUNT")?"₹"+limit.stripTrailingZeros().toPlainString():limit.stripTrailingZeros().toPlainString()+"% of item subtotal (₹"+allowed.toPlainString()+" on this bill)";
            throw new ApiException(422,"This login can discount up to "+limitText+".",Map.of("discount","Reduce the discount to the limit allowed for this login."));
        }
    }
    Map<String,Object> menuGroup(Actor a,UUID outlet,UUID category,UUID requested) {
        var rows=db.list("""
            select g.id,g.name from categories c join category_menu_groups cg
            on (cg.tenant_id,cg.outlet_id,cg.category_id)=(c.tenant_id,c.outlet_id,c.id)
            join menu_groups g on (g.tenant_id,g.outlet_id,g.id)=(cg.tenant_id,cg.outlet_id,cg.group_id)
            where c.tenant_id=? and c.outlet_id=? and c.id=? and g.id=coalesce(?::uuid,c.group_id)
            """,a.tenantId(),outlet,category,requested);
        if(rows.isEmpty()) throw new ApiException(422,"This category is not assigned to the selected group.");
        return rows.getFirst();
    }
    Map<String,Object> snapshot(Actor a,UUID outlet,Map<String,Object> line) {
        Map<String,Object> copy=new LinkedHashMap<>(line);
        // Category names are captured before billing and never joined to the live menu in reports.
        Map<String,Object> category=db.one("select name from categories where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,id(line.get("category_id")));
        copy.put("category_name",line.get("menu_item_id")==null ? "Open " + line.get("menu_group_name") : category.get("name"));
        copy.remove("tenant_id"); return copy;
    }
}
