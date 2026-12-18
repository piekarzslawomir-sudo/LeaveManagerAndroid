package pl.leavemanager.android

import com.google.firebase.auth.FirebaseAuthException
import org.junit.Assert.assertEquals
import org.junit.Test

class AuthenticationErrorMessageTest {
    @Test
    fun mapsCommonAuthenticationFailuresToPolishMessages() {
        assertEquals(
            "Podany adres e-mail jest nieprawidłowy.",
            authenticationErrorMessage(FirebaseAuthException("ERROR_INVALID_EMAIL", "invalid"), false)
        )
        assertEquals(
            "Konto z tym adresem e-mail już istnieje. Zaloguj się.",
            authenticationErrorMessage(FirebaseAuthException("ERROR_EMAIL_ALREADY_IN_USE", "exists"), true)
        )
        assertEquals(
            "Nieprawidłowy e-mail lub hasło.",
            authenticationErrorMessage(FirebaseAuthException("ERROR_INVALID_LOGIN_CREDENTIALS", "invalid"), false)
        )
        assertEquals(
            "To konto zostało dezaktywowane. Skontaktuj się z administratorem.",
            authenticationErrorMessage(FirebaseAuthException("ERROR_USER_DISABLED", "disabled"), false)
        )
    }

    @Test
    fun mapsNetworkAndRateLimitFailures() {
        assertEquals(
            "Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.",
            authenticationErrorMessage(FirebaseAuthException("ERROR_NETWORK_REQUEST_FAILED", "offline"), false)
        )
        assertEquals(
            "Zbyt wiele prób logowania. Odczekaj chwilę i spróbuj ponownie.",
            authenticationErrorMessage(FirebaseAuthException("ERROR_TOO_MANY_REQUESTS", "limited"), false)
        )
    }

    @Test
    fun providesSafeFallbackForUnknownFailures() {
        assertEquals(
            "Nie udało się utworzyć konta. Sprawdź połączenie i ustawienia logowania w Firebase.",
            authenticationErrorMessage(IllegalStateException("unknown"), true)
        )
        assertEquals(
            "Nie udało się zalogować. Sprawdź dane logowania i połączenie z internetem.",
            authenticationErrorMessage(IllegalStateException("unknown"), false)
        )
    }
}
