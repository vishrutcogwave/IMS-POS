package com.restaurant.pos;

import org.springframework.stereotype.Service;
import java.math.BigDecimal;
import java.util.*;
import static com.restaurant.pos.OperationsSupport.*;

@Service
public class OrderService {
    private final TenantJdbc db;
    private final OperationsSupport support;
    private final PrintingService printing;
    public OrderService(TenantJdbc db,OperationsSupport support,PrintingService printing) { this.db=db; this.support=support; this.printing=printing; }

    public List<Map<String,Object>> list(Actor a,UUID outlet,String status) {
        db.outlet(a,outlet);
        String filter;
        if(status==null || "active".equalsIgnoreCase(status)) filter=" and o.service_mode<>'OPEN_BILL' and o.status in ('OPEN','BILL_PENDING')";
        else if("all".equalsIgnoreCase(status)) filter="";
        else {
            String value=status.toUpperCase(Locale.ROOT);
            if(!Set.of("DRAFT","OPEN","BILL_PENDING","SETTLED","CANCELLED").contains(value)) throw new ApiException(400,"Invalid order status filter");
            filter=" and o.status='"+value+"'";
        }
        List<Map<String,Object>> orders=db.list("select o.*,o.number as order_number,t.name as table_name,t.section as table_section from orders o left join restaurant_tables t on t.tenant_id=o.tenant_id and t.outlet_id=o.outlet_id and t.id=o.table_id where o.tenant_id=? and o.outlet_id=?"+filter+" order by o.created_at desc,o.id",a.tenantId(),outlet);
        for(Map<String,Object> order:orders) {
            List<Map<String,Object>> lines=support.lines(a,order,true);
            order.put("items",lines);
            order.putAll(OperationsMoney.totals(OperationsMoney.price(lines,OperationsMoney.amount(order.get("discount")))));
        }
        return orders;
    }
    public Map<String,Object> detail(Actor a,UUID orderId) {
        Map<String,Object> order=new LinkedHashMap<>(support.order(a,orderId,false)); UUID outlet=id(order.get("outlet_id"));
        List<Map<String,Object>> lines=support.lines(a,order,false);
        order.put("order_number",order.get("number"));
        order.put("items",lines);
        order.putAll(OperationsMoney.totals(OperationsMoney.price(lines.stream().filter(l -> !Boolean.TRUE.equals(l.get("cancelled"))).toList(),OperationsMoney.amount(order.get("discount")))));
        Map<String,Object> table=order.get("table_id")==null?Map.of():db.one("select name,section from restaurant_tables where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,id(order.get("table_id")));
        order.put("table_name",table.get("name")); order.put("table_section",table.get("section"));
        List<Map<String,Object>> kots=db.list("select k.*,k.number as kot_number from kots k where k.tenant_id=? and k.outlet_id=? and exists (select 1 from kot_items ki join order_items oi on oi.tenant_id=ki.tenant_id and oi.id=ki.order_item_id where ki.tenant_id=k.tenant_id and ki.kot_id=k.id and oi.order_id=?) order by k.created_at,k.id",a.tenantId(),outlet,orderId);
        for(Map<String,Object> kot:kots) {
            kot.put("order_number",order.get("number"));
            kot.put("table_name",order.get("table_name"));
            kot.put("table_section",order.get("table_section"));
            kot.put("service_mode",order.get("service_mode"));
            var items=kotLines(a,kot);
            describeTicket(kot,items);
            kot.put("order_id",orderId);
            kot.put("items",items.stream().filter(i->orderId.equals(id(i.get("serving_order")))).toList());
        }
        order.put("kots",kots);
        order.put("bills",db.list("select *,number as bill_number from bills where tenant_id=? and outlet_id=? and order_id=? order by number_series nulls last,regexp_replace(number,'[^0-9]','','g')::bigint nulls last,created_at,id",a.tenantId(),outlet,orderId));
        return order;
    }
    public Map<String,Object> create(Actor a,OperationsDtos.CreateOrder request) {
        return createOrder(a,request);
    }
    Map<String,Object> createQrOrder(Actor a,OperationsDtos.CreateOrder request) {
        return createOrder(a,request);
    }
    void lockQrOutlet(Actor a,UUID outletId) {
        support.outlet(a,outletId);
        support.lockOutlet(a,outletId);
    }
    private Map<String,Object> createOrder(Actor a,OperationsDtos.CreateOrder request) {
        Map<String,Object> outlet=support.outlet(a,request.outletId()); support.lockOutlet(a,request.outletId());
        if(!(outlet.get("service_modes") instanceof List<?> modes) || !modes.contains(request.serviceMode())) throw new ApiException(422,"Service mode is not enabled for this outlet");
        if("DINE_IN".equals(request.serviceMode())) {
            if(request.tableId()==null) throw new ApiException(422,"Dine-in orders require a table");
            db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),request.outletId(),request.tableId());
        } else if(request.tableId()!=null) throw new ApiException(422,"Only dine-in orders can occupy a table");
        String stewardName=text(request.waiterName()).strip();
        if(request.stewardId()!=null) {
            var stewards=db.list("select s.name from stewards s join outlets o on o.tenant_id=s.tenant_id and o.branch_id=s.branch_id where s.tenant_id=? and o.id=? and s.id=? and s.active",
                    a.tenantId(),request.outletId(),request.stewardId());
            if(stewards.isEmpty()) throw new ApiException(422,"Select an active steward for this outlet.",
                    Map.of("stewardId","This steward is unavailable for the selected branch."));
            stewardName=text(stewards.getFirst().get("name"));
        }
        if(request.tableId()!=null) {
            List<Map<String,Object>> existing=db.list("""
                select id from orders where tenant_id=? and outlet_id=? and table_id=? and status in ('OPEN','BILL_PENDING','DRAFT')
                order by case when status='DRAFT' then 1 else 0 end,created_at desc,id desc limit 1 for update
                """,a.tenantId(),request.outletId(),request.tableId());
            if(!existing.isEmpty()) return detail(a,id(existing.getFirst()));
        }
        UUID order=UUID.randomUUID(); String number=support.number(a,request.outletId(),"ORD");
        db.update("insert into orders(id,tenant_id,outlet_id,table_id,number,service_mode,covers,notes,customer_name,waiter_name,created_by,status,parallel_table_order) values(?,?,?,?,?,?,?,?,?,?,?,'DRAFT',false)",order,a.tenantId(),request.outletId(),request.tableId(),number,request.serviceMode(),request.covers(),text(request.notes()),text(request.customerName()),stewardName,a.userId());
        db.audit(a,request.outletId(),"ORDER_CREATE","ORDER",order,"",Map.of("number",number,"table_id",request.tableId()==null?"":request.tableId().toString()));
        return detail(a,order);
    }
    private void availableTable(Actor a,UUID outlet,UUID table,UUID except) {
        List<Map<String,Object>> occupants=db.list("select id from orders where tenant_id=? and outlet_id=? and table_id=? and status in ('OPEN','BILL_PENDING')",a.tenantId(),outlet,table);
        if(occupants.stream().anyMatch(o -> !id(o).equals(except))) throw new ApiException(409,"Table already has an active order");
    }
    public Map<String,Object> add(Actor a,UUID orderId,OperationsDtos.AddItem request) {
        return add(a,orderId,request,null);
    }
    public Map<String,Object> addOpenCategoryItem(Actor a,UUID orderId,OperationsDtos.OpenCategoryItem request) {
        a.require("ORDER"); a.require("OPEN_BILL");
        Map<String,Object> order=support.order(a,orderId,true);
        open(order); version(order,request.version());
        UUID outlet=id(order.get("outlet_id"));
        var group=support.menuGroup(a,outlet,request.categoryId(),request.groupId());
        var category=db.one("select name,available from categories where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,request.categoryId());
        if(!Boolean.TRUE.equals(category.get("available"))) throw new ApiException(422,"Category is unavailable.");
        if(support.lines(a,order,false).size()>=500) throw new ApiException(422,"An order can contain at most 500 lines.");
        BigDecimal tax=BigDecimal.ZERO;
        if(request.taxId()!=null) tax=OperationsMoney.amount(db.one("select rate from menu_taxes where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,request.taxId()).get("rate"));
        UUID line=UUID.randomUUID();
        db.update("insert into order_items(id,tenant_id,order_id,menu_item_id,category_id,name,quantity,unit_price,tax_rate,notes,menu_group_id,menu_group_name) values(?,?,?,null,?,?,?,?,?,?,?,?)",
                line,a.tenantId(),orderId,request.categoryId(),request.name().strip(),request.quantity(),request.rate(),tax,text(request.notes()),id(group),group.get("name"));
        if("DRAFT".equals(order.get("status"))) db.update("update orders set status='OPEN' where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,orderId);
        support.assertDiscount(a,order); support.bump(a,order);
        db.audit(a,outlet,"OPEN_CATEGORY_ADD","ORDER_ITEM",line,"",Map.of("order_id",orderId,"group_id",request.groupId(),"rate",request.rate(),"tax_rate",tax));
        return detail(a,orderId);
    }
    Map<String,Object> addQrItem(Actor a,UUID orderId,OperationsDtos.AddItem request,UUID qrRequestLineId) {
        return add(a,orderId,request,qrRequestLineId);
    }
    private Map<String,Object> add(Actor a,UUID orderId,OperationsDtos.AddItem request,UUID qrRequestLineId) {
        Map<String,Object> order=support.order(a,orderId,true); open(order); UUID outlet=id(order.get("outlet_id"));
        // Appending a new line is safe against an older open-order version under the outlet lock.
        // Other edits and billing still require the exact current version.
        if(!"OPEN".equals(order.get("status")) || request.version()==null || request.version()>integer(order.get("version"))) version(order,request.version());
        if("DRAFT".equals(order.get("status")) && order.get("table_id")!=null) {
            UUID table=id(order.get("table_id"));
            db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,table);
            availableTable(a,outlet,table,orderId);
        }
        if(support.lines(a,order,false).size()>=500) throw new ApiException(422,"An order can contain at most 500 distinct lines");
        Map<String,Object> menu=support.menu(a,outlet,request.menuItemId(),request.categoryId());
        Map<String,Object> group=support.menuGroup(a,outlet,id(menu.get("category_id")),request.groupId());
        if(!Boolean.TRUE.equals(menu.get("available"))) throw new ApiException(422,"Menu item is unavailable");
        if(!Boolean.TRUE.equals(menu.get("category_available"))) throw new ApiException(422,"This menu category is unavailable.");
        String variant=text(request.variant()); BigDecimal price=OperationsMoney.amount(menu.get("price"));
        if(!variant.isEmpty()) price=choice(objects(menu.get("variants")),variant,"variant");
        List<String> names=request.modifiers()==null?List.of():request.modifiers();
        if(new HashSet<>(names).size()!=names.size()) throw new ApiException(422,"Duplicate modifiers are not allowed");
        List<Map<String,Object>> modifiers=new ArrayList<>();
        for(String name:names) {
            BigDecimal extra=choice(objects(menu.get("modifiers")),name,"modifier"); price=price.add(extra);
            modifiers.add(Map.of("name",name,"price",extra));
        }
        price=OperationsMoney.money(price);
        db.update("insert into order_items(id,tenant_id,order_id,menu_item_id,category_id,name,quantity,unit_price,tax_rate,variant,modifiers,notes,qr_request_line_id,menu_group_id,menu_group_name) values(?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?,?)",UUID.randomUUID(),a.tenantId(),orderId,request.menuItemId(),id(menu.get("category_id")),menu.get("name"),request.quantity(),price,menu.get("tax_rate"),variant,db.json(modifiers),text(request.notes()),qrRequestLineId,id(group),group.get("name"));
        if("DRAFT".equals(order.get("status"))) db.update("update orders set status='OPEN' where tenant_id=? and outlet_id=? and id=? and status='DRAFT'",a.tenantId(),outlet,orderId);
        support.assertDiscount(a,order); support.bump(a,order); return detail(a,orderId);
    }
    private BigDecimal choice(List<Map<String,Object>> choices,String name,String type) {
        List<Map<String,Object>> matches=choices.stream().filter(c -> name.equals(c.get("name"))).toList();
        if(matches.size()!=1) throw new ApiException(422,"Unknown or ambiguous "+type+": "+name);
        return OperationsMoney.money(OperationsMoney.amount(matches.get(0).get("price")));
    }
    public Map<String,Object> edit(Actor a,UUID orderId,OperationsDtos.EditOrder request) {
        Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); open(order);
        BigDecimal discount=OperationsMoney.amount(order.get("discount"));
        if(request.discount()!=null && request.discount().compareTo(discount)!=0) {
            BigDecimal subtotal=support.lines(a,order,true).stream().map(line->OperationsMoney.amount(line.get("unit_price")).multiply(BigDecimal.valueOf(integer(line.get("quantity"))))).reduce(OperationsMoney.ZERO,BigDecimal::add);
            discount=OperationsMoney.money(request.discount()); support.assertDiscountIncrease(a,subtotal,OperationsMoney.amount(order.get("discount")),discount);
        }
        OperationsMoney.price(support.lines(a,order,true),discount);
        db.update("update orders set notes=?,customer_name=?,discount=?,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",request.notes()==null?order.get("notes"):request.notes(),request.customerName()==null?order.get("customer_name"):request.customerName(),discount,a.tenantId(),id(order.get("outlet_id")),orderId);
        if(discount.compareTo(OperationsMoney.amount(order.get("discount")))!=0) db.audit(a,id(order.get("outlet_id")),"ORDER_DISCOUNT","ORDER",orderId,"",Map.of("before",order.get("discount"),"after",discount));
        return detail(a,orderId);
    }
    public Map<String,Object> editItem(Actor a,UUID orderId,UUID lineId,OperationsDtos.EditItem request) {
        Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); open(order);
        Map<String,Object> line=support.line(a,order,lineId); unsent(line);
        db.update("update order_items set quantity=?,notes=? where tenant_id=? and order_id=? and id=?",request.quantity(),request.notes()==null?line.get("notes"):request.notes(),a.tenantId(),orderId,lineId);
        support.assertDiscount(a,order); support.bump(a,order); return detail(a,orderId);
    }
    private void unsent(Map<String,Object> line) {
        if(Boolean.TRUE.equals(line.get("cancelled"))) throw new ApiException(409,"Line is cancelled");
        if(integer(line.get("sent_quantity"))!=0) throw new ApiException(409,"Sent lines are immutable. Add a new line or cancel its complete KOT.");
    }
    public Map<String,Object> cancelItem(Actor a,UUID orderId,UUID lineId,OperationsDtos.RemoveItem request) {
        Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); open(order);
        Map<String,Object> line=support.line(a,order,lineId);
        if(Boolean.TRUE.equals(line.get("cancelled"))) throw new ApiException(409,"Line is cancelled");
        boolean sent = integer(line.get("sent_quantity")) > 0;
        boolean qrRequested = line.get("qr_request_line_id") != null;
        if (qrRequested) reason(request.reason());
        if (sent) {
            a.require("CANCEL");
            reason(request.reason());
            UUID outlet=id(order.get("outlet_id"));
            List<Map<String,Object>> matches=db.list("""
                    select k.* from kots k join kot_items i on i.tenant_id=k.tenant_id and i.kot_id=k.id
                    where k.tenant_id=? and k.outlet_id=? and i.order_item_id=? and k.status<>'CANCELLED'
                    for update of k
                    """,a.tenantId(),outlet,lineId);
            if(matches.size()!=1) throw new ApiException(409,"The sent item needs exactly one active kitchen ticket before it can be removed.");
            Map<String,Object> kot=matches.get(0);
            List<Map<String,Object>> outstanding=activeKotLines(a,order,kot);
            List<Map<String,Object>> removed=outstanding.stream().filter(i -> id(i.get("order_item_id")).equals(lineId)).toList();
            if(removed.size()!=1) throw new ApiException(409,"Kitchen item quantities changed. Reload the order.");
            int remaining = integer(line.get("quantity"));
            int quantity = request.quantity() == null ? remaining : request.quantity();
            if (quantity < 1 || quantity > remaining) {
                throw new ApiException(422,"Enter a void quantity between 1 and " + remaining + ".");
            }
            if (quantity == remaining) {
                cancelKotLines(a,order,kot,removed,removed.size()==outstanding.size(),request.reason());
            } else {
                var item = kotQuantity(removed.getFirst(), quantity);
                printing.cancelKotJob(a,kot,request.reason(),List.of(object(item.get("snapshot"))),false);
                markQrItemDeclined(a,line,quantity,request.reason());
                db.update("update order_items set quantity=quantity-?,sent_quantity=sent_quantity-? where tenant_id=? and order_id=? and id=?",
                        quantity,quantity,a.tenantId(),orderId,lineId);
                db.audit(a,outlet,"KOT_CANCEL","KOT",id(kot),request.reason(),Map.of(
                        "order_id",orderId,"number",kot.get("number"),"items",List.of(item),"wholeTicket",false,
                        "ncDepartment",text(kot.get("nc_department_name"))));
            }
        } else {
            if (!a.can("CANCEL")) a.require("ORDER");
            int remaining=integer(line.get("quantity"));
            int quantity=request.quantity()==null?remaining:request.quantity();
            if(quantity<1 || quantity>remaining) throw new ApiException(422,"Enter a quantity between 1 and " + remaining + ".");
            markQrItemDeclined(a,line,quantity,request.reason());
            if(quantity==remaining) db.update("update order_items set cancelled=true where tenant_id=? and order_id=? and id=?",a.tenantId(),orderId,lineId);
            else db.update("update order_items set quantity=quantity-? where tenant_id=? and order_id=? and id=?",quantity,a.tenantId(),orderId,lineId);
        }
        finishItemRemoval(a,order,(sent || qrRequested) ? request.reason() : "Last item removed");
        db.audit(a,id(order.get("outlet_id")),"ORDER_ITEM_CANCEL","ORDER_ITEM",lineId,text(request.reason()),Map.of("order_id",orderId,"line",line)); return detail(a,orderId);
    }
    public Map<String,Object> transfer(Actor a,UUID orderId,OperationsDtos.Transfer request) {
        reason(request.reason()); Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); open(order);
        if(!"DINE_IN".equals(order.get("service_mode"))) throw new ApiException(422,"Only dine-in orders can be transferred");
        UUID outlet=id(order.get("outlet_id")),oldTable=id(order.get("table_id"));
        db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,request.tableId());
        db.list("select id from restaurant_tables where tenant_id=? and outlet_id=? and id in (?,?) order by id for update",a.tenantId(),outlet,oldTable,request.tableId());
        availableTable(a,outlet,request.tableId(),orderId);
        db.update("update orders set table_id=?,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",request.tableId(),a.tenantId(),outlet,orderId);
        db.audit(a,outlet,"TABLE_TRANSFER","ORDER",orderId,request.reason(),Map.of("from_table_id",oldTable,"to_table_id",request.tableId())); return detail(a,orderId);
    }
    // The outlet lock serializes table creation, billing, KOT changes and both sides of a move.
    public Map<String,Object> transferItems(Actor a,UUID orderId,OperationsDtos.ItemTransfer request) {
        var source=support.order(a,orderId,true);
        version(source,request.version());
        UUID tenant=a.tenantId(),outlet=id(source.get("outlet_id")),table=request.tableId();
        if(request.reason().strip().length()<3 || table.toString().equals(text(source.get("table_id"))))
            throw new ApiException(422,"Choose another table and give a reason.");
        checkTransferOrder(a,source);
        var target=db.one("select name,section from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",tenant,outlet,table);
        var from=db.one("select name,section from restaurant_tables where tenant_id=? and outlet_id=? and id=?",tenant,outlet,id(source.get("table_id")));
        var occupants=db.list("""
            select * from orders where tenant_id=? and outlet_id=? and table_id=?
            and status in ('DRAFT','OPEN','BILL_PENDING') for update
            """,tenant,outlet,table);
        if(occupants.size()>1 || (occupants.isEmpty() && (request.destinationOrderId()!=null || request.destinationVersion()!=null))
                || (!occupants.isEmpty() && !id(occupants.getFirst()).equals(request.destinationOrderId())))
            throw new ApiException(409,"Destination occupancy changed or is ambiguous. Refresh and choose again.");
        UUID destination;
        if(occupants.isEmpty()){
            destination=id(createOrder(a,new OperationsDtos.CreateOrder(outlet,"DINE_IN",table,1,"","",text(source.get("waiter_name")),null,false)));
            db.update("update orders set status='OPEN' where tenant_id=? and id=? and status='DRAFT'",tenant,destination);
        } else {
            version(occupants.getFirst(),request.destinationVersion());
            destination=id(occupants.getFirst());
        }
        var dest=support.order(a,destination,true);
        checkTransferOrder(a,dest);
        if(support.lines(a,dest,false).size()+request.items().size()>500)
            throw new ApiException(422,"An order can contain at most 500 lines.");
        var seen=new HashSet<UUID>();
        var slips=new LinkedHashMap<UUID,List<Map<String,Object>>>();
        for(var part:request.items()){
            if(!seen.add(part.itemId())) throw new ApiException(422,"Select each order line only once.");
            var line=support.line(a,source,part.itemId());
            int qty=part.quantity(),available=integer(line.get("quantity")),sent=integer(line.get("sent_quantity"));
            if(Boolean.TRUE.equals(line.get("cancelled")) || qty>available || (sent!=0 && sent!=available))
                throw new ApiException(409,"Item quantity changed. Refresh the order.");
            var tickets=db.list("""
                select i.*,k.number,k.nc_department_name from kot_items i join kots k on k.tenant_id=i.tenant_id and k.id=i.kot_id
                where i.tenant_id=? and k.outlet_id=? and i.order_item_id=? and k.status<>'CANCELLED' for update
                """,tenant,outlet,id(line));
            if(tickets.size()!=(sent==0?0:1)) throw new ApiException(409,"Kitchen ticket changed. Refresh the order.");
            UUID moved=id(line);
            if(qty==available){
                db.update("update order_items set order_id=? where tenant_id=? and order_id=? and id=?",destination,tenant,orderId,moved);
            }else{
                moved=UUID.randomUUID();
                db.update("""
                    insert into order_items(id,tenant_id,order_id,menu_item_id,category_id,name,quantity,sent_quantity,
                      unit_price,tax_rate,variant,modifiers,notes,non_chargeable,qr_request_line_id,menu_group_id,menu_group_name,transfer_fragment)
                    select ?,tenant_id,?,menu_item_id,category_id,name,?,?,
                      unit_price,tax_rate,variant,modifiers,notes,non_chargeable,qr_request_line_id,menu_group_id,menu_group_name,true
                    from order_items where tenant_id=? and order_id=? and id=?
                    """,moved,destination,qty,sent==0?0:qty,tenant,orderId,id(line));
                db.update("update order_items set quantity=quantity-?,sent_quantity=sent_quantity-? where tenant_id=? and id=?",
                        qty,sent==0?0:qty,tenant,id(line));
                if(sent>0){
                    var ki=tickets.getFirst();
                    // Keep previously voided units on the original fragment for the NC reconciliation.
                    db.update("update kot_items set quantity=quantity-?,snapshot=snapshot||jsonb_build_object('quantity',quantity-?) where tenant_id=? and id=?",
                            qty,qty,tenant,id(ki));
                    db.update("""
                        insert into kot_items(id,tenant_id,kot_id,order_item_id,quantity,snapshot,ready)
                        select ?,tenant_id,kot_id,?,?,snapshot||jsonb_build_object('id',?::uuid,'quantity',?::integer),ready
                        from kot_items where tenant_id=? and id=?
                        """,UUID.randomUUID(),moved,qty,moved,qty,tenant,id(ki));
                }
            }
            var log=new LinkedHashMap<String,Object>();
            log.put("from_table",from.get("name"));log.put("to_table",target.get("name"));
            log.put("from_order",source.get("number"));log.put("to_order",dest.get("number"));
            log.put("destination_order_id",destination);log.put("source_line_id",id(line));log.put("destination_line_id",moved);
            log.put("item",line.get("name"));log.put("variant",line.get("variant"));log.put("quantity",qty);
            if(sent>0){
                var ki=tickets.getFirst();
                log.put("kot",ki.get("number"));log.put("nc_department",ki.get("nc_department_name"));
                var slip=new LinkedHashMap<>(object(ki.get("snapshot")));
                slip.put("quantity",qty);
                slip.put("name","MOVE ONLY: "+text(line.get("name")));
                slips.computeIfAbsent(id(ki.get("kot_id")),k->new ArrayList<>()).add(slip);
            }
            db.audit(a,outlet,"ITEM_TRANSFER","ORDER",orderId,request.reason().strip(),log);
        }
        if(request.printSlip()){
            a.require("PRINT");
            for(var entry:slips.entrySet()){
                var original=printing.original(a,outlet,"KOT",entry.getKey());
                // Older Windows agents preserve custom headings only for KOT reprints.
                var payload=printing.payload(a,dest,"KOT TRANSFER REPRINT",text(object(original.get("payload")).get("reference")),entry.getValue());
                payload.put("title","ITEM TRANSFER / KOT REPRINT");
                payload.put("notes","DO NOT PREPARE AGAIN · "+from.get("name")+" to "+target.get("name"));
                payload.put("table",target.get("name"));payload.put("tableSection",target.get("section"));
                printing.enqueue(a,outlet,id(original.get("printer_id")),"KOT",entry.getKey(),id(original),payload);
            }
        }
        if(support.lines(a,source,true).isEmpty()){
            if(OperationsMoney.amount(source.get("discount")).signum()>0)
                throw new ApiException(409,"Remove the order discount before moving all items.");
            db.update("update orders set status='CANCELLED',version=version+1,updated_at=now() where tenant_id=? and id=?",tenant,orderId);
        }else{
            support.assertDiscount(a,source);support.bump(a,source);
        }
        followQrItems(a,orderId);
        support.bump(a,dest);
        return detail(a,destination);
    }

    // Keep a split QR request active while another table still has part of it.
    // The guest token and original table are never reassigned.
    void followQrItems(Actor a, UUID orderId) {
        db.update("""
            with remaining as (
              select r.id, (array_agg(distinct oi.order_id order by oi.order_id)
                        filter(where o.status in ('OPEN','BILL_PENDING')))[1] next_order,
                     bool_and(o.status='SETTLED') paid
              from qr_service_requests r
              join qr_request_lines q on q.tenant_id=r.tenant_id and q.request_id=r.id
              join order_items oi on oi.tenant_id=q.tenant_id and oi.qr_request_line_id=q.id and not oi.cancelled
              join orders o on o.tenant_id=oi.tenant_id and o.id=oi.order_id and o.outlet_id=r.outlet_id
              where r.tenant_id=? and r.order_id=? and r.request_type='ORDER' and r.status='ACCEPTED'
              group by r.id
              having not bool_or(oi.order_id=r.order_id and o.status in ('OPEN','BILL_PENDING'))
            )
            update qr_service_requests r set order_id=coalesce(m.next_order,r.order_id),
              status=case when m.paid then 'COMPLETED' else r.status end,updated_at=now()
            from remaining m where r.tenant_id=? and r.id=m.id
            """,a.tenantId(),orderId,a.tenantId());
    }

    private void checkTransferOrder(Actor a,Map<String,Object> order){
        if(!"DINE_IN".equals(order.get("service_mode")) || !"OPEN".equals(order.get("status"))
            || !db.list("select id from bills where tenant_id=? and order_id=? and status<>'CANCELLED'",a.tenantId(),id(order)).isEmpty())
            throw new ApiException(409,"Only unbilled, open dine-in orders can transfer items.");
        if(db.list("""
            select o.id from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id
            where o.tenant_id=? and o.id=? and pos_day(o.tenant_id,o.outlet_id,o.created_at,x.timezone)
             =pos_day(o.tenant_id,o.outlet_id,now(),x.timezone)
            """,a.tenantId(),id(order)).isEmpty())
            throw new ApiException(409,"Transfers must stay within the current business day.");
    }

    public Map<String,Object> send(Actor a,UUID orderId,OperationsDtos.SendKot request) {
        Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); open(order); UUID outlet=id(order.get("outlet_id"));
        List<Map<String,Object>> unsent=support.lines(a,order,true).stream().filter(l -> integer(l.get("sent_quantity"))<integer(l.get("quantity"))).toList();
        if(unsent.isEmpty()) throw new ApiException(409,"There are no unsent items");
        String ncReason=text(request.ncReason()).strip();
        UUID departmentId=request.ncDepartmentId();
        boolean nonChargeable=departmentId!=null;
        String department=null;
        if(nonChargeable) {
            if(ncReason.isBlank()) throw new ApiException(422,"Enter a reason for the non-chargeable KOT.",Map.of("ncReason","Enter an NC reason."));
            var departments=db.list("select name from nc_departments where tenant_id=? and outlet_id=? and id=? and active",a.tenantId(),outlet,departmentId);
            if(departments.isEmpty()) throw new ApiException(422,"Select an active NC department for this outlet.",Map.of("ncDepartmentId","Select an active NC department."));
            department=text(departments.getFirst().get("name"));
        } else if(!ncReason.isBlank()) {
            throw new ApiException(422,"Select an NC department when entering an NC reason.",Map.of("ncDepartmentId","Select an NC department."));
        }
        Map<UUID,List<Map<String,Object>>> groups=new LinkedHashMap<>();
        // Resolve every route and every snapshot before allocating document numbers or writing anything.
        for(Map<String,Object> line:unsent) {
            if(integer(line.get("sent_quantity"))!=0) throw new ApiException(409,"Partial previously sent lines require operator reconciliation");
            Map<String,Object> menu=line.get("menu_item_id")==null ? Map.of("available",true,"category_available",true) : support.menu(a,outlet,id(line.get("menu_item_id")),id(line.get("category_id")));
            support.menuGroup(a,outlet,id(line.get("category_id")),line.get("menu_group_id")==null?null:id(line.get("menu_group_id")));
            if(!Boolean.TRUE.equals(menu.get("available")) || !Boolean.TRUE.equals(menu.get("category_available")))
                throw new ApiException(409,"Item or category is no longer available: "+line.get("name")+". Remove it before sending the KOT.");
            Map<String,Object> printer=printing.route(a,outlet,id(line.get("category_id")));
            if(printer==null) throw new ApiException(422,"No enabled kitchen route or fallback for item: "+line.get("name"));
            groups.computeIfAbsent(id(printer),p -> new ArrayList<>()).add(support.snapshot(a,outlet,line));
        }
        var printJobs = new ArrayList<UUID>();
        for(Map.Entry<UUID,List<Map<String,Object>>> group:groups.entrySet()) {
            UUID kot=UUID.randomUUID(); OperationsSupport.NumberedDocument allocated=support.kotNumber(a,outlet);
            String number=allocated.number();
            db.update("insert into kots(id,tenant_id,outlet_id,order_id,printer_id,number,number_series,nc_department_id,nc_department_name,nc_reason) values(?,?,?,?,?,?,?,?,?,?)",
                    kot,a.tenantId(),outlet,orderId,group.getKey(),number,allocated.series(),departmentId,department,nonChargeable?ncReason:null);
            for(Map<String,Object> line:group.getValue()) {
                db.update("insert into kot_items(id,tenant_id,kot_id,order_item_id,quantity,snapshot) values(?,?,?,?,?,?::jsonb)",UUID.randomUUID(),a.tenantId(),kot,id(line),line.get("quantity"),db.json(line));
                if(nonChargeable) db.update("update order_items set sent_quantity=quantity,non_chargeable=true,unit_price=0,tax_rate=0 where tenant_id=? and order_id=? and id=? and not cancelled and sent_quantity=0",a.tenantId(),orderId,id(line));
                else db.update("update order_items set sent_quantity=quantity where tenant_id=? and order_id=? and id=? and not cancelled and sent_quantity=0",a.tenantId(),orderId,id(line));
            }
            var payload=printing.payload(a,order,nonChargeable?"NC KOT":"KITCHEN ORDER",number,group.getValue());
            if(nonChargeable) {
                payload.put("ncDepartment",department);
                payload.put("reason",ncReason);
                payload.put("notes","NC department: "+department+(text(payload.get("notes")).isBlank()?"":" | "+payload.get("notes")));
            }
            printJobs.add(id(printing.enqueue(a,outlet,group.getKey(),"KOT",kot,null,payload,
                    printing.autoPrint(a, outlet, nonChargeable ? "nc_kot_on_send" : "kot_on_send"))));
            db.audit(a,outlet,nonChargeable?"NC_KOT_SEND":"KOT_SEND","KOT",kot,ncReason,
                    nonChargeable?Map.of("order_id",orderId,"number",number,"department",department,"departmentId",departmentId):Map.of("order_id",orderId,"number",number));
        }
        // Sending a KOT only starts kitchen preparation. Keep the guest request
        // active until the linked order is fully settled.
        if(nonChargeable) support.assertDiscount(a,order);
        support.bump(a,order);
        var result = detail(a,orderId);
        result.put("print_job_ids",printJobs);
        return result;
    }
    public List<Map<String,Object>> kots(Actor a,UUID outlet) {
        db.outlet(a,outlet);
        List<Map<String,Object>> result=db.list("select k.*,k.number as kot_number,o.number as order_number,o.status as order_status,o.service_mode,t.name as table_name,t.section as table_section from kots k join orders o on o.tenant_id=k.tenant_id and o.outlet_id=k.outlet_id and o.id=k.order_id left join restaurant_tables t on t.tenant_id=o.tenant_id and t.outlet_id=o.outlet_id and t.id=o.table_id where k.tenant_id=? and o.tenant_id=? and k.outlet_id=? order by k.created_at desc,k.id",a.tenantId(),a.tenantId(),outlet);
        for(var kot:result) {
            var items=kotLines(a,kot);
            describeTicket(kot,items);
            kot.put("items",items);
            var active=items.stream().filter(i->integer(i.get("active_quantity"))>0).toList();
            if(!active.isEmpty() && Boolean.TRUE.equals(kot.get("shared_ticket"))){
                kot.put("table_name",String.join(" / ",active.stream().map(i->text(i.get("serving_table"))).distinct().toList()));
                kot.put("table_section","");
                kot.put("order_number",String.join(" / ",active.stream().map(i->text(i.get("serving_number"))).distinct().toList()));
            }
        }
        return result;
    }
    private void describeTicket(Map<String,Object> kot,List<Map<String,Object>> lines){
        kot.put("shared_ticket",lines.stream().anyMatch(i->!id(kot.get("order_id")).equals(id(i.get("serving_order")))));
    }
    private List<Map<String,Object>> kotLines(Actor a,Map<String,Object> kot) {
        UUID outlet=id(kot.get("outlet_id")); db.outlet(a,outlet);
        List<Map<String,Object>> rows=db.list("""
                select i.*,case when oi.cancelled then 0 else least(i.quantity,oi.quantity) end as active_quantity,
                       oi.cancelled as order_item_cancelled,oi.order_id as serving_order,
                       t.name as serving_table,t.section as serving_section,o.number as serving_number
                from kot_items i
                join kots k on k.tenant_id=i.tenant_id and k.id=i.kot_id
                join order_items oi on oi.tenant_id=i.tenant_id and oi.id=i.order_item_id
                join orders o on o.tenant_id=oi.tenant_id and o.id=oi.order_id and o.outlet_id=k.outlet_id
                left join restaurant_tables t on t.tenant_id=o.tenant_id and t.id=o.table_id
                where i.tenant_id=? and k.tenant_id=? and k.outlet_id=? and i.kot_id=?
                order by i.order_item_id,i.id
                """,a.tenantId(),a.tenantId(),outlet,id(kot));
        for(Map<String,Object> row:rows) { Map<String,Object> snapshot=object(row.get("snapshot")); snapshot.remove("id"); snapshot.remove("quantity"); snapshot.remove("tenant_id"); row.putAll(snapshot); }
        return rows;
    }
    private Map<String,Object> kotDetail(Actor a,UUID kotId) {
        Map<String,Object> kot = new LinkedHashMap<>(support.kot(a,kotId,false));
        kot.put("kot_number",kot.get("number"));
        kot.put("items",kotLines(a,kot));
        return kot;
    }
    public Map<String,Object> status(Actor a,UUID kotId,String status) {
        Map<String,Object> kot=support.kot(a,kotId,true);
        String current=text(kot.get("status"));
        // A second kitchen screen can submit the same transition after the first
        // screen has already committed it. Treat that replay as success so a
        // duplicate click does not surface as a misleading concurrency error.
        if(status.equals(current)) return kotDetail(a,kotId);
        String expected=Map.of("QUEUED","PREPARING","PREPARING","READY","READY","SERVED").get(current);
        if(!status.equals(expected)) {
            String next=expected==null ? "no further transition" : "the next status is "+expected;
            throw new ApiException(409,"This ticket is currently "+current+"; "+next+". The latest ticket was not changed. Refresh the kitchen list and review its status.");
        }
        if("READY".equals(status)) {
            Map<String,Object> counts=db.one("""
                    select count(*) as total,count(*) filter (where not i.ready) as pending
                    from kot_items i join order_items oi on oi.tenant_id=i.tenant_id and oi.id=i.order_item_id
                    where i.tenant_id=? and i.kot_id=? and not oi.cancelled
                    """,a.tenantId(),kotId);
            if(integer(counts.get("total"))==0) throw new ApiException(409,"This ticket has no active items to mark ready.");
            db.update("update kot_items i set ready=true from order_items oi where i.tenant_id=? and i.kot_id=? and oi.tenant_id=i.tenant_id and oi.id=i.order_item_id and not oi.cancelled",a.tenantId(),kotId);
        }
        db.update("update kots set status=?,updated_at=now() where tenant_id=? and outlet_id=? and id=?",status,a.tenantId(),id(kot.get("outlet_id")),kotId);
        db.audit(a,id(kot.get("outlet_id")),"KOT_STATUS","KOT",kotId,"",Map.of("before",kot.get("status"),"after",status)); return kotDetail(a,kotId);
    }
    public Map<String,Object> markKotItemReady(Actor a,UUID kotId,UUID kotItemId) {
        Map<String,Object> kot=support.kot(a,kotId,true);
        if(!"PREPARING".equals(text(kot.get("status")))) throw new ApiException(409,"Start preparing this ticket before marking an item ready.");
        List<Map<String,Object>> lines=kotLines(a,kot);
        Map<String,Object> selected=lines.stream().filter(line -> kotItemId.equals(id(line))).findFirst()
                .orElseThrow(() -> new ApiException(404,"Kitchen item was not found on this ticket."));
        if(Boolean.TRUE.equals(selected.get("order_item_cancelled")) || integer(selected.get("active_quantity"))<1)
            throw new ApiException(409,"This kitchen item was cancelled and cannot be marked ready.");
        if(Boolean.TRUE.equals(selected.get("ready"))) return kotDetail(a,kotId);
        db.update("update kot_items set ready=true where tenant_id=? and kot_id=? and id=? and not ready",a.tenantId(),kotId,kotItemId);
        db.audit(a,id(kot.get("outlet_id")),"KOT_ITEM_READY","KOT_ITEM",kotItemId,"",Map.of(
                "kot_id",kotId,"kot_number",kot.get("number"),"order_id",kot.get("order_id"),
                "name",text(selected.get("name")),"quantity",selected.get("active_quantity")));
        Map<String,Object> counts=db.one("""
                select count(*) as total,count(*) filter (where not i.ready) as pending
                from kot_items i join order_items oi on oi.tenant_id=i.tenant_id and oi.id=i.order_item_id
                where i.tenant_id=? and i.kot_id=? and not oi.cancelled
                """,a.tenantId(),kotId);
        if(integer(counts.get("total"))>0 && integer(counts.get("pending"))==0) {
            db.update("update kots set status='READY',updated_at=now() where tenant_id=? and outlet_id=? and id=? and status='PREPARING'",a.tenantId(),id(kot.get("outlet_id")),kotId);
            db.audit(a,id(kot.get("outlet_id")),"KOT_STATUS","KOT",kotId,"",Map.of("before","PREPARING","after","READY","trigger","ALL_ITEMS_READY"));
        }
        return kotDetail(a,kotId);
    }
    public Map<String,Object> announceKotReady(Actor a,UUID kotId) {
        Map<String,Object> kot=support.kot(a,kotId,true);
        if(!"READY".equals(text(kot.get("status")))) throw new ApiException(409,"Mark this kitchen ticket ready before ringing the ready bell.");
        Map<String,Object> updated=db.one("update kots set ready_announcement_seq=ready_announcement_seq+1,updated_at=now() where tenant_id=? and outlet_id=? and id=? returning ready_announcement_seq",a.tenantId(),id(kot.get("outlet_id")),kotId);
        db.audit(a,id(kot.get("outlet_id")),"KOT_READY_ANNOUNCED","KOT",kotId,"",Map.of(
                "kot_number",kot.get("number"),"order_id",kot.get("order_id"),"announcement",updated.get("ready_announcement_seq")));
        return kotDetail(a,kotId);
    }
    public Map<String,Object> cancelKot(Actor a,UUID kotId,String reason) {
        reason(reason); Map<String,Object> kot=support.kot(a,kotId,false);
        Map<String,Object> order=support.order(a,id(kot.get("order_id")),true); open(order); UUID outlet=id(order.get("outlet_id"));
        kot=support.kot(a,kotId,true);
        if(!db.list("select id from bills where tenant_id=? and outlet_id=? and order_id=? and status<>'CANCELLED'",a.tenantId(),outlet,id(order)).isEmpty()) throw new ApiException(409,"Cancel unpaid bills before cancelling kitchen items; paid refunds are not supported");
        if(kotLines(a,kot).stream().anyMatch(i->!id(order).equals(id(i.get("serving_order")))))
            throw new ApiException(409,"Transferred ticket. Void individual items at their current table.");
        cancelWholeKot(a,order,kot,reason); finishItemRemoval(a,order,reason); return kotDetail(a,kotId);
    }
    public Map<String,Object> voidKotItems(Actor a, UUID kotId, OperationsDtos.VoidKotItems request) {
        Map<String,Object> kot = support.kot(a,kotId,false);
        support.lockOutlet(a,id(kot.get("outlet_id")));
        UUID orderId = id(db.one("select order_id from order_items where tenant_id=? and id=?",a.tenantId(),request.orderItemIds().getFirst()).get("order_id"));
        Map<String,Object> order = support.order(a,orderId,true);
        if(!orderId.equals(request.orderId()==null ? id(kot.get("order_id")) : request.orderId()))
            throw new ApiException(409,"Items moved to another table. Refresh before voiding.");
        if(!id(order.get("outlet_id")).equals(id(kot.get("outlet_id")))) throw new ApiException(409,"Ticket outlet changed.");
        version(order,request.version());
        open(order);
        kot = support.kot(a,kotId,true);
        if ("CANCELLED".equals(kot.get("status"))) throw new ApiException(409,"Kitchen ticket is already cancelled.");

        var selectedIds = new HashSet<>(request.orderItemIds());
        var active = activeKotLines(a,order,kot);
        var selected = active.stream().filter(item -> selectedIds.contains(id(item.get("order_item_id")))).toList();
        if (selected.size() != selectedIds.size()) throw new ApiException(409,"Sent items changed. Reload the order before voiding.");
        int available = selected.stream().mapToInt(item -> integer(item.get("quantity"))).sum();
        if (request.quantity() > available) throw new ApiException(422,"Enter a void quantity between 1 and " + available + ".");

        var removed = new ArrayList<Map<String,Object>>();
        int outstanding = request.quantity();
        for (var item : selected) {
            if (outstanding == 0) break;
            int quantity = Math.min(outstanding, integer(item.get("quantity")));
            removed.add(kotQuantity(item,quantity));
            outstanding -= quantity;
        }
        int activeQuantity = active.stream().mapToInt(item -> integer(item.get("quantity"))).sum();
        cancelKotLines(a,order,kot,removed,request.quantity()==activeQuantity,request.reason());
        finishItemRemoval(a,order,request.reason());
        return detail(a,orderId);
    }

    private void finishItemRemoval(Actor a, Map<String,Object> order, String reason) {
        UUID outlet = id(order.get("outlet_id"));
        UUID orderId = id(order);
        followQrItems(a,orderId);
        if (order.get("table_id") != null && support.lines(a,order,true).isEmpty() &&
                db.list("select id from bills where tenant_id=? and outlet_id=? and order_id=? and status<>'CANCELLED'",
                        a.tenantId(),outlet,orderId).isEmpty()) {
            db.update("update orders set status='CANCELLED',discount=0,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",
                    a.tenantId(),outlet,orderId);
            db.audit(a,outlet,"ORDER_CANCEL","ORDER",orderId,reason,Map.of("number",order.get("number"),"table_id",text(order.get("table_id"))));
            return;
        }
        support.assertDiscount(a,order);
        support.bump(a,order);
    }

    private void cancelWholeKot(Actor a,Map<String,Object> order,Map<String,Object> kot,String reason) {
        if("CANCELLED".equals(kot.get("status"))) throw new ApiException(409,"Kitchen ticket is already cancelled");
        cancelKotLines(a,order,kot,activeKotLines(a,order,kot),true,reason);
    }

    private List<Map<String,Object>> activeKotLines(Actor a,Map<String,Object> order,Map<String,Object> kot) {
        List<Map<String,Object>> active=new ArrayList<>();
        for(Map<String,Object> item:kotLines(a,kot)) {
            if(!id(order).equals(id(item.get("serving_order")))) continue;
            Map<String,Object> line=support.line(a,order,id(item.get("order_item_id")));
            if(Boolean.TRUE.equals(line.get("cancelled"))) continue;
            int remaining = integer(line.get("quantity"));
            if (remaining > integer(item.get("quantity")) || integer(line.get("sent_quantity")) != remaining)
                throw new ApiException(409,"Partial or inconsistent kitchen quantities cannot be cancelled automatically");
            active.add(kotQuantity(item, remaining));
        }
        return active;
    }

    private Map<String,Object> kotQuantity(Map<String,Object> item, int quantity) {
        var adjusted = new LinkedHashMap<>(item);
        var snapshot = new LinkedHashMap<>(object(item.get("snapshot")));
        snapshot.put("quantity",quantity);
        adjusted.put("quantity",quantity);
        adjusted.put("snapshot",snapshot);
        return adjusted;
    }

    private void cancelKotLines(Actor a,Map<String,Object> order,Map<String,Object> kot,List<Map<String,Object>> items,boolean close,String reason) {
        var ticketItems=kotLines(a,kot);
        close=close && ticketItems.stream().noneMatch(i->!id(order).equals(id(i.get("serving_order"))) && integer(i.get("active_quantity"))>0);
        int originalQuantity = ticketItems.stream().mapToInt(item -> integer(item.get("quantity"))).sum();
        boolean entireOriginal = items.stream().mapToInt(item -> integer(item.get("quantity"))).sum() == originalQuantity;
        printing.cancelKotJob(a,kot,reason,items.stream().map(item -> object(item.get("snapshot"))).toList(),entireOriginal);
        for (var item : items) {
            int quantity = integer(item.get("quantity"));
            Map<String,Object> orderItem=support.line(a,order,id(item.get("order_item_id")));
            markQrItemDeclined(a,orderItem,quantity,reason);
            db.update("""
                    update order_items
                    set cancelled=(quantity=?),
                        sent_quantity=case when quantity>? then sent_quantity-? else sent_quantity end,
                        quantity=case when quantity>? then quantity-? else quantity end
                    where tenant_id=? and order_id=? and id=?
                    """,quantity,quantity,quantity,quantity,quantity,a.tenantId(),id(order),id(item.get("order_item_id")));
        }
        if(close) db.update("update kots set status='CANCELLED',reason=?,updated_at=now() where tenant_id=? and outlet_id=? and id=?",reason,a.tenantId(),id(order.get("outlet_id")),id(kot));
        db.audit(a,id(order.get("outlet_id")),"KOT_CANCEL","KOT",id(kot),reason,Map.of("order_id",id(order),"number",kot.get("number"),"items",items,"wholeTicket",close,
                "ncDepartment",text(kot.get("nc_department_name"))));
    }
    private void markQrItemDeclined(Actor a,Map<String,Object> orderItem,int quantity,String reason) {
        Object qrLine=orderItem.get("qr_request_line_id");
        if(qrLine==null) return;
        UUID qrRequestLineId=id(qrLine);
        reason(reason);
        db.update("update qr_request_lines set declined_quantity=least(quantity,declined_quantity+?),decline_reason=? where tenant_id=? and id=?",
                quantity,reason,a.tenantId(),qrRequestLineId);
        db.update("""
                update qr_service_requests r
                set status='REJECTED',reason='All items in this QR order request were declined by staff.',updated_at=now()
                where r.tenant_id=? and r.request_type='ORDER' and r.status='ACCEPTED'
                  and r.id=(select request_id from qr_request_lines where tenant_id=? and id=?)
                  and exists(select 1 from qr_request_lines line where line.tenant_id=r.tenant_id and line.request_id=r.id)
                  and not exists(select 1 from qr_request_lines line
                                 where line.tenant_id=r.tenant_id and line.request_id=r.id
                                   and line.declined_quantity<line.quantity)
                """,a.tenantId(),a.tenantId(),qrRequestLineId);
    }
    public Map<String,Object> cancel(Actor a,UUID orderId,OperationsDtos.Cancel request) {
        reason(request.reason()); Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); UUID outlet=id(order.get("outlet_id"));
        if(!Set.of("DRAFT","OPEN","BILL_PENDING").contains(text(order.get("status")))) throw new ApiException(409,"Order cannot be cancelled in its current state");
        List<Map<String,Object>> bills=db.list("select * from bills where tenant_id=? and outlet_id=? and order_id=? and status<>'CANCELLED' order by id for update",a.tenantId(),outlet,orderId);
        if(bills.stream().anyMatch(b -> "PAID".equals(b.get("status")))) throw new ApiException(409,"Paid refunds and reversals are not supported");
        for(Map<String,Object> kot:db.list("select * from kots k where k.tenant_id=? and k.outlet_id=? and exists(select 1 from kot_items i join order_items oi on oi.tenant_id=i.tenant_id and oi.id=i.order_item_id where i.tenant_id=k.tenant_id and i.kot_id=k.id and oi.order_id=? and not oi.cancelled) and k.status<>'CANCELLED' order by k.id for update",a.tenantId(),outlet,orderId)) cancelWholeKot(a,order,kot,request.reason());
        for(Map<String,Object> bill:bills) {
            db.update("update bills set status='CANCELLED',reason=?,version=version+1 where tenant_id=? and outlet_id=? and order_id=? and id=?",request.reason(),a.tenantId(),outlet,orderId,id(bill));
            db.audit(a,outlet,"BILL_CANCEL","BILL",id(bill),request.reason(),Map.of("order_id",orderId,"number",bill.get("number"),"total",bill.get("total")));
        }
        for(var line:support.lines(a,order,true))
            if(line.get("qr_request_line_id")!=null) markQrItemDeclined(a,line,integer(line.get("quantity")),request.reason());
        db.update("update order_items set cancelled=true where tenant_id=? and order_id=?",a.tenantId(),orderId);
        followQrItems(a,orderId);
        db.update("update orders set status='CANCELLED',discount=0,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,orderId);
        db.update("update qr_service_requests set status='REJECTED',reason=?,updated_at=now() where tenant_id=? and order_id=? and request_type='ORDER' and status in ('ACCEPTED','COMPLETED') and not exists(select 1 from qr_request_lines q join order_items i on i.tenant_id=q.tenant_id and i.qr_request_line_id=q.id where q.tenant_id=qr_service_requests.tenant_id and q.request_id=qr_service_requests.id and not i.cancelled)",request.reason(),a.tenantId(),orderId);
        db.audit(a,outlet,"ORDER_CANCEL","ORDER",orderId,request.reason(),Map.of("number",order.get("number"),"table_id",text(order.get("table_id")))); return detail(a,orderId);
    }
    public Map<String,Object> reprintKot(Actor a,UUID kotId,String reason) {
        Map<String,Object> kot=support.kot(a,kotId,true);
        a.require(kot.get("nc_department_id") == null ? "REPRINT_KOT" : "REPRINT_NC_KOT");
        if("CANCELLED".equals(kot.get("status"))) throw new ApiException(409,"Cancelled KOTs cannot be reissued as kitchen orders; retry the cancellation job if needed");
        return printing.reprint(a,id(kot.get("outlet_id")),"KOT",kotId,reason);
    }
}
