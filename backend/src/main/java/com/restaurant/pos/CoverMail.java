package com.restaurant.pos;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.qrcode.QRCodeWriter;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.imageio.ImageIO;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.mail.javamail.*;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
final class CoverMail {
    private final TenantJdbc db;
    private final JavaMailSender sender;
    private final DayEndEmailService config;
    private final String from;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy=new AtomicBoolean();

    CoverMail(TenantJdbc db,JavaMailSender sender,DayEndEmailService config,@Value("${app.mail-from:}") String from){
        this.db=db; this.sender=sender; this.config=config; this.from=from;
    }

    @jakarta.annotation.PreDestroy void stop(){ worker.shutdownNow(); }

    // Keep SMTP off both the issuing transaction and the business-day scheduler.
    @Scheduled(fixedDelayString="${app.cover-mail.poll-ms:5000}")
    void schedule(){
        if(!busy.compareAndSet(false,true))return;
        worker.execute(()->{
            try {
                for(var tenant:db.list("select id from tenants where cover_charges_enabled"))
                    drain(UUID.fromString(tenant.get("id").toString()));
            } catch(Exception e){
                org.slf4j.LoggerFactory.getLogger(CoverMail.class).warn("Cover email queue unavailable",e);
            } finally {busy.set(false);}
        });
    }

    private void drain(UUID tenant){
        // An interrupted SMTP send may already have arrived. Require a manual retry.
        db.asTenant(tenant,()->db.update("""
            update cover_passes set email_status='FAILED' where tenant_id=? and
            ((email_status='SENDING' and email_attempt_at<now()-interval '10 minutes') or
             (email_status='PENDING' and (status<>'ACTIVE' or expires_at<=now())))
            """,tenant));
        for(int i=0;i<10;i++){
            var jobs=db.asTenant(tenant,()->db.list("""
                with job as (
                    select p.id,t.name as restaurant,o.name as outlet,o.timezone
                    from cover_passes p join tenants t on t.id=p.tenant_id
                    join outlets o on o.tenant_id=p.tenant_id and o.id=p.outlet_id
                    where p.tenant_id=? and t.cover_charges_enabled and p.email_status='PENDING'
                    and p.status='ACTIVE' and (p.expires_at is null or p.expires_at>now())
                    order by p.email_requested_at limit 1 for update of p skip locked
                )
                update cover_passes p set email_status='SENDING',email_attempt_at=clock_timestamp()
                from job where p.tenant_id=? and p.id=job.id
                returning p.id,p.email,p.customer_name,p.pass_code,p.initial_amount,p.created_at,p.expires_at,
                    p.email_attempt_at::text as stamp,job.restaurant,job.outlet,job.timezone
                """,tenant,tenant));
            if(jobs.isEmpty())return;
            var job=jobs.getFirst();
            boolean sent=false;
            try {
                if(config.emailConfigured()){deliver(job);sent=true;}
            }catch(Exception e){
                org.slf4j.LoggerFactory.getLogger(CoverMail.class).warn("Cover email failed for pass {}",job.get("id"));
            }
            String result=sent?"SENT":"FAILED";
            db.asTenant(tenant,()->db.update("""
                update cover_passes set email_status=? where tenant_id=? and id=?::uuid
                and email_status='SENDING' and email_attempt_at=?::timestamptz
                """,result,tenant,job.get("id"),job.get("stamp")));
        }
    }

    static byte[] qr(String code)throws Exception{
        var bits=new QRCodeWriter().encode(code,BarcodeFormat.QR_CODE,480,480);
        var image=new BufferedImage(480,480,BufferedImage.TYPE_BYTE_BINARY);
        for(int y=0;y<480;y++)for(int x=0;x<480;x++)image.setRGB(x,y,bits.get(x,y)?0:0xffffff);
        var out=new ByteArrayOutputStream();
        ImageIO.write(image,"png",out);
        return out.toByteArray();
    }

    void deliver(Map<String,Object> job)throws Exception{
        var msg=sender.createMimeMessage();
        var helper=new MimeMessageHelper(msg,true,"UTF-8");
        helper.setFrom(from);
        helper.setTo(job.get("email").toString());
        helper.setSubject("Your restaurant cover pass");
        var date=DateTimeFormatter.ofPattern("dd MMM yyyy, hh:mm a z",Locale.ENGLISH)
            .withZone(ZoneId.of(job.get("timezone").toString()));
        String code=job.get("pass_code").toString();
        String body="""
            %s · %s
            Hello %s,

            Cover pass number: %s
            Original amount: ₹%s
            Issued: %s
            Valid until: %s

            Show the attached QR code or this pass number to the cashier at settlement.
            Keep this pass private. Anyone with the code may use its remaining balance.
            """.formatted(job.get("restaurant"),job.get("outlet"),job.get("customer_name"),code,
                job.get("initial_amount"),date.format(Instant.parse(job.get("created_at").toString())),
                job.get("expires_at")==null?"No expiry":date.format(Instant.parse(job.get("expires_at").toString())));
        helper.setText(body);
        helper.addAttachment("Cover-pass.png",new ByteArrayResource(qr(code)),"image/png");
        sender.send(msg);
    }
}
