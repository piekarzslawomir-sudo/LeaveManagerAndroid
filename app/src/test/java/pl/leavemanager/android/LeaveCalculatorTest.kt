package pl.leavemanager.android

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate

class LeaveCalculatorTest {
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
    fun weekendOnlyRangeHasNoWorkingDays() {
        assertEquals(
            0,
            LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-19"), LocalDate.parse("2026-12-20"))
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsReversedDateRange() {
        LeaveCalculator.countWorkingDays(LocalDate.parse("2026-12-20"), LocalDate.parse("2026-12-19"))
    }
}
