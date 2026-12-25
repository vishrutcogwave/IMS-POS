package com.restaurant.pos;

import org.springframework.stereotype.Service;
import java.math.BigDecimal;
import java.util.*;
import static com.restaurant.pos.OperationsSupport.*;

@Service
public class BillingService {
    private final TenantJdbc db;
    private final OperationsSupport support;
    private final OrderService orders;
    private final PrintingService printing;
    public BillingService(TenantJdbc db,OperationsSupport support,OrderService orders,PrintingService printing) { this.db=db; this.support=support; this.orders=orders; this.printing=printing; }

    public List<Map<String,Object>> list(Actor a,UUID outlet) {
        db.outlet(a,outlet);
        return db.list("select b.*,b.number as bill_number,o.number as order_number, case when b.status='CANCELLED' then 0 else b.total-coalesce((select sum(p.amount) from payments p where p.tenant_id=b.tenant_id and p.bill_id=b.id and p.reversed_at is null),0)-coalesce((select sum(x.delta) from bill_adjustments x where x.tenant_id=b.tenant_id and x.bill_id=b.id),0) end as balance_due from bills b join orders o on o.tenant_id=b.tenant_id and o.outlet_id=b.outlet_id and o.id=b.order_id where b.tenant_id=? and o.tenant_id=? and b.outlet_id=? order by b.created_at desc,b.id",a.tenantId(),a.tenantId(),outlet);
    }
    List<Map<String,Object>> items(Actor a,Map<String,Object> bill) {
        UUID outlet=id(bill.get("outlet_id")); db.outlet(a,outlet);
        List<Map<String,Object>> rows=db.list("select i.* from bill_items i join bills b on b.tenant_id=i.tenant_id and b.id=i.bill_id where i.tenant_id=? and b.tenant_id=? and b.outlet_id=? and i.bill_id=? order by (i.snapshot->>'manual_position')::int,i.order_item_id,i.id",a.tenantId(),a.tenantId(),outlet,id(bill));
        for(Map<String,Object> row:rows) { Object billItemId=row.get("id"); Map<String,Object> snapshot=object(row.get("snapshot")); snapshot.remove("id"); snapshot.remove("quantity"); snapshot.remove("tenant_id"); row.putAll(snapshot); row.put("bill_item_id",billItemId); }
        return rows;
    }
    private List<Map<String,Object>> resolveCharges(Actor a,UUID outlet,List<OperationsDtos.ExtraCharge> requested,List<Map<String,Object>> existing,BigDecimal discountedSubtotal) {
        if(requested==null) return existing==null?List.of():existing;
        Map<String,Map<String,Object>> prior=new HashMap<>();
        for(Map<String,Object> charge:existing==null?List.<Map<String,Object>>of():existing) prior.put(text(charge.get("masterId")),charge);
        Set<UUID> unique=new HashSet<>(); List<Map<String,Object>> result=new ArrayList<>();
        for(OperationsDtos.ExtraCharge selection:requested) {
            UUID master=selection.masterId();
            if(!unique.add(master)) throw new ApiException(422,"Select each extra charge only once.");
            Map<String,Object> old=prior.get(master.toString());
            if(old!=null && old.get("rate")!=null) {
                BigDecimal rate=OperationsMoney.amount(old.get("rate"));
                BigDecimal amount=OperationsMoney.money(discountedSubtotal.multiply(rate).divide(new BigDecimal("100"),2,java.math.RoundingMode.HALF_UP));
                Map<String,Object> snapshot=new LinkedHashMap<>(old); snapshot.put("amount",amount); result.add(snapshot); continue;
            }
            if(old!=null) { result.add(old); continue; }
            List<Map<String,Object>> rows=db.list("select id,name,rate from bill_charge_masters where tenant_id=? and outlet_id=? and id=? and active=true and rate is not null",a.tenantId(),outlet,master);
            if(rows.isEmpty()) {
                throw new ApiException(422,"A service charge is unavailable in this outlet. Refresh the service-charge list and retry.");
            }
            Map<String,Object> row=rows.getFirst();
            BigDecimal rate=OperationsMoney.amount(row.get("rate"));
            BigDecimal amount=OperationsMoney.money(discountedSubtotal.multiply(rate).divide(new BigDecimal("100"),2,java.math.RoundingMode.HALF_UP));
            Map<String,Object> snapshot=new LinkedHashMap<>(); snapshot.put("masterId",master.toString()); snapshot.put("name",text(row.get("name"))); snapshot.put("rate",rate); snapshot.put("amount",amount); result.add(snapshot);
        }
        return result;
    }
    private BigDecimal discountAmount(String type,BigDecimal value,BigDecimal subtotal) {
        if(value==null) return OperationsMoney.ZERO;
        BigDecimal requested=OperationsMoney.money(value);
        if("PERCENT".equals(type)) {
            if(requested.compareTo(new BigDecimal("100"))>0) throw new ApiException(422,"Discount percentage must be between 0 and 100.");
            return OperationsMoney.money(subtotal.multiply(requested).divide(new BigDecimal("100"),2,java.math.RoundingMode.HALF_UP));
        }
        if(requested.compareTo(subtotal)>0) throw new ApiException(422,"Discount exceeds the bill item subtotal.");
        return requested;
    }
    private BigDecimal chargeTotal(List<Map<String,Object>> charges) {
        return OperationsMoney.money(charges.stream().map(charge->OperationsMoney.amount(charge.get("amount"))).reduce(OperationsMoney.ZERO,BigDecimal::add));
    }
    private List<Map<String,Object>> repriceCharges(List<Map<String,Object>> lines,List<Map<String,Object>> charges) {
        BigDecimal discountedSubtotal=OperationsMoney.money(lines.stream().map(line->OperationsMoney.amount(line.get("subtotal")).subtract(OperationsMoney.amount(line.get("discount")))).reduce(OperationsMoney.ZERO,BigDecimal::add));
        List<Map<String,Object>> result=new ArrayList<>();
        for(Map<String,Object> charge:charges) {
            Map<String,Object> snapshot=new LinkedHashMap<>(charge);
            if(snapshot.get("rate")!=null) {
                BigDecimal rate=OperationsMoney.amount(snapshot.get("rate"));
                snapshot.put("amount",OperationsMoney.money(discountedSubtotal.multiply(rate).divide(new BigDecimal("100"),2,java.math.RoundingMode.HALF_UP)));
            }
            result.add(snapshot);
        }
        return result;
    }
    private Map<String,Object> totalsWithCharges(List<Map<String,Object>> lines,List<Map<String,Object>> charges,boolean roundOffEnabled) {
        Map<String,Object> totals=OperationsMoney.totals(lines); BigDecimal amount=chargeTotal(charges);
        totals.put("subtotal",OperationsMoney.money(OperationsMoney.amount(totals.get("subtotal")).add(amount)));
        totals.put("total",OperationsMoney.money(OperationsMoney.amount(totals.get("total")).add(amount)));
        BigDecimal rounding=OperationsMoney.ZERO;
        if(roundOffEnabled) {
            BigDecimal exact=OperationsMoney.amount(totals.get("total"));
            BigDecimal rounded=exact.setScale(0,java.math.RoundingMode.HALF_UP).setScale(2);
            rounding=rounded.subtract(exact);
            totals.put("total",rounded);
        }
        totals.put("round_off_amount",rounding);
        return totals;
    }
    public Map<String,Object> detail(Actor a,UUID billId) {
        Map<String,Object> bill=new LinkedHashMap<>(support.bill(a,billId,false)); UUID outlet=id(bill.get("outlet_id"));
        var billItems=items(a,bill);
        bill.put("items",billItems);
        bill.put("tax_breakdown",TaxBreakdown.of(billItems,bill.get("tax")));
        bill.put("rounding",OperationsMoney.amount(bill.get("round_off_amount")));
        bill.put("payments",db.list("select p.* from payments p join bills b on b.tenant_id=p.tenant_id and b.id=p.bill_id where p.tenant_id=? and b.tenant_id=? and b.outlet_id=? and p.bill_id=? and p.reversed_at is null order by p.created_at,p.id",a.tenantId(),a.tenantId(),outlet,billId));
        bill.put("adjustments",db.list("select id,delta,method,reference,reason,created_at from bill_adjustments where tenant_id=? and outlet_id=? and bill_id=? order by created_at,id",a.tenantId(),outlet,billId));
        BigDecimal received=OperationsMoney.amount(db.one("select coalesce((select sum(amount) from payments where tenant_id=? and bill_id=? and reversed_at is null),0)+coalesce((select sum(delta) from bill_adjustments where tenant_id=? and bill_id=?),0) as received",a.tenantId(),billId,a.tenantId(),billId).get("received"));
        bill.put("balance_due","CANCELLED".equals(bill.get("status")) ? java.math.BigDecimal.ZERO : OperationsMoney.amount(bill.get("total")).subtract(received));
        Map<String,Object> order = new LinkedHashMap<>(support.order(a,id(bill.get("order_id")),false));
        order.put("order_number",order.get("number"));
        if (order.get("table_id") != null) {
            Map<String,Object> table=db.one("select name,section from restaurant_tables where tenant_id=? and outlet_id=? and id=?",
                    a.tenantId(),outlet,id(order.get("table_id")));
            order.put("table_name",table.get("name")); order.put("table_section",table.get("section"));
        }
        bill.put("bill_number",bill.get("number"));
        bill.put("order_number",order.get("number"));
        bill.put("order",order);
        bill.put("outlet",support.outlet(a,outlet));
        bill.put("tenant",db.one("select name,receipt_address,tax_number,phone,receipt_footer from tenants where id=?",a.tenantId()));

        var reversals=db.list("select reason,details->>'refundReference' as refund_reference,created_at from audit_log where tenant_id=? and outlet_id=? and action='BILL_PAYMENT_REVERSE' and entity_type='BILL' and entity_id=? order by created_at desc limit 1",a.tenantId(),outlet,billId);
        if(!reversals.isEmpty()) bill.put("reversal",reversals.getFirst());
        if("PAID".equals(bill.get("status"))) {
            Map<String,Object> receipt=object(printing.currentBillReceipt(a,outlet,billId).get("payload")); bill.put("receipt",receipt);
            bill.put("change",receipt.getOrDefault("change",OperationsMoney.ZERO));
            bill.put("tenant",Map.of("name",text(receipt.get("businessName")),"receipt_address",text(receipt.get("address")),"tax_number",text(receipt.get("taxNumber")),"phone",text(receipt.get("phone")),"receipt_footer",text(receipt.get("footer"))));
            Map<String,Object> outletSnapshot=object(bill.get("outlet")); outletSnapshot.put("name",receipt.get("outlet")); outletSnapshot.put("currency",receipt.get("currency")); bill.put("outlet",outletSnapshot);
        }
        return bill;
    }
    private List<Map<String,Object>> manualLines(Actor a, UUID outlet, List<OperationsDtos.ManualLine> items) {
        a.require("OPEN_BILL"); a.require("BILL");
        Map<UUID,Object> taxes=new HashMap<>();
        for(var tax:db.list("select id,rate from menu_taxes where tenant_id=? and outlet_id=?",a.tenantId(),outlet))
            taxes.put(id(tax),tax.get("rate"));
        List<Map<String,Object>> lines=new ArrayList<>();
        BigDecimal subtotal=BigDecimal.ZERO;
        for(var item:items) {
            if(item.taxId()!=null && !taxes.containsKey(item.taxId())) throw new ApiException(422,"Choose a tax from this outlet.");
            var line=new LinkedHashMap<String,Object>();
            line.put("id",UUID.randomUUID()); line.put("manual_position",lines.size());
            line.put("name",item.name().strip()); line.put("quantity",item.quantity()); line.put("unit_price",item.rate());
            line.put("tax_id",item.taxId()); line.put("tax_rate",item.taxId()==null?BigDecimal.ZERO:taxes.get(item.taxId()));
            line.put("category_name","Open Bill"); line.put("menu_group_name","Open Bill");
            line.put("variant",""); line.put("modifiers",List.of()); line.put("notes",""); line.put("non_chargeable",false);
            subtotal=subtotal.add(item.rate().multiply(BigDecimal.valueOf(item.quantity())));
            lines.add(line);
        }
        if(subtotal.compareTo(new BigDecimal("99999999.99"))>0) throw new ApiException(422,"Open bill subtotal is too large.");
        return lines;
    }

