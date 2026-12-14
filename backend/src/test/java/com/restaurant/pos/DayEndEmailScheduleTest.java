package com.restaurant.pos;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DayEndEmailScheduleTest {
    @Test void sameDayWindowWaitsUntilItsEndTime() {
        LocalDate date = LocalDate.of(2026, 12, 14);
        assertNull(DayEndEmailService.scheduledWindow(date, LocalTime.of(12, 59), LocalTime.of(10, 0), LocalTime.of(13, 0)));
        assertEquals(new DayEndEmailService.ScheduledWindow(
                LocalDateTime.of(2026, 12, 14, 10, 0), LocalDateTime.of(2026, 12, 14, 13, 0)),
                DayEndEmailService.scheduledWindow(date, LocalTime.of(13, 0), LocalTime.of(10, 0), LocalTime.of(13, 0)));
    }

    @Test void overnightWindowStartsOnPreviousDateAndRepeatsDaily() {
        LocalDate date = LocalDate.of(2026, 12, 14);
        assertNull(DayEndEmailService.scheduledWindow(date, LocalTime.of(12, 59), LocalTime.of(21, 0), LocalTime.of(13, 0)));
        assertEquals(new DayEndEmailService.ScheduledWindow(
                LocalDateTime.of(2026, 12, 13, 21, 0), LocalDateTime.of(2026, 12, 14, 13, 0)),
                DayEndEmailService.scheduledWindow(date, LocalTime.of(13, 0), LocalTime.of(21, 0), LocalTime.of(13, 0)));
        assertEquals(new DayEndEmailService.ScheduledWindow(
                LocalDateTime.of(2026, 12, 14, 21, 0), LocalDateTime.of(2026, 12, 15, 13, 0)),
                DayEndEmailService.scheduledWindow(date.plusDays(1), LocalTime.of(13, 0), LocalTime.of(21, 0), LocalTime.of(13, 0)));
    }

    @Test void identicalTimesDoNotCreateAnAmbiguousWindow() {
        assertNull(DayEndEmailService.scheduledWindow(LocalDate.of(2026, 12, 14), LocalTime.NOON,
                LocalTime.NOON, LocalTime.NOON));
    }
}
