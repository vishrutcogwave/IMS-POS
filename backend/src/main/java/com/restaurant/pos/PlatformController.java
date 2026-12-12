package com.restaurant.pos;

import com.fasterxml.jackson.annotation.JsonFormat;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Max;
import java.time.LocalDate;
import java.time.ZoneId;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.sql.Timestamp;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/platform")
public class PlatformController {
    private static final ZoneId SUBSCRIPTION_ZONE = ZoneId.of("Asia/Kolkata");
    private final TenantJdbc db;
    private final AuthService auth;
    private final String email;
    private final String password;
    private final AuthService.LoginThrottle throttle = new AuthService.LoginThrottle();

    public PlatformController(TenantJdbc db, AuthService auth,
                              @Value("${app.platform-admin-email:}") String email,
                              @Value("${app.platform-admin-password:}") String password) {
        this.db = db;
        this.auth = auth;
        this.email = email;
        this.password = password;
        if ((!email.isBlank() || !password.isBlank()) && (email.isBlank() || password.length() < 32)) {
            throw new IllegalStateException("Set a platform administrator email and a random password of at least 32 characters.");
        }
    }

    record Login(@NotBlank @Email @Size(max = 254) String email, @NotBlank @Size(max = 256) String password) {}
    record Provision(
            @NotBlank @Size(max=160) String businessName,
            @NotBlank @Pattern(regexp="[a-z0-9][a-z0-9-]{1,62}[a-z0-9]") String slug,
            @NotBlank @Size(max=120) String name,
            @NotBlank @Email @Size(max=254) String email,
            @NotBlank @Size(min=8,max=72) String password,
            @jakarta.validation.constraints.NotNull @Min(1) @Max(1000) Integer maxBranches,
            @jakarta.validation.constraints.NotNull @Min(1) @Max(10000) Integer maxUsers,
            @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = "yyyy-MM-dd") LocalDate startsOn,
            @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = "yyyy-MM-dd") LocalDate endsOn,
            Boolean inventoryEnabled,
            Boolean kdsEnabled,
            Boolean qrOrderingEnabled) {}
    record DeleteRestaurant(@NotBlank @Size(max=64) String confirmSlug) {}
    record PaymentQrTarget(@NotBlank @Pattern(regexp="[A-Z][A-Z0-9_]{1,29}") String methodCode,
                          @Size(max=180) String target) {}
    record PaymentQrTargets(@jakarta.validation.constraints.NotNull @Size(min=1,max=50)
                            List<@jakarta.validation.Valid PaymentQrTarget> methods) {}
    record Subscription(@NotBlank @Size(max = 80) String plan,
                        @NotBlank @Pattern(regexp = "ACTIVE|TRIAL|SUSPENDED") String status,
                        @JsonFormat(shape = JsonFormat.Shape.STRING, pattern = "yyyy-MM-dd") LocalDate startsOn,
                        Instant expiresAt,
                        @Min(1) @Max(1000) Integer maxBranches,
                        @Min(1) @Max(10000) Integer maxUsers,
                        @NotBlank @Size(max = 500) String reason,
                        Boolean inventoryEnabled,
                        Boolean kdsEnabled,
                        Boolean qrOrderingEnabled) {}

    @PostMapping("/login")
    Map<String, String> login(@Valid @RequestBody Login credentials, HttpServletRequest request) {
        throttle.take("platform:" + request.getRemoteAddr(), 8);
        boolean passwordMatches = AuthService.constantTime(password, credentials.password());
        if (password.isBlank() || !passwordMatches || !email.equalsIgnoreCase(credentials.email())) {
            throw new ApiException(401, "Invalid platform administrator credentials.");
        }
        String token = AuthService.randomToken();
        db.update("delete from platform_sessions where expires_at<=now()");
        db.update("insert into platform_sessions(token_hash,expires_at) values (?,now()+interval '2 hours')", hash(token));
        return Map.of("token", token);
    }

    @PostMapping("/logout")
    Map<String, Boolean> logout(@RequestHeader(value = "Authorization", required = false) String authorization) {
        db.update("delete from platform_sessions where token_hash=?", session(authorization));
        return Map.of("ok", true);
    }

    @PostMapping("/tenants")
    Map<String, Object> provision(@RequestHeader(value = "Authorization", required = false) String authorization,
                                  @Valid @RequestBody Provision input) {
        session(authorization);
        if (input.startsOn() != null && input.endsOn() != null && input.endsOn().isBefore(input.startsOn())) {
            throw new ApiException(422, "Check the subscription dates.",
                    Map.of("endsOn", "The end date must be on or after the start date."));
        }
        Instant expiry = input.endsOn() == null ? null : input.endsOn().plusDays(1).atStartOfDay(SUBSCRIPTION_ZONE).toInstant();
        var owner = new AuthDtos.Onboard(input.businessName(),input.slug(),input.name(),input.email(),input.password());
        return Map.of("id", auth.provision(owner, input.maxBranches(), input.maxUsers(), input.startsOn(), expiry, Boolean.TRUE.equals(input.inventoryEnabled()), Boolean.TRUE.equals(input.kdsEnabled()), Boolean.TRUE.equals(input.qrOrderingEnabled())), "slug", input.slug());
    }

    @GetMapping("/tenants")
    List<Map<String, Object>> tenants(@RequestHeader(value = "Authorization", required = false) String authorization) {
        session(authorization);
        return db.list("""
            select id, slug, name, subscription_plan as plan, subscription_status as status,
                   subscription_expires_at as expires_at, subscription_starts_on as starts_on,
                   subscription_max_branches as max_branches, subscription_max_users as max_users, is_demo, inventory_enabled, kds_enabled, qr_ordering_enabled,
                   case when subscription_expires_at<=now() then 'EXPIRED'
                        when subscription_status='SUSPENDED' then 'SUSPENDED'
                        when subscription_starts_on>(now() at time zone 'Asia/Kolkata')::date then 'SCHEDULED'
                        else subscription_status end as access_status
            from tenants order by name, id
            """);
    }

    @DeleteMapping("/tenants/{id}")
    Map<String, Boolean> delete(@RequestHeader(value = "Authorization", required = false) String authorization,
                                @PathVariable UUID id, @Valid @RequestBody DeleteRestaurant input) {
        session(authorization);
        return db.asTenant(id, () -> {
            var restaurant = db.one("select slug from tenants where id=? for update", id);
            if (!restaurant.get("slug").equals(input.confirmSlug())) {
                throw new ApiException(422, "The Property ID does not match.",
                        Map.of("confirmSlug", "Enter the exact Property ID shown in the confirmation."));
            }
            db.update("delete from qr_public_links where tenant_id=?", id);
            db.update("delete from qr_guest_session_lookup where tenant_id=?", id);
            // Delete dependents before their parents, under the restaurant's row security context.
            for (String table : List.of(
                    // These outlet/branch settings and retained legacy email records also
                    // reference tenant-owned parents and must be removed before them.
                    "day_end_email_deliveries_outlet_legacy", "day_end_email_settings_outlet_legacy",
                    "day_end_email_deliveries", "day_end_email_settings",
                    "branch_print_policies", "outlet_print_policies", "bill_charge_masters", "tenant_payment_qr_targets", "payment_method_masters",
                    "platform_audit", "platform_subscription_history", "inventory_movements", "inventory_receipts",
                    "inventory_purchase_return_lines", "inventory_purchase_returns", "inventory_consumption_lines", "inventory_consumptions", "inventory_recipe_lines", "inventory_recipes",
                    "inventory_purchase_order_lines", "inventory_purchase_orders", "inventory_suppliers", "inventory_locations", "inventory_items",
                    "print_jobs", "print_pc_pairings", "print_pcs",
                    "audit_log", "request_keys", "payments", "bill_adjustments", "bill_items", "kot_items",
                    // V43 links accepted QR order items back to their request lines.
                    // Remove order items first so the QR request-line FK cannot block deletion.
                    "order_items", "qr_request_lines", "qr_service_requests", "qr_guest_sessions", "table_qr_codes",
                    "bills", "kots", "orders", "category_routes", "printers", "restaurant_tables",
                    "menu_items", "categories", "menu_groups", "menu_units", "menu_taxes",
                    "nc_departments", "stewards", "document_counters", "branch_bill_counters",
                    "branch_printer_settings", "user_outlets", "auth_sessions", "users", "outlets", "branches")) {
                db.update("delete from " + table + " where tenant_id=?", id);
            }
            db.update("delete from tenants where id=?", id);
            return Map.of("deleted", true);
        });
    }

    @GetMapping("/tenants/{id}/history")
    List<Map<String, Object>> history(@RequestHeader(value = "Authorization", required = false) String authorization,
                                     @PathVariable UUID id) {
        session(authorization);
        return db.list("""
            select id, operator_email, reason, previous_value, new_value, changed_at
            from platform_subscription_history where tenant_id=? order by id desc limit 50
            """, id);
    }

    @GetMapping("/tenants/{id}/payment-qr")
    Map<String,Object> paymentQrTargets(@RequestHeader(value = "Authorization", required = false) String authorization,
                                        @PathVariable UUID id) {
        session(authorization);
        return db.asTenant(id, () -> {
            db.one("select id from tenants where id=?", id);
            List<Map<String,Object>> methods = new java.util.ArrayList<>(List.of(
                    Map.of("code", "CASH", "name", "Cash"),
                    Map.of("code", "CARD", "name", "Card"),
                    Map.of("code", "UPI", "name", "UPI")));
            methods.addAll(db.list("select code,name from payment_method_masters where tenant_id=? order by name,code", id));
            return Map.of("methods", methods, "targets", db.list(
                    "select method_code,target from tenant_payment_qr_targets where tenant_id=? order by method_code", id));
        });
    }

    @PutMapping("/tenants/{id}/payment-qr")
    Map<String,Object> savePaymentQrTargets(@RequestHeader(value = "Authorization", required = false) String authorization,
                                            @PathVariable UUID id, @Valid @RequestBody PaymentQrTargets input) {
        session(authorization);
        Set<String> seen = new HashSet<>();
        for (PaymentQrTarget row : input.methods()) {
            if (!seen.add(row.methodCode())) throw new ApiException(422, "Each payment method can have only one QR target.");
        }
        return db.asTenant(id, () -> {
            db.one("select id from tenants where id=? for update", id);
            Set<String> allowed = new HashSet<>(Set.of("CASH", "CARD", "UPI"));
            for (Map<String,Object> row : db.list("select code from payment_method_masters where tenant_id=?", id)) allowed.add((String) row.get("code"));
            for (PaymentQrTarget row : input.methods()) {
                if (!allowed.contains(row.methodCode())) throw new ApiException(422, "Choose a payment method configured for this restaurant.");
                String target = row.target() == null ? "" : row.target().strip();
                if (target.isEmpty()) {
                    db.update("delete from tenant_payment_qr_targets where tenant_id=? and method_code=?", id, row.methodCode());
                } else {
                    if ("UPI".equals(row.methodCode())) {
                        if (!target.matches("[A-Za-z0-9._-]{2,100}@[A-Za-z0-9.-]{2,64}"))
                            throw new ApiException(422, "Enter a valid UPI ID, such as merchant@bank.");
                    } else if (!target.startsWith("https://") || target.matches(".*[\\s<>\"'].*") || !target.contains("{amount}")) {
                        throw new ApiException(422, "Enter an HTTPS payment URL template that includes {amount}. You can also use {billNumber}.");
                    }
                    db.update("""
                        insert into tenant_payment_qr_targets(tenant_id,method_code,target) values(?,?,?)
                        on conflict(tenant_id,method_code) do update set target=excluded.target,updated_at=now()
                        """, id, row.methodCode(), target);
                }
            }
            db.update("insert into platform_audit(tenant_id,subject_id,operator_email,action,reason) values (?,?,?,?,?)",
                    id, id, email, "PAYMENT_QR_TARGETS_UPDATE", "Updated payment QR targets");
            return Map.of("saved", true, "targets", db.list(
                    "select method_code,target from tenant_payment_qr_targets where tenant_id=? order by method_code", id));
        });
    }

    @PutMapping("/tenants/{id}")
    Map<String, Object> update(@RequestHeader(value = "Authorization", required = false) String authorization,
                               @PathVariable UUID id, @Valid @RequestBody Subscription value) {
        session(authorization);
        if ("TRIAL".equals(value.status()) && value.expiresAt() == null) {
            throw new ApiException(422, "Trial subscriptions require an expiry date.");
        }
        if (value.startsOn() != null && value.expiresAt() != null &&
            !value.expiresAt().isAfter(value.startsOn().atStartOfDay(SUBSCRIPTION_ZONE).toInstant())) {
            throw new ApiException(422, "Expiry must be after the subscription start.");
        }
        Timestamp expiry = value.expiresAt() == null ? null : Timestamp.from(value.expiresAt());
        return db.one("""
            with previous as materialized (
                select id, subscription_plan as plan, subscription_status as status,
                       subscription_expires_at as expires_at, subscription_starts_on as starts_on,
                       subscription_max_branches as max_branches, subscription_max_users as max_users, inventory_enabled, kds_enabled, qr_ordering_enabled from tenants where id=? for update
            ), changed as (
                update tenants t
                set subscription_plan=?, subscription_status=?, subscription_expires_at=?,
                    subscription_starts_on=?, subscription_max_branches=?, subscription_max_users=?,
                    inventory_enabled=coalesce(?,t.inventory_enabled),
                    kds_enabled=coalesce(?,t.kds_enabled),
                    qr_ordering_enabled=coalesce(?,t.qr_ordering_enabled)
                from previous p where t.id=p.id
                returning t.id, t.subscription_plan as plan, t.subscription_status as status,
                          t.subscription_expires_at as expires_at, t.subscription_starts_on as starts_on,
                          t.subscription_max_branches as max_branches, t.subscription_max_users as max_users, t.inventory_enabled, t.kds_enabled, t.qr_ordering_enabled
            ), logged as (
                insert into platform_subscription_history(tenant_id,operator_email,reason,previous_value,new_value)
                select c.id, ?, ?, to_jsonb(p)-'id', to_jsonb(c)-'id'
                from changed c join previous p using(id)
                returning tenant_id
            )
            select c.* from changed c join logged l on l.tenant_id=c.id
            """, id, value.plan().strip(), value.status(), expiry, value.startsOn(), value.maxBranches(), value.maxUsers(), value.inventoryEnabled(), value.kdsEnabled(), value.qrOrderingEnabled(), email, value.reason().strip());
    }

    String session(String authorization) {
        if (!password.isBlank() && authorization != null && authorization.matches("Bearer [A-Za-z0-9_-]{43}")) {
            String hash = hash(authorization.substring(7));
            if (!db.list("select 1 from platform_sessions where token_hash=? and expires_at>now()", hash).isEmpty()) return hash;
        }
        throw new ApiException(401, "Sign in as a platform administrator.");
    }

    String operatorEmail() { return email; }

    private String hash(String token) {
        return AuthService.sha256(email + "\n" + password + "\n" + token);
    }
}
