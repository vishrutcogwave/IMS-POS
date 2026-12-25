package com.restaurant.pos;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** Public QR routes accept requests only. Staff acceptance is what creates/updates a normal POS order. */
@RestController
@RequestMapping("/api/qr")
public class QrOrderingController {
    private final TenantJdbc db;
    private final String origin;
    private final OrderService orders;
    private final QrTokenCipher qrTokens;
    private final MenuImageService menuImages;
    private final CustomerPageService customerPages;
    private final FixedTableQrService fixedTableQr;
    private static final String GUEST_COOKIE = "pos_qr_guest";
    private final AuthService.LoginThrottle throttle = new AuthService.LoginThrottle();

    private final WaiterAlerts alerts;
    public QrOrderingController(TenantJdbc db, OrderService orders, QrTokenCipher qrTokens, MenuImageService menuImages, CustomerPageService customerPages, FixedTableQrService fixedTableQr, WaiterAlerts alerts, @Value("${app.origin}") String origin) {
        this.alerts=alerts;
        this.db=db; this.orders=orders; this.qrTokens=qrTokens; this.menuImages=menuImages; this.customerPages=customerPages; this.fixedTableQr=fixedTableQr; this.origin=origin.replaceAll("/$", "");
    }

    record CreateCode(@NotNull UUID outletId, @NotNull UUID tableId) {}
    record FixedOutlet(@NotNull UUID outletId) {}
    record Guest(@NotBlank @Size(max=120) String name, @NotBlank @Pattern(regexp="[0-9+() .-]{7,40}") String mobile) {}
    record RequestLine(@NotNull UUID menuItemId, @NotNull @Min(1) @Max(999) Integer quantity,
                       @Size(max=100) String variant, @Size(max=50) List<@NotBlank @Size(max=100) String> modifiers,
                       @Size(max=2000) String notes, UUID categoryId, UUID groupId) {}
    record GuestRequest(@NotBlank @Pattern(regexp="ORDER|BILL") String type,
                        @Size(max=100) List<@NotNull @Valid RequestLine> items) {}
    record Handle(@NotBlank @Pattern(regexp="ACCEPT|REJECT|COMPLETE") String action,
                  UUID stewardId, @Size(max=500) String reason) {}

    private void enabled(UUID tenant) {
        if (!Boolean.TRUE.equals(db.one("select qr_ordering_enabled from tenants where id=?",tenant).get("qr_ordering_enabled")))
            throw new ApiException(403,"QR Table Ordering is not enabled for this restaurant.");
    }
    private Map<String,Object> resolve(String token) {
        if(token==null || !token.matches("[A-Za-z0-9_-]{43}")) throw new ApiException(404,"This table QR link is invalid or has been disabled.");
        Map<String,Object> link=db.one("select tenant_id,qr_id from qr_public_links where token_hash=? and active",AuthService.sha256(token));
        UUID tenant=UUID.fromString(String.valueOf(link.get("tenant_id")));
        return db.asTenant(tenant,()->{
            enabled(tenant);
            return db.one("select q.tenant_id,q.id,q.outlet_id,q.table_id,t.name as table_name,t.section as table_section,o.name as outlet_name,o.currency,o.timezone,b.name as branch_name,n.name as restaurant_name from table_qr_codes q join restaurant_tables t on t.tenant_id=q.tenant_id and t.outlet_id=q.outlet_id and t.id=q.table_id join outlets o on o.tenant_id=q.tenant_id and o.id=q.outlet_id join branches b on b.tenant_id=o.tenant_id and b.id=o.branch_id join tenants n on n.id=q.tenant_id where q.tenant_id=? and q.id=? and q.active",tenant,UUID.fromString(String.valueOf(link.get("qr_id"))));
        });
    }

