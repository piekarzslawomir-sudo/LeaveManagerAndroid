package pl.leavemanager.android

import java.time.DayOfWeek
import java.time.LocalDate

/**
 * Counts working days in an inclusive date range, excluding weekends and
 * statutory Polish public holidays.
 */
object LeaveCalculator {
    /** Leave requests cannot start or end before the current local date. */
    fun isSelectableLeaveDate(
        date: LocalDate,
        today: LocalDate = LocalDate.now(),
        minimumDate: LocalDate = today
    ): Boolean = !date.isBefore(today) && !date.isBefore(minimumDate)

    fun overlaps(
        firstFrom: LocalDate,
        firstTo: LocalDate,
        secondFrom: LocalDate,
        secondTo: LocalDate
    ): Boolean {
        require(!firstTo.isBefore(firstFrom)) { "Nieprawidłowy pierwszy zakres dat." }
        require(!secondTo.isBefore(secondFrom)) { "Nieprawidłowy drugi zakres dat." }
        return !firstTo.isBefore(secondFrom) && !secondTo.isBefore(firstFrom)
    }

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
