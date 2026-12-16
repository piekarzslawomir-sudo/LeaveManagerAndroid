package pl.leavemanager.android

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.firebase.functions.FirebaseFunctions

private data class ManagerLeaveRequest(
    val id: String,
    val employeeName: String,
    val department: String,
    val startDate: String,
    val endDate: String,
    val workingDays: Int,
    val note: String
)

@Composable
fun ManagerHomeScreen(email: String, isAdmin: Boolean = false, onLogout: () -> Unit) {
    val functions = remember { FirebaseFunctions.getInstance("europe-west1") }
    var requests by remember { mutableStateOf<List<ManagerLeaveRequest>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var actionInProgress by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf("") }
    var messageIsError by remember { mutableStateOf(false) }

    fun loadRequests() {
        loading = true
        functions.getHttpsCallable("getPendingLeaveRequests").call()
            .addOnSuccessListener { result ->
                @Suppress("UNCHECKED_CAST")
                val root = result.getData() as? Map<String, Any?>
                val raw = root?.get("requests") as? List<Map<String, Any?>>
                requests = raw.orEmpty().mapNotNull { item ->
                    val id = item["id"] as? String ?: return@mapNotNull null
                    ManagerLeaveRequest(
                        id = id,
                        employeeName = item["employeeName"] as? String ?: "Pracownik",
                        department = item["department"] as? String ?: "",
                        startDate = item["startDate"] as? String ?: "",
                        endDate = item["endDate"] as? String ?: "",
                        workingDays = (item["workingDays"] as? Number)?.toInt() ?: 0,
                        note = item["note"] as? String ?: ""
                    )
                }
                loading = false
                message = if (requests.isEmpty()) "Brak wniosków oczekujących na decyzję." else ""
                messageIsError = false
            }
            .addOnFailureListener { error ->
                loading = false
                message = error.localizedMessage ?: "Nie udało się pobrać wniosków."
                messageIsError = true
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
                loadRequests()
            }
            .addOnFailureListener { error ->
                actionInProgress = null
                message = error.localizedMessage ?: "Nie udało się rozpatrzyć wniosku."
                messageIsError = true
            }
    }

    LaunchedEffect(Unit) { loadRequests() }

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
            TextButton(enabled = !loading, onClick = { loadRequests() }) { Text("Odśwież") }
        }
        if (message.isNotBlank()) {
            Spacer(Modifier.height(8.dp))
            Text(message, color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        }
        if (loading) {
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (requests.isEmpty()) {
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                Text("Nie ma obecnie wniosków oczekujących.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                items(requests, key = { it.id }) { item ->
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth().padding(14.dp)) {
                            Text(item.employeeName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                            if (item.department.isNotBlank()) {
                                Text(item.department, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Spacer(Modifier.height(8.dp))
                            Text("${item.startDate} – ${item.endDate}", fontWeight = FontWeight.Medium)
                            Text("${item.workingDays} dni roboczych")
                            if (item.note.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text("Uwagi: ${item.note}")
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
            }
        }
    }
}
