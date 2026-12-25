package com.restaurant.pos;

import com.fasterxml.jackson.databind.*;
import com.google.auth.oauth2.GoogleCredentials;
import com.google.auth.oauth2.ServiceAccountCredentials;
import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.io.*;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import org.slf4j.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/waiter")
public class WaiterAlerts {
    private final TenantJdbc db;
    private final ObjectMapper mapper;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(2, 4, 30, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(256), Thread.ofPlatform().daemon().name("waiter-push-", 0).factory());
    private static final Logger log = LoggerFactory.getLogger(WaiterAlerts.class);
    private Map<String,String> config = Map.of();
    private GoogleCredentials credentials;

    public WaiterAlerts(TenantJdbc db, ObjectMapper mapper,
            @Value("${WAITER_FIREBASE_CONFIG:}") String settings,
            @Value("${WAITER_FIREBASE_CREDENTIALS:}") String key) {
        this.db = db;
        this.mapper = mapper;
        if (settings.isBlank() && key.isBlank()) return;
        try (InputStream in = Files.newInputStream(Path.of(key))) {
            ServiceAccountCredentials account = ServiceAccountCredentials.fromStream(in);
            JsonNode root = mapper.readTree(Path.of(settings).toFile());
            String project = root.path("project_info").path("project_id").asText("");
            String sender = root.path("project_info").path("project_number").asText("");
            if (!project.matches("[a-z0-9-]+") || !project.equals(account.getProjectId()) || !sender.matches("[0-9]+"))
                throw new IOException();
            for (JsonNode app : root.path("client")) {
                JsonNode info = app.path("client_info");
                if (!"in.hiremathwebstudio.poswaiter".equals(info.path("android_client_info").path("package_name").asText())) continue;
                String appId = info.path("mobilesdk_app_id").asText("");
                String apiKey = app.path("api_key").path(0).path("current_key").asText("");
                if (!appId.startsWith("1:" + sender + ":android:") || apiKey.isBlank()) break;
                credentials = account.createScoped("https://www.googleapis.com/auth/firebase.messaging");
                config = Map.of("project", project, "sender", sender, "appId", appId, "apiKey", apiKey);
                log.info("Waiter Firebase configuration loaded");
                return;
            }
            throw new IOException();
        } catch (Exception invalid) {
            log.error("Waiter push disabled. Check the Firebase project, Android package and service account files.");
        }
    }

    @PreDestroy void shutdown() { workers.shutdownNow(); }

    private void check(Actor a, UUID outlet) {
        a.require("QR_REQUESTS");
        // Read access only. Do not acquire the outlet-wide order writer lock on every heartbeat.
        db.one("""
                select o.id from outlets o join tenants t on t.id=o.tenant_id
                where o.tenant_id=? and o.id=? and t.qr_ordering_enabled
                and (?='OWNER' or exists (select 1 from user_outlets u
                    where u.tenant_id=o.tenant_id and u.user_id=? and u.outlet_id=o.id))
                """, a.tenantId(), outlet, a.role(), a.userId());
    }

    @GetMapping("/config")
    Map<String,String> config(@RequestParam UUID outletId) {
        Actor a = Actor.current();
        return db.tx(a, () -> { check(a, outletId); return config; });
    }

    record Device(@NotNull UUID outletId, @Size(max=4096) String token) {}
    @PostMapping("/device")
    Map<String,Boolean> device(@Valid @RequestBody Device device, HttpServletRequest request) {
        Actor a = Actor.current();
        return db.tx(a, () -> {
            check(a, device.outletId());
            String token = device.token();
            if (token != null && (config.isEmpty() || token.isBlank()))
                throw new ApiException(422, "Phone push is not configured.");
            if (db.update("""
                    update auth_sessions set waiter_outlet_id=?, waiter_fcm_token=?
                    where token_hash=? and tenant_id=? and user_id=? and expires_at>now()
                    """, token == null ? null : device.outletId(), token,
                    request.getAttribute("sessionHash"), a.tenantId(), a.userId()) != 1)
                throw new ApiException(401, "Sign in again.");
            return Map.of("registered", token != null);
        });
    }

    @GetMapping("/alerts")
    List<Map<String,Object>> alerts(@RequestParam UUID outletId) {
        Actor a = Actor.current();
        return db.tx(a, () -> {
            check(a, outletId);
            return db.list("""
                select r.id,r.request_type,t.name as table_name,t.section as table_section
                from qr_service_requests r join restaurant_tables t
                on t.id=r.table_id and t.tenant_id=r.tenant_id and t.outlet_id=r.outlet_id
                where r.tenant_id=? and r.outlet_id=? and r.status='PENDING' order by r.created_at,r.id
                """, a.tenantId(), outletId);
        });
    }

