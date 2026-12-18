package pl.leavemanager.android

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.firebase.functions.FirebaseFunctions
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

private data class RemoteLeaveRequest(
    val id: String,
    val startDate: String,
    val endDate: String,
    val workingDays: Int,
    val note: String,
    val status: String
)

private data class EmployeeLeaveData(
    val displayName: String,
    val department: String,
    val availableDays: Double,
    val usedDays: Double,
    val requests: List<RemoteLeaveRequest>,
    val nextCursor: String?
)

@Composable
fun EmployeeHomeScreen(email: String, onLogout: () -> Unit) {
    val functions = remember { FirebaseFunctions.getInstance("europe-west1") }
    var data by remember { mutableStateOf<EmployeeLeaveData?>(null) }
    var loading by remember { mutableStateOf(true) }
    var loadingMore by remember { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var messageIsError by remember { mutableStateOf(false) }
    var showForm by remember { mutableStateOf(false) }
    var showStartDatePicker by remember { mutableStateOf(false) }
    var showEndDatePicker by remember { mutableStateOf(false) }
    var startDate by remember { mutableStateOf(LocalDate.now().plusDays(7).toString()) }
    var endDate by remember { mutableStateOf(LocalDate.now().plusDays(11).toString()) }
    var note by remember { mutableStateOf("") }
    var dataLoadGeneration by remember { mutableIntStateOf(0) }

    fun loadData(cursor: String? = null) {
        // Refresh invalidates any older page request so stale history cannot
        // overwrite the refreshed balance or append records from an old page.
        if (cursor == null) {
            dataLoadGeneration++
            loading = true
            loadingMore = false
        } else {
            loadingMore = true
        }
        val requestGeneration = dataLoadGeneration
        val payload = mutableMapOf<String, Any>("limit" to 50)
        if (cursor != null) payload["cursor"] = cursor
        functions.getHttpsCallable("getMyLeaveData").call(payload)
            .addOnSuccessListener { result ->
                if (requestGeneration != dataLoadGeneration) return@addOnSuccessListener
                @Suppress("UNCHECKED_CAST")
                val root = result.getData() as? Map<String, Any?>
                val employee = root?.get("employee") as? Map<String, Any?>
                val balance = root?.get("balance") as? Map<String, Any?>
                val rawRequests = root?.get("requests") as? List<Map<String, Any?>>
                if (employee == null || balance == null) {
                    message = "Serwer zwrócił niekompletne dane konta."
                    messageIsError = true
                } else {
                    val requests = rawRequests.orEmpty().mapNotNull { item ->
                        val id = item["id"] as? String ?: return@mapNotNull null
                        RemoteLeaveRequest(
                            id = id,
                            startDate = item["startDate"] as? String ?: "",
                            endDate = item["endDate"] as? String ?: "",
                            workingDays = (item["workingDays"] as? Number)?.toInt() ?: 0,
                            note = item["note"] as? String ?: "",
                            status = item["status"] as? String ?: "unknown"
                        )
                    }.sortedByDescending { it.startDate }
                    val nextCursor = root?.get("nextCursor") as? String
                    val current = data
                    data = if (cursor == null || current == null) {
                        EmployeeLeaveData(
                            displayName = employee["displayName"] as? String ?: "",
                            department = employee["department"] as? String ?: "",
                            availableDays = (balance["availableDays"] as? Number)?.toDouble() ?: 0.0,
                            usedDays = (balance["usedDays"] as? Number)?.toDouble() ?: 0.0,
                            requests = requests,
                            nextCursor = nextCursor
                        )
                    } else {
                        current.copy(
                            requests = (current.requests + requests).distinctBy { it.id }
                                .sortedByDescending { it.startDate },
                            nextCursor = nextCursor
                        )
                    }
                    message = ""
                }
                loading = false
                loadingMore = false
            }
            .addOnFailureListener { error ->
                if (requestGeneration != dataLoadGeneration) return@addOnFailureListener
                // Keep the last successfully loaded account data visible when
                // a manual refresh fails; a network error does not mean the
                // employee account has become inactive.
                loading = false
                loadingMore = false
                message = error.localizedMessage ?: "Nie udało się pobrać danych pracownika."
                messageIsError = true
            }
    }

    LaunchedEffect(Unit) { loadData() }

    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Text("Leave Manager", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                Text(email, style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = onLogout) { Text("Wyloguj") }
        }
        Spacer(Modifier.height(16.dp))
        if (loading && data == null) {
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (data == null) {
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(18.dp)) {
                    Text("Konto nie jest jeszcze aktywne", style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.height(8.dp))
                    Text(message.ifBlank { "Skontaktuj się z administratorem firmy, aby przypisał Cię do firmy, kierownika i salda urlopowego." })
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { loadData() }, modifier = Modifier.fillMaxWidth()) { Text("Sprawdź ponownie") }
                }
            }
        } else {
            val employeeData = data!!
            if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (message.isNotBlank() && !showForm) {
                Spacer(Modifier.height(6.dp))
                Text(message, color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            }
            Text(
                employeeData.displayName.ifBlank { "Moje konto pracownika" },
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold
            )
            if (employeeData.department.isNotBlank()) {
                Text(employeeData.department, style = MaterialTheme.typography.bodySmall)
            }
            Spacer(Modifier.height(12.dp))
            Card(Modifier.fillMaxWidth()) {
                Row(
                    Modifier.fillMaxWidth().padding(18.dp),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column {
                        Text("Dostępne dni", style = MaterialTheme.typography.labelLarge)
                        Text(employeeData.availableDays.toString(), style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text("Wykorzystane", style = MaterialTheme.typography.labelLarge)
                        Text(employeeData.usedDays.toString(), style = MaterialTheme.typography.headlineMedium)
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            if (showForm) {
                Text("Nowy wniosek", style = MaterialTheme.typography.titleLarge)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = startDate,
                    onValueChange = {},
                    readOnly = true,
                    label = { Text("Data rozpoczęcia") },
                    trailingIcon = {
                        IconButton(onClick = { showStartDatePicker = true }) {
                            Icon(Icons.Default.DateRange, contentDescription = "Wybierz datę rozpoczęcia")
                        }
                    },
                    modifier = Modifier.fillMaxWidth().clickable { showStartDatePicker = true },
                    singleLine = true
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = endDate,
                    onValueChange = {},
                    readOnly = true,
                    label = { Text("Data zakończenia") },
                    trailingIcon = {
                        IconButton(onClick = { showEndDatePicker = true }) {
                            Icon(Icons.Default.DateRange, contentDescription = "Wybierz datę zakończenia")
                        }
                    },
                    modifier = Modifier.fillMaxWidth().clickable { showEndDatePicker = true },
                    singleLine = true
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = note, onValueChange = { note = it },
                    label = { Text("Uwagi (opcjonalnie)") }, modifier = Modifier.fillMaxWidth(), minLines = 2
                )
                if (message.isNotBlank()) {
                    Spacer(Modifier.height(6.dp))
                    Text(message, color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = !submitting,
                        modifier = Modifier.weight(1f),
                        onClick = {
                            val from = runCatching { LocalDate.parse(startDate) }.getOrNull()
                            val to = runCatching { LocalDate.parse(endDate) }.getOrNull()
                            if (from == null || to == null || to.isBefore(from)) {
                                message = "Wprowadź prawidłowy zakres dat w formacie RRRR-MM-DD."
                                messageIsError = true
                            } else if (note.length > 500) {
                                message = "Uwagi mogą mieć maksymalnie 500 znaków."
                                messageIsError = true
                            } else {
                                submitting = true
                                message = ""
                                functions.getHttpsCallable("submitLeaveRequest").call(
                                    mapOf("startDate" to startDate, "endDate" to endDate, "note" to note)
                                ).addOnSuccessListener {
                                    submitting = false
                                    showForm = false
                                    note = ""
                                    message = "Wniosek został wysłany do kierownika."
                                    messageIsError = false
                                    loadData()
                                }.addOnFailureListener { error ->
                                    submitting = false
                                    message = error.localizedMessage ?: "Nie udało się wysłać wniosku."
                                    messageIsError = true
                                }
                            }
                        }
                    ) {
                        if (submitting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Text("Wyślij wniosek")
                    }
                    OutlinedButton(onClick = { showForm = false; message = "" }) { Text("Anuluj") }
                }
            } else {
                Button(onClick = { showForm = true; message = "" }, modifier = Modifier.fillMaxWidth()) {
                    Text("＋  Złóż wniosek urlopowy")
                }
            }
            if (showStartDatePicker) {
                LeaveDatePickerDialog(
                    initialDate = runCatching { LocalDate.parse(startDate) }.getOrDefault(LocalDate.now()),
                    onDismiss = { showStartDatePicker = false },
                    onDateSelected = { selected ->
                        startDate = selected.toString()
                        if (runCatching { LocalDate.parse(endDate).isBefore(selected) }.getOrDefault(false)) {
                            endDate = selected.toString()
                        }
                        message = ""
                    }
                )
            }
            if (showEndDatePicker) {
                LeaveDatePickerDialog(
                    initialDate = runCatching { LocalDate.parse(endDate) }.getOrDefault(LocalDate.now()),
                    minimumDate = runCatching { LocalDate.parse(startDate) }.getOrDefault(LocalDate.now()),
                    onDismiss = { showEndDatePicker = false },
                    onDateSelected = { selected ->
                        endDate = selected.toString()
                        message = ""
                    }
                )
            }
            if (message.isNotBlank() && !showForm) {
                Spacer(Modifier.height(8.dp))
                Text(message, color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            }
            Spacer(Modifier.height(16.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Historia wniosków", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                TextButton(enabled = !loading && !loadingMore, onClick = { loadData() }) { Text("Odśwież") }
            }
            if (employeeData.requests.isEmpty()) {
                Text("Brak złożonych wniosków.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                LazyColumn(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(employeeData.requests, key = { it.id }) { item ->
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(14.dp)) {
                                Text("${item.startDate} – ${item.endDate}", fontWeight = FontWeight.SemiBold)
                                Text("${item.workingDays} dni roboczych")
                                if (item.note.isNotBlank()) Text(item.note, style = MaterialTheme.typography.bodySmall)
                                Text(
                                    when (item.status) {
                                        "pending" -> "Oczekuje na decyzję"
                                        "approved" -> "Zatwierdzony"
                                        "rejected" -> "Odrzucony"
                                        else -> item.status
                                    },
                                    color = MaterialTheme.colorScheme.primary,
                                    style = MaterialTheme.typography.labelLarge
                                )
                            }
                        }
                    }
                    if (employeeData.nextCursor != null) {
                        item {
                            OutlinedButton(
                                onClick = { loadData(employeeData.nextCursor) },
                                enabled = !loadingMore,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                if (loadingMore) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                                else Text("Załaduj kolejne wnioski")
                            }
                        }
                    }
                }
            }
        }
    }
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LeaveDatePickerDialog(
    initialDate: LocalDate,
    minimumDate: LocalDate = LocalDate.now(),
    onDismiss: () -> Unit,
    onDateSelected: (LocalDate) -> Unit
) {
    val today = remember { LocalDate.now() }
    val pickerState = rememberDatePickerState(
        initialSelectedDateMillis = initialDate.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
        selectableDates = object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long): Boolean {
                val date = Instant.ofEpochMilli(utcTimeMillis).atZone(ZoneOffset.UTC).toLocalDate()
                return LeaveCalculator.isSelectableLeaveDate(date, today, minimumDate)
            }

            override fun isSelectableYear(year: Int): Boolean = year >= today.year
        }
    )
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(
                enabled = pickerState.selectedDateMillis != null,
                onClick = {
                    pickerState.selectedDateMillis?.let { millis ->
                        onDateSelected(Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate())
                    }
                    onDismiss()
                }
            ) { Text("Wybierz") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Anuluj") }
        }
    ) {
        DatePicker(state = pickerState)
    }
}
