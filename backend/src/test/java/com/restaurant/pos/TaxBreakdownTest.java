package com.restaurant.pos;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class TaxBreakdownTest {
    private Map<String,Object> line(String rate,String tax) {
        return Map.of("tax_rate",new BigDecimal(rate),"tax",new BigDecimal(tax));
    }
    private void amount(String expected,Object actual) {
        assertEquals(0,new BigDecimal(expected).compareTo((BigDecimal)actual));
    }
    @Test void splitsFivePercentAndIgnoresZeroRatedItems() {
        var rows=TaxBreakdown.of(List.of(line("5","25.00"),line("0","0.00")),"25.00");
        assertEquals(1,rows.size());
        amount("2.5",rows.getFirst().get("componentRate"));
        amount("12.50",rows.getFirst().get("cgst"));
        amount("12.50",rows.getFirst().get("sgst"));
    }
    @Test void mixedRatesAllocatePaiseWithoutChangingTax() {
        var rows=TaxBreakdown.of(List.of(line("5","0.01"),line("10","0.01"),line("18","0.03")),"0.05");
        assertEquals(3,rows.size());
        BigDecimal cgst=BigDecimal.ZERO,sgst=BigDecimal.ZERO;
        for(var row:rows) {
            cgst=cgst.add((BigDecimal)row.get("cgst"));
            sgst=sgst.add((BigDecimal)row.get("sgst"));
        }
        amount("0.03",cgst);
        amount("0.02",sgst);
    }
    @Test void missingOrInconsistentSnapshotsDoNotInventRates() {
        assertTrue(TaxBreakdown.of(List.of(Map.of("tax","2.00")),"2.00").isEmpty());
        assertTrue(TaxBreakdown.of(List.of(line("5","2.00")),"3.00").isEmpty());
        assertTrue(TaxBreakdown.of(List.of(line("0","0.00")),"0.00").isEmpty());
    }
}
