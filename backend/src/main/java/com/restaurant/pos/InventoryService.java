package com.restaurant.pos;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.stereotype.Service;

/** Separate stock and purchasing workflows. This service never writes POS order, KOT, bill or payment data. */
@Service
public class InventoryService {
    private final TenantJdbc db;
    public InventoryService(TenantJdbc db) { this.db = db; }

    public void requireEnabled(Actor a) {
        Object enabled=db.one("select inventory_enabled from tenants where id=?",a.tenantId()).get("inventory_enabled");
        if(!Boolean.TRUE.equals(enabled)) throw new ApiException(403,"Inventory, purchasing and consumption are not enabled for this restaurant. Contact the platform administrator.");
    }

    public void requireBranch(Actor a, UUID branchId) {
        db.one("select b.id from branches b where b.tenant_id=? and b.id=? and (?='OWNER' or exists (select 1 from outlets o join user_outlets u on u.tenant_id=o.tenant_id and u.outlet_id=o.id where o.tenant_id=b.tenant_id and o.branch_id=b.id and u.user_id=?))",a.tenantId(),branchId,a.role(),a.userId());
    }

    public void requirePurchaseBranch(Actor a, UUID purchaseId) {
        UUID branch=UUID.fromString(String.valueOf(db.one("select branch_id from inventory_purchase_orders where tenant_id=? and id=?",a.tenantId(),purchaseId).get("branch_id")));
        requireBranch(a,branch);
        a.require(isBarPurchase(a,purchaseId)?"BAR_VIEW":"INVENTORY");
    }

    private boolean isBarPurchase(Actor a, UUID id) {
        return Boolean.TRUE.equals(db.jdbc().queryForObject("""
            select exists(select 1 from inventory_purchase_order_lines l join inventory_items i
            on i.tenant_id=l.tenant_id and i.id=l.inventory_item_id
            where l.tenant_id=? and l.purchase_order_id=? and i.bottle_ml is not null)
            """,Boolean.class,a.tenantId(),id));
    }

    void requireStore(Actor a) {
        if(!a.can("INVENTORY")) a.require("BAR_VIEW");
    }

    void requireItemArea(Actor a, UUID item) {
        var row=db.one("select bottle_ml from inventory_items where tenant_id=? and id=?",a.tenantId(),item);
        a.require(row.get("bottle_ml")==null?"INVENTORY":"BAR_VIEW");
    }

    public Map<String,Object> list(Actor a, UUID branchId) {
        requireStore(a);
        return db.tx(a, () -> {
            requireEnabled(a);
            requireBranch(a,branchId); UUID location = location(a, branchId);
            return Map.of("items", db.list("select i.id,i.name,i.base_unit,i.active,i.bottle_ml,i.minimum_bottles,count(m.id)>0 has_history,coalesce(sum(m.quantity_delta),0) stock from inventory_items i left join inventory_movements m on m.tenant_id=i.tenant_id and m.inventory_item_id=i.id and m.location_id=? where i.tenant_id=? and ((i.bottle_ml is null and ?) or (i.bottle_ml is not null and ?)) group by i.id,i.name,i.base_unit,i.active,i.bottle_ml,i.minimum_bottles order by i.name", location,a.tenantId(),a.can("INVENTORY"),a.can("BAR_VIEW")),
                    "locationId", location.toString(), "branchId", branchId.toString());
        });
    }

    public Map<String,Object> saveItem(Actor a, UUID id, InventoryDtos.Item in) {
        a.require("INVENTORY_MANAGE");
        a.require(in.bottleMl()==null?"INVENTORY":"BAR_VIEW");
        return db.tx(a, () -> {
            requireEnabled(a);
            UUID itemId=id; boolean creating=itemId==null;
            String name = in.name().strip(), unit = in.baseUnit().strip();
            lockInventoryName(a,name);
            if(in.bottleMl()!=null) {
                a.require("BAR_VIEW");
                if(!"bottle".equals(unit)) throw new ApiException(422,"Use bottle as the bar stock unit.");
            }
            int minimum=in.minimumBottles()==null?0:in.minimumBottles();
            if (creating) {
                if(Boolean.TRUE.equals(db.jdbc().queryForObject("select exists(select 1 from inventory_items where tenant_id=? and lower(name)=lower(?))",Boolean.class,a.tenantId(),name)))
                    throw new ApiException(409,"An inventory item with this name already exists. Refresh the stock list and select the existing item.");
                itemId = UUID.randomUUID(); db.update("insert into inventory_items(tenant_id,id,name,base_unit,active,bottle_ml,minimum_bottles) values(?,?,?,?,?,?,?)",a.tenantId(),itemId,name,unit,in.active(),in.bottleMl(),minimum);
            } else {
                var existing=db.one("select id,base_unit,bottle_ml from inventory_items where tenant_id=? and id=? for update",a.tenantId(),itemId);
                if(Boolean.TRUE.equals(db.jdbc().queryForObject("select exists(select 1 from inventory_items where tenant_id=? and lower(name)=lower(?) and id<>?)",Boolean.class,a.tenantId(),name,itemId)))
                    throw new ApiException(409,"An inventory item with this name already exists. Refresh the stock list and choose another name.");
                if(!Objects.equals(existing.get("bottle_ml"),in.bottleMl())) throw new ApiException(409,"Store type and bottle size are fixed. Create a separate item for a different capacity.");
                if(!unit.equalsIgnoreCase(String.valueOf(existing.get("base_unit")))&&db.jdbc().queryForObject("select exists(select 1 from inventory_movements where tenant_id=? and inventory_item_id=? union all select 1 from inventory_recipe_lines where tenant_id=? and inventory_item_id=?)",Boolean.class,a.tenantId(),itemId,a.tenantId(),itemId)) throw new ApiException(409,"This item’s base unit is already used by stock or recipes. Create a new inventory item to use another unit.");
                db.update("update inventory_items set name=?,base_unit=?,active=?,minimum_bottles=?,updated_at=now() where tenant_id=? and id=?",name,unit,in.active(),minimum,a.tenantId(),itemId);
            }
            db.audit(a,null,creating?"INVENTORY_ITEM_CREATE":"INVENTORY_ITEM_UPDATE","INVENTORY_ITEM",itemId,"",in);
            return db.one("select id,name,base_unit,active,bottle_ml,minimum_bottles from inventory_items where tenant_id=? and id=?",a.tenantId(),itemId);
        });
    }

