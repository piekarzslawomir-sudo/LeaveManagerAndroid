package pl.leavemanager.android

import java.time.DayOfWeek
import java.time.LocalDate

/**
 * Counts weekdays in an inclusive date range.
 * Public holidays are not excluded yet; they will be supplied by company calendar data.
 */
object LeaveCalculator {
    fun countWorkingDays(from: LocalDate, to: LocalDate): Int {
        require(!to.isBefore(from)) { "Data końcowa nie może być wcześniejsza niż początkowa." }
        var date = from
        var count = 0
        while (!date.isAfter(to)) {
            if (date.dayOfWeek != DayOfWeek.SATURDAY && date.dayOfWeek != DayOfWeek.SUNDAY) {
                count++
            }
            date = date.plusDays(1)
        }
        return count
    }
}
