package pl.leavemanager.android

import org.junit.Assert.assertEquals
import org.junit.Test

class AuthenticationErrorMessageTest {
    @Test
    fun mapsCommonAuthenticationFailuresToPolishMessages() {
        assertEquals(
            "Podany adres e-mail jest nieprawidłowy.",
            authenticationErrorMessage("ERROR_INVALID_EMAIL", false)
        )
        assertEquals(
            "Konto z tym adresem e-mail już istnieje. Zaloguj się.",
            authenticationErrorMessage("ERROR_EMAIL_ALREADY_IN_USE", true)
        )
        assertEquals(
            "Nieprawidłowy e-mail lub hasło.",
            authenticationErrorMessage("ERROR_INVALID_LOGIN_CREDENTIALS", false)
        )
        assertEquals(
            "To konto zostało dezaktywowane. Skontaktuj się z administratorem.",
            authenticationErrorMessage("ERROR_USER_DISABLED", false)
        )
    }

    @Test
    fun mapsNetworkAndRateLimitFailures() {
        assertEquals(
            "Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.",
            authenticationErrorMessage("ERROR_NETWORK_REQUEST_FAILED", false)
        )
        assertEquals(
            "Zbyt wiele prób logowania. Odczekaj chwilę i spróbuj ponownie.",
            authenticationErrorMessage("ERROR_TOO_MANY_REQUESTS", false)
        )
    }

    @Test
    fun providesSafeFallbackForUnknownFailures() {
        assertEquals(
            "Nie udało się utworzyć konta. Sprawdź połączenie i ustawienia logowania w Firebase.",
            authenticationErrorMessage(null, true)
        )
        assertEquals(
            "Nie udało się zalogować. Sprawdź dane logowania i połączenie z internetem.",
            authenticationErrorMessage(null, false)
        )
    }
}
