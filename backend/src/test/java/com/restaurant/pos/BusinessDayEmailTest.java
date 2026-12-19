package com.restaurant.pos;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.mail.*;
import jakarta.mail.internet.MimeMessage;
import java.util.*;
import java.util.zip.ZipInputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.mail.javamail.JavaMailSender;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class BusinessDayEmailTest {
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
