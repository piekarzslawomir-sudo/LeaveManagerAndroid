package pl.leavemanager.android

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.style.TextAlign
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.TextStyle
import java.util.Locale
import com.google.firebase.functions.FirebaseFunctions

private data class ManagerLeaveRequest(
    val id: String,
    val employeeName: String,
    val department: String,
    val startDate: String,
    val endDate: String,
    val workingDays: Int,
    val note: String,
    val status: String
)

private data class TeamAbsence(
    val id: String, val employeeName: String, val department: String,
    val startDate: LocalDate, val endDate: LocalDate, val workingDays: Int, val status: String
)

@Composable
fun ManagerHomeScreen(email: String, isAdmin: Boolean = false, onLogout: () -> Unit) {
    val functions = remember { FirebaseFunctions.getInstance("europe-west1") }
    var requests by remember { mutableStateOf<List<ManagerLeaveRequest>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var loadingMore by remember { mutableStateOf(false) }
    var nextCursor by remember { mutableStateOf<String?>(null) }
    var requestLoadGeneration by remember { mutableStateOf(0) }
    var actionInProgress by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf("") }
    var messageIsError by remember { mutableStateOf(false) }
    var requestError by remember { mutableStateOf<String?>(null) }
    var requestSearch by remember { mutableStateOf("") }
    var requestStatusFilter by remember { mutableStateOf("all") }
    var calendarMonth by remember { mutableStateOf(YearMonth.now()) }
    var calendarAbsences by remember { mutableStateOf<List<TeamAbsence>>(emptyList()) }
    var calendarLoading by remember { mutableStateOf(true) }
    var calendarError by remember { mutableStateOf<String?>(null) }
    var calendarLoadGeneration by remember { mutableStateOf(0) }
    var selectedCalendarDay by remember { mutableStateOf<LocalDate?>(null) }

    fun loadRequests(status: String = requestStatusFilter, cursor: String? = null) {
        requestLoadGeneration += 1
        val generation = requestLoadGeneration
        if (cursor == null) {
            requestError = null
            loading = true
            loadingMore = false
            nextCursor = null
            // A status-filter refresh must not leave requests from the previous
            // filter visible if the new request fails.
            requests = emptyList()
        } else {
            loadingMore = true
        }
        val payload = mutableMapOf<String, Any>("status" to status, "limit" to 50)
        if (cursor != null) payload["cursor"] = cursor
        functions.getHttpsCallable("getManagerLeaveRequests").call(payload)
            .addOnSuccessListener { result ->
                if (generation != requestLoadGeneration) return@addOnSuccessListener
                @Suppress("UNCHECKED_CAST")
                val root = result.getData() as? Map<String, Any?>
                val raw = root?.get("requests") as? List<Map<String, Any?>>
                val page = raw.orEmpty().mapNotNull { item ->
                    val id = item["id"] as? String ?: return@mapNotNull null
                    ManagerLeaveRequest(
                        id = id,
                        employeeName = item["employeeName"] as? String ?: "Pracownik",
                        department = item["department"] as? String ?: "",
                        startDate = item["startDate"] as? String ?: "",
                        endDate = item["endDate"] as? String ?: "",
                        workingDays = (item["workingDays"] as? Number)?.toInt() ?: 0,
                        note = item["note"] as? String ?: "",
                        status = item["status"] as? String ?: "pending"
                    )
                }
                requests = if (cursor == null) page else (requests + page).distinctBy { it.id }
                nextCursor = root?.get("nextCursor") as? String
                loading = false
                loadingMore = false
                requestError = null
                message = ""
                messageIsError = false
            }
            .addOnFailureListener { error ->
                if (generation != requestLoadGeneration) return@addOnFailureListener
                loading = false
                loadingMore = false
                requestError = error.localizedMessage ?: "Nie udało się pobrać wniosków."
            }
    }

    fun loadCalendar(month: YearMonth = calendarMonth) {
        calendarLoadGeneration += 1
        val generation = calendarLoadGeneration
        calendarLoading = true
        calendarError = null
        // Never show the previous month's absences under a newly selected month
        // if the next calendar request fails.
        calendarAbsences = emptyList()
        functions.getHttpsCallable("getTeamLeaveCalendar").call(mapOf("month" to month.toString()))
            .addOnSuccessListener { result ->
                if (generation != calendarLoadGeneration) return@addOnSuccessListener
                @Suppress("UNCHECKED_CAST")
                val root = result.getData() as? Map<String, Any?>
                val raw = root?.get("absences") as? List<Map<String, Any?>>
                calendarAbsences = raw.orEmpty().mapNotNull { item ->
                    val id = item["id"] as? String ?: return@mapNotNull null
                    val start = runCatching { LocalDate.parse(item["startDate"] as? String ?: "") }.getOrNull() ?: return@mapNotNull null
                    val end = runCatching { LocalDate.parse(item["endDate"] as? String ?: "") }.getOrNull() ?: return@mapNotNull null
                    TeamAbsence(id, item["employeeName"] as? String ?: "Pracownik",
                        item["department"] as? String ?: "", start, end,
                        (item["workingDays"] as? Number)?.toInt() ?: 0,
                        item["status"] as? String ?: "pending")
                }
                calendarLoading = false
            }
            .addOnFailureListener { error ->
                if (generation != calendarLoadGeneration) return@addOnFailureListener
                calendarLoading = false
                calendarError = error.localizedMessage ?: "Nie udało się pobrać kalendarza nieobecności."
            }
    }

    fun decide(requestId: String, approve: Boolean) {
        actionInProgress = requestId
        message = ""
        val functionName = if (approve) "approveLeaveRequest" else "rejectLeaveRequest"
        functions.getHttpsCallable(functionName).call(mapOf("requestId" to requestId))
            .addOnSuccessListener {
                actionInProgress = null
                message = if (approve) "Wniosek został zatwierdzony." else "Wniosek został odrzucony."
                messageIsError = false
                loadRequests(requestStatusFilter)
                loadCalendar()
            }
            .addOnFailureListener { error ->
                actionInProgress = null
                message = error.localizedMessage ?: "Nie udało się rozpatrzyć wniosku."
                messageIsError = true
            }
    }

    LaunchedEffect(Unit) { loadRequests(); loadCalendar() }

    Column(Modifier.fillMaxSize().padding(20.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Text(if (isAdmin) "Panel administratora" else "Panel kierownika", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                Text(email, style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = onLogout) { Text("Wyloguj") }
        }
        Spacer(Modifier.height(16.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Wnioski do rozpatrzenia", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            TextButton(enabled = !loading && !loadingMore, onClick = { loadRequests(requestStatusFilter) }) { Text("Odśwież") }
        }
        Spacer(Modifier.height(18.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Kalendarz zespołu", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            TextButton(onClick = { calendarMonth = calendarMonth.minusMonths(1); selectedCalendarDay = null; loadCalendar(calendarMonth) }) { Text("‹") }
            Text(calendarMonth.month.getDisplayName(TextStyle.FULL, Locale("pl")).replaceFirstChar { it.uppercase(Locale("pl")) } + " " + calendarMonth.year)
            TextButton(onClick = { calendarMonth = calendarMonth.plusMonths(1); selectedCalendarDay = null; loadCalendar(calendarMonth) }) { Text("›") }
            TextButton(enabled = !calendarLoading, onClick = { loadCalendar() }) { Text("Odśwież") }
        }
        if (calendarLoading) LinearProgressIndicator(Modifier.fillMaxWidth()) else if (calendarError != null) {
            Text(calendarError.orEmpty(), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        } else {
            val firstOffset = calendarMonth.atDay(1).dayOfWeek.value - 1
            val cells: List<LocalDate?> = List(firstOffset) { null } + (1..calendarMonth.lengthOfMonth()).map { calendarMonth.atDay(it) }
            Row(Modifier.fillMaxWidth()) {
                listOf("Pn", "Wt", "Śr", "Cz", "Pt", "So", "Nd").forEach {
                    Text(it, modifier = Modifier.weight(1f), textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall)
                }
            }
            LazyVerticalGrid(columns = GridCells.Fixed(7), modifier = Modifier.fillMaxWidth().height(220.dp), userScrollEnabled = false) {
                items(cells.size) { index ->
                    val day = cells[index]
                    val count = if (day == null) 0 else calendarAbsences.count { !it.startDate.isAfter(day) && !it.endDate.isBefore(day) }
                    Surface(
                        modifier = Modifier.padding(2.dp).height(42.dp),
                        shape = MaterialTheme.shapes.small,
                        color = if (day != null && selectedCalendarDay == day) MaterialTheme.colorScheme.primaryContainer
                            else if (count > 0) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceVariant,
                        onClick = { if (day != null) selectedCalendarDay = if (selectedCalendarDay == day) null else day }
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            if (day != null) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(day.dayOfMonth.toString(), style = MaterialTheme.typography.bodySmall)
                                if (count > 0) Text(count.toString(), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }
            val visibleAbsences = calendarAbsences.filter { absence ->
                selectedCalendarDay?.let { !absence.startDate.isAfter(it) && !absence.endDate.isBefore(it) } ?: true
            }
            Text(if (selectedCalendarDay != null) "Nieobecności: $selectedCalendarDay" else "Wnioski i zatwierdzone urlopy w tym miesiącu",
                style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            if (visibleAbsences.isEmpty()) {
                Text("Brak nieobecności w wybranym zakresie.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                Column(Modifier.heightIn(max = 150.dp).verticalScroll(androidx.compose.foundation.rememberScrollState())) {
                    visibleAbsences.forEach { absence ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(absence.employeeName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                                Text("${absence.startDate} – ${absence.endDate} · ${absence.workingDays} dni", style = MaterialTheme.typography.bodySmall)
                            }
                            Text(if (absence.status == "approved") "Zatwierdzony" else "Oczekuje",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (absence.status == "approved") MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.tertiary)
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        if (message.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(message, color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        }
        Text("Filtruj wnioski", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        OutlinedTextField(
            value = requestSearch,
            onValueChange = { requestSearch = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Szukaj pracownika lub działu") },
            singleLine = true
        )
        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            listOf("all" to "Wszystkie", "pending" to "Oczekujące", "approved" to "Zatwierdzone", "rejected" to "Odrzucone").forEach { (value, label) ->
                FilterChip(
                    selected = requestStatusFilter == value,
                    onClick = { requestStatusFilter = value; loadRequests(value) },
                    label = { Text(label) }
                )
            }
        }
        Text("Załadowano: ${requests.size} wniosków", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (nextCursor != null) {
            Text(
                "Wyszukiwanie obejmuje załadowane strony. Pobierz kolejne wnioski, aby rozszerzyć wyniki.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        if (requestError != null) {
            Text("Nie udało się pobrać wniosków: ${requestError.orEmpty()}", color = MaterialTheme.colorScheme.error)
            OutlinedButton(
                onClick = {
                    val cursor = nextCursor
                    if (cursor == null) loadRequests(requestStatusFilter) else loadRequests(requestStatusFilter, cursor)
                },
                enabled = !loading && !loadingMore
            ) { Text("Ponów pobieranie") }
        }
        val visibleRequests = requests.filter { item ->
            val query = requestSearch.trim().lowercase(Locale("pl"))
            query.isBlank() || item.employeeName.lowercase(Locale("pl")).contains(query) ||
                item.department.lowercase(Locale("pl")).contains(query)
        }
        if (loading) {
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (visibleRequests.isEmpty()) {
            Column(Modifier.fillMaxWidth().weight(1f), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center) {
                if (requestError != null) {
                    Text("Nie można wyświetlić wyników z powodu błędu pobierania.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    Text("Brak wniosków dla wybranych filtrów.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (nextCursor != null) {
                    OutlinedButton(
                        onClick = { loadRequests(requestStatusFilter, nextCursor) },
                        enabled = !loadingMore
                    ) {
                        if (loadingMore) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        else Text("Załaduj kolejne wnioski")
                    }
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                items(visibleRequests, key = { it.id }) { item ->
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth().padding(14.dp)) {
                            Text(item.employeeName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                            if (item.department.isNotBlank()) {
                                Text(item.department, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Spacer(Modifier.height(8.dp))
                            Text("${item.startDate} – ${item.endDate}", fontWeight = FontWeight.Medium)
                            Text("${item.workingDays} dni roboczych")
                            Text(
                                when (item.status) {
                                    "approved" -> "Zatwierdzony"
                                    "rejected" -> "Odrzucony"
                                    else -> "Oczekuje na decyzję"
                                },
                                style = MaterialTheme.typography.labelMedium,
                                color = when (item.status) {
                                    "approved" -> MaterialTheme.colorScheme.primary
                                    "rejected" -> MaterialTheme.colorScheme.error
                                    else -> MaterialTheme.colorScheme.tertiary
                                }
                            )
                            if (item.note.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text("Uwagi: ${item.note}")
                            }
                            Spacer(Modifier.height(12.dp))
                            if (item.status == "pending") Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    enabled = actionInProgress == null,
                                    modifier = Modifier.weight(1f),
                                    onClick = { decide(item.id, true) }
                                ) {
                                    if (actionInProgress == item.id) {
                                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                                    } else Text("Zatwierdź")
                                }
                                OutlinedButton(
                                    enabled = actionInProgress == null,
                                    modifier = Modifier.weight(1f),
                                    onClick = { decide(item.id, false) }
                                ) { Text("Odrzuć") }
                            }
                        }
                    }
                }
                if (nextCursor != null) {
                    item {
                        OutlinedButton(
                            onClick = { loadRequests(requestStatusFilter, nextCursor) },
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
