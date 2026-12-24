package com.restaurant.pos;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.mail.*;
import jakarta.mail.internet.MimeMessage;
import java.util.*;
import java.util.zip.ZipInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.mail.javamail.JavaMailSender;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class BusinessDayEmailTest {
    @ParameterizedTest
    @CsvSource({"false,false", "true,false", "false,true", "true,true"})
    void closingKeepsRecordedActivityRegardlessOfCurrentAccess(boolean enabled,boolean recorded) throws Exception {
        var db=mock(TenantJdbc.class);
        var tenant=UUID.randomUUID();
        var branch=UUID.randomUUID();
        var day=java.time.LocalDate.of(2026,12,24);
        when(db.one(contains("from branches"),eq(tenant),eq(branch)))
            .thenReturn(Map.of("name","Main","inventory_enabled",false,"cover_charges_enabled",enabled));
        if(recorded) when(db.list(contains("from cover_passes"),eq(tenant),eq(branch),eq(day)))
            .thenReturn(List.of(
                Map.of("name","Bar","kind","Collection","method","CASH","amount",150),
                Map.of("name","Bar","kind","Redemption","method","Cover pass","amount",100),
                Map.of("name","Bar","kind","Reversal","method","Cover pass","amount",-25)));
        var reports=new ClosingReports(db,mock(ReportService.class),mock(BarController.class));
        var snapshot=reports.capture(tenant,branch,day,Map.of("collected",200,"nc_bills",0,"cancellations",0,"unpaid_bills",0));
        var cash=snapshot.cash();
        assertEquals(enabled || recorded,cash.containsKey("Cover activity"));
        var summary=cash.get("Summary");
        assertTrue(summary.contains(List.of("Net collections",200)));
        if(enabled || recorded){
            assertEquals(recorded?4:1,cash.get("Cover activity").size());
            assertTrue(summary.contains(List.of("Cover pass collections",java.math.BigDecimal.valueOf(recorded?150:0))));
            assertTrue(summary.contains(List.of("Cover credit applied (net)",java.math.BigDecimal.valueOf(recorded?75:0))));
        } else assertFalse(summary.stream().anyMatch(row->row.get(0).toString().startsWith("Cover ")));

        // Delivery uses the stored snapshot, including for a later email retry.
        var mapper=new ObjectMapper();
        var saved=mapper.readValue(mapper.writeValueAsBytes(snapshot),ClosingReports.Snapshot.class);
        var workbook=ClosingWorkbook.excel(saved.cash());
        try(var zip=new ZipInputStream(new java.io.ByteArrayInputStream(workbook))){
            var files=new HashMap<String,String>();
            for(var entry=zip.getNextEntry();entry!=null;entry=zip.getNextEntry())
                files.put(entry.getName(),new String(zip.readAllBytes(),StandardCharsets.UTF_8));
            assertEquals(enabled || recorded,files.get("xl/workbook.xml").contains("Cover activity"));
            if(recorded) assertTrue(files.values().stream().anyMatch(xml->
                xml.contains("Collection") && xml.contains("Redemption") && xml.contains("Reversal") && xml.contains("<v>-25</v>")));
        }
    }

    @Test void validatesAndDeduplicatesRecipients(){
        assertEquals("a@example.test, b@example.test", InventoryClosingMail.addresses(" A@example.test,b@example.test,a@example.test"));
        for(String s:List.of("bad","a@b.c\r\nBcc:x@y.z","x@test.org,","1@a.t,2@a.t,3@a.t,4@a.t,5@a.t,6@a.t"))
            assertThrows(ApiException.class,()->InventoryClosingMail.addresses(s));
    }

    @Test void sendsOneMessageWithTwoExcelFilesAndLiteralItemNames()throws Exception{
        var mapper=new ObjectMapper();
        var sender=mock(JavaMailSender.class);
        var msg=new MimeMessage(Session.getInstance(new Properties()));
        when(sender.createMimeMessage()).thenReturn(msg);
        var mail=new InventoryClosingMail(null,null,null,sender,null,mapper,"pos@example.test");
        List<List<Object>> rows=List.of(List.of("Item","Quantity"),List.of("=Tea & <coffee>",12.75));
        var report=new ClosingReports.Snapshot("Closing",Map.of("Cash Sheet",rows),Map.of("Kitchen",rows,"Main Bar",rows,"Bar Counter",rows));
        mail.deliver(Map.of("name","QA","business_date","2026-12-19","recipient","qa@example.test","report_body",mapper.writeValueAsString(report)));
        verify(sender,times(1)).send(msg);
        msg.saveChanges();
        assertEquals("qa@example.test",msg.getAllRecipients()[0].toString());
        var body=(Multipart)msg.getContent();
        assertEquals(3,body.getCount());
        for(int i=1;i<=2;i++){
            var part=body.getBodyPart(i);
            assertEquals((i==1?"Cash-Sheet":"Stock-Report")+"-2026-12-19.xlsx",part.getFileName());
            int worksheets=0;
            try(var zip=new ZipInputStream(part.getInputStream())){
                for(var e=zip.getNextEntry();e!=null;e=zip.getNextEntry()){
                    if(!e.getName().startsWith("xl/worksheets/"))continue;
                    worksheets++;
                    String sheet=new String(zip.readAllBytes(),StandardCharsets.UTF_8);
                    assertTrue(sheet.contains("=Tea &amp; &lt;coffee&gt;"));
                    assertFalse(sheet.contains("<f>"));
                    assertTrue(sheet.contains("<v>12.75</v>"));
                }
            }
            assertEquals(i==1?1:3,worksheets);
        }
    }
}