    public Map<String,Object> recipes(Actor a, UUID outletId) {
        a.require("INVENTORY");
        return db.tx(a, () -> {
            requireEnabled(a);
            db.outlet(a,outletId);
            var menu = db.list("select id,name,available from menu_items where tenant_id=? and outlet_id=? order by name",a.tenantId(),outletId);
            var recipes = db.list("select r.id,r.menu_item_id,r.active,r.version,mi.name menu_item_name,coalesce(jsonb_agg(jsonb_build_object('inventoryItemId',i.id,'name',i.name,'unit',i.base_unit,'quantity',l.quantity_per_menu_item)) filter(where l.id is not null),'[]'::jsonb) lines from inventory_recipes r join menu_items mi on mi.tenant_id=r.tenant_id and mi.outlet_id=r.outlet_id and mi.id=r.menu_item_id left join inventory_recipe_lines l on l.tenant_id=r.tenant_id and l.recipe_id=r.id left join inventory_items i on i.tenant_id=l.tenant_id and i.id=l.inventory_item_id where r.tenant_id=? and r.outlet_id=? group by r.id,r.menu_item_id,r.active,r.version,mi.name order by mi.name",a.tenantId(),outletId);
            return Map.of("menuItems",menu,"recipes",recipes);
        });
    }

    public Map<String,Object> saveRecipe(Actor a, InventoryDtos.Recipe in) {
        a.require("INVENTORY_MANAGE");
        a.require("INVENTORY");
        return db.tx(a, () -> {
            requireEnabled(a);
            db.outlet(a,in.outletId());
            db.one("select id from menu_items where tenant_id=? and outlet_id=? and id=?",a.tenantId(),in.outletId(),in.menuItemId());
            if (in.active() && (in.lines()==null || in.lines().isEmpty())) throw new ApiException(422,"Add at least one ingredient before activating this recipe.");
            Set<UUID> unique = new HashSet<>(); for(var line: in.lines()) if(!unique.add(line.inventoryItemId())) throw new ApiException(422,"An ingredient can appear only once in a recipe.");
            for(var line:in.lines()) db.one("select id from inventory_items where tenant_id=? and id=? and bottle_ml is null",a.tenantId(),line.inventoryItemId());
            UUID recipe = db.jdbc().query("select id from inventory_recipes where tenant_id=? and outlet_id=? and menu_item_id=? for update", rs -> rs.next()?UUID.fromString(rs.getString(1)):null,a.tenantId(),in.outletId(),in.menuItemId());
            if(recipe==null){ recipe=UUID.randomUUID(); db.update("insert into inventory_recipes(tenant_id,id,outlet_id,menu_item_id,active) values(?,?,?,?,?)",a.tenantId(),recipe,in.outletId(),in.menuItemId(),in.active()); }
            else { db.update("update inventory_recipes set active=?,version=version+1,updated_at=now() where tenant_id=? and id=?",in.active(),a.tenantId(),recipe); db.update("delete from inventory_recipe_lines where tenant_id=? and recipe_id=?",a.tenantId(),recipe); }
            for(var line:in.lines()) db.update("insert into inventory_recipe_lines(tenant_id,id,recipe_id,inventory_item_id,quantity_per_menu_item) values(?,?,?,?,?)",a.tenantId(),UUID.randomUUID(),recipe,line.inventoryItemId(),line.quantity());
            db.audit(a,in.outletId(),"INVENTORY_RECIPE_SAVE","INVENTORY_RECIPE",recipe,"",Map.of("menuItemId",in.menuItemId(),"lineCount",in.lines().size()));
            return Map.of("id",recipe.toString(),"ok",true);
        });
    }

    public Map<String,Object> adjust(Actor a, InventoryDtos.Adjustment in) {
        a.require("INVENTORY_MANAGE");
        requireStore(a);
        return db.tx(a, () -> {
            requireEnabled(a);
            requireBranch(a,in.branchId()); UUID loc=location(a,in.branchId());
            var item=db.one("select id,base_unit from inventory_items where tenant_id=? and id=? and active",a.tenantId(),in.inventoryItemId());
            lockStock(a,loc,in.inventoryItemId());
            String type=in.movementType()==null?"ADJUSTMENT":in.movementType();
            if("OPENING".equals(type)) {
                if(!"INCREASE".equals(in.direction()) || !validateBottle(a,in.inventoryItemId(),in.quantity()))
                    throw new ApiException(422,"Use opening bottles for a new bar item.");
                if(Boolean.TRUE.equals(db.jdbc().queryForObject("select exists(select 1 from inventory_movements where tenant_id=? and location_id=? and inventory_item_id=?)",Boolean.class,a.tenantId(),loc,in.inventoryItemId())))
                    throw new ApiException(409,"This bottle has stock history. Record a correction instead.");
            }
            if(Set.of("DAMAGE","EXPIRY","WASTAGE","LOSS").contains(type)&&!"DECREASE".equals(in.direction())) throw new ApiException(422,"Damage, expiry, wastage, and loss must remove stock.");
            if("FOUND".equals(type)&&!"INCREASE".equals(in.direction())) throw new ApiException(422,"Found stock must add stock.");
            BigDecimal delta="INCREASE".equals(in.direction())?in.quantity():in.quantity().negate();
            ensureAvailable(a,loc,in.inventoryItemId(),delta);
            UUID movement=movement(a,null,in.branchId(),loc,in.inventoryItemId(),type,delta,type,UUID.randomUUID(),in.reason(),BigDecimal.ZERO);
            db.audit(a,null,"INVENTORY_ADJUST","INVENTORY_MOVEMENT",movement,in.reason(),Map.of("branchId",in.branchId(),"item",item.get("id"),"delta",delta,"movementType",type));
            return Map.of("id",movement.toString(),"stock",stock(a,loc,in.inventoryItemId()));
        });
    }

