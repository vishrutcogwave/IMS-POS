package com.restaurant.pos;

import java.time.LocalDate;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
public class InventoryClosingMail {
    private static final Logger LOG=LoggerFactory.getLogger(InventoryClosingMail.class);
    private final TenantJdbc db;
    private final BarController bar;
    private final DayEndEmailService config;
    private final JavaMailSender sender;
    private final String from;
    private final ClosingReports reports;
    private final com.fasterxml.jackson.databind.ObjectMapper mapper;

    public InventoryClosingMail(TenantJdbc db, BarController bar, DayEndEmailService config,
                                JavaMailSender sender, ClosingReports reports, com.fasterxml.jackson.databind.ObjectMapper mapper, @Value("${app.mail-from:}") String from) {
        this.db=db;
        this.bar=bar;
        this.config=config;
        this.sender=sender;
        this.from=from;
        this.reports=reports;
        this.mapper=mapper.copy().enable(com.fasterxml.jackson.databind.DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
    }

    boolean configured(){return config.emailConfigured();}
    String balances(UUID tenant,UUID branch,LocalDate day){
            Set<String> confirmed=new HashSet<>();
            for(var close:db.list("""
                  select item_id from bar_entries where tenant_id=? and branch_id=? and business_date=?
                  and kind='CLOSE' and not draft
                  """,tenant,branch,day)) confirmed.add(close.get("item_id").toString());

        return summary(bar.stock(tenant,branch,day,day),confirmed);
    }

    static String addresses(String value){
        if(value.isBlank())return "";
        var addresses=new LinkedHashSet<String>();
        for(String entry:value.split(",",-1)){
            String address=entry.strip();
            if(address.length()>254 || !address.matches("[^\\s,<>;@]+@[^\\s,<>;@]+\\.[^\\s,<>;@]+"))
                throw new ApiException(422,"Enter valid email addresses separated by commas.");
            try{new jakarta.mail.internet.InternetAddress(address,true).validate();}
            catch(jakarta.mail.internet.AddressException ex){throw new ApiException(422,"Check the closing email addresses.");}
            addresses.add(address.toLowerCase(Locale.ROOT));
        }
        if(addresses.size()>5)throw new ApiException(422,"Use up to five closing email addresses.");
        return String.join(", ",addresses);
    }

    void test(String branch,String recipient){
        if(!configured())throw new ApiException(503,"Server email is not configured.");
        if(recipient.isBlank())throw new ApiException(422,"Save a recipient before sending a test.");
        try{
            var message=new SimpleMailMessage();
            message.setFrom(from);
            message.setBcc(addresses(recipient).split(", "));
            message.setSubject("POS test email | "+branch.replaceAll("[\\r\\n]"," "));
            message.setText("Your Business Day email test reached this mailbox. Closing reports include the Cash Sheet and Stock Report.");
            sender.send(message);
        }catch(Exception e){throw new ApiException(502,"Test email failed. Check SMTP settings and recipient addresses.");}
    }

    void queue(UUID tenant,UUID branch,LocalDate day,java.util.function.Supplier<Map<String,Object>> summary){
        boolean enabled=Boolean.TRUE.equals(db.jdbc().queryForObject("""
            select managed and email_enabled and recipient<>'' from inventory_day_settings where tenant_id=? and branch_id=?
            """,Boolean.class,tenant,branch));
        String body=null,status="OFF";
        if(enabled){
            // A report query failure must not roll back the closing transaction.
            db.jdbc().execute("savepoint closing_reports");
            try{
                body=db.json(reports.capture(tenant,branch,day,summary.get()));
                status="PENDING";
            }catch(Exception ex){
                db.jdbc().execute("rollback to savepoint closing_reports");
                status="FAILED";
                LOG.error("Report snapshot failed for {}",branch,ex);
            }finally{db.jdbc().execute("release savepoint closing_reports");}
        }
        db.update("update branch_days set report_body=?,mail_state=? where tenant_id=? and branch_id=? and business_date=?",
            body,status,tenant,branch,day);
    }

    void deliver(Map<String,Object> job)throws Exception{
        String date=job.get("business_date").toString();
        String body=job.get("report_body").toString();
        var snapshot=body.startsWith("{")?mapper.readValue(body,ClosingReports.Snapshot.class):null;
        var message=sender.createMimeMessage();
        var helper=new org.springframework.mail.javamail.MimeMessageHelper(message,true,"UTF-8");
        helper.setFrom(from);
        helper.setBcc(addresses(job.get("recipient").toString()).split(", "));
        helper.setSubject("Business day closing | "+job.get("name").toString().replaceAll("[\\r\\n]"," ")+" | "+date);
        // An already queued pre-upgrade message has only its original text snapshot.
        if(snapshot==null){
            helper.setText(body);
            sender.send(message);
            return;
        }
        helper.setText(snapshot.message());
        String type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        helper.addAttachment("Cash-Sheet-"+date+".xlsx",new org.springframework.core.io.ByteArrayResource(ClosingWorkbook.excel(snapshot.cash())),type);
        helper.addAttachment("Stock-Report-"+date+".xlsx",new org.springframework.core.io.ByteArrayResource(ClosingWorkbook.excel(snapshot.stock())),type);
        sender.send(message);
    }

    @Scheduled(fixedDelayString="${app.closing-mail.poll-ms:15000}")
    public void poll(){
        if(!configured())return;
        for(var tenantRow:db.list("select id from tenants")){
            UUID tenant=UUID.fromString(tenantRow.get("id").toString());
            try {
                var jobs=db.asTenant(tenant,()->db.list("""
                    update branch_days d set mail_state='SENDING',mail_at=now(),attempts=attempts+1
                    from inventory_day_settings s, branches b
                    where d.tenant_id=? and s.tenant_id=d.tenant_id and s.branch_id=d.branch_id and s.managed and s.email_enabled and d.report_body is not null and s.recipient<>''
                      and b.tenant_id=s.tenant_id and b.id=s.branch_id
                      and d.attempts<3 and (d.mail_state='PENDING' or (d.mail_state='FAILED' and d.mail_at<now()-interval '5 minutes'))
                    returning b.name,d.branch_id,d.business_date,d.report_body,s.recipient,d.mail_at::text claim_time
                    """,tenant));
                for(var job:jobs){
                    String status;
                    try{deliver(job);status="SENT";}
                    catch(Exception e){status="FAILED";LOG.warn("Day email failed for {}",job.get("branch_id"));}
                    String result=status;
                    db.asTenant(tenant,()->db.update("""
                        update branch_days set mail_state=?,report_body=case when ?='SENT' then null else report_body end
                        where tenant_id=? and branch_id=?::uuid and business_date=?::date
                          and mail_state='SENDING' and mail_at=?::timestamptz
                        """,result,result,tenant,job.get("branch_id"),job.get("business_date"),job.get("claim_time")));
                }
            } catch(Exception e){LOG.error("Business day delivery failed for {}",tenant,e);}
        }
    }

    private static long qty(Map<String,Object> item,String field){
        return ((Number)item.get(field)).longValue();
    }

    static String summary(List<Map<String,Object>> items,Set<String> confirmed) {
        StringBuilder store=new StringBuilder("MAIN BAR | Closing bottles\n");
        StringBuilder counter=new StringBuilder("\nBAR COUNTER | Closing stock\n");
        for(var i:items){
            long size=qty(i,"bottle_ml"), used=qty(i,"consumed_ml"), waste=qty(i,"waste_ml");
            long ml=qty(i,"opening_ml")+(qty(i,"issued")-qty(i,"returned"))*size-used-waste+qty(i,"counter_adjustment_ml");
            long loose=i.get("loose_ml")==null?ml%size:qty(i,"loose_ml");
            if(loose>ml||(ml-loose)%size!=0)loose=ml%size;
            String label=i.get("name")+" ("+size+" ml)  ";
            store.append(label).append(qty(i,"store_close")).append(" bottles | issued ")
                 .append(qty(i,"issued")).append(" | returned ").append(qty(i,"returned")).append('\n');
            counter.append(label).append(ml).append(" ml (").append((ml-loose)/size).append(" full + ")
                   .append(loose).append(" loose ml) | consumed ").append(used).append(" ml | waste ")
                   .append(waste).append(" ml | ").append(confirmed.contains(i.get("id").toString())?"Confirmed":"Unconfirmed").append('\n');
        }
        if(items.isEmpty()) return "No bar items configured.";
        return store.append(counter).append("\nUnconfirmed balances use posted movements only. Drafts are excluded.").toString();
    }
}
