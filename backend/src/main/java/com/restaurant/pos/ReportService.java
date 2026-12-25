package com.restaurant.pos;

import org.springframework.stereotype.Service;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.*;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.*;
import static com.restaurant.pos.OperationsSupport.*;

@Service
public class ReportService {
    private static final int MAX_EXPORT=10000;
    private static final int MAX_RANGE_DAYS=3660;
    private final TenantJdbc db;
    private final OperationsSupport support;
    public ReportService(TenantJdbc db,OperationsSupport support) { this.db=db; this.support=support; }
    record Window(LocalDate from,LocalDate to,ZoneId zone,Timestamp start,Timestamp end) {}
    record Query(String sql,Object[] args,List<String> columns,List<String> sums,String order) {}
    record BranchScope(String sql,Object[] args) {}
    static Window window(String from,String to,String timezone) {
        try {
            ZoneId zone=ZoneId.of(timezone); LocalDate today=LocalDate.now(zone);
            LocalDate start=from==null || from.isBlank()?today:LocalDate.parse(from);
            LocalDate end=to==null || to.isBlank()?today:LocalDate.parse(to);
            if(end.isBefore(start) || ChronoUnit.DAYS.between(start,end)>=MAX_RANGE_DAYS) throw new ApiException(400,"Date range must be ordered and contain at most 3660 inclusive local dates (10 years)");
            return new Window(start,end,zone,Timestamp.from(start.atStartOfDay(zone).toInstant()),Timestamp.from(end.plusDays(1).atStartOfDay(zone).toInstant()));
        } catch(DateTimeException ex) { throw new ApiException(400,"Use valid ISO dates and a configured IANA outlet timezone"); }
    }
    private Query query(Actor a,UUID outlet,String type,String from,String to) {
        return queryInternal(a,outlet,false,null,type,from,to);
    }
    List<Map<String,Object>> closingCashSheet(UUID tenant,UUID branch,LocalDate day) {
        Actor service=new Actor(tenant,tenant,"OWNER","Business Day","");
        Query q=branchQuery(service,branch.toString(),"chance-sheet",day.toString(),day.toString());
        return db.list("select c.*,b.discount,b.total-b.round_off_amount-b.subtotal+b.discount-b.tax as charges from ("+
            q.sql()+") c join bills b on b.id=c.id and b.tenant_id=? order by c.outlet,c.time,c.bill_number",
            java.util.stream.Stream.concat(Arrays.stream(q.args()),java.util.stream.Stream.of(tenant)).toArray());
    }