    public Map<String,Object> importOpeningStock(Actor a, InventoryDtos.OpeningStockImport in) {
        a.require("INVENTORY_UPLOAD");
        a.require(in.mainBar()?"BAR_VIEW":"INVENTORY");
        return db.tx(a,()->{
            requireEnabled(a); requireBranch(a,in.branchId()); UUID loc=location(a,in.branchId());
            boolean bar=in.mainBar();
            Set<String> seen=new HashSet<>();
            List<Map<String,Object>> imported=new ArrayList<>();
            // Use a consistent lock order across overlapping imports in different branches.
            var orderedRows=in.rows().stream().sorted(Comparator.comparing(row -> row.name().strip().toLowerCase(Locale.ROOT))).toList();
            for(var row:orderedRows) {
                String name=row.name().strip(), unit=row.baseUnit().strip(), key=name.toLowerCase(Locale.ROOT);
                String label=(row.rowNumber()==null?"":"Row "+row.rowNumber()+" · ")+name+": ";
                if(!seen.add(key)) throw new ApiException(422,label+"duplicate item name.");
                if(bar) {
                    if(!"bottle".equals(unit) || row.bottleMl()==null || row.minimumBottles()==null || row.unitCost()==null
                       || row.bottleMl().stripTrailingZeros().scale()>0 || row.minimumBottles().stripTrailingZeros().scale()>0
                       || row.quantity().stripTrailingZeros().scale()>0)
                        throw new ApiException(422,label+"enter whole bottles, capacity in ml, purchase rate and minimum bottles.");
                } else if(row.bottleMl()!=null || row.minimumBottles()!=null) {
                    throw new ApiException(422,label+"use Main Bar for bottle stock.");
                }
                Integer capacity=bar?row.bottleMl().intValueExact():null;
                int minimum=bar?row.minimumBottles().intValueExact():0;
                lockInventoryName(a,name);
                var existing=db.list("select id,active,base_unit,bottle_ml,minimum_bottles from inventory_items where tenant_id=? and lower(name)=lower(?) for update",a.tenantId(),name);
                UUID item;
                if(existing.isEmpty()){
                    item=UUID.randomUUID();
                    db.update("insert into inventory_items(tenant_id,id,name,base_unit,active,bottle_ml,minimum_bottles) values(?,?,?,?,true,?,?)",
                        a.tenantId(),item,name,unit,capacity,minimum);
                } else {
                    var master=existing.getFirst();
                    if(!Boolean.TRUE.equals(master.get("active"))) throw new ApiException(409,label+"reactivate this item before importing.");
                    if(!Objects.equals(master.get("bottle_ml"),capacity)||!unit.equalsIgnoreCase(master.get("base_unit").toString()))
                        throw new ApiException(422,label+"area, unit or bottle size differs from the existing item.");
                    if(bar && !Objects.equals(master.get("minimum_bottles"),minimum))
                        throw new ApiException(422,label+"match the minimum bottles set in Main Bar or edit the item first.");
                    item=UUID.fromString(master.get("id").toString());
                }
                lockStock(a,loc,item);
                if(Boolean.TRUE.equals(db.jdbc().queryForObject("select exists(select 1 from inventory_movements where tenant_id=? and location_id=? and inventory_item_id=?)",Boolean.class,a.tenantId(),loc,item)))
                    throw new ApiException(409,label+"stock history exists in this branch. Record a purchase or correction.");
                movement(a,null,in.branchId(),loc,item,"OPENING",row.quantity(),"OPENING_IMPORT",UUID.randomUUID(),
                    "Opening stock import",row.unitCost()==null?BigDecimal.ZERO:row.unitCost());
                imported.add(Map.of("item",name,"unit",unit,"quantity",row.quantity(),"created",existing.isEmpty()));
            }
            db.audit(a,null,"INVENTORY_OPENING_IMPORT","INVENTORY_MOVEMENT",UUID.randomUUID(),"Bulk opening stock",
                Map.of("branchId",in.branchId(),"area",bar?"MAIN_BAR":"KITCHEN","items",imported.size()));
            return Map.of("imported",imported.size(),"items",imported);
        });
    }

    public Map<String,Object> consume(Actor a, InventoryDtos.Consumption in) {
        a.require("INVENTORY_MANAGE");
        a.require("INVENTORY");
        return db.tx(a, () -> {
            requireEnabled(a);
            db.outlet(a,in.outletId()); UUID branch=UUID.fromString(String.valueOf(db.one("select branch_id from outlets where tenant_id=? and id=?",a.tenantId(),in.outletId()).get("branch_id"))); UUID loc=location(a,branch);
            var menu=db.one("select id,name from menu_items where tenant_id=? and outlet_id=? and id=?",a.tenantId(),in.outletId(),in.menuItemId());
            var recipe=db.one("select id from inventory_recipes where tenant_id=? and outlet_id=? and menu_item_id=? and active",a.tenantId(),in.outletId(),in.menuItemId());
            UUID recipeId=UUID.fromString(String.valueOf(recipe.get("id")));
            var lines=db.list("select l.inventory_item_id,i.name,i.base_unit,l.quantity_per_menu_item from inventory_recipe_lines l join inventory_items i on i.tenant_id=l.tenant_id and i.id=l.inventory_item_id where l.tenant_id=? and l.recipe_id=? and i.active order by l.inventory_item_id",a.tenantId(),recipeId);
            if(lines.isEmpty()) throw new ApiException(409,"This POS item has no active recipe. Add ingredients in Inventory → Recipes first.");
            UUID consumption=UUID.randomUUID(); Instant businessAt=in.businessAt()==null?Instant.now():in.businessAt();
            db.update("insert into inventory_consumptions(tenant_id,id,outlet_id,location_id,menu_item_id,menu_quantity,note,business_at,created_by) values(?,?,?,?,?,?,?,?,?)",a.tenantId(),consumption,in.outletId(),loc,in.menuItemId(),in.menuQuantity(),in.note()==null?"":in.note().strip(),Timestamp.from(businessAt),a.userId());
            for(var line:lines){
                UUID item=UUID.fromString(String.valueOf(line.get("inventory_item_id")));
                BigDecimal qty=((BigDecimal)line.get("quantity_per_menu_item")).multiply(BigDecimal.valueOf(in.menuQuantity()));
                lockStock(a,loc,item); ensureAvailable(a,loc,item,qty.negate());
                db.update("insert into inventory_consumption_lines(tenant_id,id,consumption_id,inventory_item_id,quantity,unit) values(?,?,?,?,?,?)",a.tenantId(),UUID.randomUUID(),consumption,item,qty,line.get("base_unit"));
                movement(a,in.outletId(),loc,item,"CONSUMPTION",qty.negate(),"CONSUMPTION",consumption,"Consumption for "+in.menuQuantity()+" × "+menu.get("name"));
            }
            db.audit(a,in.outletId(),"INVENTORY_CONSUMPTION_POST","INVENTORY_CONSUMPTION",consumption,"",Map.of("menuItemId",in.menuItemId(),"menuQuantity",in.menuQuantity(),"businessAt",businessAt.toString()));
            return Map.of("id",consumption.toString(),"status","POSTED","businessAt",businessAt.toString());
        });
    }

