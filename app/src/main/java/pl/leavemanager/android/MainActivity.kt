package pl.leavemanager.android

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.messaging.FirebaseMessaging
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.DEBUG) {
            // Debug APKs use local emulators only; release builds continue to use production Firebase.
            val emulatorHost = BuildConfig.FIREBASE_EMULATOR_HOST
            FirebaseAuth.getInstance().useEmulator(emulatorHost, 9099)
            FirebaseFirestore.getInstance().useEmulator(emulatorHost, 8080)
            FirebaseFunctions.getInstance("europe-west1").useEmulator(emulatorHost, 5001)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(
                    "leave_updates",
                    "Powiadomienia urlopowe",
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply {
                    description = "Informacje o nowych i rozpatrzonych wnioskach urlopowych."
                }
            )
        }
        setContent { LeaveManagerApp() }
    }
}

internal fun authenticationErrorMessage(errorCode: String?, registering: Boolean): String {
    val code = errorCode
    return when (code) {
        "ERROR_INVALID_EMAIL" -> "Podany adres e-mail jest nieprawidłowy."
        "ERROR_EMAIL_ALREADY_IN_USE" -> "Konto z tym adresem e-mail już istnieje. Zaloguj się."
        "ERROR_WEAK_PASSWORD" -> "Hasło jest zbyt słabe. Użyj co najmniej 6 znaków."
        "ERROR_USER_NOT_FOUND", "ERROR_WRONG_PASSWORD", "ERROR_INVALID_CREDENTIAL", "ERROR_INVALID_LOGIN_CREDENTIALS" ->
            "Nieprawidłowy e-mail lub hasło."
        "ERROR_TOO_MANY_REQUESTS" ->
            "Zbyt wiele prób logowania. Odczekaj chwilę i spróbuj ponownie."
        "ERROR_NETWORK_REQUEST_FAILED" ->
            "Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie."
        "ERROR_USER_DISABLED" ->
            "To konto zostało dezaktywowane. Skontaktuj się z administratorem."
        else -> if (registering) {
            "Nie udało się utworzyć konta. Sprawdź połączenie i ustawienia logowania w Firebase."
        } else {
            "Nie udało się zalogować. Sprawdź dane logowania i połączenie z internetem."
        }
    }
}

private data class LeaveItem(
    val from: LocalDate,
    val to: LocalDate,
    val days: Int,
    val note: String,
    val status: String = "Oczekuje"
)

