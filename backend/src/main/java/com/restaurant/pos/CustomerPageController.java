package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/settings/customer-page")
public class CustomerPageController {
    private final CustomerPageService pages;

    public CustomerPageController(CustomerPageService pages) { this.pages = pages; }

    record Links(@Size(max=500) String instagramUrl, @Size(max=500) String facebookUrl, @Size(max=500) String whatsappUrl) {}
    record ImageOrder(@NotNull @Size(max=5) List<@NotNull UUID> imageIds) {}

    @GetMapping
    Map<String,Object> get(@RequestParam UUID outletId) { return pages.get(Actor.current(), outletId); }

    @GetMapping("/images/{imageId}")
    org.springframework.http.ResponseEntity<byte[]> image(@RequestParam UUID outletId, @PathVariable UUID imageId) {
        return MenuImageController.response(pages.readStaffImage(Actor.current(), outletId, imageId));
    }

    @PutMapping
    Map<String,Object> saveLinks(@RequestParam UUID outletId, @Valid @RequestBody Links links) {
        return pages.saveLinks(Actor.current(), outletId, links.instagramUrl(), links.facebookUrl(), links.whatsappUrl());
    }

    @PostMapping(value="/images", consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    Map<String,Object> addImage(@RequestParam UUID outletId, @RequestPart("file") MultipartFile file) {
        return pages.addImage(Actor.current(), outletId, file);
    }

    @DeleteMapping("/images/{imageId}")
    Map<String,Object> removeImage(@RequestParam UUID outletId, @PathVariable UUID imageId) {
        return pages.removeImage(Actor.current(), outletId, imageId);
    }

    @PutMapping("/images/order")
    Map<String,Object> reorder(@RequestParam UUID outletId, @Valid @RequestBody ImageOrder order) {
        return pages.reorder(Actor.current(), outletId, order.imageIds());
    }

}
