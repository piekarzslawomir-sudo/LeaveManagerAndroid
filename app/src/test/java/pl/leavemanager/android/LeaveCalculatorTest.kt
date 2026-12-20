package pl.leavemanager.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class LeaveCalculatorTest {
    @Test
    fun leaveDatePickerAllowsTodayAndFutureButRejectsPastDates() {
        val today = LocalDate.parse("2026-12-18")
        assertTrue(LeaveCalculator.isSelectableLeaveDate(today, today))
        assertTrue(LeaveCalculator.isSelectableLeaveDate(today.plusDays(1), today))
        assertTrue(!LeaveCalculator.isSelectableLeaveDate(today.minusDays(1), today))
        assertTrue(!LeaveCalculator.isSelectableLeaveDate(today.plusDays(2), today, today.plusDays(3)))
        assertTrue(LeaveCalculator.isSelectableLeaveDate(today.plusDays(3), today, today.plusDays(3)))
    }

    @Test
    fun countsWeekdaysAndSkipsWeekend() {
        assertEquals(
            5,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-14"), LocalDate.parse("2026-12-20"))
        )
    }

    @Test
    fun countsSingleWeekday() {
        assertEquals(
            1,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-16"), LocalDate.parse("2026-12-16"))
        )
    }

    @Test
    fun countsLeapDayAsAWorkingDay() {
        assertEquals(
            1,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2024-02-29"), LocalDate.parse("2024-02-29"))
        )
    }

    @Test
    fun countsWorkingDaysAcrossYearBoundaryAndSkipsNewYearsDay() {
        assertEquals(
            2,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-31"), LocalDate.parse("2027-01-04"))
        )
    }

    @Test
    fun weekendOnlyRangeHasNoWorkingDays() {
        assertEquals(
            0,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-19"), LocalDate.parse("2026-12-20"))
        )
    }

    @Test
    fun excludesChristmasEveAndChristmasDay() {
        assertEquals(
            1,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-24"), LocalDate.parse("2026-12-28"))
        )
    }

    @Test
    fun christmasEveIsOnlyAStatutoryHolidayFrom2025() {
        assertTrue(!PolishPublicHolidays.forYear(2024).contains(LocalDate.parse("2024-12-24")))
        assertTrue(PolishPublicHolidays.forYear(2025).contains(LocalDate.parse("2025-12-24")))
        assertEquals(
            1,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2024-12-24"), LocalDate.parse("2024-12-24"))
        )
        assertEquals(
            0,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2025-12-24"), LocalDate.parse("2025-12-24"))
        )
    }

    @Test
    fun excludesMayFirst() {
        assertEquals(
            0,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-05-01"), LocalDate.parse("2026-05-01"))
        )
    }

    @Test
    fun includesCorpusChristiAsHoliday() {
        assertTrue(PolishPublicHolidays.forYear(2026).contains(LocalDate.parse("2026-06-04")))
        assertEquals(
            0,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-06-04"), LocalDate.parse("2026-06-04"))
        )
    }

    @Test
    fun calculatesMovablePolishHolidaysFor2027() {
        val holidays = PolishPublicHolidays.forYear(2027)
        assertTrue(holidays.contains(LocalDate.parse("2027-03-28"))) // Wielkanoc
        assertTrue(holidays.contains(LocalDate.parse("2027-03-29"))) // Poniedziałek Wielkanocny
        assertTrue(holidays.contains(LocalDate.parse("2027-05-16"))) // Zielone Świątki
        assertTrue(holidays.contains(LocalDate.parse("2027-05-27"))) // Boże Ciało
        assertEquals(
            0,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2027-05-27"), LocalDate.parse("2027-05-27"))
        )
    }

    @Test
    fun movableHolidayDatesAreCalculatedAcrossLeapAndCommonYears() {
        assertTrue(PolishPublicHolidays.forYear(2024).contains(LocalDate.parse("2024-03-31")))
        assertTrue(PolishPublicHolidays.forYear(2025).contains(LocalDate.parse("2025-04-20")))
        assertTrue(PolishPublicHolidays.forYear(2026).contains(LocalDate.parse("2026-04-05")))
    }

    @Test
    fun detectsOverlappingInclusiveRanges() {
        assertTrue(
            LeaveCalculator.overlaps(
                LocalDate.parse("2026-12-21"), LocalDate.parse("2026-12-24"),
                LocalDate.parse("2026-12-24"), LocalDate.parse("2026-12-28")
            )
        )
        assertTrue(
            !LeaveCalculator.overlaps(
                LocalDate.parse("2026-12-21"), LocalDate.parse("2026-12-23"),
                LocalDate.parse("2026-12-24"), LocalDate.parse("2026-12-28")
            )
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsReversedDateRange() {
        LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-20"), LocalDate.parse("2026-12-19"))
    }
}
