package com.restaurant.pos;

import java.io.IOException;
import java.net.URI;
import java.sql.ResultSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

@Service
public class CustomerPageService {
    private static final int MAX_IMAGES = 7;
    private static final int MAX_BYTES = 10 * 1024 * 1024;
    private final TenantJdbc db;

    public CustomerPageService(TenantJdbc db) { this.db = db; }

    public Map<String,Object> get(Actor actor, UUID outletId) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> { db.outlet(actor, outletId); return content(actor.tenantId(), outletId); });
    }

    public Map<String,Object> saveLinks(Actor actor, UUID outletId, String instagramUrl, String facebookUrl, String whatsappUrl) {
        actor.require("SETTINGS");
        String instagram = normalizeUrl(instagramUrl, "instagram.com", "Instagram");
        String facebook = normalizeUrl(facebookUrl, "facebook.com", "Facebook");
        String whatsapp = normalizeWhatsAppUrl(whatsappUrl);
        return db.tx(actor, () -> {
            db.outlet(actor, outletId);
            db.update("""
                insert into customer_page_settings(tenant_id,outlet_id,instagram_url,facebook_url,whatsapp_url,updated_at)
                values(?,?,?,?,?,now()) on conflict(tenant_id,outlet_id) do update
                set instagram_url=excluded.instagram_url,facebook_url=excluded.facebook_url,whatsapp_url=excluded.whatsapp_url,updated_at=now()
                """, actor.tenantId(), outletId, instagram, facebook, whatsapp);
            db.audit(actor, outletId, "CUSTOMER_PAGE_LINKS_SAVE", "CUSTOMER_PAGE", outletId, "",
                Map.of("instagramConfigured", !instagram.isEmpty(), "facebookConfigured", !facebook.isEmpty(), "whatsappConfigured", !whatsapp.isEmpty()));
            return content(actor.tenantId(), outletId);
        });
    }

    public Map<String,Object> addImage(Actor actor, UUID outletId, MultipartFile file) {
        actor.require("SETTINGS");
        if (file == null || file.isEmpty()) throw new ApiException(400, "Choose an image file.");
        if (file.getSize() >= MAX_BYTES) throw new ApiException(413, "Each customer page image must be smaller than 10 MB.");
        byte[] bytes;
        try { bytes = file.getBytes(); }
        catch (IOException error) { throw new ApiException(400, "The image upload could not be read."); }
        String contentType = MenuImageService.verifyImage(bytes);
        MenuImageService.verifyDimensions(bytes);
        return db.tx(actor, () -> {
            db.outlet(actor, outletId);
            db.one("select id from outlets where tenant_id=? and id=? for update", actor.tenantId(), outletId);
            int count = db.jdbc().queryForObject("select count(*) from customer_page_images where tenant_id=? and outlet_id=?", Integer.class, actor.tenantId(), outletId);
            if (count >= MAX_IMAGES) throw new ApiException(409, "A customer menu can show up to seven images. Remove one before adding another.");
            int position = db.jdbc().queryForObject("select coalesce(max(sort_order)+1,0) from customer_page_images where tenant_id=? and outlet_id=?", Integer.class, actor.tenantId(), outletId);
            UUID id = UUID.randomUUID();
            db.update("insert into customer_page_images(id,tenant_id,outlet_id,sort_order,content_type,size_bytes,image_data) values(?,?,?,?,?,?,?)",
                id, actor.tenantId(), outletId, position, contentType, bytes.length, bytes);
            db.audit(actor, outletId, "CUSTOMER_PAGE_IMAGE_ADD", "CUSTOMER_PAGE_IMAGE", id, "", Map.of("sortOrder", position, "contentType", contentType, "sizeBytes", bytes.length));
            return content(actor.tenantId(), outletId);
        });
    }

    public Map<String,Object> removeImage(Actor actor, UUID outletId, UUID imageId) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            db.outlet(actor, outletId);
            db.one("select id from outlets where tenant_id=? and id=? for update", actor.tenantId(), outletId);
            int deleted = db.update("delete from customer_page_images where tenant_id=? and outlet_id=? and id=?", actor.tenantId(), outletId, imageId);
            if (deleted == 0) throw new ApiException(404, "Customer page image not found.");
            compact(actor.tenantId(), outletId);
            db.audit(actor, outletId, "CUSTOMER_PAGE_IMAGE_REMOVE", "CUSTOMER_PAGE_IMAGE", imageId, "", Map.of());
            return content(actor.tenantId(), outletId);
        });
    }

    public Map<String,Object> reorder(Actor actor, UUID outletId, List<UUID> imageIds) {
        actor.require("SETTINGS");
        if (imageIds == null || imageIds.size() > MAX_IMAGES || imageIds.stream().distinct().count() != imageIds.size())
            throw new ApiException(422, "Choose a valid image order.");
        return db.tx(actor, () -> {
            db.outlet(actor, outletId);
            db.one("select id from outlets where tenant_id=? and id=? for update", actor.tenantId(), outletId);
            List<UUID> existing = db.jdbc().query("select id from customer_page_images where tenant_id=? and outlet_id=? order by sort_order",
                (rs, row) -> rs.getObject(1, UUID.class), actor.tenantId(), outletId);
            if (existing.size() != imageIds.size() || !existing.containsAll(imageIds)) throw new ApiException(409, "The image list changed. Refresh and try again.");
            db.update("update customer_page_images set sort_order=sort_order+10 where tenant_id=? and outlet_id=?", actor.tenantId(), outletId);
            for (int i=0;i<imageIds.size();i++) db.update("update customer_page_images set sort_order=?,updated_at=now() where tenant_id=? and outlet_id=? and id=?", i, actor.tenantId(), outletId, imageIds.get(i));
            db.audit(actor, outletId, "CUSTOMER_PAGE_IMAGE_REORDER", "CUSTOMER_PAGE", outletId, "", Map.of("imageIds", imageIds));
            return content(actor.tenantId(), outletId);
        });
    }

    public MenuImageService.Image readPublicImage(UUID tenantId, UUID outletId, UUID imageId) {
        return db.asTenant(tenantId, () -> {
            var rows = db.jdbc().query("select content_type,image_data,size_bytes from customer_page_images where tenant_id=? and outlet_id=? and id=?",
                (ResultSet rs, int row) -> new MenuImageService.Image(rs.getString("content_type"), rs.getBytes("image_data"), rs.getInt("size_bytes")), tenantId, outletId, imageId);
            return rows.isEmpty() ? null : rows.getFirst();
        });
    }

    public MenuImageService.Image readStaffImage(Actor actor, UUID outletId, UUID imageId) {
        actor.require("SETTINGS");
        return db.tx(actor, () -> {
            db.outlet(actor, outletId);
            var rows = db.jdbc().query("select content_type,image_data,size_bytes from customer_page_images where tenant_id=? and outlet_id=? and id=?",
                (ResultSet rs, int row) -> new MenuImageService.Image(rs.getString("content_type"), rs.getBytes("image_data"), rs.getInt("size_bytes")), actor.tenantId(), outletId, imageId);
            return rows.isEmpty() ? null : rows.getFirst();
        });
    }

    public Map<String,Object> publicContent(UUID tenantId, UUID outletId) {
        return db.asTenant(tenantId, () -> content(tenantId, outletId));
    }

    private Map<String,Object> content(UUID tenantId, UUID outletId) {
        var settings = db.list("select instagram_url,facebook_url,whatsapp_url from customer_page_settings where tenant_id=? and outlet_id=?", tenantId, outletId);
        String instagram = settings.isEmpty() ? "" : String.valueOf(settings.getFirst().get("instagram_url"));
        String facebook = settings.isEmpty() ? "" : String.valueOf(settings.getFirst().get("facebook_url"));
        String whatsapp = settings.isEmpty() ? "" : String.valueOf(settings.getFirst().get("whatsapp_url"));
        List<Map<String,Object>> images = db.list("select id,sort_order,content_type,size_bytes from customer_page_images where tenant_id=? and outlet_id=? order by sort_order,id", tenantId, outletId);
        return Map.of("instagramUrl", instagram, "facebookUrl", facebook, "whatsappUrl", whatsapp, "images", images);
    }

    private void compact(UUID tenantId, UUID outletId) {
        List<UUID> ordered = db.jdbc().query("select id from customer_page_images where tenant_id=? and outlet_id=? order by sort_order",
            (rs, row) -> rs.getObject(1, UUID.class), tenantId, outletId);
        db.update("update customer_page_images set sort_order=sort_order+10 where tenant_id=? and outlet_id=?", tenantId, outletId);
        for (int i=0;i<ordered.size();i++) db.update("update customer_page_images set sort_order=? where tenant_id=? and outlet_id=? and id=?", i, tenantId, outletId, ordered.get(i));
    }

    private static String normalizeUrl(String raw, String domain, String label) {
        String value = raw == null ? "" : raw.strip();
        if (value.isEmpty()) return "";
        if (value.length() > 500) throw new ApiException(422, label + " URL must be 500 characters or fewer.");
        URI uri;
        try {
            uri = URI.create(value);
        } catch (IllegalArgumentException error) {
            throw new ApiException(422, "Enter a valid " + label + " URL.");
        }
        String host = uri.getHost();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || host == null || !(host.equalsIgnoreCase(domain) || host.toLowerCase(Locale.ROOT).endsWith("." + domain)) || uri.getUserInfo() != null)
            throw new ApiException(422, "Enter a secure " + label + " URL from " + domain + ".");
        return uri.toASCIIString();
    }

    private static String normalizeWhatsAppUrl(String raw) {
        String value = raw == null ? "" : raw.strip();
        if (value.isEmpty()) return "";
        if (value.length() > 500) throw new ApiException(422, "WhatsApp URL must be 500 characters or fewer.");
        URI uri;
        try { uri = URI.create(value); }
        catch (IllegalArgumentException error) { throw new ApiException(422, "Enter a valid WhatsApp URL."); }
        String host = uri.getHost();
        boolean allowedHost = host != null && switch (host.toLowerCase(Locale.ROOT)) {
            case "wa.me", "whatsapp.com", "www.whatsapp.com", "api.whatsapp.com" -> true;
            default -> false;
        };
        if (!"https".equalsIgnoreCase(uri.getScheme()) || !allowedHost || uri.getUserInfo() != null)
            throw new ApiException(422, "Enter a secure WhatsApp link from wa.me or whatsapp.com.");
        return uri.toASCIIString();
    }
}
