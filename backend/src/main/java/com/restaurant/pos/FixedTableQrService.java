package com.restaurant.pos;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/** Provisions a recoverable table link once, without rotating existing links. */
@Service
public class FixedTableQrService {
    private final TenantJdbc db;
    private final QrTokenCipher cipher;
    private final String origin;

    public FixedTableQrService(TenantJdbc db, QrTokenCipher cipher, @Value("${app.origin}") String origin) {
        this.db = db;
        this.cipher = cipher;
        this.origin = origin.replaceAll("/$", "");
    }

    // Called inside the tenant transaction. Table locking serializes provisioning and rotation.
    public String ensure(Actor actor, UUID outlet, UUID table) {
        db.one("select id from restaurant_tables where tenant_id=? and outlet_id=? and id=? for update",
                actor.tenantId(), outlet, table);
        List<Map<String,Object>> codes = db.list(
                "select id,active from table_qr_codes where tenant_id=? and outlet_id=? and table_id=?",
                actor.tenantId(), outlet, table);
        UUID code;
        if (codes.isEmpty()) {
            code = UUID.randomUUID();
            db.update("insert into table_qr_codes(id,tenant_id,outlet_id,table_id,created_by) values(?,?,?,?,?)",
                    code, actor.tenantId(), outlet, table, actor.userId());
        } else {
            // An explicitly disabled table must never be silently reactivated.
            if (!Boolean.TRUE.equals(codes.get(0).get("active"))) return null;
            code = UUID.fromString(String.valueOf(codes.get(0).get("id")));
        }
        List<Map<String,Object>> links = db.list("""
                select token_ciphertext from qr_public_links
                where tenant_id=? and qr_id=? and active and token_ciphertext is not null
                order by created_at desc limit 1
                """, actor.tenantId(), code);
        if (!links.isEmpty()) {
            if (!(links.get(0).get("token_ciphertext") instanceof byte[] stored))
                throw new ApiException(409, "The fixed table QR could not be retrieved.");
            return origin + "/q/" + cipher.decrypt(stored);
        }
        String token = AuthService.randomToken();
        byte[] encrypted = cipher.encrypt(token);
        // Older printed links may only have a hash. Keep them active when adding a recoverable link.
        db.update("insert into qr_public_links(token_hash,tenant_id,qr_id,token_ciphertext) values(?,?,?,?)",
                AuthService.sha256(token), actor.tenantId(), code, encrypted);
        return origin + "/q/" + token;
    }

    public void onTableCreated(Actor actor, UUID outlet, UUID table) {
        if (!cipher.configured()) return;
        if (Boolean.TRUE.equals(db.one("select qr_ordering_enabled from tenants where id=?", actor.tenantId()).get("qr_ordering_enabled")))
            ensure(actor, outlet, table);
    }
}
