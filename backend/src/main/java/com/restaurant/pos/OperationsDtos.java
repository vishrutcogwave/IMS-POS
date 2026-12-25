package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;

public final class OperationsDtos {
    private OperationsDtos() {}

    public record OpenCategoryItem(@NotNull @Min(0) Integer version,
            @NotNull UUID groupId, @NotNull UUID categoryId,
            @NotBlank @Size(max=160) @Pattern(regexp="[^\\p{Cc}]+") String name,
            @NotNull @DecimalMin("0.01") @Digits(integer=7,fraction=2) BigDecimal rate,
            UUID taxId, @NotNull @Min(1) @Max(999) Integer quantity, @Size(max=2000) String notes) {}

    public record CreateOrder(@NotNull UUID outletId, @NotBlank @Pattern(regexp="DINE_IN|TAKEAWAY|DELIVERY|ROOM_SERVICE") String serviceMode,
            UUID tableId, @NotNull @Min(1) @Max(100) Integer covers, @Size(max=2000) String notes, @Size(max=120) String customerName, @Size(max=120) String waiterName, UUID stewardId, Boolean newTableOrder) {}
    public record AddItem(@NotNull @Min(0) Integer version, @NotNull UUID menuItemId, @NotNull @Min(1) @Max(999) Integer quantity,
            @Size(max=100) String variant, @Size(max=50) List<@NotBlank @Size(max=100) String> modifiers, @Size(max=2000) String notes, UUID categoryId, UUID groupId) {
        public AddItem(Integer version,UUID menuItemId,Integer quantity,String variant,List<String> modifiers,String notes,UUID categoryId) {
            this(version,menuItemId,quantity,variant,modifiers,notes,categoryId,null);
        }
        public AddItem(Integer version,UUID menuItemId,Integer quantity,String variant,List<String> modifiers,String notes) {
            this(version,menuItemId,quantity,variant,modifiers,notes,null);
        }
    }
    public record EditOrder(@NotNull @Min(0) Integer version, @Size(max=2000) String notes, @Size(max=120) String customerName,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal discount) {}
    public record EditItem(@NotNull @Min(0) Integer version, @NotNull @Min(1) @Max(999) Integer quantity, @Size(max=2000) String notes) {}
    public record Version(@NotNull @Min(0) Integer version) {}
    public record SendKot(@NotNull @Min(0) Integer version, UUID ncDepartmentId, @Size(max=500) String ncReason) {}
    public record VoidKotItems(@NotNull @Min(0) Integer version, UUID orderId, @NotEmpty List<@NotNull UUID> orderItemIds,
            @NotNull @Min(1) Integer quantity, @NotBlank @Size(max=2000) String reason) {}
    public record RemoveItem(@NotNull @Min(0) Integer version, @Size(max=2000) String reason, @Min(1) @Max(999) Integer quantity) {}
    public record Cancel(@NotNull @Min(0) Integer version, @NotBlank @Size(max=2000) String reason) {}
    public record ReopenBillForEdit(@NotNull @Min(0) Integer version, @NotBlank @Size(max=2000) String reason) {}
    public record Reason(@NotBlank @Size(max=2000) String reason) {}
    public record Transfer(@NotNull @Min(0) Integer version, @NotNull UUID tableId, @NotBlank @Size(max=2000) String reason) {}
    public record ItemTransfer(@NotNull @Min(0) Integer version, @NotNull UUID tableId,
            UUID destinationOrderId, @Min(0) Integer destinationVersion,
            @NotEmpty @Size(max=500) List<@NotNull @Valid BillPart> items,
            @NotBlank @Size(min=3,max=500) String reason, boolean printSlip) {}
    public record BillPart(@NotNull UUID itemId, @NotNull @Min(1) @Max(999) Integer quantity) {}
    public record BillGroup(@NotEmpty @Size(max=500) List<@NotNull @Valid BillPart> items) {}
    public record ExtraCharge(@NotNull UUID masterId) {}
    public record ManualLine(@NotBlank @Size(max=160) @Pattern(regexp="[^\\p{Cc}]+") String name,
            @NotNull @Min(1) @Max(999) Integer quantity,
            @NotNull @DecimalMin("0.01") @Digits(integer=7,fraction=2) BigDecimal rate, UUID taxId) {}
    public record OpenBill(@NotNull UUID outletId, @Size(max=120) String customerName,
            @Pattern(regexp="[0-9 +()-]{0,40}") String customerPhone,
            @NotEmpty @Size(max=100) List<@NotNull @Valid ManualLine> items,
            @Pattern(regexp="AMOUNT|PERCENT") String discountType,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal discountValue,
            @Size(max=20) List<@NotNull @Valid ExtraCharge> extraCharges) {}
    public record CreateBills(@NotNull @Min(0) Integer version, @Size(min=1,max=100) List<@NotNull @Valid BillGroup> groups, boolean ncBill,
            @Pattern(regexp="AMOUNT|PERCENT") String discountType,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal discountValue,
            @Size(max=20) List<@NotNull @Valid ExtraCharge> extraCharges) {
        public CreateBills(Integer version, List<BillGroup> groups) { this(version,groups,false,"AMOUNT",null,List.of()); }
    }
    public record Payment(@NotBlank @Size(max=30) String method, @NotNull @DecimalMin(value="0",inclusive=false) @Digits(integer=10,fraction=2) BigDecimal amount,
            @Size(max=160) String reference) {}
    public record SaveAndReprint(@NotNull @Min(0) Integer version,
            @NotNull @Pattern(regexp="AMOUNT|PERCENT") String discountType,
            @NotNull @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal discountValue,
            @NotNull @Size(max=20) List<@NotNull @Valid ExtraCharge> extraCharges,
            @NotNull @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal expectedTotal) {}
    public record CoverUse(@NotBlank @Size(max=32) String code,
            @NotNull @Positive @Digits(integer=10,fraction=2) BigDecimal amount) {}
    public record Settle(@NotNull @Min(0) Integer version, @NotNull @Size(max=20) List<@NotNull @Valid Payment> payments,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal cashTendered,
            @Pattern(regexp="AMOUNT|PERCENT") String discountType,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal discountValue,
            @Size(max=20) List<@NotNull @Valid ExtraCharge> extraCharges,
            @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @Size(max=32) String coverPassCode,
            @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal coverPassAmount,
            @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
            @Size(min=1,max=20) List<@NotNull @Valid CoverUse> coverPasses) {
        public Settle(Integer version,List<Payment> payments,BigDecimal cashTendered) { this(version,payments,cashTendered,null,null,null,null,null,null); }
    }
    public record CorrectPayment(@NotNull @Valid Settle payment, @NotBlank @Size(max=500) String reason) {}
    public record ReverseBill(@NotNull @Min(0) Integer version, @NotBlank @Size(max=500) String reason,
            @Size(max=160) String refundReference, boolean reopen) {}
    public record ModifyBill(@NotNull @Min(0) Integer version, @NotBlank @Size(max=2000) String reason,
            @NotNull @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal discount) {}
    public record BillLineEdit(UUID billItemId, @NotNull UUID menuItemId, @NotNull @Min(1) @Max(999) Integer quantity,
            @Size(max=100) String variant, @Size(max=50) List<@NotBlank @Size(max=100) String> modifiers, UUID categoryId, UUID groupId) {
        public BillLineEdit(UUID billItemId,UUID menuItemId,Integer quantity,String variant,List<String> modifiers) { this(billItemId,menuItemId,quantity,variant,modifiers,null,null); }
        public BillLineEdit(UUID billItemId,UUID menuItemId,Integer quantity,String variant,List<String> modifiers,UUID categoryId) { this(billItemId,menuItemId,quantity,variant,modifiers,categoryId,null); }
    }
    public record ModifyBillItems(@NotNull @Min(0) Integer version, @NotBlank @Size(max=2000) String reason,
            @Size(min=1,max=500) List<@NotNull @Valid BillLineEdit> items,
            @Size(min=1,max=100) List<@NotNull @Valid ManualLine> manualItems) {}
    public record BillAdjustment(@NotNull @Min(0) Integer version, @NotBlank @Size(max=500) String reason,
            @NotBlank @Size(max=30) String method, @Size(max=160) String reference, boolean confirmed) {}
    public record KotStatus(@NotBlank @Pattern(regexp="PREPARING|READY|SERVED") String status) {}
    public record PreviewItem(@NotNull UUID menuItemId, @NotNull @Min(1) @Max(999) Integer quantity, UUID categoryId) {
        public PreviewItem(UUID menuItemId,Integer quantity) { this(menuItemId,quantity,null); }
    }
    public record Preview(@NotNull UUID outletId, @NotEmpty @Size(max=500) List<@NotNull @Valid PreviewItem> items) {}
    public record Claim(@NotNull UUID outletId, @NotEmpty @Size(max=200) List<@NotBlank @Pattern(regexp="[A-Za-z0-9][A-Za-z0-9_.-]{0,99}") String> deviceKeys) {}
    public record Ack(@NotNull UUID claimToken, @NotBlank @Pattern(regexp="PRINTED|FAILED|UNCERTAIN") String status, @Size(max=2000) String error) {}
}
