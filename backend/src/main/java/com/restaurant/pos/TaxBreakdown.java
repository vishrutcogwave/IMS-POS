package com.restaurant.pos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;

/** Intra-state GST display. Allocate paise cumulatively so component totals match the bill. */
final class TaxBreakdown {
    private TaxBreakdown() {}
    static List<Map<String,Object>> of(List<Map<String,Object>> lines, Object totalTax) {
        BigDecimal total=OperationsMoney.amount(totalTax), sum=OperationsMoney.ZERO;
        Map<BigDecimal,BigDecimal> groups=new TreeMap<>();
        for(var line:lines) {
            if(line.get("tax")==null || line.get("tax_rate")==null) continue;
            BigDecimal tax=OperationsMoney.amount(line.get("tax")), rate=new BigDecimal(line.get("tax_rate").toString()).stripTrailingZeros();
            if(tax.signum()>0 && rate.signum()>0) { groups.merge(rate,tax,BigDecimal::add); sum=sum.add(tax); }
        }
        // Older receipts may lack line tax snapshots. Keep the original total visible in that case.
        if(sum.compareTo(total)!=0 || groups.isEmpty()) return List.of();
        List<Map<String,Object>> result=new ArrayList<>();
        BigDecimal running=OperationsMoney.ZERO, previous=OperationsMoney.ZERO;
        for(var group:groups.entrySet()) {
            running=running.add(group.getValue());
            BigDecimal cumulative=running.divide(BigDecimal.valueOf(2),2,RoundingMode.HALF_UP);
            BigDecimal cgst=cumulative.subtract(previous), sgst=group.getValue().subtract(cgst);
            result.add(Map.of("rate",group.getKey(),"componentRate",group.getKey().divide(BigDecimal.valueOf(2)),
                "cgst",cgst,"sgst",sgst));
            previous=cumulative;
        }
        return result;
    }
}
