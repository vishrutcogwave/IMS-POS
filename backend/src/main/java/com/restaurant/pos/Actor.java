package com.restaurant.pos;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;

/** Identity is constructed only after an opaque session has been authenticated. */
public record Actor(UUID tenantId, UUID userId, String role, String name, String email, List<String> permittedActions) {
    public Actor(UUID tenantId, UUID userId, String role, String name, String email) {
        this(tenantId, userId, role, name, email, null);
    }

    public Actor {
        permittedActions = permittedActions == null ? null : List.copyOf(permittedActions);
    }
    private static final List<String> PRINT_ADMIN = List.of("PRINT_JOBS", "PRINT_TEST", "PRINT_RETRY", "PRINT_BILL",
            "REPRINT_KOT", "REPRINT_NC_KOT", "REPRINT_BILL");
    private static final List<String> ADMIN = List.of("DASHBOARD", "ORDER", "DISCOUNT", "BILL_MODIFY", "TRANSFER",
            "KITCHEN", "BILL", "CANCEL", "REPORT", "SETTINGS", "USERS", "PRINT",
            "INVENTORY", "INVENTORY_MANAGE", "INVENTORY_UPLOAD", "PURCHASE_VIEW", "PURCHASE_CREATE", "PURCHASE_EDIT", "PURCHASE_APPROVE", "PURCHASE_RECEIVE", "PURCHASE_RETURN", "SUPPLIER_MANAGE", "QR_REQUESTS");
    private static final Map<String, List<String>> PERMISSIONS = Map.of(
            "OWNER", java.util.stream.Stream.concat(withPrint(ADMIN).stream(), java.util.stream.Stream.of("TRANSFER_ITEMS","DAY_START","DAY_CLOSE","DAY_CORRECT","OPEN_BILL","BAR_VIEW","BAR_COUNTER","BAR_ISSUE","BAR_RECEIVE","BAR_CONSUME","BAR_CONFIRM","BAR_RETURN","BAR_WASTE","BAR_EDIT","BAR_REPORT","BAR_STOCK_IMPORT")).toList(), "MANAGER", withPrint(ADMIN),
            "CASHIER", List.of("DASHBOARD", "ORDER", "BILL", "PRINT", "PRINT_JOBS", "PRINT_BILL", "REPRINT_BILL"),
            "WAITER", List.of("ORDER", "TRANSFER", "PRINT", "PRINT_JOBS", "REPRINT_KOT", "REPRINT_NC_KOT", "QR_REQUESTS"),
            "KITCHEN", List.of("KITCHEN", "PRINT", "PRINT_JOBS", "REPRINT_KOT", "REPRINT_NC_KOT"),
            "ACCOUNTANT", List.of("DASHBOARD", "REPORT", "PRINT", "PRINT_JOBS", "PRINT_TEST", "PRINT_BILL", "REPRINT_BILL", "INVENTORY"));

    /** Actions an owner may grant to a branch login, independent of its display role. */
    private static final List<String> ASSIGNABLE_PERMISSIONS = java.util.stream.Stream.concat(
            PERMISSIONS.get("OWNER").stream(), PRINT_ADMIN.stream()).filter(permission -> !"PRINT".equals(permission)).distinct().toList();

    private static List<String> withPrint(List<String> base) {
        var result = new java.util.ArrayList<>(base);
        result.addAll(PRINT_ADMIN);
        return List.copyOf(result);
    }

    public static Actor current() {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication == null || !authentication.isAuthenticated()
                || !(authentication.getPrincipal() instanceof Actor actor)) {
            throw new ApiException(401, "Sign in to continue.");
        }
        return actor;
    }

    public static List<String> rolePermissions(String role) { return PERMISSIONS.getOrDefault(role, List.of()); }
    public static List<String> assignablePermissions() { return ASSIGNABLE_PERMISSIONS; }
    public List<String> permissions() {
        List<String> defaults = rolePermissions(role);
        if (permittedActions == null) return defaults;
        // A custom list is the owner's explicit grant set and may cross role defaults.
        // Ignore unknown values defensively in case old or manually edited rows exist.
        var result = new java.util.ArrayList<>(ASSIGNABLE_PERMISSIONS.stream().filter(permittedActions::contains).toList());
        // PURCHASE was the earlier bundled permission. Keep existing custom logins working
        // until an owner explicitly replaces it with the granular purchase permissions.
        if (permittedActions.contains("PURCHASE")) {
            for (String permission : List.of("PURCHASE_CREATE", "PURCHASE_RECEIVE", "PURCHASE_RETURN")) if (!result.contains(permission)) result.add(permission);
        }
        // PRINT is reserved for the paired local agent. It is intentionally not an
        // owner-editable permission; user-driven queue actions have specific grants.
        if (!"OWNER".equals(role) && defaults.contains("PRINT") && !result.contains("PRINT")) result.add("PRINT");
        return List.copyOf(result);
    }

    static List<String> storedPermissions(Object value) {
        return value instanceof List<?> values ? values.stream().map(String::valueOf).toList() : null;
    }
    public boolean can(String permission) {
        if (permissions().contains(permission)) return true;
        if ("PURCHASE".equals(permission)) return permissions().contains("PURCHASE_VIEW") || List.of("PURCHASE_CREATE", "PURCHASE_EDIT", "PURCHASE_APPROVE", "PURCHASE_RECEIVE", "PURCHASE_RETURN").stream().anyMatch(permissions()::contains);
        if ("PURCHASE_CREATE".equals(permission) || "PURCHASE_RECEIVE".equals(permission) || "PURCHASE_RETURN".equals(permission)) return permissions().contains("PURCHASE");
        return false;
    }
    public void require(String permission) {
        if (!can(permission)) throw new ApiException(403, "You do not have permission for this action.");
    }
}