    public Map<String,Object> consumptions(Actor a, UUID branchId, LocalDate from, LocalDate to, int offset) {
        if(offset<0) throw new ApiException(400,"Invalid report offset");

        a.require("INVENTORY");
        validateRange(from,to);
        return db.tx(a, () -> { requireEnabled(a); requireBranch(a,branchId); location(a,branchId);
            return Map.of("rows",db.list("select c.id,c.outlet_id,o.name outlet_name,c.menu_item_id,mi.name menu_item_name,c.menu_quantity,c.note,c.business_at,c.business_date,c.status,c.reversal_reason,coalesce(jsonb_agg(jsonb_build_object('item',i.name,'quantity',l.quantity,'unit',l.unit)) filter(where l.id is not null),'[]'::jsonb) ingredients from inventory_consumptions c join outlets o on o.tenant_id=c.tenant_id and o.id=c.outlet_id join menu_items mi on mi.tenant_id=c.tenant_id and mi.outlet_id=c.outlet_id and mi.id=c.menu_item_id left join inventory_consumption_lines l on l.tenant_id=c.tenant_id and l.consumption_id=c.id left join inventory_items i on i.tenant_id=l.tenant_id and i.id=l.inventory_item_id where c.tenant_id=? and o.branch_id=? and (?::date is null or c.business_date >= ?::date) and (?::date is null or c.business_date < (?::date + 1)) and (?='OWNER' or exists(select 1 from user_outlets u where u.tenant_id=c.tenant_id and u.user_id=? and u.outlet_id=c.outlet_id)) group by c.id,c.outlet_id,o.name,c.menu_item_id,mi.name,c.menu_quantity,c.note,c.business_at,c.business_date,c.status,c.reversal_reason order by c.business_at desc,c.id desc limit 1000 offset ?",a.tenantId(),branchId,from,from,to,to,a.role(),a.userId(),offset)); });
    }

    public Map<String,Object> movements(Actor a, UUID branchId, LocalDate from, LocalDate to, int offset) {
        if(offset<0) throw new ApiException(400,"Invalid report offset");

        requireStore(a); validateRange(from,to);
        return db.tx(a,()->{requireEnabled(a);requireBranch(a,branchId);location(a,branchId);return Map.of("rows",db.list("select m.id,m.inventory_item_id,m.outlet_id,o.name outlet_name,m.movement_type,m.quantity_delta,m.unit_cost,m.reference_type,m.reference_id,m.reason,m.created_at,m.business_date,i.name item_name,i.base_unit,i.bottle_ml,pr.return_number,pr.reference return_reference,s.name supplier_name,p.order_number purchase_order_number from inventory_movements m left join outlets o on o.tenant_id=m.tenant_id and o.id=m.outlet_id join inventory_items i on i.tenant_id=m.tenant_id and i.id=m.inventory_item_id left join inventory_purchase_returns pr on pr.tenant_id=m.tenant_id and pr.id=m.reference_id and m.reference_type='PURCHASE_RETURN' left join inventory_suppliers s on s.tenant_id=pr.tenant_id and s.id=pr.supplier_id left join inventory_purchase_orders p on p.tenant_id=pr.tenant_id and p.id=pr.purchase_order_id where ((i.bottle_ml is null and ?) or (i.bottle_ml is not null and ?)) and m.tenant_id=? and m.branch_id=? and (?::date is null or m.business_date >= ?::date) and (?::date is null or m.business_date < (?::date + 1)) and (?='OWNER' or m.outlet_id is null or exists(select 1 from user_outlets u where u.tenant_id=m.tenant_id and u.user_id=? and u.outlet_id=m.outlet_id)) order by m.created_at desc,m.id desc limit 2000 offset ?",a.can("INVENTORY"),a.can("BAR_VIEW"),a.tenantId(),branchId,from,from,to,to,a.role(),a.userId(),offset));});
    }

    private static void validateRange(LocalDate from,LocalDate to){if(from!=null&&to!=null&&(to.isBefore(from)||ChronoUnit.DAYS.between(from,to)>366))throw new ApiException(422,"Choose an ordered date range of at most 367 days.");}

    public Map<String,Object> undo(Actor a, UUID id, InventoryDtos.Undo in) {
        a.require("INVENTORY_MANAGE");
        a.require("INVENTORY");
        return db.tx(a, () -> {
            requireEnabled(a);
            var c=db.one("select id,outlet_id,location_id,status from inventory_consumptions where tenant_id=? and id=? for update",a.tenantId(),id);
            UUID outlet=UUID.fromString(String.valueOf(c.get("outlet_id"))),branch=UUID.fromString(String.valueOf(db.one("select branch_id from outlets where tenant_id=? and id=?",a.tenantId(),outlet).get("branch_id"))),loc=location(a,branch);
            db.outlet(a,outlet); if(!"POSTED".equals(c.get("status"))) throw new ApiException(409,"This consumption has already been undone.");
            var lines=db.list("select inventory_item_id,quantity from inventory_consumption_lines where tenant_id=? and consumption_id=? order by inventory_item_id",a.tenantId(),id);
            for(var line:lines){ UUID item=UUID.fromString(String.valueOf(line.get("inventory_item_id"))); BigDecimal qty=(BigDecimal)line.get("quantity"); lockStock(a,loc,item); movement(a,outlet,loc,item,"REVERSAL",qty,"CONSUMPTION_REVERSAL",id,in.reason()); }
            db.update("update inventory_consumptions set status='REVERSED',reversed_at=now(),reversal_reason=? where tenant_id=? and id=?",in.reason().strip(),a.tenantId(),id);
            db.audit(a,outlet,"INVENTORY_CONSUMPTION_UNDO","INVENTORY_CONSUMPTION",id,in.reason(),Map.of());
            return Map.of("id",id.toString(),"status","REVERSED");
        });
    }

