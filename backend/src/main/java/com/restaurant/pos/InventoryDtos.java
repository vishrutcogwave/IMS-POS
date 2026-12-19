package com.restaurant.pos;

import jakarta.validation.constraints.*;
import jakarta.validation.Valid;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

public final class InventoryDtos {
    private InventoryDtos() {}
    public record Item(@NotBlank @Size(max=140) String name, @NotBlank @Size(max=24) String baseUnit, boolean active, @Min(1) @Max(100000) Integer bottleMl, @Min(0) Integer minimumBottles) {}
    public record RecipeLine(@NotNull UUID inventoryItemId, @NotNull @DecimalMin(value="0.000001") BigDecimal quantity) {}
    public record Recipe(@NotNull UUID outletId, @NotNull UUID menuItemId, @NotNull List<@Valid RecipeLine> lines, boolean active) {}
    public record Adjustment(@NotNull UUID branchId, @NotNull UUID inventoryItemId, @NotNull @DecimalMin(value="0.000001") BigDecimal quantity,
                             @NotNull @Pattern(regexp="INCREASE|DECREASE") String direction, @NotBlank @Size(max=500) String reason,
                             @Pattern(regexp="OPENING|ADJUSTMENT|DAMAGE|EXPIRY|WASTAGE|LOSS|FOUND|COUNT_ADJUSTMENT") String movementType) {}
    public record OpeningStockLine(@NotBlank @Size(max=140) String name, @NotBlank @Size(max=24) String baseUnit,
                                   @NotNull @Digits(integer=12,fraction=6) @Positive BigDecimal quantity,
                                   @Digits(integer=10,fraction=4) @PositiveOrZero BigDecimal unitCost,
                                   @Min(1) @Max(100000) BigDecimal bottleMl,
                                   @Min(0) @Max(2147483647) BigDecimal minimumBottles,
                                   @Positive Integer rowNumber) {}
    public record OpeningStockImport(@NotNull UUID branchId, @Pattern(regexp="KITCHEN|MAIN_BAR") String area,
                                     @NotEmpty @Size(max=500) List<@NotNull @Valid OpeningStockLine> rows) {
        public boolean mainBar() { return "MAIN_BAR".equals(area); }
    }
    public record Consumption(@NotNull UUID outletId, @NotNull UUID menuItemId, @NotNull @Min(1) @Max(100000) Integer menuQuantity,
                              @Size(max=500) String note, Instant businessAt) {}
    public record ConsumptionEdit(@NotNull @Min(1) @Max(100000) Integer menuQuantity,
                                  @Size(max=500) String note, @NotBlank @Size(min=3,max=500) String reason) {}
    public record Undo(@NotBlank @Size(min=3,max=500) String reason) {}
    public record Supplier(@NotBlank @Size(max=160) String name, @Size(max=120) String contactName,
                           @Size(max=40) String phone, @Email @Size(max=254) String email,
                           @Size(max=80) String taxNumber, @Size(max=2000) String notes, boolean active) {}
    public record PurchaseLine(@NotNull UUID inventoryItemId, @NotNull @DecimalMin(value="0.000001") BigDecimal quantity,
                               @NotNull @DecimalMin(value="0.0") BigDecimal unitCost) {}
    public record Purchase(@NotNull UUID branchId, @NotNull UUID supplierId, @NotNull @NotEmpty List<@Valid PurchaseLine> lines,
                           @Size(max=2000) String notes) {}
    public record PurchaseEdit(@NotNull UUID supplierId, @NotNull @NotEmpty List<@Valid PurchaseLine> lines,
                              @Size(max=2000) String notes) {}
    public record ReceiveLine(@NotNull UUID purchaseLineId, @NotNull @DecimalMin(value="0.000001") BigDecimal quantity) {}
    public record Receive(@NotNull @NotEmpty List<@Valid ReceiveLine> lines, @Size(max=100) String reference, @Size(max=2000) String notes) {}
    public record PurchaseReturnLine(@NotNull UUID purchaseLineId, @NotNull @DecimalMin(value="0.000001") BigDecimal quantity) {}
    public record PurchaseReturn(@NotNull @NotEmpty List<@Valid PurchaseReturnLine> lines,
                                 @Size(max=100) String reference, @Size(max=2000) String notes) {}
}
