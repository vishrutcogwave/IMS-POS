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

    public InventoryClosingMail(TenantJdbc db, BarController bar, DayEndEmailService config,
                                JavaMailSender sender, @Value("${app.mail-from:}") String from) {
        this.db=db;
        this.bar=bar;
        this.config=config;
        this.sender=sender;
        this.from=from;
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

    @Scheduled(fixedDelay=15000)
    public void poll(){
        if(!configured())return;
        for(var tenantRow:db.list("select id from tenants")){
            UUID tenant=UUID.fromString(tenantRow.get("id").toString());
            try {
                var jobs=db.asTenant(tenant,()->db.list("""
                    update branch_days d set mail_state='SENDING',mail_at=now(),attempts=attempts+1
                    from inventory_day_settings s, branches b
                    where d.tenant_id=? and s.tenant_id=d.tenant_id and s.branch_id=d.branch_id and s.recipient<>''
                      and b.tenant_id=s.tenant_id and b.id=s.branch_id
                      and d.attempts<3 and (d.mail_state='PENDING' or (d.mail_state='FAILED' and d.mail_at<now()-interval '5 minutes'))
                    returning b.name,d.branch_id,d.business_date,d.report_body,s.recipient,d.mail_at::text claim_time
                    """,tenant));
                for(var job:jobs){
                    var message=new SimpleMailMessage();
                    message.setFrom(from);
                    message.setTo(job.get("recipient").toString());
                    message.setSubject("Business day closing | "+job.get("name").toString().replaceAll("[\\r\\n]"," ")+" | "+job.get("business_date"));
                    message.setText(job.get("report_body").toString());
                    String status;
                    try{sender.send(message);status="SENT";}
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
            long ml=qty(i,"opening_ml")+(qty(i,"issued")-qty(i,"returned"))*size-used-waste;
            long loose=i.get("loose_ml")==null?ml%size:qty(i,"loose_ml");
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