    public Map<String,Object> editConsumption(Actor a, UUID id, InventoryDtos.ConsumptionEdit in) {
        a.require("INVENTORY_MANAGE");
        a.require("INVENTORY");
        return db.tx(a,()->{
            requireEnabled(a);
            var c=db.one("select id,outlet_id,location_id,menu_item_id,menu_quantity,note,status from inventory_consumptions where tenant_id=? and id=? for update",a.tenantId(),id);
            UUID outlet=UUID.fromString(String.valueOf(c.get("outlet_id")));
            db.outlet(a,outlet);
            if(!"POSTED".equals(c.get("status"))) throw new ApiException(409,"Only a posted consumption can be edited. This record was already undone.");
            UUID branch=UUID.fromString(String.valueOf(db.one("select branch_id from outlets where tenant_id=? and id=?",a.tenantId(),outlet).get("branch_id")));
            UUID loc=location(a,branch);
            var oldLines=db.list("select id,inventory_item_id,quantity,unit from inventory_consumption_lines where tenant_id=? and consumption_id=? order by inventory_item_id",a.tenantId(),id);
            if(oldLines.isEmpty()) throw new ApiException(409,"This consumption has no ingredient snapshot and cannot be safely edited.");
            int oldMenuQuantity=((Number)c.get("menu_quantity")).intValue();
            int newMenuQuantity=in.menuQuantity();
            for(var line:oldLines) lockStock(a,loc,UUID.fromString(String.valueOf(line.get("inventory_item_id"))));
            List<Map<String,Object>> before=new ArrayList<>(),after=new ArrayList<>();
            for(var line:oldLines){
                UUID item=UUID.fromString(String.valueOf(line.get("inventory_item_id")));
                BigDecimal oldQuantity=(BigDecimal)line.get("quantity");
                BigDecimal newQuantity=oldMenuQuantity==newMenuQuantity?oldQuantity:oldQuantity.divide(BigDecimal.valueOf(oldMenuQuantity),12,java.math.RoundingMode.HALF_UP).multiply(BigDecimal.valueOf(newMenuQuantity)).setScale(6,java.math.RoundingMode.HALF_UP);
                before.add(Map.of("itemId",item,"quantity",oldQuantity,"unit",line.get("unit")));
                after.add(Map.of("itemId",item,"quantity",newQuantity,"unit",line.get("unit")));
                movement(a,outlet,branch,loc,item,"REVERSAL",oldQuantity,"CONSUMPTION_EDIT",id,"Restore previous consumption before correction: "+in.reason(),BigDecimal.ZERO);
                ensureAvailable(a,loc,item,newQuantity.negate());
                movement(a,outlet,branch,loc,item,"CONSUMPTION",newQuantity.negate(),"CONSUMPTION_EDIT",id,"Corrected consumption: "+in.reason(),BigDecimal.ZERO);
                db.update("update inventory_consumption_lines set quantity=? where tenant_id=? and id=?",newQuantity,a.tenantId(),UUID.fromString(String.valueOf(line.get("id"))));
            }
            String note=in.note()==null?String.valueOf(c.get("note")):in.note().strip();
            db.update("update inventory_consumptions set menu_quantity=?,note=? where tenant_id=? and id=?",newMenuQuantity,note,a.tenantId(),id);
            db.audit(a,outlet,"INVENTORY_CONSUMPTION_EDIT","INVENTORY_CONSUMPTION",id,in.reason(),Map.of("menuItemId",c.get("menu_item_id"),"oldMenuQuantity",oldMenuQuantity,"newMenuQuantity",newMenuQuantity,"oldIngredients",before,"newIngredients",after));
            return Map.of("id",id.toString(),"status","POSTED","menuQuantity",newMenuQuantity);
        });
    }

    public Map<String,Object> suppliers(Actor a, UUID branchId) { requireStore(a);if(!a.can("PURCHASE")&&!a.can("SUPPLIER_MANAGE"))throw new ApiException(403,"You do not have permission to view suppliers."); return db.tx(a,()->{requireEnabled(a);requireBranch(a,branchId);return Map.of("suppliers",db.list("select id,name,contact_name,phone,email,tax_number,notes,active from inventory_suppliers where tenant_id=? order by name",a.tenantId()));}); }
    public Map<String,Object> saveSupplier(Actor a, UUID branchId, UUID id, InventoryDtos.Supplier in) {
        requireStore(a);a.require("SUPPLIER_MANAGE"); return db.tx(a,()->{requireEnabled(a);requireBranch(a,branchId);UUID supplierId=id;if(supplierId==null){supplierId=UUID.randomUUID();db.update("insert into inventory_suppliers(tenant_id,id,name,contact_name,phone,email,tax_number,notes,active) values(?,?,?,?,?,?,?,?,?)",a.tenantId(),supplierId,in.name().strip(),n(in.contactName()),n(in.phone()),n(in.email()),n(in.taxNumber()),n(in.notes()),in.active());}else{db.one("select id from inventory_suppliers where tenant_id=? and id=?",a.tenantId(),supplierId);db.update("update inventory_suppliers set name=?,contact_name=?,phone=?,email=?,tax_number=?,notes=?,active=? where tenant_id=? and id=?",in.name().strip(),n(in.contactName()),n(in.phone()),n(in.email()),n(in.taxNumber()),n(in.notes()),in.active(),a.tenantId(),supplierId);} db.audit(a,null,"SUPPLIER_SAVE","INVENTORY_SUPPLIER",supplierId,"",Map.of("branchId",branchId,"supplier",in.name()));return Map.of("id",supplierId.toString());});
    }
    public Map<String,Object> deleteSupplier(Actor a, UUID branchId, UUID supplierId) {
        requireStore(a);a.require("SUPPLIER_MANAGE");
        return db.tx(a,()->{
            requireEnabled(a); requireBranch(a,branchId);
            var supplier=db.one("select id,name,active from inventory_suppliers where tenant_id=? and id=? for update",a.tenantId(),supplierId);
            long purchaseCount=db.jdbc().queryForObject("select count(*) from inventory_purchase_orders where tenant_id=? and supplier_id=?",Long.class,a.tenantId(),supplierId);
            if(purchaseCount>0){
                db.update("update inventory_suppliers set active=false where tenant_id=? and id=?",a.tenantId(),supplierId);
                db.audit(a,null,"SUPPLIER_DEACTIVATE","INVENTORY_SUPPLIER",supplierId,"Supplier has purchase history",Map.of("branchId",branchId,"supplier",supplier.get("name"),"purchaseCount",purchaseCount));
                return Map.of("status","DEACTIVATED");
            }
            db.update("delete from inventory_suppliers where tenant_id=? and id=?",a.tenantId(),supplierId);
            db.audit(a,null,"SUPPLIER_DELETE","INVENTORY_SUPPLIER",supplierId,"",Map.of("branchId",branchId,"supplier",supplier.get("name")));
            return Map.of("status","DELETED");
        });
    }

