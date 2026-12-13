package com.restaurant.pos;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.sql.ResultSet;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

@Service
public class MenuImageService {
    static final int MAX_BYTES = 10 * 1024 * 1024;
    private static final long MAX_PIXELS = 40_000_000L;
    private final TenantJdbc db;

    public MenuImageService(TenantJdbc db) { this.db = db; }

    public Map<String,Object> save(Actor actor, UUID outletId, String entityType, UUID entityId, MultipartFile file) {
        actor.require("SETTINGS");
        String type = normalizeType(entityType);
        if (file == null || file.isEmpty()) throw new ApiException(400,"Choose an image file.");
        if (file.getSize() >= MAX_BYTES) throw new ApiException(413,"Each menu image must be smaller than 10 MB.");
        byte[] bytes;
        try { bytes = file.getBytes(); }
        catch (IOException error) { throw new ApiException(400,"The image upload could not be read."); }
        String contentType = verifyImage(bytes);
        verifyDimensions(bytes);
        return db.tx(actor,()->{
            db.outlet(actor,outletId);
            ensureEntity(actor.tenantId(),outletId,type,entityId);
            db.update("""
                insert into menu_images(tenant_id,outlet_id,entity_type,entity_id,content_type,size_bytes,image_data,updated_at)
                values(?,?,?,?,?,?,?,now())
                on conflict(tenant_id,outlet_id,entity_type,entity_id) do update set
                  content_type=excluded.content_type,size_bytes=excluded.size_bytes,image_data=excluded.image_data,updated_at=now()
                """,actor.tenantId(),outletId,type,entityId,contentType,bytes.length,bytes);
            db.audit(actor,outletId,"MENU_IMAGE_SAVE",type,entityId,"",Map.of("contentType",contentType,"sizeBytes",bytes.length));
            return Map.of("ok",true,"entityType",type,"entityId",entityId,"contentType",contentType,"sizeBytes",bytes.length);
        });
    }

    public Map<String,Object> remove(Actor actor, UUID outletId, String entityType, UUID entityId) {
        actor.require("SETTINGS");
        String type=normalizeType(entityType);
        return db.tx(actor,()->{
            db.outlet(actor,outletId);
            ensureEntity(actor.tenantId(),outletId,type,entityId);
            int deleted=db.update("delete from menu_images where tenant_id=? and outlet_id=? and entity_type=? and entity_id=?",actor.tenantId(),outletId,type,entityId);
            if(deleted==0) throw new ApiException(404,"This menu image was not found.");
            db.audit(actor,outletId,"MENU_IMAGE_REMOVE",type,entityId,"",Map.of());
            return Map.of("ok",true);
        });
    }

    public Image readStaff(Actor actor, UUID outletId, String entityType, UUID entityId) {
        if(!actor.can("ORDER") && !actor.can("SETTINGS")) throw new ApiException(403,"You do not have permission to view menu images.");
        String type=normalizeType(entityType);
        return db.tx(actor,()->{ db.outlet(actor,outletId); return read(actor.tenantId(),outletId,type,entityId); });
    }

    public Image readPublic(UUID tenantId, UUID outletId, String entityType, UUID entityId) {
        String type=normalizeType(entityType);
        return db.asTenant(tenantId,()->read(tenantId,outletId,type,entityId));
    }

    private Image read(UUID tenantId,UUID outletId,String type,UUID entityId) {
        var rows=db.jdbc().query("select content_type,image_data,size_bytes from menu_images where tenant_id=? and outlet_id=? and entity_type=? and entity_id=?",
            (ResultSet rs,int row)->new Image(rs.getString("content_type"),rs.getBytes("image_data"),rs.getInt("size_bytes")),
            tenantId,outletId,type,entityId);
        return rows.isEmpty()?null:rows.getFirst();
    }

    private void ensureEntity(UUID tenant,UUID outlet,String type,UUID id) {
        String table=type.equals("ITEM")?"menu_items":"categories";
        db.one("select id from "+table+" where tenant_id=? and outlet_id=? and id=?",tenant,outlet,id);
    }

    private static String normalizeType(String type) {
        if(type==null) throw new ApiException(400,"Choose an item or category image.");
        return switch(type.toUpperCase(java.util.Locale.ROOT)) { case "ITEM","CATEGORY" -> type.toUpperCase(java.util.Locale.ROOT); default -> throw new ApiException(400,"Choose an item or category image."); };
    }

    static String verifyImage(byte[] bytes) {
        if(bytes.length<12) throw new ApiException(415,"Use a valid PNG or JPEG image.");
        boolean png=(bytes[0]&255)==0x89&&bytes[1]=='P'&&bytes[2]=='N'&&bytes[3]=='G'&&bytes[4]==13&&bytes[5]==10&&bytes[6]==26&&bytes[7]==10;
        boolean jpeg=(bytes[0]&255)==0xff&&(bytes[1]&255)==0xd8&&(bytes[2]&255)==0xff;
        if(png) return "image/png";
        if(jpeg) return "image/jpeg";
        throw new ApiException(415,"Use a PNG or JPEG image. Other file types are not accepted.");
    }

    static void verifyDimensions(byte[] bytes) {
        try(ImageInputStream stream=ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            if(stream==null) throw new ApiException(415,"The selected file is not a valid image.");
            Iterator<ImageReader> readers=ImageIO.getImageReaders(stream);
            if(!readers.hasNext()) throw new ApiException(415,"The selected file is not a valid PNG or JPEG image.");
            ImageReader reader=readers.next();
            try {
                reader.setInput(stream,true,true);
                int width=reader.getWidth(0),height=reader.getHeight(0);
                if(width<1||height<1||(long)width*height>MAX_PIXELS) throw new ApiException(422,"Menu images must be 40 megapixels or smaller.");
            } finally { reader.dispose(); }
        } catch(IOException error) { throw new ApiException(415,"The selected file is not a valid PNG or JPEG image."); }
    }

    public record Image(String contentType,byte[] data,int sizeBytes) {}
}