    @GetMapping("/tickets")
    List<Map<String,Object>> tickets(@RequestParam UUID outletId) {
        Actor a = Actor.current();
        a.require("ORDER");
        return db.tx(a, () -> {
            db.outlet(a,outletId);
            return db.list("""
                select k.id,k.number,k.status,o.id as order_id,k.created_at,o.number as order_number,
                  t.name as table_name,t.section as table_section,
                  case when ? then (select string_agg(distinct j.status::text,', ') from print_jobs j
                      where j.tenant_id=k.tenant_id and j.outlet_id=k.outlet_id and j.reference_id=k.id) end as printing
                from kots k join orders o on o.tenant_id=k.tenant_id and o.outlet_id=k.outlet_id and exists(
                    select 1 from kot_items ki join order_items oi on oi.tenant_id=ki.tenant_id and oi.id=ki.order_item_id
                    where ki.tenant_id=k.tenant_id and ki.kot_id=k.id and oi.order_id=o.id)
                left join restaurant_tables t on t.tenant_id=o.tenant_id and t.id=o.table_id
                where k.tenant_id=? and k.outlet_id=? and o.status in ('OPEN','BILL_PENDING')
                order by k.created_at desc,k.id
                """,a.can("PRINT_JOBS"),a.tenantId(),outletId);
        });
    }

    // Called only after the guest request transaction commits. Push failures must never fail a guest order.
    void wake(UUID tenant, UUID outlet) {
        if (config.isEmpty()) return;
        try {
            workers.execute(() -> {
                try {
                    var devices = db.asTenant(tenant, () -> db.list("""
                        select s.user_id,s.waiter_fcm_token,u.role,u.permitted_actions
                        from auth_sessions s join users u on u.tenant_id=s.tenant_id and u.id=s.user_id
                        join tenants t on t.id=s.tenant_id
                        where s.tenant_id=? and s.waiter_outlet_id=? and s.waiter_fcm_token is not null
                          and s.expires_at>now() and u.active and t.qr_ordering_enabled
                          and (u.role='OWNER' or exists(select 1 from user_outlets x where x.tenant_id=s.tenant_id
                              and x.user_id=u.id and x.outlet_id=s.waiter_outlet_id))
                        """, tenant,outlet));
                    Set<String> tokens = new HashSet<>();
                    for (var d : devices) {
                        Actor staff = new Actor(tenant, UUID.fromString(d.get("user_id").toString()),
                                d.get("role").toString(), "", "", Actor.storedPermissions(d.get("permitted_actions")));
                        if (staff.can("QR_REQUESTS")) tokens.add(d.get("waiter_fcm_token").toString());
                    }
                    for (String token : tokens) send(tenant,outlet,token);
                } catch (Exception ex) { log.warn("Could not load waiter subscriptions"); }
            });
        } catch (RejectedExecutionException ex) { log.warn("Waiter push queue is full"); }
    }

    private void send(UUID tenant, UUID outlet, String token) {
        try {
            // Only a wake-up signal. The phone always fetches current requests with staff authentication.
            var message = Map.of("token", token, "data", Map.of("outlet",outlet.toString()),
                "android", Map.of("priority","HIGH","ttl","120s","collapse_key","waiter"));
            credentials.refreshIfExpired();
            HttpRequest request = HttpRequest.newBuilder(URI.create("https://fcm.googleapis.com/v1/projects/"
                    + config.get("project") + "/messages:send"))
                .header("Authorization","Bearer " + credentials.getAccessToken().getTokenValue())
                .header("Content-Type","application/json").timeout(Duration.ofSeconds(8))
                .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(Map.of("message",message)))).build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 404 && response.body().contains("UNREGISTERED")) {
                db.asTenant(tenant, () -> db.update("""
                    update auth_sessions set waiter_fcm_token=null, waiter_outlet_id=null
                    where tenant_id=? and waiter_outlet_id=? and waiter_fcm_token=?
                    """,tenant,outlet,token));
            } else if (response.statusCode() >= 300) log.warn("Waiter FCM response HTTP {}",response.statusCode());
        } catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
        catch (Exception ex) { log.warn("Waiter push failed. Check credentials and connectivity."); }
    }
}