    public Map<String,Object> purchases(Actor a, UUID branchId, int offset, LocalDate from, LocalDate to) {
        validateRange(from,to);
        if(offset<0) throw new ApiException(400,"Invalid report offset");
        requireStore(a);a.require("PURCHASE"); return db.tx(a,()->{requireEnabled(a);requireBranch(a,branchId);return Map.of("orders",db.list("select p.id,p.order_number,p.status,p.notes,p.created_at,p.business_date,s.id supplier_id,s.name supplier_name,l.name location_name,coalesce(jsonb_agg(jsonb_build_object('id',pl.id,'inventoryItemId',i.id,'item',i.name,'bottleMl',i.bottle_ml,'unit',i.base_unit,'ordered',pl.ordered_quantity,'received',pl.received_quantity,'returned',coalesce((select sum(rl.quantity) from inventory_purchase_return_lines rl where rl.tenant_id=pl.tenant_id and rl.purchase_order_line_id=pl.id),0),'returnable',pl.received_quantity-coalesce((select sum(rl.quantity) from inventory_purchase_return_lines rl where rl.tenant_id=pl.tenant_id and rl.purchase_order_line_id=pl.id),0),'unitCost',pl.unit_cost)) filter(where pl.id is not null),'[]'::jsonb) lines from inventory_purchase_orders p join inventory_locations l on l.tenant_id=p.tenant_id and l.id=p.location_id join inventory_suppliers s on s.tenant_id=p.tenant_id and s.id=p.supplier_id left join inventory_purchase_order_lines pl on pl.tenant_id=p.tenant_id and pl.purchase_order_id=p.id left join inventory_items i on i.tenant_id=pl.tenant_id and i.id=pl.inventory_item_id where p.tenant_id=? and p.branch_id=? and (?::date is null or p.business_date>=?::date) and (?::date is null or p.business_date<=?::date) and ((i.bottle_ml is null and ?) or (i.bottle_ml is not null and ?)) group by p.id,p.order_number,p.status,p.notes,p.created_at,p.business_date,s.id,s.name,l.name order by p.created_at desc,p.id desc limit 200 offset ?",a.tenantId(),branchId,from,from,to,to,a.can("INVENTORY"),a.can("BAR_VIEW"),offset));}); }

    public Map<String,Object> createPurchase(Actor a, InventoryDtos.Purchase in) {
        a.require("PURCHASE_CREATE"); return db.tx(a,()->{requireEnabled(a);UUID branch=in.branchId();requireBranch(a,branch);db.one("select id from branches where tenant_id=? and id=? for update",a.tenantId(),branch);var supplier=db.one("select id from inventory_suppliers where tenant_id=? and id=? and active",a.tenantId(),in.supplierId());UUID supplierId=UUID.fromString(String.valueOf(supplier.get("id")));
            UUID loc=location(a,branch);UUID id=UUID.randomUUID();long sequence=db.jdbc().queryForObject("select coalesce(max(order_sequence),0)+1 from inventory_purchase_orders where tenant_id=? and branch_id=?",Long.class,a.tenantId(),branch);String number=String.format(Locale.ROOT,"PO-%04d",sequence);
            db.update("insert into inventory_purchase_orders(tenant_id,id,branch_id,location_id,supplier_id,order_sequence,order_number,notes,created_by) values(?,?,?,?,?,?,?,?,?)",a.tenantId(),id,branch,loc,supplierId,sequence,number,n(in.notes()),a.userId());
            Boolean barOrder=null;Set<UUID> seen=new HashSet<>();for(var line:in.lines()){boolean bar=validateBottle(a,line.inventoryItemId(),line.quantity());if(barOrder!=null&&barOrder!=bar)throw new ApiException(422,"Create separate kitchen and bar purchases.");barOrder=bar;if(!seen.add(line.inventoryItemId()))throw new ApiException(422,"An inventory item can appear only once in a purchase order.");db.one("select id from inventory_items where tenant_id=? and id=? and active",a.tenantId(),line.inventoryItemId());db.update("insert into inventory_purchase_order_lines(tenant_id,id,purchase_order_id,inventory_item_id,ordered_quantity,unit_cost) values(?,?,?,?,?,?)",a.tenantId(),UUID.randomUUID(),id,line.inventoryItemId(),line.quantity(),line.unitCost());}
            db.audit(a,null,"PURCHASE_ORDER_CREATE","PURCHASE_ORDER",id,"",Map.of("number",number,"branchId",branch));return Map.of("id",id.toString(),"orderNumber",number,"status","DRAFT");});
    }

    public Map<String,Object> updatePurchase(Actor a, UUID id, InventoryDtos.PurchaseEdit in) {
        a.require("PURCHASE_EDIT"); return db.tx(a,()->{requireEnabled(a);var order=db.one("select branch_id,status from inventory_purchase_orders where tenant_id=? and id=? for update",a.tenantId(),id);UUID branch=UUID.fromString(String.valueOf(order.get("branch_id")));requireBranch(a,branch);if(!"DRAFT".equals(order.get("status")))throw new ApiException(409,"Only draft purchase orders can be edited. Approved orders are locked for receiving.");db.one("select id from inventory_suppliers where tenant_id=? and id=? and active",a.tenantId(),in.supplierId());Boolean barOrder=null;Set<UUID> seen=new HashSet<>();for(var line:in.lines()){boolean bar=validateBottle(a,line.inventoryItemId(),line.quantity());if(barOrder!=null&&barOrder!=bar)throw new ApiException(422,"Create separate kitchen and bar purchases.");barOrder=bar;if(!seen.add(line.inventoryItemId()))throw new ApiException(422,"An inventory item can appear only once in a purchase order.");db.one("select id from inventory_items where tenant_id=? and id=? and active",a.tenantId(),line.inventoryItemId());}if(!Objects.equals(barOrder,isBarPurchase(a,id))) throw new ApiException(422,"Cannot change purchase store.");db.update("delete from inventory_purchase_order_lines where tenant_id=? and purchase_order_id=?",a.tenantId(),id);for(var line:in.lines())db.update("insert into inventory_purchase_order_lines(tenant_id,id,purchase_order_id,inventory_item_id,ordered_quantity,unit_cost) values(?,?,?,?,?,?)",a.tenantId(),UUID.randomUUID(),id,line.inventoryItemId(),line.quantity(),line.unitCost());db.update("update inventory_purchase_orders set supplier_id=?,notes=? where tenant_id=? and id=?",in.supplierId(),n(in.notes()),a.tenantId(),id);db.audit(a,null,"PURCHASE_ORDER_EDIT","PURCHASE_ORDER",id,"",Map.of("branchId",branch,"lineCount",in.lines().size()));return Map.of("id",id.toString(),"status","DRAFT");});
    }