    private Query branchQuery(Actor a,String branchId,String type,String from,String to) {
        return queryInternal(a,null,true,branchId,type,from,to);
    }
    private Query queryInternal(Actor a,UUID outlet,boolean branchScoped,String branchId,String type,String from,String to) {
        String scope; Object[] args; Window window=null;
        if (branchScoped) {
            BranchScope selected=branchScope(a,branchId,from,to); scope=selected.sql(); args=selected.args();
        } else {
            Map<String,Object> settings=support.outlet(a,outlet); window=window(from,to,text(settings.get("timezone")));
            scope="with scope as (select o.tenant_id,o.id as outlet_id,pos_boundary(o.tenant_id,o.branch_id,?::date,o.timezone) as from_at,pos_boundary(o.tenant_id,o.branch_id,?::date+1,o.timezone) as to_at,o.timezone as tz from outlets o where o.tenant_id=? and o.id=? and (?='OWNER' or exists(select 1 from user_outlets u where u.tenant_id=o.tenant_id and u.outlet_id=o.id and u.user_id=?))) ";
            args=new Object[]{window.from(),window.to(),a.tenantId(),outlet,a.role(),a.userId()};
        }
        if ("outlet-sales".equals(type) && !branchScoped && outlet==null) {
            scope = """
                with scope as (
                    select o.tenant_id, o.id as outlet_id, o.name,
                           pos_boundary(o.tenant_id,o.branch_id,?::date,o.timezone) as from_at,
                           pos_boundary(o.tenant_id,o.branch_id,?::date+1,o.timezone) as to_at
                    from outlets o
                    where o.tenant_id=? and (?='OWNER' or exists (
                        select 1 from user_outlets access
                        where access.tenant_id=o.tenant_id and access.outlet_id=o.id and access.user_id=?
                    ))
                )
                """;
            args = new Object[]{window.from(), window.to(), a.tenantId(), a.role(), a.userId()};
        }
        String paid=" from bills b cross join scope s where b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id and b.status='PAID' and not b.non_chargeable and b.settled_at>=s.from_at and b.settled_at<s.to_at ";
        String itemPaid=" from bill_items i join bills b on b.tenant_id=i.tenant_id and b.id=i.bill_id cross join scope s where i.tenant_id=s.tenant_id and b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id and b.status='PAID' and not b.non_chargeable and coalesce((i.snapshot->>'non_chargeable')::boolean,false)=false and b.settled_at>=s.from_at and b.settled_at<s.to_at ";
        String paymentRows=" from (select id,tenant_id,bill_id,method,amount,reference,reversed_at,created_at from payments union all select id,tenant_id,bill_id,method,delta as amount,reference,null::timestamptz as reversed_at,created_at from bill_adjustments) p join bills b on b.tenant_id=p.tenant_id and b.id=p.bill_id "
                +"join orders o on (o.tenant_id,o.outlet_id,o.id)=(b.tenant_id,b.outlet_id,b.order_id) "
                +"left join restaurant_tables t on (t.tenant_id,t.outlet_id,t.id)=(o.tenant_id,o.outlet_id,o.table_id) cross join scope s "
                +"where p.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id and p.reversed_at is null and b.status='PAID' and not b.non_chargeable "
                +"and b.settled_at>=s.from_at and b.settled_at<s.to_at ";
        String itemMoney="sum((i.snapshot->>'subtotal')::numeric) as subtotal,sum((i.snapshot->>'discount')::numeric) as discount,sum((i.snapshot->>'tax')::numeric) as tax,sum((i.snapshot->>'total')::numeric) as total";
        String branchColumn=branchScoped ? "s.branch_name" : "null::text";
        String sql; List<String> columns; List<String> sums; String order;
        switch(type) {
            case "cover-charges" -> {
                CoverPassController.enabled(db,a);
                // One row per issued pass. Keep the redeemable code out of reports and exports.
                sql="""
                    select p.id,p.customer_name,p.mobile,p.created_by as issued_by,
                           p.initial_amount as collected,p.initial_amount-p.remaining_amount as redeemed,
                           p.remaining_amount as balance,
                           case when p.status='ACTIVE' and p.expires_at<=now() then 'EXPIRED' else p.status end as status,
                           p.payment_method as method,right(p.pass_code,6) as pass_suffix,
                           (select jsonb_agg(jsonb_build_object('bill_number',b.number,'amount',r.amount_applied,
                                'applied_at',r.applied_at,'reversed_at',r.reversed_at) order by r.applied_at,r.id)
                            from cover_pass_redemptions r join bills b on b.tenant_id=r.tenant_id and b.id=r.bill_id
                            where r.tenant_id=p.tenant_id and r.cover_pass_id=p.id and b.outlet_id=p.outlet_id) as bill_history,
                           p.created_at as issued_at,p.expires_at,p.email,o.name as outlet,br.name as branch
                    from scope s join cover_passes p on p.tenant_id=s.tenant_id and p.outlet_id=s.outlet_id
                    join outlets o on o.tenant_id=p.tenant_id and o.id=p.outlet_id
                    join branches br on br.tenant_id=o.tenant_id and br.id=o.branch_id
                    where p.created_at>=s.from_at and p.created_at<s.to_at
                    """;
                columns=List.of("customer_name","mobile","issued_by","collected","redeemed","balance","status",
                    "method","pass_suffix","bill_history","issued_at","expires_at","email","outlet","branch");
                sums=List.of("collected","redeemed","balance");
                order="issued_at desc,id";
            }
            case "daily-sales" -> {
                sql="select pos_day(b.tenant_id,b.outlet_id,b.settled_at,s.tz)::text as date,count(*) as bill_count,sum(b.subtotal) as subtotal,sum(b.discount) as discount,sum(b.tax) as tax,sum(b.total) as total,round(avg(b.total),2) as average_bill"+paid+"group by pos_day(b.tenant_id,b.outlet_id,b.settled_at,s.tz)";
                columns=List.of("date","bill_count","subtotal","discount","tax","total","average_bill"); sums=List.of("bill_count","subtotal","discount","tax","total"); order="date desc";
            }
            case "item-sales" -> {
                sql=branchScoped
                    ? "select null::text as menu_item_id,i.snapshot->>'name' as name,coalesce(i.snapshot->>'variant','') as variant,coalesce(i.snapshot->'modifiers','[]'::jsonb) as modifiers,sum(i.quantity) as quantity,"+itemMoney+itemPaid+"group by i.snapshot->>'name',coalesce(i.snapshot->>'variant',''),coalesce(i.snapshot->'modifiers','[]'::jsonb)"
                    : "select i.snapshot->>'menu_item_id' as menu_item_id,i.snapshot->>'name' as name,coalesce(i.snapshot->>'variant','') as variant,coalesce(i.snapshot->'modifiers','[]'::jsonb) as modifiers,sum(i.quantity) as quantity,"+itemMoney+itemPaid+"group by i.snapshot->>'menu_item_id',i.snapshot->>'name',coalesce(i.snapshot->>'variant',''),coalesce(i.snapshot->'modifiers','[]'::jsonb)";
                columns=List.of("menu_item_id","name","variant","modifiers","quantity","subtotal","discount","tax","total"); sums=List.of("quantity","subtotal","discount","tax","total"); order="total desc,name,menu_item_id,variant,modifiers::text";
            }
            case "group-sales" -> {
                sql="select i.snapshot->>'menu_group_id' as group_id,coalesce(i.snapshot->>'menu_group_name','Unassigned group') as name,sum(i.quantity) as quantity,"+itemMoney+itemPaid
                    +"group by i.snapshot->>'menu_group_id',coalesce(i.snapshot->>'menu_group_name','Unassigned group')";
                columns=List.of("group_id","name","quantity","subtotal","discount","tax","total");
                sums=List.of("quantity","subtotal","discount","tax","total"); order="total desc,name,group_id";
            }
            case "category-sales" -> {
                sql=branchScoped
                    ? "select null::text as category_id,i.snapshot->>'category_name' as name,sum(i.quantity) as quantity,"+itemMoney+itemPaid+"group by i.snapshot->>'category_name'"
                    : "select i.snapshot->>'category_id' as category_id,i.snapshot->>'category_name' as name,sum(i.quantity) as quantity,"+itemMoney+itemPaid+"group by i.snapshot->>'category_id',i.snapshot->>'category_name'";
                columns=List.of("category_id","name","quantity","subtotal","discount","tax","total"); sums=List.of("quantity","subtotal","discount","tax","total"); order="total desc,name,category_id";
            }
            case "branch-sales" -> {
                sql = branchScoped ? """
                    select s.branch_id,s.branch_name as name,count(b.id) as bill_count,
                           coalesce(sum(b.subtotal),0) as subtotal,coalesce(sum(b.discount),0) as discount,
                           coalesce(sum(b.tax),0) as tax,coalesce(sum(b.total),0) as total
                    from (select distinct tenant_id,branch_id,branch_name from scope) s
                    left join scope outlets on outlets.branch_id=s.branch_id
                    left join bills b on b.tenant_id=outlets.tenant_id and b.outlet_id=outlets.outlet_id
                    and b.status='PAID' and not b.non_chargeable and b.settled_at>=outlets.from_at and b.settled_at<outlets.to_at
                    group by s.branch_id,s.branch_name
                    """ : """
                    select o.branch_id,br.name as name,count(b.id) as bill_count,
                           coalesce(sum(b.subtotal),0) as subtotal,coalesce(sum(b.discount),0) as discount,
                           coalesce(sum(b.tax),0) as tax,coalesce(sum(b.total),0) as total
                    from scope s join outlets o on (o.tenant_id,o.id)=(s.tenant_id,s.outlet_id)
                    join branches br on br.tenant_id=o.tenant_id and br.id=o.branch_id
                    left join bills b on b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                      and b.status='PAID' and not b.non_chargeable and b.settled_at>=s.from_at and b.settled_at<s.to_at
                    group by o.branch_id,br.name
                    """;
                columns=List.of("branch_id","name","bill_count","subtotal","discount","tax","total"); sums=List.of("bill_count","subtotal","discount","tax","total"); order="total desc,name,branch_id";
            }
            case "outlet-sales" -> {
                sql = outlet==null ? """
                    select s.outlet_id,s.name,count(b.id) as bill_count,
                           coalesce(sum(b.subtotal),0) as subtotal,coalesce(sum(b.discount),0) as discount,
                           coalesce(sum(b.tax),0) as tax,coalesce(sum(b.total),0) as total
                    from scope s left join bills b on b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                    and b.status='PAID' and not b.non_chargeable and b.settled_at>=s.from_at and b.settled_at<s.to_at
                    group by s.outlet_id,s.name
                    """ : """
                    select s.outlet_id,o.name,count(b.id) as bill_count,
                           coalesce(sum(b.subtotal),0) as subtotal,coalesce(sum(b.discount),0) as discount,
                           coalesce(sum(b.tax),0) as tax,coalesce(sum(b.total),0) as total
                    from scope s join outlets o on o.tenant_id=s.tenant_id and o.id=s.outlet_id
                    left join bills b on b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                    and b.status='PAID' and not b.non_chargeable and b.settled_at>=s.from_at and b.settled_at<s.to_at
                    group by s.outlet_id,o.name
                    """;
                columns=List.of("outlet_id","name","bill_count","subtotal","discount","tax","total"); sums=List.of("bill_count","subtotal","discount","tax","total"); order="total desc,name,outlet_id";
            }
            case "chance-sheet" -> {
                sql="""
                    select b.id,o.id as outlet_id,o.name as outlet,b.number as bill_number,
                           to_char(pos_day(b.tenant_id,b.outlet_id,coalesce(b.settled_at,b.created_at),o.timezone),'DD/MM/YYYY') as date,
                           to_char(coalesce(b.settled_at,b.created_at) at time zone o.timezone,'HH24:MI:SS') as time,
                           b.subtotal-b.discount as sale,b.tax,round(b.tax/2,2) as cgst,
                           b.tax-round(b.tax/2,2) as sgst,
                           b.subtotal-b.discount+b.tax as total,
                           b.round_off_amount as rounding,b.total as grand,
                           coalesce((select jsonb_object_agg(pm.method,pm.amount) from
                             (select amounts.method,sum(amounts.amount) as amount from (
                                select p.method,p.amount from payments p where p.tenant_id=b.tenant_id and p.bill_id=b.id and p.reversed_at is null
                                union all select a.method,a.delta as amount from bill_adjustments a where a.tenant_id=b.tenant_id and a.bill_id=b.id
                              ) amounts group by amounts.method) pm),'{}'::jsonb) as payment_modes,
                           case when b.status='OPEN' then 'Bill Pending' else coalesce((
                             select case when count(distinct amounts.method)>1 then 'Multiple' else min(amounts.method) end from (
                               select p.method from payments p where p.tenant_id=b.tenant_id and p.bill_id=b.id and p.reversed_at is null
                               union all select a.method from bill_adjustments a where a.tenant_id=b.tenant_id and a.bill_id=b.id
                             ) amounts),'Paid') end as status
                    from bills b join outlets o on (o.tenant_id,o.id)=(b.tenant_id,b.outlet_id)
                    cross join scope s
                    where b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                      and b.status in ('OPEN','PAID') and not b.non_chargeable
                      and coalesce(b.settled_at,b.created_at)>=s.from_at and coalesce(b.settled_at,b.created_at)<s.to_at
                    """;
                columns=List.of("outlet","bill_number","date","time","sale","tax","cgst","sgst","total","rounding","grand","payment_modes","status");
                sums=List.of("sale","tax","cgst","sgst","total","rounding","grand"); order="outlet,date desc,time desc,bill_number";
            }
            case "round-off" -> {
                sql="""
                    select o.name as outlet,b.number as bill_number,
                           to_char(pos_day(b.tenant_id,b.outlet_id,coalesce(b.settled_at,b.created_at),o.timezone),'DD/MM/YYYY') as date,
                           to_char(coalesce(b.settled_at,b.created_at) at time zone o.timezone,'HH24:MI:SS') as time,
                           b.subtotal-b.discount+b.tax as before_rounding,
                           b.round_off_amount as rounding,b.total as grand,
                           case when b.status='OPEN' then 'Bill Pending' else 'Paid' end as status
                    from bills b join outlets o on (o.tenant_id,o.id)=(b.tenant_id,b.outlet_id)
                    cross join scope s
                    where b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                      and b.status in ('OPEN','PAID') and not b.non_chargeable
                      and coalesce(b.settled_at,b.created_at)>=s.from_at and coalesce(b.settled_at,b.created_at)<s.to_at
                    """;
                columns=List.of("outlet","bill_number","date","time","before_rounding","rounding","grand","status");
                sums=List.of("before_rounding","rounding","grand"); order="outlet,date desc,time desc,bill_number";
            }
            case "service-charges" -> {
                sql="""
                    select o.name as outlet,b.number as bill_number,
                           charge->>'name' as service_charge,
                           nullif(charge->>'rate','')::numeric as rate,
                           to_char(pos_day(b.tenant_id,b.outlet_id,b.settled_at,o.timezone),'DD/MM/YYYY') as date,
                           to_char(b.settled_at at time zone o.timezone,'HH24:MI:SS') as time,
                           (charge->>'amount')::numeric as amount
                    from bills b join outlets o on (o.tenant_id,o.id)=(b.tenant_id,b.outlet_id)
                    cross join scope s cross join lateral jsonb_array_elements(b.extra_charges) charge
                    where b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                      and b.status='PAID' and not b.non_chargeable
                      and b.settled_at>=s.from_at and b.settled_at<s.to_at
                    """;
                columns=List.of("outlet","bill_number","date","time","service_charge","rate","amount");
                sums=List.of("amount"); order="outlet,date desc,time desc,bill_number,service_charge";
            }
            case "chance-outlet-summary" -> {
                sql="""
                    select o.id as outlet_id,o.name,count(b.id) as bill_count,
                           coalesce(sum(b.subtotal-b.discount),0) as sale,coalesce(sum(b.tax),0) as tax,
                           coalesce(sum(round(b.tax/2,2)),0) as cgst,
                           coalesce(sum(b.tax-round(b.tax/2,2)),0) as sgst,
                           coalesce(sum(b.subtotal-b.discount+b.tax),0) as total,
                           coalesce(sum(b.round_off_amount),0) as rounding,
                           coalesce(sum(b.total),0) as grand
                    from scope s join outlets o on (o.tenant_id,o.id)=(s.tenant_id,s.outlet_id)
                    left join bills b on b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id
                      and b.status in ('OPEN','PAID') and not b.non_chargeable
                      and coalesce(b.settled_at,b.created_at)>=s.from_at and coalesce(b.settled_at,b.created_at)<s.to_at
                    group by o.id,o.name
                    """;
                columns=List.of("outlet_id","name","bill_count","sale","tax","cgst","sgst","total","rounding","grand");
                sums=List.of("bill_count","sale","tax","cgst","sgst","total","rounding","grand"); order="name,outlet_id";
            }
            case "chance-payment-summary" -> {
                sql="""
                    select method,sum(amount) as total from (
                      select p.method,p.amount from payments p join bills b on b.tenant_id=p.tenant_id and b.id=p.bill_id
                        join scope s on s.tenant_id=b.tenant_id and s.outlet_id=b.outlet_id
                        where p.reversed_at is null and b.status='PAID' and not b.non_chargeable and b.settled_at>=s.from_at and b.settled_at<s.to_at
                      union all
                      select a.method,a.delta as amount from bill_adjustments a join bills b on b.tenant_id=a.tenant_id and b.id=a.bill_id
                        join scope s on s.tenant_id=b.tenant_id and s.outlet_id=b.outlet_id
                        where b.status='PAID' and not b.non_chargeable and b.settled_at>=s.from_at and b.settled_at<s.to_at
                      union all
                      select 'Bill Pending' as method,b.total as amount from bills b join scope s on s.tenant_id=b.tenant_id and s.outlet_id=b.outlet_id
                        where b.status='OPEN' and not b.non_chargeable and b.created_at>=s.from_at and b.created_at<s.to_at
                    ) amounts group by method
                    """;
                columns=List.of("method","total"); sums=List.of("total"); order="method";
            }
            case "payments" -> {
                sql="select p.method,count(*) as payment_count,count(distinct b.id) as bill_count,sum(p.amount) as total"+paymentRows+"group by p.method";
                columns=List.of("method","payment_count","bill_count","total"); sums=List.of("payment_count","total"); order="total desc,method";
            }
            case "payment-details" -> {
                sql="select p.id,"+branchColumn+" as branch,b.settled_at,b.number as bill_number,o.number as order_number,t.name as table_name,t.section as table_section,p.method,p.reference,p.amount"
                        +paymentRows;
                columns=List.of("id","branch","settled_at","bill_number","order_number","table_name","table_section","method","reference","amount");
                sums=List.of("amount"); order="settled_at desc,bill_number,id";
            }
            case "tax-settlement" -> {
                // Allocate each bill's tax by rate in the same order as the receipt, including paise remainders.
                String perBill="select b.id as bill_id,(i.snapshot->>'tax_rate')::numeric as tax_rate,sum(i.quantity) as quantity,"+itemMoney+itemPaid+"group by b.id,(i.snapshot->>'tax_rate')::numeric";
                sql="select tax_rate,sum(quantity) as quantity,sum(subtotal) as subtotal,sum(discount) as discount,"
                    +"sum(subtotal-discount) as taxable,sum(tax) as tax,"
                    +"sum(round(running_tax/2,2)-round((running_tax-tax)/2,2)) as cgst,"
                    +"sum(tax-(round(running_tax/2,2)-round((running_tax-tax)/2,2))) as sgst,sum(total) as total "
                    +"from (select p.*,sum(tax) over (partition by bill_id order by tax_rate nulls last rows unbounded preceding) as running_tax from ("+perBill+") p) allocated group by tax_rate";
                columns=List.of("tax_rate","quantity","subtotal","discount","taxable","tax","cgst","sgst","total"); sums=List.of("quantity","subtotal","discount","taxable","tax","cgst","sgst","total"); order="tax_rate";
            }
            case "kot-register" -> {
                sql="select k.id,k.number,k.order_id,j.payload->>'order' as order_number,j.payload->>'table' as table_name,coalesce(j.payload->>'tableSection',t.section) as table_section,j.payload->>'serviceMode' as service_mode,k.status,k.reason,k.created_at,j.payload->'lines' as items,"+branchColumn+" as branch,coalesce((select sum(ki.quantity) from kot_items ki where ki.tenant_id=s.tenant_id and ki.kot_id=k.id),0) as quantity from kots k join print_jobs j on j.tenant_id=k.tenant_id and j.outlet_id=k.outlet_id and j.reference_id=k.id and j.document_type='KOT' and j.original_job_id is null join orders o on (o.tenant_id,o.outlet_id,o.id)=(k.tenant_id,k.outlet_id,k.order_id) left join restaurant_tables t on (t.tenant_id,t.outlet_id,t.id)=(o.tenant_id,o.outlet_id,o.table_id) cross join scope s where k.tenant_id=s.tenant_id and j.tenant_id=s.tenant_id and k.outlet_id=s.outlet_id and k.created_at>=s.from_at and k.created_at<s.to_at";
                columns=List.of("id","number","order_id","order_number","table_name","table_section","service_mode","status","reason","created_at","items","branch","quantity"); sums=List.of("quantity"); order="created_at desc,id";
            }
            case "nc-kots" -> {
                sql="""
                    select k.id,k.nc_department_name as department,k.number as kot_number,o.number as order_number,
                           t.name as table_name,t.section as table_section,k.status,k.nc_reason as nc_reason,k.reason as void_reason,k.created_at,%s as branch,
                           (select sum(i.quantity) from kot_items i where i.tenant_id=k.tenant_id and i.kot_id=k.id) as quantity
                    from kots k join orders o on (o.tenant_id,o.outlet_id,o.id)=(k.tenant_id,k.outlet_id,k.order_id)
                    left join restaurant_tables t on (t.tenant_id,t.outlet_id,t.id)=(o.tenant_id,o.outlet_id,o.table_id)
                    cross join scope s
                    where k.tenant_id=s.tenant_id and k.outlet_id=s.outlet_id and k.nc_department_id is not null
                      and k.created_at>=s.from_at and k.created_at<s.to_at
                    """.formatted(branchColumn);
                columns=List.of("id","department","kot_number","order_number","table_name","table_section","status","nc_reason","void_reason","created_at","branch","quantity");
                sums=List.of("quantity"); order="department,created_at desc,id";
            }
            case "nc-department-totals" -> {
                sql="""
                    , nc_kot_values as (
                        select k.id,k.order_id,k.nc_department_name as department,k.status,%s as branch,
                               sum(greatest(0,ki.quantity::numeric-coalesce(voided.quantity,0))) as quantity,
                               sum(greatest(0,ki.quantity::numeric-coalesce(voided.quantity,0))
                                   * coalesce((ki.snapshot->>'unit_price')::numeric,0)) as subtotal_before_nc,
                               sum(greatest(0,ki.quantity::numeric-coalesce(voided.quantity,0))
                                   * coalesce((ki.snapshot->>'unit_price')::numeric,0)
                                   * coalesce((ki.snapshot->>'tax_rate')::numeric,0)/100) as tax_before_nc
                        from kots k
                        join kot_items ki on ki.tenant_id=k.tenant_id and ki.kot_id=k.id
                        join orders o on (o.tenant_id,o.outlet_id,o.id)=(k.tenant_id,k.outlet_id,k.order_id)
                        cross join scope s
                        left join lateral (
                            select sum((void_item->>'quantity')::numeric) as quantity
                            from audit_log l
                            cross join lateral jsonb_array_elements(coalesce(l.details->'items','[]'::jsonb)) void_item
                            where l.tenant_id=k.tenant_id and l.outlet_id=k.outlet_id
                              and l.entity_type='KOT' and l.entity_id=k.id and l.action='KOT_CANCEL'
                              and void_item->>'order_item_id'=ki.order_item_id::text
                        ) voided on true
                        where k.tenant_id=s.tenant_id and k.outlet_id=s.outlet_id
                          and k.nc_department_id is not null and k.created_at>=s.from_at and k.created_at<s.to_at
                        group by k.id,k.order_id,k.nc_department_name,k.status,%s
                    )
                    select department,
                           count(distinct id) filter (where status<>'CANCELLED' and quantity>0) as nc_kot_count,
                           count(distinct order_id) filter (where status<>'CANCELLED' and quantity>0) as order_count,
                           sum(quantity) filter (where status<>'CANCELLED') as quantity,
                           sum(subtotal_before_nc) filter (where status<>'CANCELLED') as subtotal_before_nc,
                           sum(tax_before_nc) filter (where status<>'CANCELLED') as tax_before_nc,
                           sum(subtotal_before_nc+tax_before_nc) filter (where status<>'CANCELLED') as total_value_before_nc,
                           max(branch) as branch
                    from nc_kot_values
                    group by department
                    """.formatted(branchColumn,branchColumn);
                columns=List.of("department","nc_kot_count","order_count","quantity","subtotal_before_nc","tax_before_nc","total_value_before_nc","branch");
                // order_count is intentionally omitted from grand totals because one order may contain several NC departments.
                sums=List.of("nc_kot_count","quantity","subtotal_before_nc","tax_before_nc","total_value_before_nc"); order="department";
            }
            case "bill-reprints","open-bills" -> {
                sql="""
                    select b.id,b.number as bill_number,o.number as order_number,bill_outlet.name as outlet,cashier.name as cashier,
                           t.section as table_section,t.name as table_name,b.status,b.created_at,
                           to_char(pos_day(b.tenant_id,b.outlet_id,b.created_at,bill_outlet.timezone),'DD Mon YYYY')||to_char(b.created_at at time zone bill_outlet.timezone,', HH12:MI AM') as bill_created,
                           b.subtotal,b.discount,b.extra_charges,b.tax,b.round_off_amount as round_off,b.total,
                           case when b.status='CANCELLED' then 0 else b.total-coalesce((select sum(p.amount) from payments p where p.tenant_id=b.tenant_id and p.bill_id=b.id and p.reversed_at is null),0)
                             -coalesce((select sum(x.delta) from bill_adjustments x where x.tenant_id=b.tenant_id and x.bill_id=b.id),0) end as balance_due
                    from bills b join orders o on (o.tenant_id,o.outlet_id,o.id)=(b.tenant_id,b.outlet_id,b.order_id)
                    left join restaurant_tables t on (t.tenant_id,t.outlet_id,t.id)=(o.tenant_id,o.outlet_id,o.table_id)
                    left join users cashier on cashier.tenant_id=o.tenant_id and cashier.id=o.created_by
                    join outlets bill_outlet on (bill_outlet.tenant_id,bill_outlet.id)=(b.tenant_id,b.outlet_id)
                    join scope s on s.tenant_id=b.tenant_id and s.outlet_id=b.outlet_id
                    where b.created_at>=s.from_at and b.created_at<s.to_at
                    """;
                if("open-bills".equals(type)) sql+=" and o.service_mode='OPEN_BILL'";
                columns=List.of("id","bill_number","order_number","outlet","cashier","table_section","table_name","status","created_at","bill_created","subtotal","discount","extra_charges","tax","round_off","total","balance_due");
                sums=List.of("subtotal","discount","tax","round_off","total"); order="created_at desc,bill_number desc,id";
            }
            case "item-transfers" -> {
                sql="""
                    select l.id,l.created_at,pos_day(l.tenant_id,l.outlet_id,l.created_at,s.tz) as business_date,
                    l.details->>'from_table' from_table,l.details->>'to_table' to_table,
                    l.details->>'item' item,l.details->>'variant' variant,(l.details->>'quantity')::integer quantity,
                    l.details->>'kot' kot,l.details->>'nc_department' nc_department,
                    l.details->>'from_order' from_order,l.details->>'to_order' to_order,
                    u.name staff_name,l.reason,%s as branch
                    from audit_log l left join users u on u.tenant_id=l.tenant_id and u.id=l.user_id cross join scope s
                    where l.tenant_id=s.tenant_id and l.outlet_id=s.outlet_id and l.action='ITEM_TRANSFER'
                      and l.created_at>=s.from_at and l.created_at<s.to_at
                    """.formatted(branchColumn);
                columns=List.of("id","created_at","business_date","from_table","to_table","item","variant","quantity","kot","nc_department","from_order","to_order","staff_name","reason","branch");
                sums=List.of("quantity");order="created_at desc,id";
            }
            case "kot-cancellations","bill-cancellations","bill-modifications","table-activity" -> {
                String actions=switch(type) {
                    case "kot-cancellations" -> "'KOT_CANCEL'";
                    case "bill-cancellations" -> "'BILL_CANCEL','BILL_PAYMENT_REVERSE'";
                    case "bill-modifications" -> "'BILL_MODIFY','BILL_PAYMENT_CORRECT'";
                    default -> "'ORDER_CREATE','ORDER_CANCEL','TABLE_TRANSFER','ITEM_TRANSFER','BILL_SETTLE'";
                };
                sql="select l.id,l.created_at,pos_day(l.tenant_id,l.outlet_id,l.created_at,s.tz) business_date,l.action,l.entity_type,l.entity_id,l.user_id,u.name as staff_name,l.reason,l.details,"+branchColumn+" as branch from audit_log l left join users u on (u.tenant_id,u.id)=(l.tenant_id,l.user_id) cross join scope s where l.tenant_id=s.tenant_id and l.outlet_id=s.outlet_id and l.action in ("+actions+") and l.created_at>=s.from_at and l.created_at<s.to_at";
                columns=List.of("id","created_at","business_date","action","entity_type","entity_id","user_id","staff_name","reason","details","branch"); sums=List.of(); order="created_at desc,id";
            }
            default -> throw new ApiException(404,"Unknown report type");
        }
        return new Query(scope+sql,args,columns,sums,order);
    }
    private BranchScope branchScope(Actor a,String selectedBranch,String from,String to) {
        UUID branch=null;
        if (selectedBranch!=null && !selectedBranch.isBlank() && !"ALL".equals(selectedBranch)) {
            try { branch=UUID.fromString(selectedBranch); }
            catch (IllegalArgumentException ex) { throw new ApiException(400,"Choose a valid branch."); }
        }
        if (branch==null && !"OWNER".equals(a.role())) throw new ApiException(403,"Only the owner can view reports across all branches.");
        if (branch!=null) {
            List<Map<String,Object>> visible=db.list("select b.id from branches b where b.tenant_id=? and b.id=? and (?='OWNER' or exists (select 1 from outlets o join user_outlets u on u.tenant_id=o.tenant_id and u.outlet_id=o.id where o.tenant_id=b.tenant_id and o.branch_id=b.id and u.user_id=?))",a.tenantId(),branch,a.role(),a.userId());
            if (visible.isEmpty()) throw new ApiException(403,"You do not have access to this branch.");
        }
        if (from != null && to != null && from.contains("T") && to.contains("T")) {
            try {
                LocalDateTime start=LocalDateTime.parse(from), end=LocalDateTime.parse(to);
                if (!end.isAfter(start)) throw new ApiException(400,"The report end time must be after its start time.");
                String timedSql="""
                    with scope as (
                      select o.tenant_id,o.id as outlet_id,o.name,o.branch_id,b.name as branch_name,o.timezone as tz,
                             (cast(? as timestamp) at time zone o.timezone) as from_at,
                             (cast(? as timestamp) at time zone o.timezone) as to_at
                      from outlets o join branches b on b.tenant_id=o.tenant_id and b.id=o.branch_id
                      where o.tenant_id=? and (?::uuid is null or o.branch_id=?::uuid)
                        and (?='OWNER' or exists (select 1 from user_outlets access where access.tenant_id=o.tenant_id and access.outlet_id=o.id and access.user_id=?))
                    )
                    """;
                Object[] timedArgs={start.toString().replace('T',' '),end.toString().replace('T',' '),a.tenantId(),branch,branch,a.role(),a.userId()};
                return new BranchScope(timedSql,timedArgs);
            } catch(DateTimeException ex) {
                throw new ApiException(400,"Use valid local date and time values for the branch report.");
            }
        }
        Window dates=window(from,to,"Asia/Calcutta");
        String sql="""
            with scope as (
              select o.tenant_id,o.id as outlet_id,o.name,o.branch_id,b.name as branch_name,o.timezone as tz,
                     pos_boundary(o.tenant_id,o.branch_id,?::date,o.timezone) as from_at,
                     pos_boundary(o.tenant_id,o.branch_id,?::date+1,o.timezone) as to_at
              from outlets o join branches b on b.tenant_id=o.tenant_id and b.id=o.branch_id
              where o.tenant_id=? and (?::uuid is null or o.branch_id=?::uuid)
                and (?='OWNER' or exists (select 1 from user_outlets access where access.tenant_id=o.tenant_id and access.outlet_id=o.id and access.user_id=?))
            )
            """;
        return new BranchScope(sql,new Object[]{dates.from(),dates.to(),a.tenantId(),branch,branch,a.role(),a.userId()});
    }
    private Query branchActiveQuery(Actor a,String branchId,String from,String to) {
        BranchScope scope=branchScope(a,branchId,from,to);
        return new Query(scope.sql()+"select count(distinct o.id) as active_orders,count(distinct o.table_id) as active_tables from orders o join scope s on s.tenant_id=o.tenant_id and s.outlet_id=o.outlet_id where o.status in ('OPEN','BILL_PENDING')",scope.args(),List.of("active_orders","active_tables"),List.of(),"");
    }
    public Map<String,Object> reportForBranch(Actor a,String branchId,String type,String from,String to,int page,int size) {
        return reportForBranch(a,branchId,type,from,to,page,size,null,null);
    }
    public Map<String,Object> reportForBranch(Actor a,String branchId,String type,String from,String to,int page,int size,String search,String department) {
        if(page<0 || size<1 || size>200) throw new ApiException(400,"Page must be nonnegative and size must be between 1 and 200");
        Query query=filteredQuery(branchQuery(a,branchId,type,from,to),type,search,department); long count=count(query);
        Map<String,Object> result=new LinkedHashMap<>(Map.of("rows",rows(query,size,(long)page*size),"totalElements",count,"page",page,"size",size,"totals",totals(query,count)));
        if ("nc-department-totals".equals(type)) result.put("departments",reportDepartments(branchQuery(a,branchId,type,from,to)));
        if (search!=null && !search.isBlank()) { filteredSummaries(result,query,type); return result; }
        if ("payment-details".equals(type)) result.put("paymentModes",rows(branchQuery(a,branchId,"payments",from,to),200,0));
        if ("chance-sheet".equals(type)) {
            result.put("outletSummary",rows(branchQuery(a,branchId,"chance-outlet-summary",from,to),10000,0));
            result.put("paymentSummary",rows(branchQuery(a,branchId,"chance-payment-summary",from,to),200,0));
        }
        return result;
    }
    public List<Map<String,Object>> tableBillTables(Actor a,String branchId,UUID outletId) {
        BranchScope scope=branchScope(a,branchId,null,null);
        List<Object> args=new ArrayList<>(Arrays.asList(scope.args()));
        String outletFilter=outletId==null?"":" and s.outlet_id=?";
        if(outletId!=null) args.add(outletId);
        return db.list(scope.sql()+"select t.id as table_id,t.name as table_name,t.section as table_section,s.outlet_id,s.name as outlet_name "
                +"from restaurant_tables t join scope s on (s.tenant_id,s.outlet_id)=(t.tenant_id,t.outlet_id) "
                +"where true"+outletFilter+" order by s.name,t.section,t.sort_order,t.name,t.id",args.toArray());
    }
    public Map<String,Object> tableBills(Actor a,String branchId,UUID outletId,UUID tableId,String from,String to,
            String fromTime,String toTime,int page,int size,String search) {
        if(page<0 || size<1 || size>200) throw new ApiException(400,"Page must be nonnegative and size must be between 1 and 200");
        LocalDate startDate,endDate; LocalTime startTime,endTime;
        try {
            startDate=LocalDate.parse(from); endDate=LocalDate.parse(to);
            startTime=LocalTime.parse(fromTime); endTime=LocalTime.parse(toTime);
        } catch(DateTimeException ex) { throw new ApiException(400,"Use valid dates and times."); }
        if(endDate.isBefore(startDate)) throw new ApiException(400,"Date range must be ordered.");
        if(ChronoUnit.DAYS.between(startDate,endDate)>=MAX_RANGE_DAYS) throw new ApiException(400,"Date range must contain at most 3660 inclusive dates.");
        LocalDateTime localStart=LocalDateTime.of(startDate,startTime);
        // Time inputs have minute precision; include the full selected ending minute.
        LocalDateTime localEnd=LocalDateTime.of(endDate,endTime).plusMinutes(1);
        if(!localEnd.isAfter(localStart)) throw new ApiException(400,"The report end must be after its start.");
        BranchScope scope=branchScope(a,branchId,from,to);
        String outletFilter=outletId==null?"":" and s.outlet_id=?";
        String sql=scope.sql()+"""
            select b.id,b.number as bill_number,b.status,b.created_at,
                   to_char(pos_day(b.tenant_id,b.outlet_id,b.created_at,s.tz),'DD Mon YYYY')||to_char(b.created_at at time zone s.tz,', HH12:MI AM') as bill_created,
                   o.number as order_number,t.name as table_name,t.section as table_section,
                   s.name as outlet_name,b.subtotal,b.discount,b.tax,b.round_off_amount as round_off,
                   b.extra_charges,b.total,
                   coalesce((select jsonb_agg(jsonb_build_object(
                       'name',i.snapshot->>'name','quantity',i.quantity,
                       'variant',coalesce(i.snapshot->>'variant',''),
                       'modifiers',coalesce(i.snapshot->'modifiers','[]'::jsonb),
                       'amount',coalesce((i.snapshot->>'total')::numeric,0)
                   ) order by i.id) from bill_items i where i.tenant_id=b.tenant_id and i.bill_id=b.id),'[]'::jsonb) as items,
                   coalesce((select jsonb_agg(jsonb_build_object('method',p.method,'amount',p.amount,'reference',p.reference) order by p.created_at,p.id)
                     from (select id,tenant_id,bill_id,method,amount,reference,created_at from payments where reversed_at is null
                           union all select id,tenant_id,bill_id,method,delta as amount,reference,created_at from bill_adjustments) p
                     where p.tenant_id=b.tenant_id and p.bill_id=b.id),'[]'::jsonb) as payments
            from bills b join orders o on (o.tenant_id,o.outlet_id,o.id)=(b.tenant_id,b.outlet_id,b.order_id)
            join restaurant_tables t on (t.tenant_id,t.outlet_id,t.id)=(o.tenant_id,o.outlet_id,o.table_id)
            join scope s on (s.tenant_id,s.outlet_id)=(b.tenant_id,b.outlet_id)
            where __TABLE_BILL_REPORT_FILTER__
            """;
        // Bills are linked to their table through the order; the scoped join prevents cross-outlet matches.
        sql=sql.replace("where __TABLE_BILL_REPORT_FILTER__","where b.tenant_id=s.tenant_id and b.outlet_id=s.outlet_id"+outletFilter+" and o.table_id=?"+
                " and b.created_at>=s.from_at and b.created_at<s.to_at and b.status<>'CANCELLED' and not b.non_chargeable"+
                " and (pos_day(b.tenant_id,b.outlet_id,b.created_at,s.tz)+(b.created_at at time zone s.tz)::time)>=?::timestamp"+
                " and (pos_day(b.tenant_id,b.outlet_id,b.created_at,s.tz)+(b.created_at at time zone s.tz)::time)<?::timestamp");
        List<Object> args=new ArrayList<>(Arrays.asList(scope.args()));
        if(outletId!=null) args.add(outletId);
        args.add(tableId);
        args.add(localStart);
        args.add(localEnd);
        Query query=new Query(sql,args.toArray(),List.of("id","bill_number","status","created_at","bill_created","order_number","table_name","table_section","outlet_name","subtotal","discount","tax","round_off","extra_charges","total","items","payments"),List.of("subtotal","discount","tax","round_off","total"),"created_at desc,bill_number desc,id");
        query=filteredQuery(query,"table-bills",search,null);
        long count=count(query);
        return new LinkedHashMap<>(Map.of("rows",rows(query,size,(long)page*size),"totalElements",count,"page",page,"size",size,"totals",totals(query,count)));
    }
    public byte[] exportForBranch(Actor a,String branchId,String type,String from,String to) {
        Query query=branchQuery(a,branchId,type,from,to); long count=count(query);
        if(count>MAX_EXPORT) throw new ApiException(422,"Export exceeds 10000 rows; narrow the date range");
        List<Map<String,Object>> values=rows(query,MAX_EXPORT+1,0);
        if(values.size()>MAX_EXPORT) throw new ApiException(422,"Export exceeds 10000 rows; narrow the date range");
        StringBuilder csv=new StringBuilder(); csv.append(String.join(",",query.columns().stream().map(ReportService::csvCell).toList())).append("\r\n");
        for(Map<String,Object> row:values) { List<String> fields=new ArrayList<>(); for(String column:query.columns()) fields.add(csvCell(reportText(row.get(column)))); csv.append(String.join(",",fields)).append("\r\n"); }
        return csv.toString().getBytes(StandardCharsets.UTF_8);
    }
    public Map<String,Object> dashboardForBranch(Actor a,String branchId,String from,String to) {
        Query daily=branchQuery(a,branchId,"daily-sales",from,to); Map<String,Object> totals=totals(daily,count(daily));
        BigDecimal sales=OperationsMoney.amount(totals.get("total")); long billCount=((Number)totals.getOrDefault("bill_count",0)).longValue();
        Query activeQuery=branchActiveQuery(a,branchId,from,to); Map<String,Object> active=db.one(activeQuery.sql(),activeQuery.args());
        Map<String,Object> result=new LinkedHashMap<>(); result.put("sales",sales); result.put("billCount",billCount);
        result.put("subtotal",OperationsMoney.amount(totals.get("subtotal"))); result.put("discount",OperationsMoney.amount(totals.get("discount"))); result.put("tax",OperationsMoney.amount(totals.get("tax")));
        result.put("averageBill",billCount==0?OperationsMoney.ZERO:sales.divide(BigDecimal.valueOf(billCount),2,java.math.RoundingMode.HALF_UP));
        result.put("activeTables",active.get("active_tables")); result.put("activeOrders",active.get("active_orders"));
        result.put("payments",rows(branchQuery(a,branchId,"payments",from,to),200,0)); result.put("topItems",rows(branchQuery(a,branchId,"item-sales",from,to),10,0));
        result.put("topCategories",rows(branchQuery(a,branchId,"category-sales",from,to),10,0)); result.put("branches",rows(branchQuery(a,branchId,"branch-sales",from,to),10000,0));
        result.put("daily",rows(new Query(daily.sql(),daily.args(),daily.columns(),daily.sums(),"date"),MAX_RANGE_DAYS,0)); return result;
    }
    private long count(Query query) { return ((Number)db.one("select count(*) as count from ("+query.sql()+") report_count",query.args()).get("count")).longValue(); }
    private Map<String,Object> totals(Query query,long count) {
        Map<String,Object> result=new LinkedHashMap<>(); result.put("row_count",count);
        if(!query.sums().isEmpty()) {
            String filter=query.columns().contains("balance_due") && query.columns().contains("status")
                    ? " filter (where status <> 'CANCELLED')" : "";
            String fields=String.join(",",query.sums().stream().map(column -> "coalesce(sum("+column+")"+filter+",0) as "+column).toList());
            result.putAll(db.one("select "+fields+" from ("+query.sql()+") report_totals",query.args()));
        }
        return result;
    }
    private List<Map<String,Object>> rows(Query query,int limit,long offset) {
        List<Object> args=new ArrayList<>(Arrays.asList(query.args())); args.add(limit); args.add(offset);
        return db.list("select * from ("+query.sql()+") report_rows order by "+query.order()+" limit ? offset ?",args.toArray());
    }
    public Map<String,Object> report(Actor a,UUID outlet,String type,String from,String to,int page,int size) {
        return report(a,outlet,type,from,to,page,size,null,null);
    }
    public Map<String,Object> report(Actor a,UUID outlet,String type,String from,String to,int page,int size,String search,String department) {
        if(page<0 || size<1 || size>200) throw new ApiException(400,"Page must be nonnegative and size must be between 1 and 200");
        Query query=filteredQuery(query(a,outlet,type,from,to),type,search,department); long count=count(query);
        Map<String,Object> result=new LinkedHashMap<>(Map.of("rows",rows(query,size,(long)page*size),"totalElements",count,"page",page,"size",size,"totals",totals(query,count)));
        if ("nc-department-totals".equals(type)) result.put("departments",reportDepartments(query(a,outlet,type,from,to)));
        if (search!=null && !search.isBlank()) { filteredSummaries(result,query,type); return result; }
        if ("payment-details".equals(type)) result.put("paymentModes",rows(query(a,outlet,"payments",from,to),200,0));
        if ("chance-sheet".equals(type)) {
            result.put("outletSummary",rows(query(a,outlet,"chance-outlet-summary",from,to),10000,0));
            result.put("paymentSummary",rows(query(a,outlet,"chance-payment-summary",from,to),200,0));
        }
        return result;
    }
    private List<String> reportDepartments(Query query) {
        return db.list("select distinct department from ("+query.sql()+") report_departments where department is not null and department<>'' order by department",query.args())
                .stream().map(row -> String.valueOf(row.get("department"))).toList();
    }
    private Query filteredQuery(Query source,String type,String search,String department) {
        String term=search==null?"":search.trim();
        String dept=department==null?"":department.trim();
        List<Object> args=new ArrayList<>(Arrays.asList(source.args()));
        List<String> predicates=new ArrayList<>();
        if ("nc-department-totals".equals(type) && !dept.isEmpty()) {
            predicates.add("department=?");
            args.add(dept);
        }
        if (!term.isEmpty()) {
            // Search values (including nested line items), without matching JSON field names or internal IDs.
            predicates.add("""
                exists (select 1 from jsonb_each(to_jsonb(report_filter)) field
                  cross join lateral (
                    select jsonb_path_query(field.value, 'strict $.**')
                    union all
                    select to_jsonb(method) from jsonb_object_keys(case when field.key='payment_modes'
                        then field.value else '{}'::jsonb end) method
                  ) leaf(val)
                  where jsonb_typeof(leaf.val) in ('number','string','boolean') and field.key !~* '(^id$|_ids?$|Job$)'
                    and strpos(lower(replace(leaf.val #>> '{}','_',' ')),lower(?))>0)
                """);
            args.add(term.replace('_',' ').replaceAll("^₹ *([0-9])","$1").replaceAll("(?<=\\d),(?=\\d)",""));
        }
        if (predicates.isEmpty()) return source;
        return new Query("select * from ("+source.sql()+") report_filter where "+String.join(" and ",predicates),
                args.toArray(),source.columns(),source.sums(),source.order());
    }

