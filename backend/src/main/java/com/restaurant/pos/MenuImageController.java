package com.restaurant.pos;

import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api")
public class MenuImageController {
    private final MenuImageService images;
    public MenuImageController(MenuImageService images) { this.images=images; }

    @PutMapping(value="/settings/menu-images/{type}/{id}",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String,Object> save(@PathVariable String type,@PathVariable UUID id,@RequestParam UUID outletId,
            @RequestPart("file") MultipartFile file) {
        return images.save(Actor.current(),outletId,type,id,file);
    }

    @DeleteMapping("/settings/menu-images/{type}/{id}")
    public Map<String,Object> remove(@PathVariable String type,@PathVariable UUID id,@RequestParam UUID outletId) {
        return images.remove(Actor.current(),outletId,type,id);
    }

    @GetMapping("/menu-images/{type}/{id}")
    public ResponseEntity<byte[]> staffImage(@PathVariable String type,@PathVariable UUID id,@RequestParam UUID outletId) {
        return response(images.readStaff(Actor.current(),outletId,type,id));
    }

    static ResponseEntity<byte[]> response(MenuImageService.Image image) {
        if(image==null) throw new ApiException(404,"Menu image not found.");
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(image.contentType()))
            .header(HttpHeaders.CONTENT_LENGTH,String.valueOf(image.sizeBytes()))
            .header("X-Content-Type-Options","nosniff")
            .cacheControl(CacheControl.maxAge(Duration.ofMinutes(5)).cachePrivate())
            .body(image.data());
    }
}