    public Map<String,Object> approve(Actor a, UUID id) {
        a.require("PURCHASE_APPROVE");return db.tx(a,()->{requireEnabled(a);var p=db.one("select p.status,p.branch_id from inventory_purchase_orders p where p.tenant_id=? and p.id=? for update",a.tenantId(),id);UUID branch=UUID.fromString(String.valueOf(p.get("branch_id")));requireBranch(a,branch);location(a,branch);if(!"DRAFT".equals(p.get("status")))throw new ApiException(409,"Only a draft purchase order can be approved.");db.update("update inventory_purchase_orders set status='APPROVED',approved_by=?,approved_at=now() where tenant_id=? and id=?",a.userId(),a.tenantId(),id);db.audit(a,null,"PURCHASE_ORDER_APPROVE","PURCHASE_ORDER",id,"",Map.of("branchId",branch));return Map.of("id",id.toString(),"status","APPROVED");});
    }

    public Map<String,Object> receive(Actor a, UUID id, InventoryDtos.Receive in) {
        a.require("PURCHASE_RECEIVE");return db.tx(a,()->{requireEnabled(a);var p=db.one("select p.status,p.branch_id from inventory_purchase_orders p where p.tenant_id=? and p.id=? for update",a.tenantId(),id);UUID branch=UUID.fromString(String.valueOf(p.get("branch_id"))),loc;requireBranch(a,branch);loc=location(a,branch);if(!List.of("APPROVED","PARTIAL").contains(p.get("status")))throw new ApiException(409,"Approve the purchase order before receiving goods.");UUID receipt=UUID.randomUUID();db.update("insert into inventory_receipts(tenant_id,id,purchase_order_id,received_by,reference,notes) values(?,?,?,?,?,?)",a.tenantId(),receipt,id,a.userId(),n(in.reference()),n(in.notes()));
            for(var received:in.lines()){var line=db.one("select l.id,l.inventory_item_id,l.ordered_quantity,l.received_quantity,l.unit_cost,i.base_unit from inventory_purchase_order_lines l join inventory_items i on i.tenant_id=l.tenant_id and i.id=l.inventory_item_id where l.tenant_id=? and l.purchase_order_id=? and l.id=? for update",a.tenantId(),id,received.purchaseLineId());BigDecimal pending=((BigDecimal)line.get("ordered_quantity")).subtract((BigDecimal)line.get("received_quantity"));if(received.quantity().compareTo(pending)>0)throw new ApiException(422,"Received quantity cannot exceed the remaining ordered quantity.");UUID item=UUID.fromString(String.valueOf(line.get("inventory_item_id")));UUID purchaseLineId=UUID.fromString(String.valueOf(line.get("id")));lockStock(a,loc,item);db.update("update inventory_purchase_order_lines set received_quantity=received_quantity+? where tenant_id=? and id=?",received.quantity(),a.tenantId(),purchaseLineId);movement(a,null,branch,loc,item,"RECEIPT",received.quantity(),"PURCHASE_RECEIPT",receipt,"Supplier delivery "+n(in.reference()),(BigDecimal)line.get("unit_cost"));}
            long pending=db.jdbc().queryForObject("select count(*) from inventory_purchase_order_lines where tenant_id=? and purchase_order_id=? and received_quantity<ordered_quantity",Long.class,a.tenantId(),id);String status=pending==0?"RECEIVED":"PARTIAL";db.update("update inventory_purchase_orders set status=? where tenant_id=? and id=?",status,a.tenantId(),id);db.audit(a,null,"PURCHASE_RECEIVE","PURCHASE_RECEIPT",receipt,"",Map.of("purchaseOrderId",id,"branchId",branch));return Map.of("id",receipt.toString(),"status",status);});
    }

    public Map<String,Object> returnPurchase(Actor a, UUID id, InventoryDtos.PurchaseReturn in) {
        a.require("PURCHASE_RETURN");
        return db.tx(a,()->{
            requireEnabled(a);
            var purchase=db.one("select p.id,p.branch_id,p.location_id,p.supplier_id,p.order_number,p.status,s.name supplier_name from inventory_purchase_orders p join inventory_suppliers s on s.tenant_id=p.tenant_id and s.id=p.supplier_id where p.tenant_id=? and p.id=? for update of p",a.tenantId(),id);
            UUID branch=UUID.fromString(String.valueOf(purchase.get("branch_id"))),supplier=UUID.fromString(String.valueOf(purchase.get("supplier_id")));
            requireBranch(a,branch);
            UUID loc=location(a,branch);
            if(!List.of("PARTIAL","RECEIVED").contains(purchase.get("status"))) throw new ApiException(409,"Only goods already received from this purchase can be returned.");
            Set<UUID> seen=new HashSet<>();
            UUID returnId=UUID.randomUUID();
            String returnNumber="PR-"+System.currentTimeMillis();
            db.update("insert into inventory_purchase_returns(tenant_id,id,branch_id,location_id,purchase_order_id,supplier_id,return_number,reference,notes,created_by) values(?,?,?,?,?,?,?,?,?,?)",a.tenantId(),returnId,branch,loc,id,supplier,returnNumber,n(in.reference()),n(in.notes()),a.userId());
            List<Map<String,Object>> returnedItems=new ArrayList<>();
            for(var requested:in.lines()){
                if(!seen.add(requested.purchaseLineId())) throw new ApiException(422,"An item can appear only once in a purchase return.");
                var line=db.one("select l.id,l.inventory_item_id,l.received_quantity,l.unit_cost,i.name,i.base_unit,coalesce((select sum(rl.quantity) from inventory_purchase_return_lines rl where rl.tenant_id=l.tenant_id and rl.purchase_order_line_id=l.id),0) returned from inventory_purchase_order_lines l join inventory_items i on i.tenant_id=l.tenant_id and i.id=l.inventory_item_id where l.tenant_id=? and l.purchase_order_id=? and l.id=? for update of l",a.tenantId(),id,requested.purchaseLineId());
                BigDecimal received=(BigDecimal)line.get("received_quantity"),alreadyReturned=(BigDecimal)line.get("returned"),available=received.subtract(alreadyReturned);
                if(requested.quantity().compareTo(available)>0) throw new ApiException(422,"Return quantity for "+line.get("name")+" exceeds the received quantity still returnable ("+available+" "+line.get("base_unit")+").");
                UUID item=UUID.fromString(String.valueOf(line.get("inventory_item_id")));
                lockStock(a,loc,item); ensureAvailable(a,loc,item,requested.quantity().negate());
                UUID purchaseLineId=UUID.fromString(String.valueOf(line.get("id")));
                db.update("insert into inventory_purchase_return_lines(tenant_id,id,purchase_return_id,purchase_order_line_id,inventory_item_id,quantity,unit_cost) values(?,?,?,?,?,?,?)",a.tenantId(),UUID.randomUUID(),returnId,purchaseLineId,item,requested.quantity(),line.get("unit_cost"));
                movement(a,null,branch,loc,item,"PURCHASE_RETURN",requested.quantity().negate(),"PURCHASE_RETURN",returnId,"Returned to "+purchase.get("supplier_name")+" · "+returnNumber+(n(in.reference()).isEmpty()?"":" · "+n(in.reference())),(BigDecimal)line.get("unit_cost"));
                returnedItems.add(Map.of("item",line.get("name"),"quantity",requested.quantity(),"unit",line.get("base_unit")));
            }
            db.audit(a,null,"PURCHASE_RETURN_CREATE","PURCHASE_RETURN",returnId,n(in.notes()),Map.of("branchId",branch,"purchaseOrderId",id,"returnNumber",returnNumber,"reference",n(in.reference()),"items",returnedItems));
            return Map.of("id",returnId.toString(),"returnNumber",returnNumber,"status","RETURNED");
        });
    }

