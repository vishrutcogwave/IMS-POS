package com.restaurant.pos;

import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import jakarta.mail.*;
import jakarta.mail.internet.MimeMessage;
import org.junit.jupiter.api.Test;
import org.springframework.mail.javamail.JavaMailSender;
import javax.imageio.ImageIO;
import java.util.Map;
import java.util.Properties;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class CoverMailTest {
    @Test void sendsOnlyToGuestAndQrContainsOnlyPassNumber() throws Exception {
        var sender=mock(JavaMailSender.class);
        var message=new MimeMessage(Session.getInstance(new Properties()));
        when(sender.createMimeMessage()).thenReturn(message);
        var mail=new CoverMail(null,sender,null,"pos@example.test");
        var code="CP-1234567890ABCDEF";
        var guest="guest@example.test";
        mail.deliver(Map.of("email",guest,"restaurant","Demo Dining","outlet","Main",
            "customer_name","Guest","pass_code",code,"initial_amount","525.00","timezone","Asia/Kolkata",
            "created_at","2026-12-24T18:00:00Z","expires_at","2026-12-24T21:30:00Z"));
        verify(sender).send(message);
        message.saveChanges();
        assertEquals(1,message.getAllRecipients().length);
        assertEquals(guest,message.getAllRecipients()[0].toString());
        var parts=(Multipart)message.getContent();
        assertEquals(2,parts.getCount());
        var text=((Multipart)parts.getBodyPart(0).getContent()).getBodyPart(0).getContent().toString();
        assertTrue(text.contains(code) && text.contains("525.00") && text.contains("25 Dec 2026, 03:00 AM"));
        var part=parts.getBodyPart(1);
        assertTrue(part.isMimeType("image/png"));
        var img=ImageIO.read(part.getInputStream());
        var source=new RGBLuminanceSource(img.getWidth(),img.getHeight(),
            img.getRGB(0,0,img.getWidth(),img.getHeight(),null,0,img.getWidth()));
        var result=new MultiFormatReader().decode(new BinaryBitmap(new HybridBinarizer(source)));
        assertEquals(code,result.getText());
    }
}