@Composable
fun LeaveManagerApp() {
    val auth = remember { FirebaseAuth.getInstance() }
    var demoMode by remember { mutableStateOf(false) }
    var signedInEmail by remember { mutableStateOf(auth.currentUser?.takeIf { it.isEmailVerified }?.email) }
    var signedInRole by remember { mutableStateOf<String?>(null) }
    var roleError by remember { mutableStateOf<String?>(null) }
    var roleRefreshAttempt by remember { mutableIntStateOf(0) }

    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var isRegisterMode by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var messageIsError by remember { mutableStateOf(false) }

    fun performLogout() {
        // Keep the authenticated session alive until the server-side token
        // removal has completed. Signing out on timeout would make a delayed
        // callable unauthenticated and could leave a stale token on the server.
        val sessionUid = auth.currentUser?.uid
        if (sessionUid != null) FcmTokenLifecycle.beginLogout(sessionUid)
        val handler = android.os.Handler(android.os.Looper.getMainLooper())
        val completionGate = LogoutCompletionGate()
        lateinit var timeout: Runnable
        val completeLogout = {
            handler.removeCallbacks(timeout)
            // A delayed callback must neither sign out nor clear the UI for
            // a newer session that was started after this logout began.
            val stillOwnsSession = auth.currentUser?.uid == sessionUid
            if (sessionUid != null && stillOwnsSession) {
                auth.signOut()
            }
            if (sessionUid != null) FcmTokenLifecycle.endLogout(sessionUid)
            if (stillOwnsSession) {
                signedInEmail = null
                signedInRole = null
                roleError = null
                password = ""
                message = ""
            }
        }
        val finishLogout = {
            if (completionGate.tryClaimCompletion()) completeLogout()
        }
        timeout = Runnable {
            when (completionGate.onTimeout()) {
                LogoutTimeoutDecision.ABORT_BEFORE_UNREGISTER -> {
                    if (sessionUid != null) FcmTokenLifecycle.endLogout(sessionUid)
                    if (auth.currentUser?.uid == sessionUid) {
                        message = "Nie udało się bezpiecznie zakończyć wylogowania (brak odpowiedzi Firebase). Spróbuj ponownie."
                        roleError = null
                    }
                }
                LogoutTimeoutDecision.WAIT_FOR_UNREGISTER -> {
                    // Keep registrations blocked until the in-flight unregister
                    // callback restores the token or confirms a terminal result.
                    if (auth.currentUser?.uid == sessionUid) {
                        message = "Wylogowanie trwa dłużej niż oczekiwano. Sesja pozostaje aktywna do zakończenia synchronizacji powiadomień."
                        roleError = null
                    }
                }
                LogoutTimeoutDecision.ALREADY_COMPLETED -> Unit
            }
        }
        handler.postDelayed(timeout, 8_000L)

        if (sessionUid == null) {
            finishLogout()
            return
        }

        // If FCM cannot provide the device token, do not sign out: without the
        // token the server-side device registration cannot be removed safely.
        // Wait for registrations already in flight, then keep the session alive.
        val keepSessionAfterTokenLookupFailure = {
            FcmTokenLifecycle.awaitPendingRegistrations(sessionUid).addOnCompleteListener {
                if (auth.currentUser?.uid != sessionUid) {
                    finishLogout()
                } else if (completionGate.tryFinishWithoutUnregister()) {
                    handler.removeCallbacks(timeout)
                    FcmTokenLifecycle.endLogout(sessionUid)
                    message = "Nie udało się pobrać tokenu powiadomień. Pozostałeś zalogowany — sprawdź połączenie i spróbuj ponownie."
                    messageIsError = true
                    roleError = null
                }
            }
        }
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { token ->
                // The timeout may have abandoned this attempt. Do not start a
                // late unregister after the UI has already reported failure.
                if (completionGate.isCompleted()) return@addOnSuccessListener
                // A delayed token callback must not unregister a newer account's device.
                if (auth.currentUser?.uid != sessionUid) {
                    FcmTokenLifecycle.awaitPendingRegistrations(sessionUid)
                        .addOnCompleteListener { finishLogout() }
                } else if (token.isBlank()) {
                    keepSessionAfterTokenLookupFailure()
                } else {
                    // This transition is atomic with timeout handling. If the
                    // timeout already won, do not start a late unregister.
                    if (!completionGate.tryStartUnregister()) return@addOnSuccessListener
                    val unregisterTask = FcmTokenLifecycle.unregisterAfterPending(sessionUid, token)
                    unregisterTask.addOnCompleteListener { result ->
                        when (completionGate.onUnregisterCompleted(result.isSuccessful)) {
                            UnregisterCompletionDecision.COMPLETE_LOGOUT -> completeLogout()
                            UnregisterCompletionDecision.KEEP_SESSION -> {
                                FcmTokenLifecycle.endLogout(sessionUid)
                                if (auth.currentUser?.uid == sessionUid) {
                                    message = "Nie udało się wyrejestrować powiadomień. Pozostałeś zalogowany — spróbuj ponownie."
                                    roleError = null
                                }
                            }
                            UnregisterCompletionDecision.RESTORE_TOKEN -> {
                                // The timeout already won while unregister was
                                // in flight. Restore idempotently before FCM
                                // registration is allowed again.
                                if (auth.currentUser?.uid == sessionUid) {
                                    FcmTokenLifecycle.restoreAfterAbortedLogout(sessionUid, token)
                                        ?.addOnFailureListener { error ->
                                            android.util.Log.w(
                                                "LeaveManager",
                                                "Nie udało się przywrócić tokenu FCM po przerwanym wylogowaniu.",
                                                error
                                            )
                                            if (auth.currentUser?.uid == sessionUid) {
                                                message = "Sesja pozostaje aktywna, ale nie udało się zsynchronizować powiadomień. Wyloguj się i zaloguj ponownie po przywróceniu połączenia."
                                                messageIsError = true
                                                roleError = null
                                            }
                                        }
                                } else {
                                    FcmTokenLifecycle.endLogout(sessionUid)
                                }
                            }
                        }
                    }
                }
            }
            .addOnFailureListener {
                if (completionGate.isCompleted()) return@addOnFailureListener
                keepSessionAfterTokenLookupFailure()
            }
    }

    val context = LocalContext.current
    LaunchedEffect(signedInEmail) {
        if (signedInEmail != null && Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            (context as? Activity)?.requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                1001
            )
        }
    }

    LaunchedEffect(signedInEmail, signedInRole) {
        val sessionUid = auth.currentUser?.uid
        if (signedInEmail != null && signedInRole != null && sessionUid != null) {
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token ->
                    // Token retrieval is asynchronous; do not attach it to a
                    // different account if the user signed out or switched sessions.
                    if (auth.currentUser?.uid == sessionUid) {
                        FcmTokenLifecycle.register(sessionUid, token)
                            ?.addOnFailureListener { error ->
                                android.util.Log.w("LeaveManager", "Nie udało się zarejestrować tokenu powiadomień.", error)
                            }
                    }
                }
                .addOnFailureListener { error ->
                    android.util.Log.w("LeaveManager", "Nie udało się pobrać tokenu powiadomień.", error)
                }
        }
    }

    LaunchedEffect(signedInEmail, roleRefreshAttempt) {
        if (signedInEmail == null) {
            signedInRole = null
            roleError = null
        } else {
            signedInRole = null
            roleError = null
            val sessionUser = auth.currentUser
            if (sessionUser == null || sessionUser.email != signedInEmail) {
                roleError = "Sesja logowania wygasła. Zaloguj się ponownie."
            } else {
                sessionUser.getIdToken(true)?.addOnSuccessListener { token ->
                    // Firebase Task callbacks can outlive this effect. Never let a
                    // previous account's token select the role for a newer session.
                    if (auth.currentUser?.uid == sessionUser.uid &&
                        auth.currentUser?.email == signedInEmail
                    ) {
                        val role = token.claims["role"] as? String
                        if (role in listOf("employee", "manager", "admin")) {
                            signedInRole = role
                        } else {
                            roleError = "Konto nie ma jeszcze przypisanej prawidłowej roli. Skontaktuj się z administratorem firmy."
                        }
                    }
                }?.addOnFailureListener { error ->
                    if (auth.currentUser?.uid == sessionUser.uid &&
                        auth.currentUser?.email == signedInEmail
                    ) {
                        roleError = error.localizedMessage ?: "Nie udało się sprawdzić uprawnień konta."
                    }
                }
            }
        }
    }

    MaterialTheme {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            when {
                demoMode -> LeaveDashboard(onLogout = { demoMode = false })
                signedInEmail != null && roleError != null -> {
                    Column(
                        Modifier.fillMaxSize().padding(24.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text("Nie można ustalić uprawnień", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.height(8.dp))
                        Text(roleError.orEmpty(), color = MaterialTheme.colorScheme.error)
                        Spacer(Modifier.height(16.dp))
                        Button(onClick = { roleRefreshAttempt++ }, modifier = Modifier.fillMaxWidth()) {
                            Text("Spróbuj ponownie")
                        }
                        TextButton(onClick = { performLogout() }) { Text("Wyloguj") }
                    }
                }
                signedInEmail != null && signedInRole == null -> {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }
                signedInEmail != null && signedInRole == "admin" -> {
                    AdminHomeScreen(
                        email = signedInEmail.orEmpty(),
                        onLogout = { performLogout() }
                    )
                }
                signedInEmail != null && signedInRole == "manager" -> {
                    ManagerHomeScreen(
                        email = signedInEmail.orEmpty(),
                        onLogout = { performLogout() }
                    )
                }
                signedInEmail != null -> {
                    EmployeeHomeScreen(
                        email = signedInEmail.orEmpty(),
                        onLogout = { performLogout() }
                    )
                }
                else -> {
                    Column(
                        Modifier.fillMaxSize().padding(24.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text("Leave Manager", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
                        Spacer(Modifier.height(8.dp))
                        Text("Zarządzanie urlopami pracowników")
                        Spacer(Modifier.height(24.dp))
                        Text(
                            if (isRegisterMode) "Utwórz konto" else "Zaloguj się",
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.SemiBold
                        )
                        Spacer(Modifier.height(12.dp))
                        OutlinedTextField(
                            value = email, onValueChange = { email = it; message = "" },
                            label = { Text("Adres e-mail") }, modifier = Modifier.fillMaxWidth(),
                            singleLine = true, enabled = !loading
                        )
                        Spacer(Modifier.height(10.dp))
                        OutlinedTextField(
                            value = password, onValueChange = { password = it; message = "" },
                            label = { Text("Hasło") }, visualTransformation = PasswordVisualTransformation(),
                            modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !loading
                        )
                        if (isRegisterMode) {
                            Spacer(Modifier.height(6.dp))
                            Text("Hasło musi mieć co najmniej 6 znaków.", style = MaterialTheme.typography.labelSmall)
                        }
                        if (message.isNotBlank()) {
                            Spacer(Modifier.height(10.dp))
                            Text(
                                message,
                                color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                        Spacer(Modifier.height(16.dp))
                        Button(
                            enabled = !loading,
                            onClick = {
                                val normalizedEmail = email.trim()
                                when {
                                    normalizedEmail.isBlank() || !android.util.Patterns.EMAIL_ADDRESS.matcher(normalizedEmail).matches() -> {
                                        message = "Wpisz poprawny adres e-mail."
                                        messageIsError = true
                                    }
                                    password.length < 6 -> {
                                        message = "Hasło musi mieć co najmniej 6 znaków."
                                        messageIsError = true
                                    }
                                    else -> {
                                        loading = true
                                        message = ""
                                        val task = if (isRegisterMode) {
                                            auth.createUserWithEmailAndPassword(normalizedEmail, password)
                                        } else {
                                            auth.signInWithEmailAndPassword(normalizedEmail, password)
                                        }
                                        task.addOnCompleteListener { result ->
                                            if (!result.isSuccessful) {
                                                loading = false
                                                message = authenticationErrorMessage((result.exception as? com.google.firebase.auth.FirebaseAuthException)?.errorCode, isRegisterMode)
                                                messageIsError = true
                                            } else {
                                                val user = result.result?.user
                                                if (user == null) {
                                                    loading = false
                                                    message = "Firebase nie zwrócił danych użytkownika. Spróbuj ponownie."
                                                    messageIsError = true
                                                } else if (isRegisterMode || !user.isEmailVerified) {
                                                    user.sendEmailVerification().addOnCompleteListener { verification ->
                                                        loading = false
                                                        auth.signOut()
                                                        signedInEmail = null
                                                        password = ""
                                                        message = if (verification.isSuccessful) {
                                                            "Wysłaliśmy link weryfikacyjny na adres $normalizedEmail. Potwierdź adres, a następnie zaloguj się."
                                                        } else {
                                                            "Konto zostało utworzone, ale nie udało się wysłać wiadomości weryfikacyjnej. Spróbuj zalogować się ponownie, aby ponowić wysyłkę."
                                                        }
                                                        messageIsError = !verification.isSuccessful
                                                    }
                                                } else {
                                                    loading = false
                                                    signedInEmail = user.email ?: normalizedEmail
                                                    message = ""
                                                    password = ""
                                                }
                                            }
                                        }
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            if (loading) CircularProgressIndicator(
                                modifier = Modifier.size(18.dp),
                                strokeWidth = 2.dp,
                                color = MaterialTheme.colorScheme.onPrimary
                            ) else Text(if (isRegisterMode) "Zarejestruj konto" else "Zaloguj")
                        }
                        if (!isRegisterMode) {
                            TextButton(
                                enabled = !loading,
                                onClick = {
                                    val normalizedEmail = email.trim()
                                    if (normalizedEmail.isBlank() || !android.util.Patterns.EMAIL_ADDRESS.matcher(normalizedEmail).matches()) {
                                        message = "Najpierw wpisz poprawny adres e-mail."
                                        messageIsError = true
                                    } else {
                                        loading = true
                                        auth.sendPasswordResetEmail(normalizedEmail).addOnCompleteListener { result ->
                                            loading = false
                                            message = if (result.isSuccessful) {
                                                "Jeśli konto istnieje, wysłaliśmy instrukcję zmiany hasła na adres $normalizedEmail."
                                            } else {
                                                "Nie udało się wysłać instrukcji zmiany hasła. Spróbuj ponownie."
                                            }
                                            messageIsError = !result.isSuccessful
                                        }
                                    }
                                }
                            ) { Text("Nie pamiętasz hasła?") }
                        }
                        TextButton(
                            enabled = !loading,
                            onClick = {
                                isRegisterMode = !isRegisterMode
                                message = ""
                            }
                        ) {
                            Text(if (isRegisterMode) "Mam już konto – logowanie" else "Nie mam konta – rejestracja")
                        }
                        HorizontalDivider(Modifier.padding(vertical = 8.dp))
                        Text("Podgląd bez logowania", style = MaterialTheme.typography.labelMedium)
                        OutlinedButton(
                            enabled = !loading,
                            onClick = { demoMode = true },
                            modifier = Modifier.fillMaxWidth()
                        ) { Text("Otwórz tryb demonstracyjny") }
                    }
                }
            }
        }
    }
}

@Composable
private fun LeaveDashboard(onLogout: () -> Unit) {
    var showForm by remember { mutableStateOf(false) }
    var startText by remember { mutableStateOf(LocalDate.now().plusDays(7).toString()) }
    var endText by remember { mutableStateOf(LocalDate.now().plusDays(11).toString()) }
    var note by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var requests by remember { mutableStateOf(listOf<LeaveItem>()) }

    val remainingDays = 26 - requests.sumOf { it.days }
    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.weight(1f)) {
                Text("Moje urlopy", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                Text("Tryb demonstracyjny", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
            TextButton(onClick = onLogout) { Text("Wyjdź z demo") }
        }
        Spacer(Modifier.height(16.dp))
        Card(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().padding(20.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Column {
                    Text("Przykładowy limit", style = MaterialTheme.typography.labelLarge)
                    Text("$remainingDays dni", style = MaterialTheme.typography.headlineLarge, color = MaterialTheme.colorScheme.primary)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text("Wnioski w tej sesji", style = MaterialTheme.typography.labelLarge)
                    Text("${requests.size}", style = MaterialTheme.typography.headlineLarge)
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        if (showForm) {
            Text("Nowy wniosek urlopowy", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(startText, { startText = it; error = "" }, label = { Text("Data od (RRRR-MM-DD)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(endText, { endText = it; error = "" }, label = { Text("Data do (RRRR-MM-DD)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(note, { note = it }, label = { Text("Uwagi (opcjonalnie)") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
            val calculated = runCatching { LeaveCalculator.countWorkingDays(LocalDate.parse(startText), LocalDate.parse(endText)) }.getOrNull()
            if (calculated != null) Text("Dni robocze: $calculated", style = MaterialTheme.typography.bodyMedium)
            if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = {
                    val result = runCatching {
                        val from = LocalDate.parse(startText)
                        val to = LocalDate.parse(endText)
                        val days = LeaveCalculator.countWorkingDays(from, to)
                        require(!from.isBefore(LocalDate.now())) { "Data rozpoczęcia nie może być z przeszłości." }
                        require(days > 0) { "Wybierz zakres zawierający dni robocze." }
                        require(days <= remainingDays) { "Brak wystarczającego limitu urlopu." }
                        require(requests.none { LeaveCalculator.overlaps(from, to, it.from, it.to) }) {
                            "Ten termin nakłada się na inny złożony wniosek."
                        }
                        LeaveItem(from, to, days, note)
                    }
                    result.onSuccess {
                        requests = requests + it
                        showForm = false
                        note = ""
                        error = ""
                    }.onFailure { error = it.message ?: "Nieprawidłowe dane." }
                }, modifier = Modifier.weight(1f)) { Text("Złóż wniosek") }
                OutlinedButton(onClick = { showForm = false; error = "" }) { Text("Anuluj") }
            }
        } else {
            Button(onClick = { showForm = true }, modifier = Modifier.fillMaxWidth()) { Text("＋  Złóż wniosek urlopowy") }
        }
        Spacer(Modifier.height(20.dp))
        Text("Historia wniosków", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(8.dp))
        if (requests.isEmpty()) {
            Text("Nie masz jeszcze żadnych wniosków.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(requests) { item ->
                    Card(Modifier.fillMaxWidth()) {
                        Row(Modifier.fillMaxWidth().padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("${item.from} – ${item.to}", fontWeight = FontWeight.SemiBold)
                                Text("${item.days} dni roboczych" + if (item.note.isNotBlank()) " • ${item.note}" else "")
                            }
                            Text(item.status, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.weight(1f))
        Text(
            "Dane demonstracyjne są lokalne i znikają po zamknięciu aplikacji.",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
