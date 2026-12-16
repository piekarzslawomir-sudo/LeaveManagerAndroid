package pl.leavemanager.android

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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { LeaveManagerApp() }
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
    var demoMode by remember { mutableStateOf(false) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    MaterialTheme {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            if (demoMode) {
                LeaveDashboard(onLogout = { demoMode = false })
            } else {
                Column(
                    Modifier.fillMaxSize().padding(24.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Text("Leave Manager", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(8.dp))
                    Text("Zarządzanie urlopami pracowników")
                    Spacer(Modifier.height(28.dp))
                    OutlinedTextField(
                        value = email, onValueChange = { email = it },
                        label = { Text("Adres e-mail") }, modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(
                        value = password, onValueChange = { password = it },
                        label = { Text("Hasło") }, visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(), singleLine = true
                    )
                    Spacer(Modifier.height(16.dp))
                    Text(
                        "Logowanie i rejestracja zostaną uruchomione po skonfigurowaniu Firebase.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Spacer(Modifier.height(16.dp))
                    Button(onClick = { demoMode = true }, modifier = Modifier.fillMaxWidth()) {
                        Text("Otwórz podgląd demonstracyjny")
                    }
                    TextButton(onClick = { password = "" }) { Text("Wyczyść hasło") }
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
            TextButton(onClick = onLogout) { Text("Wyloguj") }
        }
        Spacer(Modifier.height(16.dp))
        Card(Modifier.fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().padding(20.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Column {
                    Text("Dostępny limit", style = MaterialTheme.typography.labelLarge)
                    Text("$remainingDays dni", style = MaterialTheme.typography.headlineLarge, color = MaterialTheme.colorScheme.primary)
                }
                Column(horizontalAlignment = Alignment.End) {
                    Text("Złożone wnioski", style = MaterialTheme.typography.labelLarge)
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
            if (calculated != null) {
                Text("Dni robocze: $calculated", style = MaterialTheme.typography.bodyMedium)
            }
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
            "Dane są przykładowe i zapisywane tylko lokalnie na czas działania aplikacji.",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}