    private void filteredSummaries(Map<String,Object> result, Query query, String type) {
        String matched="with matched as ("+query.sql()+") ";
        if ("payment-details".equals(type)) {
            result.put("paymentModes",db.list(matched+"select method,count(*) payment_count,sum(amount) total from matched group by method order by total desc,method",query.args()));
        } else if ("chance-sheet".equals(type)) {
            result.put("outletSummary",db.list(matched+"""
                select outlet_id,outlet as name,count(*) bill_count,sum(sale) sale,sum(tax) tax,sum(cgst) cgst,
                       sum(sgst) sgst,sum(total) total,sum(rounding) rounding,sum(grand) grand
                from matched group by outlet_id,outlet order by outlet
                """,query.args()));
            result.put("paymentSummary",db.list(matched+"""
                select method,sum(amount) total from (
                    select key as method,value::numeric amount from matched cross join lateral jsonb_each_text(payment_modes)
                    union all select 'Bill Pending',grand from matched where status='Bill Pending'
                ) payments group by method order by method
                """,query.args()));
        }
    }
    public byte[] export(Actor a,UUID outlet,String type,String from,String to) {
        Query query=query(a,outlet,type,from,to); long count=count(query);
        if(count>MAX_EXPORT) throw new ApiException(422,"Export exceeds 10000 rows; narrow the date range");
        List<Map<String,Object>> rows=rows(query,MAX_EXPORT+1,0);
        if(rows.size()>MAX_EXPORT) throw new ApiException(422,"Export exceeds 10000 rows; narrow the date range");
        StringBuilder csv=new StringBuilder(); csv.append(String.join(",",query.columns().stream().map(ReportService::csvCell).toList())).append("\r\n");
        for(Map<String,Object> row:rows) {
            List<String> values=new ArrayList<>();
            for(String column:query.columns()) {
                values.add(csvCell(reportText(row.get(column))));
            }
            csv.append(String.join(",",values)).append("\r\n");
        }
        return csv.toString().getBytes(StandardCharsets.UTF_8);
    }
    private static String reportText(Object value) {
        if (value instanceof List<?> entries) {
            return String.join("\n",entries.stream().map(ReportService::reportText).filter(part -> !part.isBlank()).toList());
        }
        if (value instanceof Map<?,?> entries) {
            List<String> parts=new ArrayList<>();
            for (var entry:entries.entrySet()) {
                String detail=reportText(entry.getValue());
                if (!detail.isBlank()) parts.add(entry.getKey().toString().replace('_',' ')+": "+detail);
            }
            return String.join("; ",parts);
        }
        return text(value);
    }

