package pl.leavemanager.android

import java.time.LocalDate

/**
 * Statutory public holidays in Poland.
 *
 * The list includes fixed-date and movable holidays. It deliberately does not
 * invent substitute days off when a holiday falls on Saturday; those are
 * employer/company-calendar rules and must be configured separately.
 */
object PolishPublicHolidays {
    fun forYear(year: Int): Set<LocalDate> {
        val easterSunday = easterSunday(year)
        val holidays = mutableSetOf(
            LocalDate.of(year, 1, 1),       // Nowy Rok
            LocalDate.of(year, 1, 6),       // Trzech Króli
            easterSunday,                   // Wielkanoc
            easterSunday.plusDays(1),       // Poniedziałek Wielkanocny
            LocalDate.of(year, 5, 1),       // Święto Pracy
            LocalDate.of(year, 5, 3),       // Święto Konstytucji 3 Maja
            easterSunday.plusDays(49),      // Zielone Świątki
            easterSunday.plusDays(60),      // Boże Ciało
            LocalDate.of(year, 8, 15),      // Wniebowzięcie NMP
            LocalDate.of(year, 11, 1),      // Wszystkich Świętych
            LocalDate.of(year, 11, 11),     // Narodowe Święto Niepodległości
            LocalDate.of(year, 12, 25),     // Boże Narodzenie
            LocalDate.of(year, 12, 26)      // Drugi dzień Bożego Narodzenia
        )
        // Wigilia jest ustawowym dniem wolnym od pracy od 2025 roku.
        if (year >= 2025) holidays.add(LocalDate.of(year, 12, 24))
        return holidays
    }

    // Meeus/Jones/Butcher Gregorian Easter algorithm.
    private fun easterSunday(year: Int): LocalDate {
        val a = year % 19
        val b = year / 100
        val c = year % 100
        val d = b / 4
        val e = b % 4
        val f = (b + 8) / 25
        val g = (b - f + 1) / 3
        val h = (19 * a + b - d - g + 15) % 30
        val i = c / 4
        val k = c % 4
        val l = (32 + 2 * e + 2 * i - h - k) % 7
        val m = (a + 11 * h + 22 * l) / 451
        val month = (h + l - 7 * m + 114) / 31
        val day = ((h + l - 7 * m + 114) % 31) + 1
        return LocalDate.of(year, month, day)
    }
}
