package pl.leavemanager.android

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.firebase.functions.FirebaseFunctions

private data class AdminAuditLog(val id: String, val actorUid: String, val action: String, val targetId: String, val createdAt: Long?)
private data class AdminDepartment(val id: String, val name: String, val active: Boolean)
private data class AdminHoliday(val id: String, val date: String, val name: String)
private data class AdminManager(val uid: String, val displayName: String, val department: String)

private data class AdminEmployee(
    val uid: String, val displayName: String, val department: String, val managerUid: String,
    val role: String, val active: Boolean, val availableDays: Double, val usedDays: Double, val annualLimit: Double
)

@Composable
fun AdminHomeScreen(email: String, onLogout: () -> Unit) {
    val functions = remember { FirebaseFunctions.getInstance("europe-west1") }
    var employees by remember { mutableStateOf<List<AdminEmployee>>(emptyList()) }
    var managers by remember { mutableStateOf<List<AdminManager>>(emptyList()) }
    var employeeNextCursor by remember { mutableStateOf<String?>(null) }
    var loadingMoreEmployees by remember { mutableStateOf(false) }
    var auditLogs by remember { mutableStateOf<List<AdminAuditLog>>(emptyList()) }
    var departments by remember { mutableStateOf<List<AdminDepartment>>(emptyList()) }
    var holidays by remember { mutableStateOf<List<AdminHoliday>>(emptyList()) }
    var newDepartmentName by remember { mutableStateOf("") }
    var editingDepartmentId by remember { mutableStateOf<String?>(null) }
    var holidayDate by remember { mutableStateOf("") }
    var holidayName by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    var managingSettings by remember { mutableStateOf(false) }
    var uid by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var department by remember { mutableStateOf("") }
    var managerUid by remember { mutableStateOf("") }
    var role by remember { mutableStateOf("employee") }
    var annualLimit by remember { mutableStateOf("26") }
    var managerMenuExpanded by remember { mutableStateOf(false) }
    var departmentMenuExpanded by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var messageIsError by remember { mutableStateOf(false) }
    var pendingActiveChange by remember { mutableStateOf<Pair<AdminEmployee, Boolean>?>(null) }
    var employeeSearch by remember { mutableStateOf("") }
    var departmentFilter by remember { mutableStateOf("Wszystkie") }
    var roleFilter by remember { mutableStateOf("all") }
    var activeFilter by remember { mutableStateOf("all") }
    var directoryLoadGeneration by remember { mutableIntStateOf(0) }
    var directoryLoadError by remember { mutableStateOf<String?>(null) }

    fun loadEmployees(cursor: String? = null) {
        val previousDirectoryError = directoryLoadError
        // A refresh invalidates any older page request. Its late callback must
        // never append stale employees or replace the refreshed directory.
        if (cursor == null) {
            directoryLoadError = null
            directoryLoadGeneration++
            loading = true
            loadingMoreEmployees = false
        } else {
            loadingMoreEmployees = true
        }
        val requestGeneration = directoryLoadGeneration
        val payload = mutableMapOf<String, Any>("limit" to 100)
        if (cursor != null) payload["cursor"] = cursor
        functions.getHttpsCallable("getAdminDirectory").call(payload)
            .addOnSuccessListener { result ->
                if (requestGeneration != directoryLoadGeneration) return@addOnSuccessListener
                @Suppress("UNCHECKED_CAST")
                val root = result.getData() as? Map<String, Any?>
                val raw = root?.get("employees") as? List<Map<String, Any?>>
                val rawManagers = root?.get("managers") as? List<Map<String, Any?>>
                val rawAudit = root?.get("auditLogs") as? List<Map<String, Any?>>
                val rawDepartments = root?.get("departments") as? List<Map<String, Any?>>
                val rawHolidays = root?.get("holidays") as? List<Map<String, Any?>>
                if (cursor == null) {
                    departments = rawDepartments.orEmpty().mapNotNull { item ->
                        val id = item["id"] as? String ?: return@mapNotNull null
                        AdminDepartment(id, item["name"] as? String ?: "", item["active"] as? Boolean ?: true)
                    }
                    holidays = rawHolidays.orEmpty().mapNotNull { item ->
                        val id = item["id"] as? String ?: return@mapNotNull null
                        AdminHoliday(id, item["date"] as? String ?: "", item["name"] as? String ?: "Święto firmowe")
                    }
                    auditLogs = rawAudit.orEmpty().mapNotNull { item ->
                        val id = item["id"] as? String ?: return@mapNotNull null
                        AdminAuditLog(id, item["actorUid"] as? String ?: "", item["action"] as? String ?: "",
                            item["targetId"] as? String ?: "", (item["createdAt"] as? Number)?.toLong())
                    }
                    managers = rawManagers.orEmpty().mapNotNull { item ->
                        val id = item["uid"] as? String ?: return@mapNotNull null
                        AdminManager(id, item["displayName"] as? String ?: "", item["department"] as? String ?: "")
                    }
                }
                val pageEmployees = raw.orEmpty().mapNotNull { item ->
                    val id = item["uid"] as? String ?: return@mapNotNull null
                    AdminEmployee(
                        uid = id,
                        displayName = item["displayName"] as? String ?: "",
                        department = item["department"] as? String ?: "",
                        managerUid = item["managerUid"] as? String ?: "",
                        role = item["role"] as? String ?: "employee",
                        active = item["active"] as? Boolean ?: false,
                        availableDays = (item["availableDays"] as? Number)?.toDouble() ?: 0.0,
                        usedDays = (item["usedDays"] as? Number)?.toDouble() ?: 0.0,
                        annualLimit = (item["annualLimit"] as? Number)?.toDouble() ?: 0.0
                    )
                }
                employees = if (cursor == null) pageEmployees else
                    (employees + pageEmployees).distinctBy { it.uid }
                employeeNextCursor = root?.get("nextCursor") as? String
                directoryLoadError = null
                if (previousDirectoryError != null && message == previousDirectoryError) {
                    message = ""
                    messageIsError = false
                }
                loading = false
                loadingMoreEmployees = false
            }
            .addOnFailureListener { error ->
                if (requestGeneration != directoryLoadGeneration) return@addOnFailureListener
                loading = false
                loadingMoreEmployees = false
                directoryLoadError = error.localizedMessage ?: "Nie udało się pobrać pracowników."
                message = directoryLoadError.orEmpty()
                messageIsError = true
            }
    }

    fun startNewEmployee() {
        uid = ""; displayName = ""; department = ""; managerUid = ""
        role = "employee"; annualLimit = "26"; message = ""; editing = true
    }

    fun editEmployee(employee: AdminEmployee) {
        uid = employee.uid; displayName = employee.displayName; department = employee.department
        managerUid = employee.managerUid; role = employee.role
        annualLimit = employee.annualLimit.toInt().toString()
        message = ""; editing = true
    }

    fun saveEmployee() {
        val normalizedUid = uid.trim()
        val normalizedName = displayName.trim()
        val parsedLimit = annualLimit.toIntOrNull()
        when {
            normalizedUid.isBlank() -> { message = "Wpisz UID konta Firebase Authentication."; messageIsError = true }
            normalizedName.isBlank() -> { message = "Wpisz imię i nazwisko pracownika."; messageIsError = true }
            role == "employee" && managerUid.isBlank() -> { message = "Wybierz kierownika dla pracownika."; messageIsError = true }
            parsedLimit == null || parsedLimit !in 0..60 -> { message = "Roczny limit musi być liczbą całkowitą od 0 do 60."; messageIsError = true }
            else -> {
                saving = true; message = ""
                functions.getHttpsCallable("saveEmployeeProfile").call(
                    mapOf("uid" to normalizedUid, "displayName" to normalizedName,
                        "department" to department.trim(), "managerUid" to managerUid.trim(),
                        "role" to role, "annualLimit" to parsedLimit)
                ).addOnSuccessListener {
                    saving = false; editing = false
                    message = "Profil pracownika został zapisany."; messageIsError = false
                    loadEmployees()
                }.addOnFailureListener { error ->
                    saving = false; message = error.localizedMessage ?: "Nie udało się zapisać profilu."
                    messageIsError = true
                }
            }
        }
    }

    LaunchedEffect(Unit) { loadEmployees() }
    val formScrollState = rememberScrollState()
    val departmentOptions = remember(employees, departments) {
        listOf("Wszystkie") + (departments.map { it.name } + employees.map { it.department })
            .filter { it.isNotBlank() }.distinct().sorted()
    }
    val filteredEmployees = remember(employees, employeeSearch, departmentFilter, roleFilter, activeFilter) {
        val query = employeeSearch.trim().lowercase(java.util.Locale.ROOT)
        employees.filter { employee ->
            val matchesSearch = query.isBlank() ||
                employee.displayName.lowercase(java.util.Locale.ROOT).contains(query) ||
                employee.department.lowercase(java.util.Locale.ROOT).contains(query) ||
                employee.uid.lowercase(java.util.Locale.ROOT).contains(query) ||
                employee.managerUid.lowercase(java.util.Locale.ROOT).contains(query)
            val matchesDepartment = departmentFilter == "Wszystkie" || employee.department == departmentFilter
            val matchesRole = roleFilter == "all" || employee.role == roleFilter
            val matchesActive = activeFilter == "all" ||
                (activeFilter == "active" && employee.active) ||
                (activeFilter == "inactive" && !employee.active)
            matchesSearch && matchesDepartment && matchesRole && matchesActive
        }
    }

    Column(Modifier.fillMaxSize().padding(20.dp).then(if (editing) Modifier.verticalScroll(formScrollState) else Modifier)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Panel administratora", style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
                Text(email, style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = onLogout) { Text("Wyloguj") }
        }
        Spacer(Modifier.height(12.dp))
        if (message.isNotBlank()) {
            Text(message, color = if (messageIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            Spacer(Modifier.height(8.dp))
        }
        if (editing) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Profil pracownika", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                TextButton(enabled = !saving, onClick = { editing = false }) { Text("Anuluj") }
            }
            Text("Konto musi już istnieć w Firebase Authentication i mieć potwierdzony adres e-mail.",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(uid, { uid = it }, label = { Text("UID konta Firebase") }, modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !saving)
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(displayName, { displayName = it }, label = { Text("Imię i nazwisko") }, modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !saving)
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(department, { department = it }, label = { Text("Dział") },
                    modifier = Modifier.weight(1f), singleLine = true, enabled = !saving)
                Box {
                    TextButton(onClick = { departmentMenuExpanded = true }, enabled = !saving) { Text("Lista") }
                    DropdownMenu(expanded = departmentMenuExpanded, onDismissRequest = { departmentMenuExpanded = false }) {
                        departments.filter { it.active }.forEach { item ->
                            DropdownMenuItem(text = { Text(item.name) }, onClick = {
                                department = item.name
                                departmentMenuExpanded = false
                            })
                        }
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            val availableManagers = managers.filter { it.uid != uid }
            val selectedManager = availableManagers.firstOrNull { it.uid == managerUid }
            Text("Bezpośredni kierownik", style = MaterialTheme.typography.labelLarge)
            Box(Modifier.fillMaxWidth()) {
                OutlinedButton(onClick = { managerMenuExpanded = true }, enabled = !saving, modifier = Modifier.fillMaxWidth()) {
                    Text(selectedManager?.let { it.displayName + " (" + it.uid.take(8) + "…)" }
                        ?: if (managerUid.isNotBlank()) "Wybrany kierownik nie jest aktywny" else "Wybierz kierownika")
                }
                DropdownMenu(expanded = managerMenuExpanded, onDismissRequest = { managerMenuExpanded = false }, modifier = Modifier.heightIn(max = 280.dp)) {
                    if (role == "manager") {
                        DropdownMenuItem(text = { Text("Brak przypisanego kierownika") }, onClick = { managerUid = ""; managerMenuExpanded = false })
                    }
                    availableManagers.forEach { manager ->
                        DropdownMenuItem(text = { Text(manager.displayName.ifBlank { "Bez nazwy" } + " • " + manager.department) },
                            onClick = { managerUid = manager.uid; managerMenuExpanded = false })
                    }
                }
            }
            if (availableManagers.isEmpty()) {
                Text("Brak aktywnych kierowników. Najpierw utwórz lub aktywuj konto kierownika.",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            Spacer(Modifier.height(8.dp))
            Text("Rola", style = MaterialTheme.typography.labelLarge)
            Row(verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = role == "employee", onClick = { role = "employee" }, enabled = !saving)
                Text("Pracownik", modifier = Modifier.clickable { role = "employee" })
                Spacer(Modifier.width(16.dp))
                RadioButton(selected = role == "manager", onClick = { role = "manager" }, enabled = !saving)
                Text("Kierownik", modifier = Modifier.clickable { role = "manager" })
            }
            OutlinedTextField(annualLimit, { annualLimit = it }, label = { Text("Roczny limit dni") }, modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !saving)
            Spacer(Modifier.height(12.dp))
            val existingEmployee = employees.firstOrNull { it.uid == uid }
            if (existingEmployee != null) {
                OutlinedButton(
                    onClick = { pendingActiveChange = existingEmployee to !existingEmployee.active },
                    enabled = !saving,
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (existingEmployee.active) "Dezaktywuj konto" else "Aktywuj konto") }
                Spacer(Modifier.height(8.dp))
            }
            Button(onClick = { saveEmployee() }, enabled = !saving, modifier = Modifier.fillMaxWidth()) {
                if (saving) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("Zapisz profil i uprawnienia")
            }
        } else if (managingSettings) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Ustawienia firmy", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    TextButton(onClick = { managingSettings = false }) { Text("Wróć") }
                }
            Spacer(Modifier.height(10.dp))
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text("Działy firmy", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(newDepartmentName, { newDepartmentName = it }, label = { Text("Nazwa nowego działu") },
                            modifier = Modifier.weight(1f), singleLine = true, enabled = !saving)
                        Spacer(Modifier.width(8.dp))
                        Button(enabled = !saving && newDepartmentName.isNotBlank(), onClick = {
                            saving = true
                            functions.getHttpsCallable("saveDepartment").call(
                                mapOf("name" to newDepartmentName.trim(), "id" to editingDepartmentId)
                            ).addOnSuccessListener {
                                saving = false; newDepartmentName = ""; editingDepartmentId = null
                                message = "Zapisano dział."; messageIsError = false; loadEmployees()
                            }
                                .addOnFailureListener { error -> saving = false; message = error.localizedMessage ?: "Nie udało się dodać działu."; messageIsError = true }
                        }) { Text(if (editingDepartmentId == null) "Dodaj" else "Zapisz") }
                    }
                    if (editingDepartmentId != null) {
                        TextButton(enabled = !saving, onClick = { editingDepartmentId = null; newDepartmentName = "" }) {
                            Text("Anuluj edycję")
                        }
                    }
                    departments.forEach { item ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(item.name, modifier = Modifier.weight(1f))
                            TextButton(enabled = !saving, onClick = {
                                editingDepartmentId = item.id
                                newDepartmentName = item.name
                            }) { Text("Edytuj") }
                            TextButton(enabled = !saving, onClick = {
                                saving = true
                                functions.getHttpsCallable("deleteDepartment").call(mapOf("id" to item.id))
                                    .addOnSuccessListener { saving = false; message = "Usunięto dział."; messageIsError = false; loadEmployees() }
                                    .addOnFailureListener { error -> saving = false; message = error.localizedMessage ?: "Nie można usunąć działu."; messageIsError = true }
                            }) { Text("Usuń") }
                        }
                    }
                    if (departments.isEmpty()) Text("Nie dodano jeszcze działów.", style = MaterialTheme.typography.bodySmall)
                }
            }
            Spacer(Modifier.height(8.dp))
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text("Święta firmowe", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    OutlinedTextField(holidayDate, { holidayDate = it }, label = { Text("Data (RRRR-MM-DD)") },
                        modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !saving)
                    OutlinedTextField(holidayName, { holidayName = it }, label = { Text("Nazwa święta") },
                        modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !saving)
                    Button(enabled = !saving && holidayDate.isNotBlank() && holidayName.isNotBlank(), onClick = {
                        saving = true
                        functions.getHttpsCallable("saveCompanyHoliday").call(mapOf("date" to holidayDate.trim(), "name" to holidayName.trim()))
                            .addOnSuccessListener { saving = false; holidayDate = ""; holidayName = ""; message = "Zapisano święto firmowe."; messageIsError = false; loadEmployees() }
                            .addOnFailureListener { error -> saving = false; message = error.localizedMessage ?: "Nie udało się zapisać święta."; messageIsError = true }
                    }, modifier = Modifier.fillMaxWidth()) { Text("Dodaj / zapisz święto") }
                    holidays.forEach { item ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(item.name, fontWeight = FontWeight.Medium)
                                Text(item.date, style = MaterialTheme.typography.bodySmall)
                            }
                            TextButton(enabled = !saving, onClick = {
                                saving = true
                                functions.getHttpsCallable("deleteCompanyHoliday").call(mapOf("id" to item.id))
                                    .addOnSuccessListener { saving = false; message = "Usunięto święto."; messageIsError = false; loadEmployees() }
                                    .addOnFailureListener { error -> saving = false; message = error.localizedMessage ?: "Nie udało się usunąć święta."; messageIsError = true }
                            }) { Text("Usuń") }
                        }
                    }
                    if (holidays.isEmpty()) Text("Nie dodano świąt firmowych.", style = MaterialTheme.typography.bodySmall)
                }
            }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Pracownicy (${if (employeeSearch.isBlank()) employees.size else "${filteredEmployees.size}/${employees.size}"})", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                TextButton(enabled = !loading, onClick = { loadEmployees() }) { Text("Odśwież") }
            }
            Button(onClick = { startNewEmployee() }, modifier = Modifier.fillMaxWidth()) { Text("＋  Dodaj konto do firmy") }
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { managingSettings = true }, modifier = Modifier.fillMaxWidth()) {
                Text("Ustawienia firmy • działy i święta")
            }
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = employeeSearch,
                onValueChange = { employeeSearch = it },
                label = { Text("Szukaj: nazwisko, dział lub UID") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )
            Spacer(Modifier.height(6.dp))
            Text("Dział", style = MaterialTheme.typography.labelLarge)
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                departmentOptions.forEach { option ->
                    FilterChip(
                        selected = departmentFilter == option,
                        onClick = { departmentFilter = option },
                        label = { Text(option) }
                    )
                }
            }
            Text("Rola", style = MaterialTheme.typography.labelLarge)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(selected = roleFilter == "all", onClick = { roleFilter = "all" }, label = { Text("Wszyscy") })
                FilterChip(selected = roleFilter == "employee", onClick = { roleFilter = "employee" }, label = { Text("Pracownicy") })
                FilterChip(selected = roleFilter == "manager", onClick = { roleFilter = "manager" }, label = { Text("Kierownicy") })
            }
            Text("Status konta", style = MaterialTheme.typography.labelLarge)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(selected = activeFilter == "all", onClick = { activeFilter = "all" }, label = { Text("Wszystkie") })
                FilterChip(selected = activeFilter == "active", onClick = { activeFilter = "active" }, label = { Text("Aktywne") })
                FilterChip(selected = activeFilter == "inactive", onClick = { activeFilter = "inactive" }, label = { Text("Nieaktywne") })
            }
            Text(
                "Wyniki: ${filteredEmployees.size} z ${employees.size}" +
                    if (employeeNextCursor != null) " • katalog niepełny" else " • pełny katalog",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            if (employeeNextCursor != null) {
                Text(
                    "Wyszukiwanie i filtry obejmują załadowane rekordy. Pobierz kolejne strony, aby rozszerzyć wyniki.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Spacer(Modifier.height(8.dp))
            if (loading) {
                Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            } else if (employees.isEmpty() && directoryLoadError != null) {
                Column(Modifier.fillMaxWidth().weight(1f), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center) {
                    Text("Nie udało się załadować katalogu pracowników: ${directoryLoadError.orEmpty()}", color = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.height(8.dp))
                    OutlinedButton(onClick = { loadEmployees() }, enabled = !loading) { Text("Spróbuj ponownie") }
                }
            } else if (employees.isEmpty()) {
                Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) { Text("Brak przypisanych pracowników.") }
            } else if (filteredEmployees.isEmpty()) {
                Column(
                    Modifier.fillMaxWidth().weight(1f),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text("Brak pracowników spełniających wybrane kryteria.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (employeeNextCursor != null) {
                        Spacer(Modifier.height(12.dp))
                        OutlinedButton(
                            onClick = { loadEmployees(employeeNextCursor) },
                            enabled = !loadingMoreEmployees,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            if (loadingMoreEmployees) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                            else Text("Załaduj kolejnych pracowników")
                        }
                    }
                }
            } else {
                LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(filteredEmployees, key = { it.uid }) { employee ->
                        Card(Modifier.fillMaxWidth().clickable { editEmployee(employee) }) {
                            Column(Modifier.padding(14.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(employee.displayName.ifBlank { "Bez nazwy" }, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                    Text(if (employee.role == "manager") "Kierownik" else "Pracownik",
                                        color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium)
                                }
                                if (employee.department.isNotBlank()) Text(employee.department, style = MaterialTheme.typography.bodySmall)
                                Text(if (employee.active) "Konto aktywne" else "KONTO NIEAKTYWNE", color = if (employee.active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
                                Text("Saldo: ${employee.availableDays} dni • wykorzystano: ${employee.usedDays} / ${employee.annualLimit}")
                                Text("UID: ${employee.uid}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                if (employee.managerUid.isNotBlank()) Text("Kierownik UID: ${employee.managerUid}", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                    if (employeeNextCursor != null) {
                        item {
                            OutlinedButton(
                                onClick = { loadEmployees(employeeNextCursor) },
                                enabled = !loadingMoreEmployees,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                if (loadingMoreEmployees) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                                else Text("Załaduj kolejnych pracowników")
                            }
                        }
                    }
                    item {
                        Spacer(Modifier.height(12.dp))
                        Text("Ostatnie operacje", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                    }
                    if (auditLogs.isEmpty()) {
                        item { Text("Brak zapisanych operacji administracyjnych.", style = MaterialTheme.typography.bodySmall) }
                    } else {
                        items(auditLogs, key = { "audit-" + it.id }) { log ->
                            Card(Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(12.dp)) {
                                    Text(auditActionLabel(log.action), fontWeight = FontWeight.SemiBold)
                                    Text("Wykonał UID: ${log.actorUid}", style = MaterialTheme.typography.bodySmall)
                                    if (log.targetId.isNotBlank()) Text("Obiekt: ${log.targetId}", style = MaterialTheme.typography.labelSmall)
                                    log.createdAt?.let { timestamp ->
                                        Text(java.text.SimpleDateFormat("dd.MM.yyyy HH:mm", java.util.Locale("pl", "PL")).format(java.util.Date(timestamp)),
                                            style = MaterialTheme.typography.labelSmall)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    pendingActiveChange?.let { (employee, nextActive) ->
        AlertDialog(
            onDismissRequest = { if (!saving) pendingActiveChange = null },
            title = { Text(if (nextActive) "Aktywować konto?" else "Dezaktywować konto?") },
            text = {
                Text(
                    if (nextActive) "Konto ${employee.displayName} zostanie ponownie włączone w Firebase Authentication."
                    else "Konto ${employee.displayName} zostanie zablokowane w Firebase Authentication. Historia wniosków i saldo pozostaną zachowane. Oczekujące wnioski oraz aktywni podwładni kierownika blokują dezaktywację."
                )
            },
            confirmButton = {
                TextButton(enabled = !saving, onClick = {
                    saving = true
                    functions.getHttpsCallable("setEmployeeActive").call(
                        mapOf("uid" to employee.uid, "active" to nextActive)
                    ).addOnSuccessListener {
                        saving = false
                        pendingActiveChange = null
                        editing = false
                        message = if (nextActive) "Konto zostało aktywowane." else "Konto zostało dezaktywowane."
                        messageIsError = false
                        loadEmployees()
                    }.addOnFailureListener { error ->
                        saving = false
                        pendingActiveChange = null
                        message = error.localizedMessage ?: "Nie udało się zmienić statusu konta."
                        messageIsError = true
                    }
                }) { Text(if (nextActive) "Aktywuj" else "Dezaktywuj") }
            },
            dismissButton = {
                TextButton(enabled = !saving, onClick = { pendingActiveChange = null }) { Text("Anuluj") }
            }
        )
    }
}

private fun auditActionLabel(action: String): String = when (action) {
    "employee_profile_saved" -> "Zapisano profil pracownika"
    "department_saved" -> "Zapisano dział"
    "department_deleted" -> "Usunięto dział"
    "company_holiday_saved" -> "Zapisano święto firmowe"
    "company_holiday_deleted" -> "Usunięto święto firmowe"
    "employee_deactivated" -> "Dezaktywowano konto pracownika"
    "employee_reactivated" -> "Aktywowano konto pracownika"
    "leave_request_submitted" -> "Złożono wniosek urlopowy"
    "leave_request_approved" -> "Zatwierdzono wniosek urlopowy"
    "leave_request_rejected" -> "Odrzucono wniosek urlopowy"
    else -> "Operacja: $action"
}
