package com.restaurant.pos;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import java.math.BigDecimal;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class OperationsBillingSafetyTest {
    TenantJdbc db; OperationsSupport support; PrintingService printing; BillingService service; Actor actor;
    UUID billId,orderId,outlet; Map<String,Object> bill;
    @BeforeEach void setup() {
        db=mock(TenantJdbc.class); support=mock(OperationsSupport.class); printing=mock(PrintingService.class);
        service=new BillingService(db,support,mock(OrderService.class),printing);
        actor=new Actor(UUID.randomUUID(),UUID.randomUUID(),"OWNER","Owner","owner@test.invalid"); billId=UUID.randomUUID(); orderId=UUID.randomUUID(); outlet=UUID.randomUUID();
        bill=new LinkedHashMap<>(Map.of("id",billId.toString(),"number","BILL-1","order_id",orderId.toString(),"outlet_id",outlet.toString(),"status","OPEN","version",0,"total",new BigDecimal("100.00")));
        when(support.bill(actor,billId,true)).thenReturn(bill);
        when(support.order(actor,orderId,true)).thenReturn(Map.of("id",orderId.toString(),"outlet_id",outlet.toString(),"status","BILL_PENDING"));
        when(support.outlet(actor,outlet)).thenReturn(Map.of("payment_methods",List.of("CASH","CARD","UPI")));
    }
    private OperationsDtos.Payment payment(String method,String amount,String reference) { return new OperationsDtos.Payment(method,new BigDecimal(amount),reference); }
    @Test void incorrectOrUnsupportedPaymentAllocationCannotSettle() {
        for(var payment:List.of(payment("CASH","99.99",""),payment("CASH","100.01",""),payment("CRYPTO","100.00","external"),payment("CARD","100.00","")))
            assertEquals(422,assertThrows(ApiException.class,() -> service.settle(actor,billId,new OperationsDtos.Settle(0,List.of(payment),null))).status());
        verify(db,never()).update(anyString(),any(Object[].class)); verifyNoInteractions(printing);
    }
    @Test void splitTenderAndCashChangeAreValidatedIndependently() {
        var parts=List.of(payment("CASH","30.00",""),payment("UPI","70.00","txn-123"));
        assertEquals(422,assertThrows(ApiException.class,() -> service.settle(actor,billId,new OperationsDtos.Settle(0,parts,new BigDecimal("29.99")))).status());
        assertEquals(422,assertThrows(ApiException.class,() -> service.settle(actor,billId,new OperationsDtos.Settle(0,List.of(payment("UPI","100.00","txn-123")),new BigDecimal("1.00")))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void missingReceiptPrinterCannotCommitSettlement() {
        when(printing.receiptPrinters(actor,outlet)).thenThrow(new ApiException(422,"Receipt printer required"));
        assertEquals(422,assertThrows(ApiException.class,() -> service.settle(actor,billId,new OperationsDtos.Settle(0,List.of(payment("CASH","100.00","")),new BigDecimal("120.00")))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void paidBillsRejectSecondSettlementAndRefundFabrication() {
        bill.put("status","PAID");
        assertEquals(409,assertThrows(ApiException.class,() -> service.settle(actor,billId,new OperationsDtos.Settle(0,List.of(payment("CASH","100.00","")),null))).status());
        assertEquals(409,assertThrows(ApiException.class,() -> service.cancel(actor,billId,new OperationsDtos.Cancel(0,"Refund request"))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void unpaidSiblingCannotReopenOrderAfterAnyOtherSiblingWasPaid() {
        when(db.list(startsWith("select * from bills"),any(Object[].class))).thenReturn(List.of(bill,Map.of("status","PAID")));
        assertEquals(409,assertThrows(ApiException.class,() -> service.cancel(actor,billId,new OperationsDtos.Cancel(0,"Correct split"))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void splitBillCannotBeModifiedInIsolation() {
        when(db.list(startsWith("select * from bills"),any(Object[].class))).thenReturn(List.of(bill,Map.of("status","OPEN")));
        assertEquals(409,assertThrows(ApiException.class,() -> service.modify(actor,billId,new OperationsDtos.ModifyBill(0,"Discount correction",BigDecimal.ONE))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }

    @Test void editingQuantityKeepsBilledVariantPriceAndTaxWhenMenuChanges() {
        UUID lineId=UUID.randomUUID(), itemId=UUID.randomUUID();
        bill.put("subtotal",new BigDecimal("275.00")); bill.put("discount",BigDecimal.ZERO); bill.put("tax",BigDecimal.ZERO);
        var old=new LinkedHashMap<String,Object>(Map.of("menu_item_id",itemId.toString(),"name","Whisky",
                "variant","30ML","unit_price",new BigDecimal("275.00"),"tax_rate",new BigDecimal("0.00"),
                "modifiers",List.of()));
        when(db.list(startsWith("select i.* from bill_items"),any(Object[].class)))
                .thenReturn(List.of(new LinkedHashMap<>(Map.of("id",lineId,"quantity",1,"snapshot",old))));
        when(support.order(actor,orderId,false)).thenReturn(Map.of("service_mode","DINE_IN"));
        when(support.menu(actor,outlet,itemId,null)).thenReturn(Map.of("name","Whisky","price",new BigDecimal("400.00"),
                "tax_rate",new BigDecimal("5.00"),"variants",List.of(),"modifiers",List.of()));
        // Stop after the calculated snapshot is passed for persistence.
        when(db.json(any())).thenThrow(new IllegalStateException("snapshot captured"));
        var request=new OperationsDtos.ModifyBillItems(0,"Quantity correction",
                List.of(new OperationsDtos.BillLineEdit(lineId,itemId,2,"30ML",List.of())),null);
        assertThrows(IllegalStateException.class,()->service.modifyItems(actor,billId,request));
        var snapshot=org.mockito.ArgumentCaptor.forClass(Object.class);
        verify(db).json(snapshot.capture());
        @SuppressWarnings("unchecked") var line=(Map<String,Object>)snapshot.getValue();
        assertEquals(new BigDecimal("275.00"),line.get("unit_price"));
        assertEquals(new BigDecimal("0.00"),line.get("tax_rate"));
        assertEquals(new BigDecimal("550.00"),line.get("subtotal"));
        assertEquals("30ML",line.get("variant"));
    }

    @Test void newBillLineRejectsUnknownVariant() {
        UUID itemId=UUID.randomUUID(), category=UUID.randomUUID();
        when(db.list(startsWith("select i.* from bill_items"),any(Object[].class))).thenReturn(List.of());
        when(support.order(actor,orderId,false)).thenReturn(Map.of("service_mode","DINE_IN"));
        when(support.menu(actor,outlet,itemId,category)).thenReturn(Map.of("name","Whisky","price",100,
                "available",true,"category_available",true,"variants",List.of(),"modifiers",List.of()));
        var request=new OperationsDtos.ModifyBillItems(0,"Add item",
                List.of(new OperationsDtos.BillLineEdit(null,itemId,1,"Unknown",List.of(),category)),null);
        assertEquals(422,assertThrows(ApiException.class,()->service.modifyItems(actor,billId,request)).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }

    @Test void additionalCollectionUsesPositiveBalanceAdjustment() {
        paidBill(new BigDecimal("100.00"));
        when(db.one(contains("as received"),any(Object[].class)))
                .thenReturn(Map.of("received",new BigDecimal("72.00")))
                .thenReturn(Map.of("received",new BigDecimal("100.00")));

        var updated=service.adjustBalance(actor,billId,new OperationsDtos.BillAdjustment(0,"Added item","CASH","",true));

        assertEquals(new BigDecimal("0.00"),updated.get("balance_due"));
        verify(db).update(contains("insert into bill_adjustments"),any(),eq(actor.tenantId()),eq(outlet),eq(billId),
                eq(new BigDecimal("28.00")),eq("CASH"),eq(""),eq("Added item"));
    }

    @Test void customerRefundUsesNegativeBalanceAdjustment() {
        paidBill(new BigDecimal("72.00"));
        when(db.one(contains("as received"),any(Object[].class)))
                .thenReturn(Map.of("received",new BigDecimal("100.00")))
                .thenReturn(Map.of("received",new BigDecimal("72.00")));

        var updated=service.adjustBalance(actor,billId,new OperationsDtos.BillAdjustment(0,"Removed item","CASH","refund-1",true));

        assertEquals(new BigDecimal("0.00"),updated.get("balance_due"));
        verify(db).update(contains("insert into bill_adjustments"),any(),eq(actor.tenantId()),eq(outlet),eq(billId),
                eq(new BigDecimal("-28.00")),eq("CASH"),eq("refund-1"),eq("Removed item"));
    }

    private void paidBill(BigDecimal total) {
        bill.put("status","PAID"); bill.put("total",total);
        when(support.bill(actor,billId,false)).thenReturn(bill);
        when(support.order(actor,orderId,false)).thenReturn(Map.of("id",orderId.toString(),"outlet_id",outlet.toString(),"status","BILL_PENDING"));
        when(support.outlet(actor,outlet)).thenReturn(Map.of("payment_methods",List.of("CASH","CARD","UPI"),"name","Test"));
        when(db.list(anyString(),any(Object[].class))).thenReturn(List.of());
        when(printing.currentBillReceipt(actor,outlet,billId)).thenReturn(Map.of("payload",Map.of()));
        when(printing.receiptPrinters(actor,outlet)).thenReturn(List.of());
    }
}