    @PostMapping("/codes")
    Map<String,Object> createCode(@Valid @RequestBody CreateCode input) {
        Actor a=Actor.current(); a.require("SETTINGS");
        return db.tx(a,()->{
            enabled(a.tenantId()); db.outlet(a,input.outletId());
            db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),input.outletId(),input.tableId());
            UUID id=UUID.randomUUID(); String token=AuthService.randomToken();
            db.update("insert into table_qr_codes(id,tenant_id,outlet_id,table_id,created_by) values(?,?,?,?,?) on conflict(tenant_id,outlet_id,table_id) do update set active=true",id,a.tenantId(),input.outletId(),input.tableId(),a.userId());
            // Resolve the stable row after an upsert, then revoke every previous capability for it.
            UUID qr=UUID.fromString(String.valueOf(db.one("select id from table_qr_codes where tenant_id=? and outlet_id=? and table_id=?",a.tenantId(),input.outletId(),input.tableId()).get("id")));
            db.update("update qr_public_links set active=false where tenant_id=? and qr_id=?",a.tenantId(),qr);
            db.update("insert into qr_public_links(token_hash,tenant_id,qr_id,token_ciphertext) values(?,?,?,?)",AuthService.sha256(token),a.tenantId(),qr,qrTokens.encrypt(token));
            return Map.of("id",qr,"tableId",input.tableId(),"url",origin+"/q/"+token);
        });
    }

    @PostMapping("/codes/fixed")
    Map<String,Object> fixedCodes(@Valid @RequestBody FixedOutlet input) {
        Actor a=Actor.current(); a.require("SETTINGS");
        return db.tx(a,()->{
            enabled(a.tenantId()); db.outlet(a,input.outletId());
            List<Map<String,Object>> tables=db.list("""
                    select id,name,coalesce(section,'Tables') as section from restaurant_tables where tenant_id=? and outlet_id=?
                    order by section_order,section,sort_order,regexp_replace(name, '[0-9]+$', ''),
                    coalesce(nullif(substring(name from '([0-9]+)$'), '')::integer,0),name
                    """,a.tenantId(),input.outletId());
            List<Map<String,Object>> result=new ArrayList<>();
            List<String> disabled=new ArrayList<>();
            for(Map<String,Object> table:tables) {
                String url=fixedTableQr.ensure(a,input.outletId(),UUID.fromString(String.valueOf(table.get("id"))));
                if(url==null) disabled.add(String.valueOf(table.get("name")));
                else result.add(Map.of("tableId",table.get("id"),"name",table.get("name"),"section",table.get("section"),"url",url));
            }
            return Map.of("tables",result,"disabled",disabled);
        });
    }

    @GetMapping("/codes")
    List<Map<String,Object>> codes(@RequestParam UUID outletId) {
        Actor a=Actor.current(); a.require("SETTINGS");
        return db.tx(a,()->{ enabled(a.tenantId()); db.outlet(a,outletId); return db.list("select q.id,q.table_id,t.name as table_name,t.section as table_section,q.active,q.created_at,q.active and exists(select 1 from qr_public_links l where l.tenant_id=q.tenant_id and l.qr_id=q.id and l.active) as link_active,q.active and exists(select 1 from qr_public_links l where l.tenant_id=q.tenant_id and l.qr_id=q.id and l.active and l.token_ciphertext is not null) as can_reprint from table_qr_codes q join restaurant_tables t on t.tenant_id=q.tenant_id and t.outlet_id=q.outlet_id and t.id=q.table_id where q.tenant_id=? and q.outlet_id=? order by t.section_order,t.section,t.sort_order,regexp_replace(t.name, '[0-9]+$', ''),coalesce(nullif(substring(t.name from '([0-9]+)$'), '')::integer,0),t.name",a.tenantId(),outletId); });
    }

    @GetMapping("/codes/{id}/link")
    Map<String,String> getQrLink(@PathVariable UUID id) {
        Actor a=Actor.current(); a.require("SETTINGS");
        return db.tx(a,()->{
            enabled(a.tenantId());
            Map<String,Object> qr=db.one("select outlet_id from table_qr_codes where tenant_id=? and id=? and active",a.tenantId(),id);
            UUID outlet=UUID.fromString(String.valueOf(qr.get("outlet_id"))); db.outlet(a,outlet);
            List<Map<String,Object>> links=db.list("select token_ciphertext from qr_public_links where tenant_id=? and qr_id=? and active and token_ciphertext is not null order by created_at desc limit 1",a.tenantId(),id);
            if(links.isEmpty() || !(links.get(0).get("token_ciphertext") instanceof byte[] encrypted))
                throw new ApiException(409,"Download all table QRs to prepare a fixed link while keeping the old printed QR active.");
            return Map.of("url",origin+"/q/"+qrTokens.decrypt(encrypted));
        });
    }

    @DeleteMapping("/codes/{id}")
    Map<String,Boolean> disableCode(@PathVariable UUID id) {
        Actor a=Actor.current(); a.require("SETTINGS");
        return setCodeEnabled(a,id,false);
    }

    @PostMapping("/codes/{id}/enable")
    Map<String,Boolean> enableCode(@PathVariable UUID id) {
        Actor a=Actor.current(); a.require("SETTINGS");
        return setCodeEnabled(a,id,true);
    }

    private Map<String,Boolean> setCodeEnabled(Actor a, UUID id, boolean active) {
        return db.tx(a,()->{
            enabled(a.tenantId());
            Map<String,Object> q=db.one("select outlet_id,table_id from table_qr_codes where tenant_id=? and id=?",a.tenantId(),id);
            UUID outlet=UUID.fromString(String.valueOf(q.get("outlet_id")));
            UUID table=UUID.fromString(String.valueOf(q.get("table_id")));
            db.outlet(a,outlet);
            db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,table);
            boolean previous=Boolean.TRUE.equals(db.one("select active from table_qr_codes where tenant_id=? and id=?",a.tenantId(),id).get("active"));
            if(previous==active) return Map.of("ok",true);
            if(active) {
                // Older versions disabled the link rows as well. Restore only the most recent
                // link when no current link exists, leaving replaced links revoked.
                List<Map<String,Object>> current=db.list("select token_hash from qr_public_links where tenant_id=? and qr_id=? and active",a.tenantId(),id);
                if(current.isEmpty()) {
                    List<Map<String,Object>> latest=db.list("select token_hash from qr_public_links where tenant_id=? and qr_id=? order by created_at desc,token_hash desc limit 1",a.tenantId(),id);
                    if(!latest.isEmpty()) db.update("update qr_public_links set active=true where tenant_id=? and qr_id=? and token_hash=?",a.tenantId(),id,latest.get(0).get("token_hash"));
                }
            }
            // Public resolution also checks this flag. Keeping the current link preserves
            // the printed QR while replacement still revokes prior links.
            db.update("update table_qr_codes set active=? where tenant_id=? and id=?",active,a.tenantId(),id);
            if(active) fixedTableQr.ensure(a,outlet,table);
            db.audit(a,outlet,active ? "QR_TABLE_ENABLE" : "QR_TABLE_DISABLE","TABLE_QR",id,"",Map.of("table_id",table));
            return Map.of("ok",true);
        });
    }

    @GetMapping("/public/{token}")
    Map<String,Object> publicMenu(@PathVariable String token) {
        Map<String,Object> table=resolve(token); UUID tenant=UUID.fromString(String.valueOf(table.get("tenant_id"))), outlet=UUID.fromString(String.valueOf(table.get("outlet_id")));
        return db.asTenant(tenant,()->{ table.put("items",db.list("""
                select m.id,c.id as category_id,c.name as category_name,c.sort_order as category_sort_order,
                  (select image.entity_id from menu_images image where image.tenant_id=c.tenant_id and image.outlet_id=c.outlet_id and image.entity_type='CATEGORY' and image.entity_id=c.id) as category_image_id,
                  g.id as group_id,g.name as group_name,m.name,m.description,m.price,m.tax_rate,m.available,m.variants,m.modifiers,
                  (select image.entity_id from menu_images image where image.tenant_id=m.tenant_id and image.outlet_id=m.outlet_id and image.entity_type='ITEM' and image.entity_id=m.id) as image_id
                from menu_items m join menu_item_categories mc on mc.tenant_id=m.tenant_id and mc.outlet_id=m.outlet_id and mc.menu_item_id=m.id
                join categories c on c.tenant_id=mc.tenant_id and c.outlet_id=mc.outlet_id and c.id=mc.category_id
                join category_menu_groups cg on (cg.tenant_id,cg.outlet_id,cg.category_id)=(c.tenant_id,c.outlet_id,c.id)
                join menu_groups g on (g.tenant_id,g.outlet_id,g.id)=(cg.tenant_id,cg.outlet_id,cg.group_id)
                where m.tenant_id=? and m.outlet_id=? and m.available and c.available order by g.name,c.sort_order,c.name,m.name
                """,tenant,outlet));
            table.put("ordering_closed",db.jdbc().queryForObject("""
                select exists(select 1 from outlets o join inventory_day_settings s using (tenant_id,branch_id)
                   where o.tenant_id=? and o.id=? and s.managed and not exists(
                     select 1 from branch_days d where d.tenant_id=o.tenant_id and d.branch_id=o.branch_id
                       and d.closed_at is null and d.deadline>clock_timestamp()))
                """,Boolean.class,tenant,outlet));
            table.put("customer_page", customerPages.publicContent(tenant, outlet));
            return table; });
    }

    @GetMapping("/public/{token}/images/{type}/{id}")
    ResponseEntity<byte[]> publicMenuImage(@PathVariable String token,@PathVariable String type,@PathVariable UUID id) {
        Map<String,Object> table=resolve(token);
        UUID tenant=UUID.fromString(String.valueOf(table.get("tenant_id")));
        UUID outlet=UUID.fromString(String.valueOf(table.get("outlet_id")));
        return MenuImageController.response(menuImages.readPublic(tenant,outlet,type,id));
    }

    @GetMapping("/public/{token}/customer-page/images/{id}")
    ResponseEntity<byte[]> publicCustomerPageImage(@PathVariable String token,@PathVariable UUID id) {
        Map<String,Object> table=resolve(token);
        UUID tenant=UUID.fromString(String.valueOf(table.get("tenant_id")));
        UUID outlet=UUID.fromString(String.valueOf(table.get("outlet_id")));
        return MenuImageController.response(customerPages.readPublicImage(tenant,outlet,id));
    }

    @PostMapping("/public/{token}/session")
    Map<String,Object> guestSession(@PathVariable String token,@Valid @RequestBody Guest guest,HttpServletRequest request,HttpServletResponse response) {
        throttle.take("qr-session:"+AuthService.sha256(request.getRemoteAddr()),30);
        Map<String,Object> table=resolve(token); UUID tenant=UUID.fromString(String.valueOf(table.get("tenant_id")));
        String raw=AuthService.randomToken(); UUID id=UUID.randomUUID();
        Instant expires=Instant.now().plusSeconds(8*60*60); String tokenHash=AuthService.sha256(raw);
        db.asTenant(tenant,()->{ db.update("insert into qr_guest_sessions(id,tenant_id,outlet_id,table_id,qr_id,name,mobile,token_hash,expires_at) values(?,?,?,?,?,?,?,?,?)",id,tenant,UUID.fromString(String.valueOf(table.get("outlet_id"))),UUID.fromString(String.valueOf(table.get("table_id"))),UUID.fromString(String.valueOf(table.get("id"))),guest.name().strip(),guest.mobile().strip(),tokenHash,Timestamp.from(expires)); db.update("insert into qr_guest_session_lookup(token_hash,tenant_id,guest_session_id,expires_at) values(?,?,?,?)",tokenHash,tenant,id,Timestamp.from(expires)); return null; });
        Cookie cookie=new Cookie(GUEST_COOKIE,raw); cookie.setHttpOnly(true); cookie.setSecure(request.isSecure()); cookie.setPath("/api/qr/public"); cookie.setMaxAge(8*60*60); cookie.setAttribute("SameSite","Lax"); response.addCookie(cookie);
        return Map.of("ok",true,"name",guest.name().strip(),"tableName",table.get("table_name"),"tableSection",table.get("table_section"));
    }

    @GetMapping("/public/{token}/session")
    Map<String,Object> restoreGuestSession(@PathVariable String token,HttpServletRequest request) {
        Map<String,Object> table=resolve(token);
        try {
            Map<String,Object> g=guest(request);
            if(!String.valueOf(table.get("id")).equals(String.valueOf(g.get("qr_id")))) return Map.of("authenticated",false);
            return Map.of("authenticated",true,"name",g.get("name"),"tableName",table.get("table_name"),"tableSection",table.get("table_section"));
        } catch(ApiException e) {
            if(e.status()==401 || e.status()==404) return Map.of("authenticated",false);
            throw e;
        }
    }

    @DeleteMapping("/public/{token}/session")
    Map<String,Object> logoutGuestSession(@PathVariable String token,HttpServletRequest request,HttpServletResponse response) {
        Map<String,Object> table=resolve(token);
        String raw=null;
        if(request.getCookies()!=null) for(Cookie c:request.getCookies()) if(GUEST_COOKIE.equals(c.getName())) raw=c.getValue();
        if(raw!=null && raw.matches("[A-Za-z0-9_-]{43}")) {
            String tokenHash=AuthService.sha256(raw);
            List<Map<String,Object>> lookups=db.list("select tenant_id,guest_session_id from qr_guest_session_lookup where token_hash=? and active",tokenHash);
            if(!lookups.isEmpty()) {
                UUID tenant=UUID.fromString(String.valueOf(lookups.get(0).get("tenant_id")));
                UUID guestSessionId=UUID.fromString(String.valueOf(lookups.get(0).get("guest_session_id")));
                db.asTenant(tenant,()->{
                    db.update("update qr_guest_session_lookup set active=false where token_hash=? and guest_session_id=?",tokenHash,guestSessionId);
                    return null;
                });
            }
        }
        Cookie cookie=new Cookie(GUEST_COOKIE,""); cookie.setHttpOnly(true); cookie.setSecure(request.isSecure()); cookie.setPath("/api/qr/public"); cookie.setMaxAge(0); cookie.setAttribute("SameSite","Lax"); response.addCookie(cookie);
        return Map.of("ok",true);
    }

    private Map<String,Object> guest(HttpServletRequest request) {
        String token=null; if(request.getCookies()!=null) for(Cookie c:request.getCookies()) if(GUEST_COOKIE.equals(c.getName())) token=c.getValue();
        if(token==null || !token.matches("[A-Za-z0-9_-]{43}")) throw new ApiException(401,"Enter your name and mobile number to continue.");
        Map<String,Object> lookup=db.one("select tenant_id,guest_session_id from qr_guest_session_lookup where token_hash=? and active and expires_at>now()",AuthService.sha256(token));
        UUID tenant=UUID.fromString(String.valueOf(lookup.get("tenant_id")));
        UUID guestSessionId=UUID.fromString(String.valueOf(lookup.get("guest_session_id")));
        return db.asTenant(tenant,()->{ enabled(tenant); return db.one("select g.tenant_id,g.id,g.outlet_id,g.table_id,g.qr_id,g.name,g.mobile from qr_guest_sessions g join table_qr_codes q on q.tenant_id=g.tenant_id and q.id=g.qr_id and q.active where g.tenant_id=? and g.id=? and g.expires_at>now() and exists(select 1 from qr_public_links l where l.tenant_id=g.tenant_id and l.qr_id=g.qr_id and l.active)",tenant,guestSessionId); });
    }

    @PostMapping("/public/requests")
    Map<String,Object> submit(@Valid @RequestBody GuestRequest input,HttpServletRequest request) {
        throttle.take("qr-request:"+AuthService.sha256(request.getRemoteAddr()),60);
        Map<String,Object> g=guest(request); UUID tenant=UUID.fromString(String.valueOf(g.get("tenant_id"))), outlet=UUID.fromString(String.valueOf(g.get("outlet_id"))), table=UUID.fromString(String.valueOf(g.get("table_id")));
        Map<String,Object> saved=db.asTenant(tenant,()->{
            enabled(tenant); UUID id=UUID.randomUUID(); boolean bill="BILL".equals(input.type());
            if(!bill && (input.items()==null || input.items().isEmpty())) throw new ApiException(422,"Add at least one menu item before requesting an order.");
            if(bill && input.items()!=null && !input.items().isEmpty()) throw new ApiException(422,"A bill request cannot include menu items.");
            UUID guestSessionId=UUID.fromString(String.valueOf(g.get("id")));
            db.update("insert into qr_service_requests(id,tenant_id,outlet_id,table_id,guest_session_id,request_type) values(?,?,?,?,?,?)",id,tenant,outlet,table,guestSessionId,input.type());
            if(!bill) for(RequestLine line:input.items()) {
                var matches=db.list("""
                    select m.id,m.name,c.id as category_id,m.price,m.tax_rate,m.available,c.available as category_available,m.variants,m.modifiers
                    from menu_items m join menu_item_categories mc on mc.tenant_id=m.tenant_id and mc.outlet_id=m.outlet_id and mc.menu_item_id=m.id
                    join categories c on c.tenant_id=mc.tenant_id and c.outlet_id=mc.outlet_id and c.id=mc.category_id
                    where m.tenant_id=? and m.outlet_id=? and m.id=? and c.id=coalesce(?::uuid,m.category_id)
                    """,tenant,outlet,line.menuItemId(),line.categoryId());
                if(matches.isEmpty()) throw new ApiException(409,"This item is no longer in the selected category. Refresh the menu.");
                Map<String,Object> item=matches.getFirst();
                var group=db.list("""
                    select g.id from category_menu_groups cg join menu_groups g
                    on (g.tenant_id,g.outlet_id,g.id)=(cg.tenant_id,cg.outlet_id,cg.group_id)
                    join categories c on (c.tenant_id,c.outlet_id,c.id)=(cg.tenant_id,cg.outlet_id,cg.category_id)
                    where cg.tenant_id=? and cg.outlet_id=? and cg.category_id=? and g.id=coalesce(?::uuid,c.group_id)
                    """,tenant,outlet,UUID.fromString(String.valueOf(item.get("category_id"))),line.groupId());
                if(group.isEmpty()) throw new ApiException(409,"This category is no longer in the selected group. Refresh the menu.");
                if(!Boolean.TRUE.equals(item.get("available")) || !Boolean.TRUE.equals(item.get("category_available"))) throw new ApiException(409,"A selected menu item or category is no longer available. Refresh the menu.");
                BigDecimal price=new BigDecimal(String.valueOf(item.get("price"))); String variant=line.variant()==null?"":line.variant();
                if(!variant.isBlank()) price=optionPrice(item.get("variants"),variant,"variant");
                List<Map<String,Object>> selected=new ArrayList<>(); Set<String> unique=new HashSet<>();
                if(line.modifiers()!=null) for(String modifier:line.modifiers()) { if(!unique.add(modifier)) throw new ApiException(422,"Duplicate extras are not allowed."); BigDecimal extra=optionPrice(item.get("modifiers"),modifier,"extra"); price=price.add(extra); selected.add(Map.of("name",modifier,"price",extra)); }
                db.update("insert into qr_request_lines(id,tenant_id,request_id,menu_item_id,category_id,name,quantity,unit_price,tax_rate,variant,modifiers,notes) values(?,?,?,?,?,?,?,?,?,?,?::jsonb,?)",UUID.randomUUID(),tenant,id,line.menuItemId(),UUID.fromString(String.valueOf(item.get("category_id"))),item.get("name"),line.quantity(),price,item.get("tax_rate"),variant,db.json(selected),line.notes()==null?"":line.notes());
                db.update("update qr_request_lines set menu_group_id=? where tenant_id=? and request_id=? and menu_item_id=? and category_id=? and menu_group_id is null",
                    UUID.fromString(String.valueOf(group.getFirst().get("id"))),tenant,id,line.menuItemId(),UUID.fromString(String.valueOf(item.get("category_id"))));
            }
            return Map.of("id",id,"status","PENDING","type",input.type());
        });
        alerts.wake(tenant,outlet);
        return saved;
    }

    private BigDecimal optionPrice(Object raw,String name,String type) {
        if(raw instanceof List<?> list) for(Object o:list) if(o instanceof Map<?,?> m && name.equals(m.get("name"))) return new BigDecimal(String.valueOf(m.get("price")));
        throw new ApiException(422,"The selected "+type+" is no longer available. Refresh the menu.");
    }

    @GetMapping("/public/requests")
    List<Map<String,Object>> guestRequests(HttpServletRequest request) {
        Map<String,Object> g=guest(request); UUID tenant=UUID.fromString(String.valueOf(g.get("tenant_id")));
        UUID outlet=UUID.fromString(String.valueOf(g.get("outlet_id")));
        UUID table=UUID.fromString(String.valueOf(g.get("table_id")));
        String mobile=String.valueOf(g.get("mobile"));
        return db.asTenant(tenant,()->{
            String timezone=String.valueOf(db.one("select timezone from outlets where tenant_id=? and id=?",tenant,outlet).get("timezone"));
            db.update("""
                    update qr_service_requests r set status='REJECTED',
                      reason=coalesce((select nullif(l.reason,'') from audit_log l
                        where l.tenant_id=r.tenant_id and l.action='ORDER_CANCEL' and l.entity_type='ORDER' and l.entity_id=r.order_id
                        order by l.created_at desc,l.id desc limit 1),'This order was cancelled by restaurant staff.'),
                      updated_at=now()
                    from orders o
                    where r.tenant_id=? and r.outlet_id=? and r.request_type='ORDER' and r.status in ('ACCEPTED','COMPLETED')
                      and r.order_id=o.id and o.tenant_id=r.tenant_id and o.outlet_id=r.outlet_id and o.status='CANCELLED'
                      and not exists(select 1 from qr_request_lines q join order_items i on i.tenant_id=q.tenant_id and i.qr_request_line_id=q.id
                        where q.tenant_id=r.tenant_id and q.request_id=r.id and not i.cancelled and i.order_id<>o.id)
                    """,tenant,outlet);
            List<Map<String,Object>> result=db.list("""
                    select r.id,r.request_type as type,r.status,r.reason,r.created_at,r.updated_at
                    from qr_service_requests r
                    join qr_guest_sessions g on g.tenant_id=r.tenant_id and g.id=r.guest_session_id
                    where r.tenant_id=? and r.outlet_id=? and r.table_id=?
                      and regexp_replace(g.mobile,'[^0-9]','','g')=regexp_replace(?,'[^0-9]','','g')
                      and pos_day(r.tenant_id,r.outlet_id,r.created_at,?)=pos_day(r.tenant_id,r.outlet_id,now(),?)
                    order by r.created_at desc limit 20
                    """,tenant,outlet,table,mobile,timezone,timezone);
            for(Map<String,Object> r:result) r.put("items",db.list("select name,quantity,variant,modifiers,notes,declined_quantity,decline_reason from qr_request_lines where tenant_id=? and request_id=? order by id",tenant,UUID.fromString(String.valueOf(r.get("id")))));
            return result;
        });
    }

    @GetMapping("/requests")
    List<Map<String,Object>> queue(@RequestParam UUID outletId, @RequestParam(defaultValue="false") boolean pendingOnly) {
        Actor a=Actor.current(); a.require("QR_REQUESTS");
        return db.tx(a,()->{ enabled(a.tenantId()); db.outlet(a,outletId);
            // Surface cancellation details for older linked requests as well as new ones.
            if (!pendingOnly) db.update("""
                    update qr_service_requests r set status='REJECTED',
                      reason=coalesce((select nullif(l.reason,'') from audit_log l
                        where l.tenant_id=r.tenant_id and l.action='ORDER_CANCEL' and l.entity_type='ORDER' and l.entity_id=r.order_id
                        order by l.created_at desc,l.id desc limit 1),'This order was cancelled by restaurant staff.'),
                      updated_at=now()
                    from orders o
                    where r.tenant_id=? and r.outlet_id=? and r.request_type='ORDER' and r.status in ('ACCEPTED','COMPLETED')
                      and r.order_id=o.id and o.tenant_id=r.tenant_id and o.outlet_id=r.outlet_id and o.status='CANCELLED'
                      and not exists(select 1 from qr_request_lines q join order_items i on i.tenant_id=q.tenant_id and i.qr_request_line_id=q.id
                        where q.tenant_id=r.tenant_id and q.request_id=r.id and not i.cancelled and i.order_id<>o.id)
                    """,a.tenantId(),outletId);
            List<Map<String,Object>> rows=db.list("""
                select r.*,t.name as table_name,t.section as table_section,g.name as guest_name,g.mobile as guest_mobile,
                  (r.request_type='ORDER' and r.status='ACCEPTED' and r.order_id is not null and exists(
                    select 1 from order_items oi where oi.tenant_id=r.tenant_id and oi.order_id=r.order_id
                      and not oi.cancelled and oi.sent_quantity<oi.quantity
                  )) as has_unsent_kot,
                  (select b.id from bills b where b.tenant_id=r.tenant_id and b.order_id=coalesce(r.order_id,
                      (select o.id from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id
                        where o.tenant_id=r.tenant_id and o.outlet_id=r.outlet_id and o.table_id=r.table_id
                          and o.status in ('OPEN','BILL_PENDING')
                          and o.created_at<=r.created_at
                          and pos_day(x.tenant_id,x.id,o.created_at,x.timezone)=pos_day(x.tenant_id,x.id,r.created_at,x.timezone)
                        order by case o.status when 'BILL_PENDING' then 0 else 1 end,o.created_at desc,o.id desc limit 1)) and b.status='OPEN'
                    order by b.created_at desc,b.id desc limit 1) as bill_id,
                  (select string_agg(b.number, ', ' order by b.created_at,b.id)
                     from bills b
                    where b.tenant_id=r.tenant_id and b.order_id=coalesce(r.order_id,
                      (select o.id from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id
                        where o.tenant_id=r.tenant_id and o.outlet_id=r.outlet_id and o.table_id=r.table_id
                          and o.status in ('OPEN','BILL_PENDING')
                          and o.created_at<=r.created_at
                          and pos_day(x.tenant_id,x.id,o.created_at,x.timezone)=pos_day(x.tenant_id,x.id,r.created_at,x.timezone)
                        order by case o.status when 'BILL_PENDING' then 0 else 1 end,o.created_at desc,o.id desc limit 1))) as bill_numbers
                from qr_service_requests r
                join restaurant_tables t on t.tenant_id=r.tenant_id and t.outlet_id=r.outlet_id and t.id=r.table_id
                join qr_guest_sessions g on g.tenant_id=r.tenant_id and g.id=r.guest_session_id
                where r.tenant_id=? and r.outlet_id=? and (not ? or r.status='PENDING')
                order by case r.status when 'PENDING' then 0 when 'ACCEPTED' then 1 else 2 end,
                  has_unsent_kot desc,r.updated_at desc,r.created_at desc
                limit case when ? then null else 100 end
                """,a.tenantId(),outletId,pendingOnly,pendingOnly); for(Map<String,Object> r:rows) r.put("items",db.list("select id,menu_item_id,name,quantity,unit_price,tax_rate,variant,modifiers,notes,declined_quantity,decline_reason from qr_request_lines where tenant_id=? and request_id=? order by id",a.tenantId(),UUID.fromString(String.valueOf(r.get("id"))))); return rows; });
    }

    @PostMapping("/requests/{id}")
    Map<String,Object> handle(@PathVariable UUID id,@Valid @RequestBody Handle input) {
        Actor a=Actor.current(); a.require("QR_REQUESTS");
        return db.tx(a,()->{
            enabled(a.tenantId()); Map<String,Object> r=db.one("select * from qr_service_requests where tenant_id=? and id=? for update",a.tenantId(),id); UUID outlet=UUID.fromString(String.valueOf(r.get("outlet_id"))), table=UUID.fromString(String.valueOf(r.get("table_id"))); db.outlet(a,outlet);
            String status=String.valueOf(r.get("status"));
            if(!"PENDING".equals(status) && !("COMPLETE".equals(input.action()) && "ACCEPTED".equals(status))) throw new ApiException(409,"This guest request was already handled. Refresh the queue.");
            if("REJECT".equals(input.action())) { db.update("update qr_service_requests set status='REJECTED',handled_by=?,reason=?,updated_at=now() where tenant_id=? and id=?",a.userId(),input.reason()==null?"":input.reason(),a.tenantId(),id); return Map.of("status","REJECTED"); }
            if("COMPLETE".equals(input.action())) throw new ApiException(409,"Guest requests are completed automatically after the linked order is fully settled.");
            if("BILL".equals(r.get("request_type"))) {
                UUID guestSessionId=UUID.fromString(String.valueOf(r.get("guest_session_id")));
                // A table QR identifies the shared table order. A guest who joined
                // that order from another phone must still be able to request its bill.
                orders.lockQrOutlet(a,outlet);
                db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,table);
                List<Map<String,Object>> matchingOrders=db.list("""
                        select o.id from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id
                        where o.tenant_id=? and o.outlet_id=? and o.table_id=? and o.status in ('OPEN','BILL_PENDING','SETTLED')
                          and exists(select 1 from qr_service_requests accepted
                            where accepted.tenant_id=o.tenant_id and accepted.outlet_id=o.outlet_id
                              and accepted.table_id=o.table_id and accepted.guest_session_id=?
                              and accepted.request_type='ORDER' and accepted.order_id=o.id
                              and accepted.status in ('ACCEPTED','COMPLETED'))
                          and pos_day(x.tenant_id,x.id,o.created_at,x.timezone)=pos_day(x.tenant_id,x.id,now(),x.timezone)
                        order by case o.status when 'BILL_PENDING' then 0 when 'OPEN' then 1 else 2 end,
                          o.created_at desc,o.id desc limit 1 for update of o
                        """,a.tenantId(),outlet,table,guestSessionId);
                if(matchingOrders.isEmpty()) matchingOrders=db.list("""
                        select o.id from orders o join outlets x on x.tenant_id=o.tenant_id and x.id=o.outlet_id
                        where o.tenant_id=? and o.outlet_id=? and o.table_id=? and o.status in ('OPEN','BILL_PENDING')
                          and pos_day(x.tenant_id,x.id,o.created_at,x.timezone)=pos_day(x.tenant_id,x.id,now(),x.timezone)
                        order by case o.status when 'BILL_PENDING' then 0 else 1 end,o.created_at asc,o.id
                        limit 1 for update of o
                        """,a.tenantId(),outlet,table);
                if(matchingOrders.isEmpty()) throw new ApiException(409,"No active order was found for this guest today. Refresh the table and ask staff for help.");
                UUID orderId=UUID.fromString(String.valueOf(matchingOrders.getFirst().get("id")));
                db.update("update qr_service_requests set status='ACCEPTED',handled_by=?,order_id=?,updated_at=now() where tenant_id=? and id=?",a.userId(),orderId,a.tenantId(),id);
                List<Map<String,Object>> openBills=db.list("select id from bills where tenant_id=? and order_id=? and status='OPEN' order by created_at desc,id desc limit 1",a.tenantId(),orderId);
                Map<String,Object> result=new LinkedHashMap<>();
                result.put("status","ACCEPTED"); result.put("orderId",orderId);
                result.put("message","Bill request accepted. The order is ready to bill and will complete after settlement.");
                if(!openBills.isEmpty()) result.put("billId",openBills.getFirst().get("id"));
                return result;
            }
            if(input.stewardId()==null) throw new ApiException(422,"Choose the waiter for this table before accepting the guest order.");
            UUID guestSessionId=UUID.fromString(String.valueOf(r.get("guest_session_id")));
            Map<String,Object> guest=db.one("select name,mobile from qr_guest_sessions where tenant_id=? and id=?",a.tenantId(),guestSessionId);
            List<Map<String,Object>> lines=db.list("select * from qr_request_lines where tenant_id=? and request_id=? order by id",a.tenantId(),id);
            if(lines.isEmpty()) throw new ApiException(409,"This order request has no items.");
            // Match OrderService's lock order (outlet, then table) to avoid deadlocks
            // when QR acceptance races with a regular staff order for the same outlet.
            orders.lockQrOutlet(a,outlet);
            db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",a.tenantId(),outlet,table);
            List<Map<String,Object>> activeTableOrders=db.list("""
                    select id,status from orders where tenant_id=? and outlet_id=? and table_id=?
                      and status in ('OPEN','DRAFT','BILL_PENDING')
                    order by case when status='DRAFT' then 1 else 0 end,
                      created_at desc,id desc limit 1 for update
                    """,a.tenantId(),outlet,table);
            Map<String,Object> order;
            boolean newTableOrder=activeTableOrders.isEmpty();
            if(!newTableOrder) {
                Map<String,Object> active=activeTableOrders.getFirst();
                if("BILL_PENDING".equals(active.get("status"))) throw new ApiException(409,"This table order is already being billed. Cancel the unpaid bill before accepting additional QR items.");
                order=orders.detail(a,UUID.fromString(String.valueOf(active.get("id"))));
            }
            else order=orders.createQrOrder(a,new OperationsDtos.CreateOrder(outlet,"DINE_IN",table,1,"",String.valueOf(guest.get("name")),null,input.stewardId(),null));
            for(Map<String,Object> line:lines) {
                if(!"OPEN".equals(order.get("status")) && !"DRAFT".equals(order.get("status"))) throw new ApiException(409,"The table is already being billed. Finish that bill before accepting this request.");
                var addRequest=new OperationsDtos.AddItem(((Number)order.get("version")).intValue(),UUID.fromString(String.valueOf(line.get("menu_item_id"))),((Number)line.get("quantity")).intValue(),String.valueOf(line.get("variant")),modifierNames(line.get("modifiers")),String.valueOf(line.get("notes")),line.get("category_id")==null?null:UUID.fromString(String.valueOf(line.get("category_id"))),line.get("menu_group_id")==null?null:UUID.fromString(String.valueOf(line.get("menu_group_id"))));
                order=orders.addQrItem(a,UUID.fromString(String.valueOf(order.get("id"))),addRequest,UUID.fromString(String.valueOf(line.get("id"))));
            }
            UUID orderId=UUID.fromString(String.valueOf(order.get("id")));
            // The first guest remains the billing contact. Later guests share the
            // table order without replacing its name or phone number.
            db.update("update orders set customer_name=case when coalesce(trim(customer_name),'')='' then ? else customer_name end,customer_phone=case when coalesce(trim(customer_phone),'')='' then ? else customer_phone end where tenant_id=? and outlet_id=? and id=?",guest.get("name"),guest.get("mobile"),a.tenantId(),outlet,orderId);
            db.update("update qr_service_requests set status='ACCEPTED',handled_by=?,order_id=?,updated_at=now() where tenant_id=? and id=?",a.userId(),orderId,a.tenantId(),id);
            db.audit(a,outlet,"QR_ORDER_ACCEPT","QR_REQUEST",id,"",Map.of("order_id",order.get("id"),"table_id",table));
            return Map.of("status","ACCEPTED","orderId",order.get("id"),"message",newTableOrder?"Created the table’s shared order. Send its KOT from POS when ready.":"Added to the table’s shared order. First guest details remain on the bill. Send the KOT from POS when ready.");
        });
    }
    private List<String> modifierNames(Object raw) { if(!(raw instanceof List<?> list)) return List.of(); return list.stream().filter(Map.class::isInstance).map(Map.class::cast).map(m->String.valueOf(m.get("name"))).toList(); }
}