    UUID location(Actor a, UUID branch) {
        db.update("insert into inventory_locations(tenant_id,id,branch_id,outlet_id,name) select tenant_id,gen_random_uuid(),id,null,'Branch Store' from branches where tenant_id=? and id=? on conflict(tenant_id,branch_id,name) where outlet_id is null do nothing",a.tenantId(),branch);
        db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))",a.tenantId()+":inventory-branch-migrate:"+branch);
        UUID branchLocation=UUID.fromString(String.valueOf(db.one("select id from inventory_locations where tenant_id=? and branch_id=? and outlet_id is null and name='Branch Store'",a.tenantId(),branch).get("id")));
        db.update("update inventory_movements m set location_id=? from inventory_locations old where m.tenant_id=? and m.location_id=old.id and old.tenant_id=m.tenant_id and old.branch_id=? and old.outlet_id is not null",branchLocation,a.tenantId(),branch);
        db.update("update inventory_consumptions c set location_id=? from inventory_locations old where c.tenant_id=? and c.location_id=old.id and old.tenant_id=c.tenant_id and old.branch_id=? and old.outlet_id is not null",branchLocation,a.tenantId(),branch);
        db.update("update inventory_purchase_orders p set location_id=? from inventory_locations old where p.tenant_id=? and p.location_id=old.id and old.tenant_id=p.tenant_id and old.branch_id=? and old.outlet_id is not null",branchLocation,a.tenantId(),branch);
        db.update("delete from inventory_locations where tenant_id=? and branch_id=? and outlet_id is not null",a.tenantId(),branch);
        return branchLocation;
    }
    void lockStock(Actor a,UUID location,UUID item){db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))",a.tenantId()+":inventory:"+location+":"+item);}
    private boolean validateBottle(Actor a,UUID item,BigDecimal qty) {
        if(db.one("select bottle_ml from inventory_items where tenant_id=? and id=?",a.tenantId(),item).get("bottle_ml")==null) {a.require("INVENTORY");return false;}
        a.require("BAR_VIEW");
        if(qty.stripTrailingZeros().scale()>0) throw new ApiException(422,"Main Bar stock requires whole bottles.");
        return true;
    }
    private void lockInventoryName(Actor a,String name){db.jdbc().queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))",a.tenantId()+":inventory-name:"+name.strip().toLowerCase(Locale.ROOT));}
    private BigDecimal stock(Actor a,UUID location,UUID item){return db.jdbc().queryForObject("select coalesce(sum(quantity_delta),0) from inventory_movements where tenant_id=? and location_id=? and inventory_item_id=?",BigDecimal.class,a.tenantId(),location,item);}
    void ensureAvailable(Actor a,UUID location,UUID item,BigDecimal delta){if(delta.signum()<0&&stock(a,location,item).compareTo(delta.negate())<0)throw new ApiException(409,"Not enough stock. Record a delivery or adjust stock count before posting this consumption.");}
    private UUID movement(Actor a,UUID outlet,UUID location,UUID item,String type,BigDecimal delta,String refType,UUID ref,String reason){UUID branch=UUID.fromString(String.valueOf(db.one("select branch_id from outlets where tenant_id=? and id=?",a.tenantId(),outlet).get("branch_id")));return movement(a,outlet,location,item,type,delta,refType,ref,reason,BigDecimal.ZERO,branch);}
    private UUID movement(Actor a,UUID outlet,UUID location,UUID item,String type,BigDecimal delta,String refType,UUID ref,String reason,BigDecimal unitCost){UUID branch=UUID.fromString(String.valueOf(db.one("select branch_id from outlets where tenant_id=? and id=?",a.tenantId(),outlet).get("branch_id")));return movement(a,outlet,location,item,type,delta,refType,ref,reason,unitCost,branch);}
    private UUID movement(Actor a,UUID outlet,UUID location,UUID item,String type,BigDecimal delta,String refType,UUID ref,String reason,BigDecimal cost,UUID branch){UUID id=UUID.randomUUID();db.update("insert into inventory_movements(tenant_id,id,branch_id,outlet_id,location_id,inventory_item_id,movement_type,quantity_delta,unit_cost,reference_type,reference_id,reason,created_by) values(?,?,?,?,?,?,?,?,?,?,?,?,?)",a.tenantId(),id,branch,outlet,location,item,type,delta,cost,refType,ref,n(reason),a.userId());return id;}
    UUID movement(Actor a,UUID outlet,UUID branch,UUID location,UUID item,String type,BigDecimal delta,String refType,UUID ref,String reason,BigDecimal cost){if(!"BAR_RETURN".equals(type))validateBottle(a,item,delta);UUID id=UUID.randomUUID();db.update("insert into inventory_movements(tenant_id,id,branch_id,outlet_id,location_id,inventory_item_id,movement_type,quantity_delta,unit_cost,reference_type,reference_id,reason,created_by) values(?,?,?,?,?,?,?,?,?,?,?,?,?)",a.tenantId(),id,branch,outlet,location,item,type,delta,cost,refType,ref,n(reason),a.userId());return id;}
    private static String n(String value){return value==null?"":value.strip();}
}
