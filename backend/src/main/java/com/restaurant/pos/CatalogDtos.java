package com.restaurant.pos;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;

public final class CatalogDtos {
    private CatalogDtos() {}
    public record Business(@NotBlank @Size(max=160) String name,
            @NotNull @Size(max=2000) String receiptAddress, @NotNull @Size(max=80) String taxNumber,
            @NotNull @Size(max=40) String phone, @NotNull @Size(max=1000) String receiptFooter,
            Boolean roundOffEnabled, Boolean coverChargesEnabled) {
        public Business(String name,String receiptAddress,String taxNumber,String phone,String receiptFooter) {
            this(name,receiptAddress,taxNumber,phone,receiptFooter,null,null);
        }
    }
    public record Branch(@NotBlank @Size(max=120) String name, @NotNull @Size(max=2000) String address) {}
    public record PaymentMethod(@NotBlank @Size(max=60) String name) {}
    public record BranchPaymentMethods(@NotNull @Size(min=1,max=30) List<@NotBlank @Size(max=30) String> paymentMethods) {}
    public record Outlet(@NotNull UUID branchId, @NotBlank @Size(max=120) String name,
            @NotNull @Size(min=1,max=4) List<@NotNull @Pattern(regexp="DINE_IN|TAKEAWAY|DELIVERY|ROOM_SERVICE") String> serviceModes,
            @Size(max=30) List<@NotNull @Size(max=30) String> paymentMethods,
            @NotBlank @Pattern(regexp="[A-Z]{3}") String currency,
            @NotBlank @Size(max=80) String timezone) {}
    public record CreateUser(@NotBlank @Size(max=120) String name,
            @NotBlank @Email @Size(max=254) String email,
            @NotBlank @Size(min=8,max=72) String password,
            @NotNull @Pattern(regexp="OWNER|MANAGER|CASHIER|WAITER|KITCHEN|ACCOUNTANT") String role,
            @NotNull @Size(max=100) List<@NotNull UUID> outletIds, @Size(min=1,max=64) List<@NotBlank String> permissions,
            @DecimalMin("0") @DecimalMax("100") @Digits(integer=3,fraction=2) BigDecimal discountLimitPercent,
            @Pattern(regexp="PERCENT|AMOUNT") String discountLimitType,
            @DecimalMin("0") @DecimalMax("9999999999.99") @Digits(integer=10,fraction=2) BigDecimal discountLimitValue) {
        public CreateUser(String name,String email,String password,String role,List<UUID> outletIds,List<String> permissions) { this(name,email,password,role,outletIds,permissions,null,null,null); }
        public CreateUser(String name,String email,String password,String role,List<UUID> outletIds,List<String> permissions,BigDecimal discountLimitPercent) { this(name,email,password,role,outletIds,permissions,discountLimitPercent,null,null); }
    }
    public record UpdateUser(@NotBlank @Size(max=120) String name,
            @NotBlank @Email @Size(max=254) String email,
            @NotNull @Pattern(regexp="OWNER|MANAGER|CASHIER|WAITER|KITCHEN|ACCOUNTANT") String role,
            @NotNull @Size(max=100) List<@NotNull UUID> outletIds, @NotNull Boolean active, @Size(min=1,max=64) List<@NotBlank String> permissions,
            @DecimalMin("0") @DecimalMax("100") @Digits(integer=3,fraction=2) BigDecimal discountLimitPercent,
            @Pattern(regexp="PERCENT|AMOUNT") String discountLimitType,
            @DecimalMin("0") @DecimalMax("9999999999.99") @Digits(integer=10,fraction=2) BigDecimal discountLimitValue) {
        public UpdateUser(String name,String email,String role,List<UUID> outletIds,Boolean active,List<String> permissions) { this(name,email,role,outletIds,active,permissions,null,null,null); }
        public UpdateUser(String name,String email,String role,List<UUID> outletIds,Boolean active,List<String> permissions,BigDecimal discountLimitPercent) { this(name,email,role,outletIds,active,permissions,discountLimitPercent,null,null); }
    }
    public record PrintPolicy(@NotNull Boolean kotOnSend, @NotNull Boolean ncKotOnSend,
            @NotNull Boolean billBeforePayment, @NotNull Boolean receiptAfterSettlement) {}
    public record Group(@NotNull UUID outletId, @NotBlank @Size(max=100) String name) {}
    public record Category(@NotNull UUID outletId, @NotBlank @Size(max=100) String name,
            @NotBlank @Size(max=100) String department, @NotNull @Min(-10000) @Max(10000) Integer sortOrder, UUID groupId, Boolean available,
            @Size(min=1,max=100) List<@NotNull UUID> groupIds) {
        public Category(UUID outletId,String name,String department,Integer sortOrder,UUID groupId,Boolean available) {
            this(outletId,name,department,sortOrder,groupId,available,null);
        }
        public Category(UUID outletId, String name, String department, Integer sortOrder, UUID groupId) {
            this(outletId, name, department, sortOrder, groupId, null);
        }
        public Category(UUID outletId, String name, String department, Integer sortOrder) {
            this(outletId, name, department, sortOrder, null);
        }
    }
    public record Option(@NotBlank @Size(max=100) String name,
            @NotNull @DecimalMin("0.00") @DecimalMax("9999999999.99") @Digits(integer=10,fraction=2) BigDecimal price) {}
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties("vegetarian")
    public record Item(@NotNull UUID outletId, @NotNull UUID categoryId,
            @NotBlank @Size(max=140) String name, @NotNull @Size(max=4000) String description,
            @NotNull @DecimalMin("0.00") @DecimalMax("9999999999.99") @Digits(integer=10,fraction=2) BigDecimal price,
            @NotNull @DecimalMin("0.00") @DecimalMax("100.00") @Digits(integer=3,fraction=2) BigDecimal taxRate,
            @NotNull Boolean available,
            @NotNull @Size(max=30) List<@NotNull @Valid Option> variants,
            @NotNull @Size(max=30) List<@NotNull @Valid Option> modifiers, UUID unitId, UUID taxId,
            @Size(min=1,max=100) List<@NotNull UUID> categoryIds) {
        public Item(UUID outletId,UUID categoryId,String name,String description,BigDecimal price,BigDecimal taxRate,
                    Boolean available,List<Option> variants,List<Option> modifiers,UUID unitId,UUID taxId) {
            this(outletId,categoryId,name,description,price,taxRate,available,variants,modifiers,unitId,taxId,null);
        }
    }
    public record PriceChange(@NotNull UUID itemId,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal expectedPrice,
            @DecimalMin("0") @Digits(integer=10,fraction=2) BigDecimal price,
            Boolean expectedAvailable, Boolean available) {
        public PriceChange(UUID itemId,BigDecimal expectedPrice,BigDecimal price) {
            this(itemId,expectedPrice,price,null,null);
        }
    }
    public record OutletPrices(@NotNull UUID outletId,
            @NotNull @Size(min=1,max=200) List<@NotNull @Valid PriceChange> changes) {}
    public record Table(@NotNull UUID outletId, @NotBlank @Size(max=40) String name,
            @Size(max=80) String section, @NotNull @Min(1) @Max(100) Integer seats) {}
    public record TableImportRow(@NotBlank @Size(max=40) String name,
            @NotBlank @Size(max=80) String section, @NotNull @Min(1) @Max(100) Integer seats) {}
    public record TableImport(@NotNull UUID outletId,
            @NotNull @Size(min=1,max=500) List<@NotNull @Valid TableImportRow> rows) {}
    public record Printer(@NotNull UUID outletId, @NotBlank @Size(max=100) String name,
            @NotBlank @Pattern(regexp="[A-Za-z0-9][A-Za-z0-9_-]{0,99}") String deviceKey,
            @NotNull @Pattern(regexp="KOT|BILL|BOTH") String documentType,
            @NotNull Integer paperWidth, @NotNull @Min(1) @Max(5) Integer copies,
            @NotNull Boolean enabled, @NotNull Boolean isFallback, @NotNull Boolean isReceipt,
            @NotNull @Pattern(regexp="STANDARD|COMPACT") String template) {}
    public record WindowsPrinter(@NotBlank @Pattern(regexp="win-[a-f0-9]{32}") String alias,
            @NotBlank @Size(max=255) String name) {}
    public record WindowsKotRoute(@NotNull UUID categoryId,
            @NotBlank @Pattern(regexp="win-[a-f0-9]{32}") String alias) {}
    public record BranchWindowsRoutes(
            @NotBlank @Pattern(regexp="[a-f0-9]{32}") String pcId, boolean makeDefault,
            @NotNull @Valid WindowsPrinter defaultPrinter,
            @NotNull @Size(max=199) List<@NotNull @Valid WindowsPrinter> printers,
            @NotNull @Size(max=10000) List<@NotNull @Valid WindowsKotRoute> kot,
            @NotNull @Size(max=199) List<@NotBlank @Pattern(regexp="win-[a-f0-9]{32}") String> bills) {}
    public record WindowsRoutes(@NotNull UUID outletId,
            @NotBlank @Pattern(regexp="[a-f0-9]{32}") String pcId, boolean makeDefault,
            @NotNull @Size(min=1,max=200) List<@NotNull @Valid WindowsPrinter> printers,
            @NotNull @Size(max=200) List<@NotNull @Valid WindowsKotRoute> kot,
            @NotNull @Size(max=200) List<@NotBlank @Pattern(regexp="win-[a-f0-9]{32}") String> bills) {}
    public record Route(@NotNull UUID categoryId, @NotNull UUID printerId) {}
    public record Routes(@NotNull UUID outletId, @NotNull @Size(max=200) List<@NotNull @Valid Route> routes) {}
}
