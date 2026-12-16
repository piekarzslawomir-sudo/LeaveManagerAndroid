package pl.leavemanager.android

import java.time.DayOfWeek
import java.time.LocalDate

/**
 * Counts working days in an inclusive date range, excluding weekends and
 * statutory Polish public holidays.
 */
object LeaveCalculator {
    fun countWorkingDays(from: LocalDate, to: LocalDate): Int {
        require(!to.isBefore(from)) { "Data końcowa nie może być wcześniejsza niż początkowa." }

        val holidays = (from.year..to.year).flatMap { PolishPublicHolidays.forYear(it) }.toSet()
        var date = from
        var count = 0
        while (!date.isAfter(to)) {
            val isWeekday = date.dayOfWeek != DayOfWeek.SATURDAY &&
                date.dayOfWeek != DayOfWeek.SUNDAY
            if (isWeekday && date !in holidays) count++
            date = date.plusDays(1)
        }
        return count
    }
}