    public Map<String,Object> openBill(Actor a, OperationsDtos.OpenBill body) {
        UUID outlet=body.outletId(), orderId=UUID.randomUUID();
        var lines=manualLines(a,outlet,body.items());
        db.update("insert into orders(id,tenant_id,outlet_id,number,service_mode,customer_name,customer_phone,created_by,status) values(?,?,?,?,'OPEN_BILL',?,?,?,'OPEN')",
                orderId,a.tenantId(),outlet,support.number(a,outlet,"ORD"),text(body.customerName()).strip(),text(body.customerPhone()).strip(),a.userId());
        return create(a,orderId,new OperationsDtos.CreateBills(0,null,false,body.discountType(),body.discountValue(),body.extraCharges()),lines);
    }

    public Map<String,Object> create(Actor a,UUID orderId,OperationsDtos.CreateBills request) {
        return create(a,orderId,request,null);
    }

    private Map<String,Object> create(Actor a,UUID orderId,OperationsDtos.CreateBills request,List<Map<String,Object>> manual) {
        Map<String,Object> order=support.order(a,orderId,true); version(order,request.version()); open(order); UUID outlet=id(order.get("outlet_id"));
        List<Map<String,Object>> existing=db.list("select * from bills where tenant_id=? and outlet_id=? and order_id=? and status<>'CANCELLED' order by id for update",a.tenantId(),outlet,orderId);
        Map<String,Object> editingBill=null;
        if(!existing.isEmpty()) {
            if(existing.size()!=1 || !"EDITING".equals(existing.getFirst().get("status")))
                throw new ApiException(409,"Only one bill can be edited at a time. Split bills must be cancelled and recreated.");
            if(request.groups()!=null)
                throw new ApiException(409,"This bill keeps its current number as one bill. Finish the item edits as a single bill.");
            editingBill=existing.getFirst();
        }
        List<Map<String,Object>> snapshots=new ArrayList<>();
        if(manual!=null) snapshots.addAll(manual);
        else {
            if("OPEN_BILL".equals(order.get("service_mode"))) throw new ApiException(409,"Use Open Bill to edit manual items.");
            List<Map<String,Object>> lines=support.lines(a,order,true);
            if(lines.isEmpty()) throw new ApiException(422,"Cannot bill an empty order");
            if(lines.stream().anyMatch(l -> integer(l.get("quantity"))!=integer(l.get("sent_quantity")))) throw new ApiException(409,"Send every active item to the kitchen before creating bills");

            for(Map<String,Object> line:lines) snapshots.add(support.snapshot(a,outlet,line));
        }
        BigDecimal baseSubtotal=snapshots.stream().map(line->OperationsMoney.amount(line.get("unit_price")).multiply(BigDecimal.valueOf(integer(line.get("quantity"))))).reduce(OperationsMoney.ZERO,BigDecimal::add);

        BigDecimal chosenDiscount=request.discountValue()==null?OperationsMoney.amount(order.get("discount")):discountAmount(request.discountType(),request.discountValue(),baseSubtotal);
        support.assertDiscountIncrease(a,baseSubtotal,OperationsMoney.amount(order.get("discount")),chosenDiscount);
        List<Map<String,Object>> priced=OperationsMoney.price(snapshots,chosenDiscount);
        if(request.ncBill() && (request.groups()!=null || snapshots.stream().anyMatch(line -> !Boolean.TRUE.equals(line.get("non_chargeable")))))
            throw new ApiException(422,"An NC bill requires a single bill containing only items sent on NC KOTs.");
        if(request.ncBill() && request.extraCharges()!=null && !request.extraCharges().isEmpty()) throw new ApiException(422,"Service charges cannot be added to a zero-amount NC bill.");
        List<List<Map<String,Object>>> groups=split(priced,request.groups());
        List<Map<String,Object>> receiptPrinters=printing.receiptPrinters(a,outlet);
        boolean printBeforePayment=printing.autoPrint(a,outlet,"bill_before_payment");
        boolean roundingEnabled=editingBill==null
                ? Boolean.TRUE.equals(db.one("select round_off_enabled from tenants where id=?",a.tenantId()).get("round_off_enabled"))
                : Boolean.TRUE.equals(editingBill.get("rounding_enabled"));
        List<UUID> previewJobIds=new ArrayList<>();
        for(List<Map<String,Object>> group:groups) {
            boolean nc=group.stream().allMatch(line -> Boolean.TRUE.equals(line.get("non_chargeable")));
            List<Map<String,Object>> oldCharges=editingBill==null?List.of():objects(editingBill.get("extra_charges"));
            BigDecimal chargeBase=OperationsMoney.amount(group.stream().map(line->OperationsMoney.amount(line.get("subtotal")).subtract(OperationsMoney.amount(line.get("discount")))).reduce(OperationsMoney.ZERO,BigDecimal::add));
            List<Map<String,Object>> charges=resolveCharges(a,outlet,request.extraCharges(),oldCharges,chargeBase);
            Map<String,Object> totals=totalsWithCharges(group,charges,roundingEnabled);
            UUID bill=editingBill==null?UUID.randomUUID():id(editingBill);
            OperationsSupport.NumberedDocument allocated=editingBill==null?support.billNumber(a,outlet,nc):null;
            String number=editingBill==null?allocated.number():text(editingBill.get("number"));
            int numberSeries=editingBill==null?allocated.series():integer(editingBill.get("number_series"));
            if(editingBill!=null) {
                Object beforeItems=items(a,editingBill).stream().map(row -> object(row.get("snapshot"))).toList();
                Map<String,Object> before=Map.of("subtotal",editingBill.get("subtotal"),"discount",editingBill.get("discount"),"tax",editingBill.get("tax"),"total",editingBill.get("total"),"items",beforeItems);
                db.update("delete from bill_items where tenant_id=? and bill_id=?",a.tenantId(),bill);
                db.update("update bills set status='OPEN',subtotal=?,discount=?,tax=?,total=?,round_off_amount=?,rounding_enabled=?,non_chargeable=?,extra_charges=?::jsonb,version=version+1 where tenant_id=? and outlet_id=? and id=? and status='EDITING'",
                        totals.get("subtotal"),totals.get("discount"),totals.get("tax"),totals.get("total"),totals.get("round_off_amount"),roundingEnabled,nc,db.json(charges),a.tenantId(),outlet,bill);
                printing.supersedePendingBillPreviews(a,outlet,bill,"Superseded by updated bill preview");
                db.audit(a,outlet,"BILL_MODIFY","BILL",bill,text(editingBill.get("reason")),Map.of("number",number,"phase","ITEMS_SAVED","before",before,
                        "after",Map.of("subtotal",totals.get("subtotal"),"discount",totals.get("discount"),"tax",totals.get("tax"),"total",totals.get("total"),"items",group)));
            } else {
                db.update("insert into bills(id,tenant_id,outlet_id,order_id,number,number_series,subtotal,discount,tax,total,round_off_amount,rounding_enabled,non_chargeable,extra_charges) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb)",bill,a.tenantId(),outlet,orderId,number,numberSeries,totals.get("subtotal"),totals.get("discount"),totals.get("tax"),totals.get("total"),totals.get("round_off_amount"),roundingEnabled,nc,db.json(charges));
                db.audit(a,outlet,"BILL_CREATE","BILL",bill,"",Map.of("order_id",orderId,"number",number,"totals",totals));
            }
            for(Map<String,Object> line:group) db.update("insert into bill_items(id,tenant_id,bill_id,order_item_id,quantity,snapshot) values(?,?,?,?,?,?::jsonb)",UUID.randomUUID(),a.tenantId(),bill,manual==null?id(line):null,line.get("quantity"),db.json(line));
            int version=editingBill==null ? 0 : integer(editingBill.get("version"))+1;
            var preview=unpaidPreview(a,order,bill,number,version,nc,group,totals,charges);
            for(Map<String,Object> printer:receiptPrinters)
                previewJobIds.add(id(printing.enqueue(a,outlet,id(printer),"BILL_PREVIEW",bill,null,preview,printBeforePayment)));
        }
        db.update("update orders set status='BILL_PENDING',version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,orderId);
        Map<String,Object> result=manual==null?orders.detail(a,orderId):detail(a,id(db.one("select id from bills where tenant_id=? and order_id=?",a.tenantId(),orderId)));
        result.put("bill_preview_print_job_ids",previewJobIds);
        result.put("bill_preview_auto_printed",printBeforePayment);
        return result;
    }
    /** Split canonical whole-line tax/discount cents, preserving exactly the unsplit order total. */
    static List<List<Map<String,Object>>> split(List<Map<String,Object>> priced,List<OperationsDtos.BillGroup> requested) {
        if(requested==null) return List.of(priced);
        if(requested.isEmpty() || requested.size()>100) throw new ApiException(422,"Supply between one and 100 nonempty bill groups");
        Map<UUID,Map<String,Object>> source=new LinkedHashMap<>(); priced.forEach(line -> source.put(id(line),line));
        Map<UUID,Integer> quantities=new HashMap<>();
        List<List<Map<String,Object>>> groups=new ArrayList<>();
        for(OperationsDtos.BillGroup requestedGroup:requested) {
            if(requestedGroup.items()==null || requestedGroup.items().isEmpty()) throw new ApiException(422,"A split bill cannot be empty");
            Set<UUID> seen=new HashSet<>(); List<Map<String,Object>> group=new ArrayList<>();
            for(OperationsDtos.BillPart part:requestedGroup.items()) {
                if(part.quantity()==null || part.quantity()<1 || !source.containsKey(part.itemId()) || !seen.add(part.itemId())) throw new ApiException(422,"Each bill group must contain unique active item IDs and positive quantities");
                quantities.merge(part.itemId(),part.quantity(),Math::addExact);
                if(quantities.get(part.itemId())>integer(source.get(part.itemId()).get("quantity"))) throw new ApiException(422,"Split quantities exceed an active item quantity");
                Map<String,Object> line=new LinkedHashMap<>(source.get(part.itemId())); line.put("quantity",part.quantity());
                line.put("subtotal",OperationsMoney.amount(line.get("unit_price")).multiply(BigDecimal.valueOf(part.quantity()))); group.add(line);
            }
            group.sort(Comparator.comparing(line -> text(line.get("id")))); groups.add(group);
        }
        for(Map.Entry<UUID,Map<String,Object>> entry:source.entrySet()) {
            if(!Objects.equals(quantities.get(entry.getKey()),integer(entry.getValue().get("quantity")))) throw new ApiException(422,"Split bill groups must account for every active item quantity exactly once");
            List<Map<String,Object>> portions=groups.stream().flatMap(Collection::stream).filter(line -> id(line).equals(entry.getKey())).toList();
            List<BigDecimal> weights=portions.stream().map(line -> BigDecimal.valueOf(integer(line.get("quantity")))).toList();
            List<BigDecimal> discounts=OperationsMoney.allocate(OperationsMoney.amount(entry.getValue().get("discount")),weights);
            List<BigDecimal> taxes=OperationsMoney.allocate(OperationsMoney.amount(entry.getValue().get("tax")),weights);
            for(int i=0;i<portions.size();i++) {
                Map<String,Object> part=portions.get(i); part.put("discount",discounts.get(i)); part.put("tax",taxes.get(i));
                part.put("total",OperationsMoney.amount(part.get("subtotal")).subtract(discounts.get(i)).add(taxes.get(i)));
            }
        }
        return groups;
    }
    private List<Map<String,Object>> siblings(Actor a,Map<String,Object> bill) {
        return db.list("select * from bills where tenant_id=? and outlet_id=? and order_id=? and status<>'CANCELLED' order by id for update",a.tenantId(),id(bill.get("outlet_id")),id(bill.get("order_id")));
    }
    private Map<String,Object> unpaidPreview(Actor a,Map<String,Object> order,UUID bill,String number,int version,boolean nc,
                                             List<Map<String,Object>> group,Map<String,Object> totals,List<Map<String,Object>> charges) {
        Map<String,Object> preview=printing.payload(a,order,nc?"NC BILL PREVIEW":"BILL PREVIEW",number,group);
        for(String key:List.of("subtotal","discount","tax","total")) preview.put(key,totals.get(key));
        preview.put("rounding",totals.get("round_off_amount"));
        preview.put("extraCharges",charges);
        preview.put("billId",bill); preview.put("billStatus","UNPAID"); preview.put("payments",List.of());
        if (!nc && OperationsMoney.amount(totals.get("total")).signum() > 0) {
            List<Map<String,Object>> upiRows=db.list(
                    "select target from tenant_payment_qr_targets where tenant_id=? and method_code='UPI'",a.tenantId());
            if (!upiRows.isEmpty()) {
                String upiId=text(upiRows.getFirst().get("target"));
                if (!upiId.isBlank()) preview.put("paymentQrPayload", "upi://pay?pa="+upiId+
                        "&am="+OperationsMoney.amount(totals.get("total")).setScale(2,java.math.RoundingMode.HALF_UP).toPlainString()+"&cu=INR");
            }
        }
        preview.put("billVersion",version);
        return preview;
    }

    private record BillPricing(List<Map<String,Object>> items,List<Map<String,Object>> lines,
                               List<Map<String,Object>> charges,Map<String,Object> totals) {}

    // Use the same immutable item snapshots, discount limits and charge rates for both settlement actions.
    private BillPricing priceBill(Actor a,Map<String,Object> bill,String discountType,BigDecimal discountValue,
                                  List<OperationsDtos.ExtraCharge> selected) {
        var rows=items(a,bill);
        var snapshots=rows.stream().map(row->object(row.get("snapshot"))).toList();
        BigDecimal subtotal=snapshots.stream().map(line->OperationsMoney.amount(line.get("unit_price"))
                .multiply(BigDecimal.valueOf(integer(line.get("quantity"))))).reduce(OperationsMoney.ZERO,BigDecimal::add);
        BigDecimal previous=OperationsMoney.amount(bill.get("discount"));
        BigDecimal discount=discountValue==null ? previous : discountAmount(discountType,discountValue,subtotal);
        if(discount.compareTo(previous)!=0) a.require("DISCOUNT");
        support.assertDiscountIncrease(a,subtotal,previous,discount);
        // A quantity split can own a remainder paise. Keep that allocation when only charges change.
        var priced=discount.compareTo(previous)==0 ? snapshots : OperationsMoney.price(snapshots,discount);
        var existing=objects(bill.get("extra_charges"));
        var charges=selected==null ? repriceCharges(priced,existing)
                : resolveCharges(a,id(bill.get("outlet_id")),selected,existing,subtotal.subtract(discount));
        if(Boolean.TRUE.equals(bill.get("non_chargeable")) && !charges.isEmpty()) throw new ApiException(422,"NC bills cannot include service charges.");
        return new BillPricing(rows,priced,charges,totalsWithCharges(priced,charges,Boolean.TRUE.equals(bill.get("rounding_enabled"))));
    }

    private void savePricing(Actor a,Map<String,Object> bill,BillPricing pricing,boolean incrementVersion) {
        var totals=pricing.totals();
        for(int i=0;i<pricing.items().size();i++) {
            db.update("update bill_items set snapshot=?::jsonb where tenant_id=? and bill_id=? and id=?",
                    db.json(pricing.lines().get(i)),a.tenantId(),id(bill),id(pricing.items().get(i).get("bill_item_id")));
        }
        db.update("update bills set subtotal=?,discount=?,tax=?,total=?,round_off_amount=?,extra_charges=?::jsonb,version=version+? where tenant_id=? and outlet_id=? and id=? and status='OPEN' and version=?",
                totals.get("subtotal"),totals.get("discount"),totals.get("tax"),totals.get("total"),totals.get("round_off_amount"),db.json(pricing.charges()),
                incrementVersion?1:0,a.tenantId(),id(bill.get("outlet_id")),id(bill),bill.get("version"));
    }

    private static Map<String,Object> adjustmentSnapshot(Map<String,Object> values,List<Map<String,Object>> charges) {
        return Map.of("subtotal",values.get("subtotal"),"discount",values.get("discount"),"tax",values.get("tax"),
                "total",values.get("total"),"round_off_amount",values.get("round_off_amount"),"service_charges",charges);
    }

    public Map<String,Object> saveAndReprint(Actor a,UUID billId,OperationsDtos.SaveAndReprint request) {
        var bill=support.bill(a,billId,true);
        version(bill,request.version());
        var order=support.order(a,id(bill.get("order_id")),false);
        if(!"OPEN".equals(bill.get("status")) || !"BILL_PENDING".equals(order.get("status")) || Boolean.TRUE.equals(bill.get("non_chargeable")))
            throw new ApiException(409,"Only an unpaid, chargeable bill awaiting payment can be adjusted.");
        UUID outlet=id(bill.get("outlet_id"));
        var pricing=priceBill(a,bill,request.discountType(),request.discountValue(),request.extraCharges());
        var totals=pricing.totals();
        if(OperationsMoney.amount(totals.get("total")).compareTo(request.expectedTotal())!=0)
            throw new ApiException(409,"The bill total changed. Refresh and review the service charges before printing.");
        var beforeCharges=objects(bill.get("extra_charges"));
        boolean discountChanged=OperationsMoney.amount(bill.get("discount")).compareTo(OperationsMoney.amount(totals.get("discount")))!=0;
        var beforeIds=beforeCharges.stream().map(charge->text(charge.get("masterId"))).collect(java.util.stream.Collectors.toSet());
        if(!discountChanged && beforeIds.size()==request.extraCharges().size() &&
                request.extraCharges().stream().allMatch(charge->beforeIds.contains(charge.masterId().toString())))
            throw new ApiException(422,"Change the discount or service charges first. Use Print bill for an unchanged copy.");

        var printers=printing.receiptPrinters(a,outlet);
        savePricing(a,bill,pricing,true);
        if(discountChanged) {
            db.update("""
                    update orders set discount=(select sum(discount) from bills where tenant_id=? and outlet_id=? and order_id=? and status<>'CANCELLED'),
                        version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?
                    """,a.tenantId(),outlet,id(order),a.tenantId(),outlet,id(order));
        }
        printing.supersedePendingBillPreviews(a,outlet,billId,"Superseded by revised unpaid bill");
        var preview=unpaidPreview(a,order,billId,text(bill.get("number")),request.version()+1,false,pricing.lines(),totals,pricing.charges());
        var jobIds=new ArrayList<UUID>();
        for(var printer:printers) jobIds.add(id(printing.enqueue(a,outlet,id(printer),"BILL_PREVIEW",billId,null,preview)));
        db.audit(a,outlet,"BILL_MODIFY","BILL",billId,"Saved adjustments and requested an unpaid bill reprint",
                Map.of("number",bill.get("number"),"phase","SETTLEMENT_REPRINT","order_id",id(order),"print_job_ids",jobIds,
                        "before",adjustmentSnapshot(bill,beforeCharges),"after",adjustmentSnapshot(totals,pricing.charges())));
        var result=detail(a,billId);
        result.put("bill_preview_print_job_ids",jobIds);
        return result;
    }

    public Map<String,Object> settle(Actor a,UUID billId,OperationsDtos.Settle request) {
        Map<String,Object> bill=support.bill(a,billId,true); version(bill,request.version());
        if(!"OPEN".equals(bill.get("status"))) throw new ApiException(409,"Only an unpaid bill can be settled, once");
        UUID outletId=id(bill.get("outlet_id")); Map<String,Object> outlet=support.outlet(a,outletId);
        Map<String,Object> order=support.order(a,id(bill.get("order_id")),true);
        if(!"BILL_PENDING".equals(order.get("status"))) throw new ApiException(409,"Order is not awaiting payment");
        List<Map<String,Object>> beforeCharges=objects(bill.get("extra_charges"));
        var pricing=priceBill(a,bill,request.discountType(),request.discountValue(),request.extraCharges());
        var priced=pricing.lines();
        var charges=pricing.charges();
        var totals=pricing.totals();
        Map<String,Object> settledBill=new LinkedHashMap<>(bill);
        for(String key:List.of("subtotal","discount","tax","total")) settledBill.put(key,totals.get(key));
        settledBill.put("extra_charges",charges);
        var allocations=new ArrayList<>(request.payments());
        BigDecimal coverPassDeduction=redeemPasses(a,request,billId,outletId,bill,OperationsMoney.amount(totals.get("total")));
        // One payment for accounting and receipts, one ledger row per pass for history and reversals.
        if(coverPassDeduction.signum()>0)
            allocations.add(new OperationsDtos.Payment("Cover pass",coverPassDeduction,""));

        PaymentAmounts amounts=validatePayments(settledBill, outlet, request, coverPassDeduction);
        BigDecimal tender=amounts.tender(), change=amounts.change();

        // Validate receipt routing before any settlement or payment writes.
        List<Map<String,Object>> printers=printing.receiptPrinters(a,outletId);
        boolean printAfterSettlement=printing.autoPrint(a,outletId,"receipt_after_settlement");
        Map<String,Object> receipt=printing.payload(a,order,Boolean.TRUE.equals(bill.get("non_chargeable"))?"NC BILL":"RECEIPT",text(bill.get("number")),priced);
        for(String key:List.of("subtotal","discount","tax","total")) receipt.put(key,totals.get(key));
        receipt.put("extraCharges",charges);
        receipt.put("rounding",totals.get("round_off_amount"));
        receipt.put("payments",printablePayments(allocations,outlet)); receipt.put("cashTendered",tender); receipt.put("change",change); receipt.put("billId",billId);
        savePricing(a,bill,pricing,false);
        printing.supersedePendingBillPreviews(a,outletId,billId,"Superseded by settled receipt");
        for(OperationsDtos.Payment payment:allocations) db.update("insert into payments(id,tenant_id,bill_id,method,amount,reference) values(?,?,?,?,?,?)",UUID.randomUUID(),a.tenantId(),billId,payment.method(),OperationsMoney.money(payment.amount()),text(payment.reference()));
        db.update("update bills set status='PAID',version=version+1,settled_at=now() where tenant_id=? and outlet_id=? and order_id=? and id=?",a.tenantId(),outletId,id(order),billId);
        var printJobs = new ArrayList<UUID>();
        for (var printer : printers) printJobs.add(id(printing.enqueue(a,outletId,id(printer),"BILL",billId,null,receipt,printAfterSettlement)));
        boolean allPaid=db.list("select id from bills where tenant_id=? and outlet_id=? and order_id=? and status='OPEN'",a.tenantId(),outletId,id(order)).isEmpty();
        db.update("update orders set status=?,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",allPaid?"SETTLED":"BILL_PENDING",a.tenantId(),outletId,id(order));
        if(allPaid) orders.followQrItems(a,id(order));
        if(allPaid) db.update("update qr_service_requests set status='COMPLETED',updated_at=now() where tenant_id=? and outlet_id=? and order_id=? and status='ACCEPTED' and request_type in ('ORDER','BILL')",a.tenantId(),outletId,id(order));
        Map<String,Object> audit=new LinkedHashMap<>();
        audit.put("number",bill.get("number")); audit.put("order_id",id(order)); audit.put("total",totals.get("total"));
        audit.put("discount",totals.get("discount")); audit.put("extra_charges_before",beforeCharges); audit.put("extra_charges",charges);
        audit.put("payments",allocations); audit.put("cash_tendered",tender); audit.put("change",change);
        audit.put("table_id",text(order.get("table_id")));
        if(coverPassDeduction.signum()>0) audit.put("cover_pass_amount",coverPassDeduction);
        db.audit(a,outletId,"BILL_SETTLE","BILL",billId,"",audit);
        var result = detail(a,billId);
        result.put("print_job_ids",printJobs);
        result.put("receipt_auto_printed",printAfterSettlement);
        return result;
    }
    private record PaymentAmounts(BigDecimal tender, BigDecimal change) {}

    private BigDecimal redeemPasses(Actor a, OperationsDtos.Settle request, UUID billId, UUID outletId,
                                     Map<String,Object> bill, BigDecimal total) {
        var uses=request.coverPasses();
        boolean legacy=request.coverPassCode()!=null || request.coverPassAmount()!=null;
        if(!legacy && uses==null) return OperationsMoney.ZERO;
        CoverPassController.enabled(db,a);
        if(Boolean.TRUE.equals(bill.get("non_chargeable")) || (legacy && uses!=null))
            throw new ApiException(422,"Invalid cover payment.");
        if(legacy) uses=List.of(new OperationsDtos.CoverUse(request.coverPassCode(),request.coverPassAmount()));

        // All cashiers take the locks in the same order, even for opposite scan orders.
        var amounts=new TreeMap<String,BigDecimal>();
        BigDecimal sum=OperationsMoney.ZERO;
        for(var use:uses) {
            var code=text(use.code()).strip().toUpperCase(Locale.ROOT);
            if(code.isBlank() || use.amount()==null || use.amount().signum()<=0)
                throw new ApiException(422,"Enter a valid cover pass and amount.");
            if(amounts.putIfAbsent(code,use.amount())!=null)
                throw new ApiException(422,"This cover pass was already added.");
            sum=sum.add(use.amount());
        }
        if(sum.signum()<=0 || sum.compareTo(total)>0)
            throw new ApiException(422,"Cover payments must be within the bill total.");
        for(var entry:amounts.entrySet()){
            var amount=entry.getValue();
            var pass=db.one("""
                select id,remaining_amount from cover_passes where tenant_id=? and outlet_id=? and pass_code=?
                and status='ACTIVE' and (expires_at is null or expires_at>clock_timestamp()) for update
                """,a.tenantId(),outletId,entry.getKey());
            if(amount.compareTo(OperationsMoney.amount(pass.get("remaining_amount")))>0)
                throw new ApiException(422,"Cover pass balance is insufficient.");
            if(db.update("""
                update cover_passes set remaining_amount=remaining_amount-?,
                    status=case when remaining_amount=? then 'REDEEMED' else 'ACTIVE' end,
                    redeemed_at=case when remaining_amount=? then now() end where tenant_id=? and id=?
                    and (expires_at is null or expires_at>clock_timestamp())
                """,amount,amount,amount,a.tenantId(),id(pass))!=1)
                throw new ApiException(409,"Cover pass expired. Verify it again.");
            db.update("""
                insert into cover_pass_redemptions(tenant_id,id,cover_pass_id,bill_id,amount_applied)
                values (?,?,?,?,?)
                """,a.tenantId(),UUID.randomUUID(),id(pass),billId,amount);
        }
        return sum;
    }

    private PaymentAmounts validatePayments(Map<String,Object> bill,Map<String,Object> outlet,OperationsDtos.Settle request, BigDecimal coverPassDeduction) {
        List<?> allowed=(List<?>)outlet.get("payment_methods");
        BigDecimal allocated=OperationsMoney.money(coverPassDeduction);
        BigDecimal cash=OperationsMoney.ZERO;
        for(OperationsDtos.Payment payment:request.payments()) {
            if("Cover pass".equals(payment.method()) || !allowed.contains(payment.method())) throw new ApiException(422,"Payment method is not configured for this branch: "+payment.method());
            if("CARD".equals(payment.method()) && text(payment.reference()).isBlank()) throw new ApiException(422,"CARD payments require an external confirmation reference");
            BigDecimal amount=OperationsMoney.money(payment.amount()); if(amount.signum()<=0) throw new ApiException(422,"Payment allocation must be positive");
            allocated=allocated.add(amount); if("CASH".equals(payment.method())) cash=cash.add(amount);
        }
        if(allocated.compareTo(OperationsMoney.amount(bill.get("total")))!=0) throw new ApiException(422,"Payment allocations must equal the bill total exactly");
        BigDecimal tender=request.cashTendered()==null?cash:OperationsMoney.money(request.cashTendered());
        if(tender.compareTo(cash)<0) throw new ApiException(422,"Cash tendered is less than the cash allocation");
        if(cash.signum()==0 && tender.signum()!=0) throw new ApiException(422,"Cash tendered requires a cash payment allocation");
        return new PaymentAmounts(tender,tender.subtract(cash));
    }

    public Map<String,Object> correctPayment(Actor a,UUID billId,OperationsDtos.CorrectPayment request) {
        reason(request.reason());
        Map<String,Object> bill=support.bill(a,billId,true);
        if(Boolean.TRUE.equals(bill.get("non_chargeable"))) throw new ApiException(422,"NC bills have no payment to correct.");
        OperationsDtos.Settle payment=request.payment();
        version(bill,payment.version());
        if(!"PAID".equals(bill.get("status"))) throw new ApiException(409,"Select a paid bill to correct its recorded payment.");
        UUID outlet=id(bill.get("outlet_id"));
        if(payment.coverPasses()!=null || payment.coverPassCode()!=null || payment.coverPassAmount()!=null)
            throw new ApiException(422,"Reverse the settlement to change a cover pass.");
        var corrected=new ArrayList<>(payment.payments());
        var cover=OperationsMoney.amount(db.one("""
            select coalesce(sum(amount_applied),0) as amount from cover_pass_redemptions
            where tenant_id=? and bill_id=? and reversed_at is null
            """,a.tenantId(),billId).get("amount"));
        if(cover.signum()>0) corrected.add(new OperationsDtos.Payment("Cover pass",cover,""));
        PaymentAmounts amounts=validatePayments(bill,support.outlet(a,outlet),payment,cover);
        boolean printAfterSettlement=printing.autoPrint(a,outlet,"receipt_after_settlement");
        var printers=printing.receiptPrinters(a,outlet);
        var original=printing.currentBillReceipt(a,outlet,billId);
        var receipt=object(original.get("payload"));
        Object previous=receipt.get("payments");
        db.update("update payments set reversed_at=now(),reversal_reason=? where method<>'Cover pass' and tenant_id=? and bill_id=? and reversed_at is null",
                request.reason(),a.tenantId(),billId);
        for(var row:payment.payments()) db.update("insert into payments(id,tenant_id,bill_id,method,amount,reference) values(?,?,?,?,?,?)",
                UUID.randomUUID(),a.tenantId(),billId,row.method(),OperationsMoney.money(row.amount()),text(row.reference()));
        db.update("update bills set version=version+1 where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,billId);
        receipt.put("title","CORRECTED RECEIPT");
        receipt.put("billVersion",payment.version()+1);
        receipt.put("payments",printablePayments(corrected,support.outlet(a,outlet)));
        receipt.put("cashTendered",amounts.tender());
        receipt.put("change",amounts.change());
        printing.supersedePendingBillReceipts(a,outlet,billId,"Superseded by corrected payment receipt");
        for(var printer:printers) printing.enqueue(a,outlet,id(printer),"BILL",billId,id(original),receipt,printAfterSettlement);
        db.audit(a,outlet,"BILL_PAYMENT_CORRECT","BILL",billId,request.reason(),Map.of("previousPayments",previous,
                "payments",corrected,"previousReceiptJob",id(original),"cashTendered",amounts.tender(),"change",amounts.change()));
        var result=detail(a,billId);
        result.put("receipt_auto_printed",printAfterSettlement);
        return result;
    }

    public Map<String,Object> reopenForEdit(Actor a,UUID billId,OperationsDtos.ReopenBillForEdit request) {
        reason(request.reason());
        Map<String,Object> bill=support.bill(a,billId,true); version(bill,request.version());
        if("OPEN_BILL".equals(support.order(a,id(bill.get("order_id")),false).get("service_mode"))) throw new ApiException(409,"Edit manual items directly on the bill.");
        if(!"OPEN".equals(bill.get("status"))) throw new ApiException(409,"Only an unpaid bill can be reopened for item changes.");
        UUID outlet=id(bill.get("outlet_id")), orderId=id(bill.get("order_id"));
        if(siblings(a,bill).size()!=1) throw new ApiException(409,"Split bills must be cancelled together and recreated before item changes.");
        List<Map<String,Object>> beforeItems=items(a,bill).stream().map(row -> object(row.get("snapshot"))).toList();
        db.update("update bills set status='EDITING',reason=?,version=version+1 where tenant_id=? and outlet_id=? and id=? and status='OPEN'",
                request.reason(),a.tenantId(),outlet,billId);
        printing.supersedePendingBillPreviews(a,outlet,billId,"Bill is being edited");
        db.update("update orders set status='OPEN',version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,orderId);
        db.audit(a,outlet,"BILL_MODIFY","BILL",billId,request.reason(),Map.of("number",bill.get("number"),"phase","EDIT_STARTED",
                "before",Map.of("subtotal",bill.get("subtotal"),"discount",bill.get("discount"),"tax",bill.get("tax"),"total",bill.get("total"),"items",beforeItems)));
        return detail(a,billId);
    }

    public Map<String,Object> reverse(Actor a,UUID billId,OperationsDtos.ReverseBill request) {
        reason(request.reason());
        var initial=support.bill(a,billId,false);
        UUID orderId=id(initial.get("order_id")), outlet=id(initial.get("outlet_id"));
        var order=support.order(a,orderId,true);
        if(request.reopen() && "OPEN_BILL".equals(order.get("service_mode"))) throw new ApiException(409,"Manual orders cannot reopen in POS.");
        var bill=support.bill(a,billId,true);
        version(bill,request.version());
        if(!"PAID".equals(bill.get("status"))) throw new ApiException(409,"Only a paid bill can be reversed.");
        boolean nc=Boolean.TRUE.equals(bill.get("non_chargeable"));
        if(!nc && text(request.refundReference()).isBlank())
            throw new ApiException(422,"Enter the completed refund reference.",Map.of("refundReference","Enter a refund reference."));
        var siblings=siblings(a,bill);
        if(request.reopen()) {
            if(siblings.size()!=1) throw new ApiException(409,"Reverse the other paid bills and cancel any unpaid bills before reopening this order.");
            if(order.get("table_id")!=null) {
                UUID table=id(order.get("table_id"));
                db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,table);
                if(!db.list("select id from orders where tenant_id=? and outlet_id=? and table_id=? and id<>? and status in ('OPEN','BILL_PENDING')",a.tenantId(),outlet,table,orderId).isEmpty())
                    throw new ApiException(409,"This table has a newer active order. Close that order before reopening this bill.");
            }
        }
        var receipt=printing.currentBillReceipt(a,outlet,billId);
        db.update("""
            with restored as (
                update cover_pass_redemptions set reversed_at=now()
                where tenant_id=? and bill_id=? and reversed_at is null returning cover_pass_id,amount_applied
            )
            update cover_passes p set remaining_amount=p.remaining_amount+r.amount_applied,
                status='ACTIVE',redeemed_at=null from restored r where p.tenant_id=? and p.id=r.cover_pass_id
            """,a.tenantId(),billId,a.tenantId());
        if(request.reopen()) {
            db.update("update payments set reversed_at=now(),reversal_reason=?,refund_reference=? where tenant_id=? and bill_id=? and reversed_at is null",
                    request.reason(),text(request.refundReference()).strip(),a.tenantId(),billId);
            db.update("update bills set status='EDITING',reason=?,settled_at=null,version=version+1 where tenant_id=? and outlet_id=? and id=?",
                    request.reason(),a.tenantId(),outlet,billId);
        } else {
            db.update("update bills set status='CANCELLED',reason=?,version=version+1 where tenant_id=? and outlet_id=? and id=?",
                    request.reason(),a.tenantId(),outlet,billId);
        }
        printing.supersedePendingBillReceipts(a,outlet,billId,"Payment was reversed");
        printing.supersedePendingBillPreviews(a,outlet,billId,"Payment was reversed");
        if(request.reopen() || siblings.size()==1) db.update("update orders set status=?,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",
                request.reopen()?"OPEN":"CANCELLED",a.tenantId(),outlet,orderId);
        else if(siblings.stream().noneMatch(sibling -> "OPEN".equals(sibling.get("status"))))
            db.update("update orders set status='SETTLED',version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,orderId);
        db.audit(a,outlet,"BILL_PAYMENT_REVERSE","BILL",billId,request.reason(),Map.of("orderId",orderId,
                "amount",bill.get("total"),"refundReference",text(request.refundReference()).strip(),"receiptJob",id(receipt),"reopened",request.reopen()));
        return detail(a,billId);
    }

    public Map<String,Object> cancel(Actor a,UUID billId,OperationsDtos.Cancel request) {
        reason(request.reason()); Map<String,Object> bill=support.bill(a,billId,true); version(bill,request.version()); UUID outlet=id(bill.get("outlet_id"));
        if(!"OPEN".equals(bill.get("status"))) throw new ApiException(409,"Only unpaid bills can be cancelled. Paid refunds/reversals are not implemented.");
        List<Map<String,Object>> siblings=siblings(a,bill);
        if(siblings.stream().anyMatch(b -> "PAID".equals(b.get("status")))) throw new ApiException(409,"A sibling bill was paid. Refunds/reversals are not implemented; the order cannot reopen.");
        for(Map<String,Object> sibling:siblings) {
            db.update("update bills set status='CANCELLED',reason=?,version=version+1 where tenant_id=? and outlet_id=? and order_id=? and id=?",request.reason(),a.tenantId(),outlet,id(bill.get("order_id")),id(sibling));
            printing.supersedePendingBillPreviews(a,outlet,id(sibling),"Bill cancelled before settlement");
            db.audit(a,outlet,"BILL_CANCEL","BILL",id(sibling),request.reason(),Map.of("order_id",bill.get("order_id"),"number",sibling.get("number"),"total",sibling.get("total"),"requested_bill_id",billId));
        }
        db.update("update orders set status=case when service_mode='OPEN_BILL' then 'CANCELLED' else 'OPEN' end,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",a.tenantId(),outlet,id(bill.get("order_id")));
        return detail(a,billId);
    }
    public Map<String,Object> modify(Actor a,UUID billId,OperationsDtos.ModifyBill request) {
        reason(request.reason()); Map<String,Object> bill=support.bill(a,billId,true); version(bill,request.version()); UUID outlet=id(bill.get("outlet_id"));
        if(!"OPEN".equals(bill.get("status"))) throw new ApiException(409,"Only unpaid bills can be modified");
        if(siblings(a,bill).size()!=1) throw new ApiException(409,"Split bills must be cancelled together and regenerated before modifications");
        List<Map<String,Object>> rows=items(a,bill);
        List<Map<String,Object>> snapshots=rows.stream().map(row -> object(row.get("snapshot"))).toList();
        BigDecimal itemSubtotal=snapshots.stream().map(line->OperationsMoney.amount(line.get("unit_price")).multiply(BigDecimal.valueOf(integer(line.get("quantity"))))).reduce(OperationsMoney.ZERO,BigDecimal::add);
        BigDecimal newDiscount=OperationsMoney.money(request.discount()); support.assertDiscountIncrease(a,itemSubtotal,OperationsMoney.amount(bill.get("discount")),newDiscount);
        List<Map<String,Object>> priced=OperationsMoney.price(snapshots,newDiscount); List<Map<String,Object>> charges=repriceCharges(priced,objects(bill.get("extra_charges"))); Map<String,Object> totals=totalsWithCharges(priced,charges,Boolean.TRUE.equals(bill.get("rounding_enabled")));
        for(int i=0;i<rows.size();i++) db.update("update bill_items set snapshot=?::jsonb where tenant_id=? and bill_id=? and id=?",db.json(priced.get(i)),a.tenantId(),billId,id(rows.get(i)));
        db.update("update bills set subtotal=?,discount=?,tax=?,total=?,round_off_amount=?,extra_charges=?::jsonb,reason=?,version=version+1 where tenant_id=? and outlet_id=? and id=?",totals.get("subtotal"),totals.get("discount"),totals.get("tax"),totals.get("total"),totals.get("round_off_amount"),db.json(charges),request.reason(),a.tenantId(),outlet,billId);
        db.update("update orders set discount=?,version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=?",request.discount(),a.tenantId(),outlet,id(bill.get("order_id")));
        printing.supersedePendingBillPreviews(a,outlet,billId,"Superseded by modified bill discount");
        db.audit(a,outlet,"BILL_MODIFY","BILL",billId,request.reason(),Map.of("number",bill.get("number"),"before",Map.of("subtotal",bill.get("subtotal"),"discount",bill.get("discount"),"tax",bill.get("tax"),"total",bill.get("total")),"after",totals));
        return detail(a,billId);
    }
    public Map<String,Object> modifyItems(Actor a,UUID billId,OperationsDtos.ModifyBillItems request) {
        reason(request.reason());
        Map<String,Object> bill=support.bill(a,billId,true); version(bill,request.version());
        String status=text(bill.get("status"));
        if(!List.of("OPEN","PAID","EDITING").contains(status)) throw new ApiException(409,"Only an active bill can have its items modified.");
        UUID outlet=id(bill.get("outlet_id"));
        List<Map<String,Object>> beforeRows=items(a,bill);
        Map<UUID,Map<String,Object>> existing=new HashMap<>();
        for(Map<String,Object> row:beforeRows) existing.put(id(row.get("id")),row);
        Set<UUID> used=new HashSet<>(); List<Map<String,Object>> snapshots=new ArrayList<>(); List<UUID> rowIds=new ArrayList<>(); List<UUID> orderItemIds=new ArrayList<>();
        boolean manual="OPEN_BILL".equals(support.order(a,id(bill.get("order_id")),false).get("service_mode"));
        if(manual!=(request.manualItems()!=null) || manual==(request.items()!=null))
            throw new ApiException(422,"Supply items matching this bill type.");
        if(manual) {
            snapshots.addAll(manualLines(a,outlet,request.manualItems()));
            for(var line:snapshots) { rowIds.add(id(line)); orderItemIds.add(null); }
        } else for(OperationsDtos.BillLineEdit edit:request.items()) {
            Map<String,Object> prior=edit.billItemId()==null?null:existing.get(edit.billItemId());
            if(edit.billItemId()!=null && (prior==null || !used.add(edit.billItemId()))) throw new ApiException(422,"A selected bill line is invalid or repeated.");
            Map<String,Object> old=prior==null?Map.of():object(prior.get("snapshot"));
            boolean sameItem=prior!=null && Objects.equals(old.get("menu_item_id")==null?null:id(old.get("menu_item_id")),edit.menuItemId());
            Map<String,Object> menu=support.menu(a,outlet,edit.menuItemId(),sameItem?null:edit.categoryId());
            if(!sameItem && (!Boolean.TRUE.equals(menu.get("available")) || !Boolean.TRUE.equals(menu.get("category_available")))) throw new ApiException(422,"Unavailable menu items or categories cannot be added to a bill.");
            Map<String,Object> snapshot=new LinkedHashMap<>();
            BigDecimal unit=OperationsMoney.amount(menu.get("price"));
            List<Map<String,Object>> variants=options(menu.get("variants"));
            String variant=text(edit.variant()).strip();
            List<String> requestedModifiers=edit.modifiers()==null?List.of():edit.modifiers();
            if(new HashSet<>(requestedModifiers).size()!=requestedModifiers.size()) throw new ApiException(422,"Duplicate modifiers are not allowed.");
            boolean unchangedSelection=sameItem && Objects.equals(text(old.get("variant")),variant)
                    && Objects.equals(normalizedModifiers(old.get("modifiers")),normalizedModifiers(requestedModifiers));
            List<Map<String,Object>> selectedModifiers=new ArrayList<>();
            if(unchangedSelection) {
                unit=OperationsMoney.amount(old.get("unit_price"));
                selectedModifiers.addAll(options(old.get("modifiers")));
            } else {
                if(!variant.isBlank()) {
                    Map<String,Object> option=variants.stream().filter(o -> variant.equals(text(o.get("name")))).findFirst().orElseThrow(() -> new ApiException(422,"The selected item variant is no longer available."));
                    unit=OperationsMoney.amount(option.get("price"));
                }
                List<Map<String,Object>> availableModifiers=options(menu.get("modifiers"));
                for(String name:requestedModifiers) {
                    Map<String,Object> option=availableModifiers.stream().filter(o -> name.equals(text(o.get("name")))).findFirst().orElseThrow(() -> new ApiException(422,"A selected modifier is no longer available."));
                    selectedModifiers.add(Map.of("name",text(option.get("name")),"price",option.get("price")));
                    unit=unit.add(OperationsMoney.amount(option.get("price")));
                }
            }
            UUID rowId=edit.billItemId()==null?UUID.randomUUID():edit.billItemId();
            UUID orderItem=null;
            if(prior!=null) {
                if(sameItem && prior.get("order_item_id")!=null) orderItem=id(prior.get("order_item_id"));
                snapshot.put("non_chargeable",old.getOrDefault("non_chargeable",false));
                snapshot.put("notes",old.getOrDefault("notes",""));
            }
            snapshot.put("id",rowId); snapshot.put("menu_item_id",edit.menuItemId()); snapshot.put("name",menu.get("name"));
            snapshot.put("category_id",sameItem?old.get("category_id"):menu.get("category_id")); snapshot.put("category_name",sameItem?old.get("category_name"):menu.get("category_name"));
            if(sameItem) {
                snapshot.put("menu_group_id",old.get("menu_group_id")); snapshot.put("menu_group_name",old.get("menu_group_name"));
            } else {
                var group=support.menuGroup(a,outlet,id(menu.get("category_id")),edit.groupId());
                snapshot.put("menu_group_id",group.get("id")); snapshot.put("menu_group_name",group.get("name"));
            }
            snapshot.put("quantity",edit.quantity()); snapshot.put("unit_price",unit); snapshot.put("tax_rate",unchangedSelection?old.getOrDefault("tax_rate",menu.get("tax_rate")):menu.get("tax_rate"));
            snapshot.put("variant",variant); snapshot.put("modifiers",selectedModifiers);
            snapshots.add(snapshot); rowIds.add(rowId); orderItemIds.add(orderItem);
        }
        List<Map<String,Object>> priced=OperationsMoney.price(snapshots,OperationsMoney.amount(bill.get("discount")));
        List<Map<String,Object>> charges=repriceCharges(priced,objects(bill.get("extra_charges")));
        Map<String,Object> totals=totalsWithCharges(priced,charges,Boolean.TRUE.equals(bill.get("rounding_enabled")));
        if("PAID".equals(status) && !db.list("""
            select bill_id from cover_pass_redemptions where tenant_id=? and bill_id=? and reversed_at is null group by bill_id having sum(amount_applied)>?
            """,a.tenantId(),billId,totals.get("total")).isEmpty())
            throw new ApiException(409,"Reverse the payment before reducing the bill below its cover credit.");
        if(Boolean.TRUE.equals(bill.get("non_chargeable")) && priced.stream().anyMatch(line -> !Boolean.TRUE.equals(line.get("non_chargeable"))))
            throw new ApiException(422,"An NC bill can only contain non-chargeable items.");
        Map<String,Object> before=Map.of("subtotal",bill.get("subtotal"),"discount",bill.get("discount"),"tax",bill.get("tax"),"total",bill.get("total"),"items",beforeRows.stream().map(r -> r.get("snapshot")).toList());
        db.update("delete from bill_items where tenant_id=? and bill_id=?",a.tenantId(),billId);
        for(int i=0;i<priced.size();i++) db.update("insert into bill_items(id,tenant_id,bill_id,order_item_id,quantity,snapshot) values(?,?,?,?,?,?::jsonb)",rowIds.get(i),a.tenantId(),billId,orderItemIds.get(i),priced.get(i).get("quantity"),db.json(priced.get(i)));
        db.update("update bills set subtotal=?,discount=?,tax=?,total=?,round_off_amount=?,extra_charges=?::jsonb,reason=?,status=case when status='EDITING' then 'OPEN' else status end,version=version+1 where tenant_id=? and outlet_id=? and id=?",
                totals.get("subtotal"),totals.get("discount"),totals.get("tax"),totals.get("total"),totals.get("round_off_amount"),db.json(charges),request.reason(),a.tenantId(),outlet,billId);
        if("EDITING".equals(status)) db.update("update orders set status='BILL_PENDING',version=version+1,updated_at=now() where tenant_id=? and outlet_id=? and id=? and status='OPEN'",a.tenantId(),outlet,id(bill.get("order_id")));
        printing.supersedePendingBillPreviews(a,outlet,billId,"Superseded by modified bill items");
        Map<String,Object> after=Map.of("subtotal",totals.get("subtotal"),"discount",totals.get("discount"),"tax",totals.get("tax"),"total",totals.get("total"),"items",priced);
        db.audit(a,outlet,"BILL_MODIFY","BILL",billId,request.reason(),Map.of("number",bill.get("number"),"before",before,"after",after,"paid",status.equals("PAID")));
        Map<String,Object> updated=detail(a,billId);
        if("PAID".equals(status) && OperationsMoney.amount(updated.get("balance_due")).signum()==0) queueCorrectedReceipt(a,updated,request.reason());
        return detail(a,billId);
    }
    private List<Map<String,Object>> options(Object value) { return value==null?List.of():(List<Map<String,Object>>)value; }
    private List<String> normalizedModifiers(Object value) {
        if(value==null) return List.of();
        if(value instanceof List<?> list) return list.stream().map(v -> v instanceof Map<?,?> m?text(m.get("name")):text(v)).sorted().toList();
        return List.of();
    }
    public Map<String,Object> adjustBalance(Actor a,UUID billId,OperationsDtos.BillAdjustment request) {
        reason(request.reason()); Map<String,Object> bill=support.bill(a,billId,true); version(bill,request.version());
        if(!"PAID".equals(bill.get("status"))) throw new ApiException(409,"Only a paid bill can collect or refund a modification balance.");
        if(!request.confirmed()) throw new ApiException(422,"Confirm the collection or refund before recording it.");
        BigDecimal due=OperationsMoney.amount(detail(a,billId).get("balance_due"));
        if(due.signum()==0) throw new ApiException(409,"This bill is already balanced.");
        UUID outlet=id(bill.get("outlet_id")); List<?> methods=(List<?>)support.outlet(a,outlet).get("payment_methods");
        if(!methods.contains(request.method())) throw new ApiException(422,"Payment method is not configured for this branch.");
        String reference=text(request.reference()).strip();
        if(("CARD".equals(request.method()) || due.signum()<0) && reference.isBlank()) throw new ApiException(422,due.signum()<0?"Enter the refund reference.":"CARD adjustments require a transaction reference.");
        // Bill balance is total - payments - adjustments. Record collections as positive
        // adjustments and refunds as negative adjustments so either operation clears due.
        BigDecimal delta=due;
        db.update("insert into bill_adjustments(id,tenant_id,outlet_id,bill_id,delta,method,reference,reason) values(?,?,?,?,?,?,?,?)",UUID.randomUUID(),a.tenantId(),outlet,billId,delta,request.method(),reference,request.reason());
        db.update("update bills set version=version+1,reason=? where tenant_id=? and outlet_id=? and id=?",request.reason(),a.tenantId(),outlet,billId);
        db.audit(a,outlet,due.signum()>0?"BILL_BALANCE_COLLECT":"BILL_BALANCE_REFUND","BILL",billId,request.reason(),Map.of("number",bill.get("number"),"amount",due.abs(),"method",request.method(),"reference",reference));
        queueCorrectedReceipt(a,detail(a,billId),request.reason());
        return detail(a,billId);
    }
    private void queueCorrectedReceipt(Actor a,Map<String,Object> bill,String reason) {
        UUID outlet=id(bill.get("outlet_id")), billId=id(bill.get("id"));
        var printers=printing.receiptPrinters(a,outlet); if(printers.isEmpty()) return;
        Map<String,Object> order=support.order(a,id(bill.get("order_id")),false);
        List<Map<String,Object>> lines=items(a,bill);
        Map<String,Object> receipt=printing.payload(a,order,"CORRECTED RECEIPT",text(bill.get("number")),lines);
        for(String key:List.of("subtotal","discount","tax","total")) receipt.put(key,bill.get(key));
        receipt.put("extraCharges",objects(bill.get("extra_charges")));
        receipt.put("rounding",bill.get("round_off_amount"));
        receipt.put("billId",billId); receipt.put("payments",printablePayments(objects(bill.get("payments")),support.outlet(a,outlet))); receipt.put("adjustments",bill.getOrDefault("adjustments",List.of()));
        Map<String,Object> previousReceipt=object(printing.currentBillReceipt(a,outlet,billId).get("payload"));
        for(String key:List.of("cashTendered","change")) if(previousReceipt.containsKey(key)) receipt.put(key,previousReceipt.get(key));
        printing.supersedePendingBillReceipts(a,outlet,billId,"Superseded by corrected bill receipt");
        boolean auto=printing.autoPrint(a,outlet,"receipt_after_settlement");
        for(var printer:printers) printing.enqueue(a,outlet,id(printer),"BILL",billId,null,receipt,auto);
        db.audit(a,outlet,"BILL_CORRECTED_RECEIPT","BILL",billId,reason,Map.of("number",bill.get("number")));
    }

    private List<Map<String,Object>> printablePayments(List<?> payments, Map<String,Object> outlet) {
        Object rawLabels = outlet.get("payment_method_labels");
        @SuppressWarnings("unchecked") Map<String,Object> labels = rawLabels instanceof Map<?,?> ? (Map<String,Object>)rawLabels : Map.of();
        List<Map<String,Object>> result = new ArrayList<>();
        for (Object value : payments) {
            Map<String,Object> row;
            if (value instanceof OperationsDtos.Payment payment) {
                row = new LinkedHashMap<>();
                row.put("method", payment.method()); row.put("amount", payment.amount()); row.put("reference", text(payment.reference()));
            } else if (value instanceof Map<?,?> map) {
                row = new LinkedHashMap<>();
                map.forEach((key,item) -> row.put(String.valueOf(key), item));
            } else continue;
            String method = text(row.get("method"));
            row.put("methodLabel", labels.getOrDefault(method, method.replace('_', ' ')));
            result.add(row);
        }
        return result;
    }
    public Map<String,Object> reprint(Actor a,UUID billId,String reason) {
        a.require("REPRINT_BILL");
        Map<String,Object> bill=support.bill(a,billId,true);
        if(!"PAID".equals(bill.get("status"))) throw new ApiException(409,"Only a settled immutable receipt can be reprinted");
        if(OperationsMoney.amount(detail(a,billId).get("balance_due")).signum()!=0) throw new ApiException(409,"Resolve the customer collection or refund balance before reprinting the corrected receipt.");
        return printing.reprint(a,id(bill.get("outlet_id")),"BILL",billId,reason);
    }
    public Map<String,Object> printPreview(Actor a,UUID billId,String reason) {
        a.require("PRINT_BILL");
        Map<String,Object> bill=support.bill(a,billId,true);
        if(!"OPEN".equals(bill.get("status"))) throw new ApiException(409,"Only an unpaid bill can be printed as a bill preview");
        var order=support.order(a,id(bill.get("order_id")),false);
        var lines=items(a,bill).stream().map(row->object(row.get("snapshot"))).toList();
        var preview=unpaidPreview(a,order,billId,text(bill.get("number")),integer(bill.get("version")),
                Boolean.TRUE.equals(bill.get("non_chargeable")),lines,bill,objects(bill.get("extra_charges")));
        return printing.reprint(a,id(bill.get("outlet_id")),"BILL_PREVIEW",billId,reason,preview);
    }
}
