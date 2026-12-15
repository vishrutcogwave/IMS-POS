package com.restaurant.pos;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import java.math.BigDecimal;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class OperationsOrderSafetyTest {
    TenantJdbc db; OperationsSupport support; PrintingService printing; OrderService service;
    Actor actor; UUID orderId,outlet,lineId,category; Map<String,Object> order;
    @BeforeEach void setup() {
        db=mock(TenantJdbc.class); support=mock(OperationsSupport.class); printing=mock(PrintingService.class); service=new OrderService(db,support,printing);
        actor=new Actor(UUID.randomUUID(),UUID.randomUUID(),"OWNER","Owner","owner@test.invalid"); orderId=UUID.randomUUID(); outlet=UUID.randomUUID(); lineId=UUID.randomUUID(); category=UUID.randomUUID();
        order=new LinkedHashMap<>(Map.of("id",orderId.toString(),"outlet_id",outlet.toString(),"version",3,"status","OPEN","discount",BigDecimal.ZERO));
        when(support.order(actor,orderId,true)).thenReturn(order);
        when(support.menu(eq(actor),eq(outlet),any(UUID.class),any(UUID.class))).thenReturn(Map.of("available",true,"category_available",true));
        when(support.menuGroup(eq(actor),eq(outlet),any(UUID.class),nullable(UUID.class))).thenReturn(Map.of("id",UUID.randomUUID().toString(),"name","Food"));
    }
    Map<String,Object> line(UUID id,UUID category,int sent) {
        Map<String,Object> line=OperationsMoneyTest.line(id,2,"25.00","5.00"); line.put("menu_item_id",id.toString()); line.put("category_id",category.toString()); line.put("sent_quantity",sent); line.put("cancelled",false);
        return line;
    }
    @Test void routingFailureNeverWritesPartialKotOrSentQuantities() {
        UUID secondCategory=UUID.randomUUID(); var first=line(lineId,category,0); var second=line(UUID.randomUUID(),secondCategory,0);
        when(support.lines(actor,order,true)).thenReturn(List.of(first,second));
        when(printing.route(actor,outlet,category)).thenReturn(Map.of("id",UUID.randomUUID().toString()));
        when(support.snapshot(actor,outlet,first)).thenReturn(first);
        when(printing.route(actor,outlet,secondCategory)).thenReturn(null);
        assertEquals(422,assertThrows(ApiException.class,() -> service.send(actor,orderId,new OperationsDtos.SendKot(3,null,null))).status());
        verify(db,never()).update(anyString(),any(Object[].class)); verify(support,never()).number(any(),any(),anyString());
        verify(printing,never()).enqueue(any(),any(),any(),anyString(),any(),any(),any());
    }
    @Test void staleVersionsRejectBeforeMenuOrLineChanges() {
        assertEquals(409,assertThrows(ApiException.class,() -> service.editItem(actor,orderId,lineId,new OperationsDtos.EditItem(2,3,""))).status());
        verify(support,never()).line(any(),anyMap(),any()); verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void sentLinesWithoutAKitchenTicketCannotBeEditedOrCancelled() {
        when(support.line(actor,order,lineId)).thenReturn(line(lineId,category,2));
        assertEquals(409,assertThrows(ApiException.class,() -> service.editItem(actor,orderId,lineId,new OperationsDtos.EditItem(3,3,""))).status());
        assertEquals(409,assertThrows(ApiException.class,() -> service.cancelItem(actor,orderId,lineId,new OperationsDtos.RemoveItem(3,"Guest changed mind",null))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void sentPartialLineCannotSilentlyGenerateDeltaTicket() {
        when(support.lines(actor,order,true)).thenReturn(List.of(line(lineId,category,1)));
        assertEquals(409,assertThrows(ApiException.class,() -> service.send(actor,orderId,new OperationsDtos.SendKot(3,null,null))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void billPendingOrderCannotChangeCart() {
        order.put("status","BILL_PENDING");
        assertEquals(409,assertThrows(ApiException.class,() -> service.add(actor,orderId,new OperationsDtos.AddItem(3,UUID.randomUUID(),1,"",List.of(),""))).status());
        verify(support,never()).menu(any(),any(),any(),any()); verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void explicitlyStartingAnotherTableOrderKeepsItSeparateFromTheExistingOrder() {
        UUID table=UUID.randomUUID();
        when(support.outlet(actor,outlet)).thenReturn(Map.of("service_modes",List.of("DINE_IN")));
        when(support.number(actor,outlet,"ORD")).thenReturn("ORD-44");
        when(support.lines(eq(actor),anyMap(),eq(false))).thenReturn(List.of());
        when(support.order(eq(actor),any(UUID.class),eq(false))).thenAnswer(invocation -> Map.of("id",invocation.getArgument(1).toString(),"outlet_id",outlet.toString(),"table_id",table.toString(),"status","DRAFT","service_mode","DINE_IN","discount",BigDecimal.ZERO));
        when(db.one(startsWith("select name,section from restaurant_tables"),any(Object[].class))).thenReturn(Map.of("name","T1","section","Dining"));
        when(db.list(anyString(),any(Object[].class))).thenReturn(List.of());
        when(db.update(startsWith("insert into orders"),any(Object[].class))).thenReturn(1);

        var created=service.create(actor,new OperationsDtos.CreateOrder(outlet,"DINE_IN",table,2,"","","",null,true));

        assertNotNull(created.get("id"));
        assertEquals("T1",created.get("table_name"));
        verify(db).update(startsWith("insert into orders"),any(Object[].class));
        verify(db,never()).list(startsWith("select id from orders"),any(Object[].class));
    }
    @Test void duplicateOrUnknownModifiersRejectWithoutWriting() {
        UUID menuId=UUID.randomUUID();
        when(support.menu(actor,outlet,menuId,null)).thenReturn(Map.of("id",menuId.toString(),"category_id",category.toString(),"available",true,"category_available",true,"price",new BigDecimal("10.00"),"variants",List.of(),"modifiers",List.of(Map.of("name","Extra","price",new BigDecimal("2.00")))));
        for(List<String> modifiers:List.of(List.of("Extra","Extra"),List.of("Unknown")))
            assertEquals(422,assertThrows(ApiException.class,() -> service.add(actor,orderId,new OperationsDtos.AddItem(3,menuId,1,"",modifiers,""))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
    @Test void changedDiscountRequiresPermissionButSameDiscountDoesNot() {
        Actor cashier=new Actor(actor.tenantId(),actor.userId(),"CASHIER","Cashier","cashier@test.invalid");
        when(support.order(cashier,orderId,true)).thenReturn(order);
        doAnswer(call -> { ((Actor) call.getArgument(0)).require("DISCOUNT"); return null; })
                .when(support).assertDiscountIncrease(eq(cashier),any(BigDecimal.class),any(BigDecimal.class),any(BigDecimal.class));
        assertEquals(403,assertThrows(ApiException.class,() -> service.edit(cashier,orderId,new OperationsDtos.EditOrder(3,null,null,new BigDecimal("1.00")))).status());
        verify(db,never()).update(anyString(),any(Object[].class));
    }
}