    static String csvCell(String value) {
        String text=value==null?"":value;
        // Strip all leading control/space characters only for detection, never from exported content.
        int first=0; while(first<text.length() && (Character.isWhitespace(text.charAt(first)) || Character.isISOControl(text.charAt(first)) || text.charAt(first)=='\ufeff')) first++;
        if(first<text.length() && "=+-@".indexOf(text.charAt(first))>=0 || (!text.isEmpty() && "\t\r\n".indexOf(text.charAt(0))>=0)) text="'"+text;
        return "\""+text.replace("\"","\"\"")+"\"";
    }
    public Map<String,Object> dashboard(Actor a,UUID outlet,String from,String to) {
        Query daily=query(a,outlet,"daily-sales",from,to); Map<String,Object> totals=totals(daily,count(daily));
        BigDecimal sales=OperationsMoney.amount(totals.get("total")); long billCount=((Number)totals.getOrDefault("bill_count",0)).longValue();
        Map<String,Object> active=db.one("select count(*) as active_orders,count(distinct table_id) as active_tables from orders where tenant_id=? and outlet_id=? and status in ('OPEN','BILL_PENDING')",a.tenantId(),outlet);
        Map<String,Object> result=new LinkedHashMap<>(); result.put("sales",sales); result.put("billCount",billCount);
        result.put("subtotal",OperationsMoney.amount(totals.get("subtotal")));
        result.put("discount",OperationsMoney.amount(totals.get("discount")));
        result.put("tax",OperationsMoney.amount(totals.get("tax")));
        result.put("averageBill",billCount==0?OperationsMoney.ZERO:sales.divide(BigDecimal.valueOf(billCount),2,java.math.RoundingMode.HALF_UP));
        result.put("activeTables",active.get("active_tables")); result.put("activeOrders",active.get("active_orders"));
        result.put("payments",rows(query(a,outlet,"payments",from,to),200,0)); result.put("topItems",rows(query(a,outlet,"item-sales",from,to),10,0));
        result.put("topCategories",rows(query(a,outlet,"category-sales",from,to),10,0)); result.put("outlets",rows(query(a,outlet,"outlet-sales",from,to),10000,0));
        result.put("daily",rows(new Query(daily.sql(),daily.args(),daily.columns(),daily.sums(),"date"),MAX_RANGE_DAYS,0)); return result;
    }
}
