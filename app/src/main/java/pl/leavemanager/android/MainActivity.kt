package pl.leavemanager.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { LeaveManagerScreen() }
    }
}

@Composable
fun LeaveManagerScreen() {
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("Zaloguj się, aby zarządzać urlopami.") }

    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Text("Leave Manager", style = MaterialTheme.typography.headlineLarge)
                Spacer(Modifier.height(8.dp))
                Text("Zarządzanie urlopami pracowników")
                Spacer(Modifier.height(28.dp))
                OutlinedTextField(
                    value = email, onValueChange = { email = it },
                    label = { Text("Adres e-mail") }, modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = password, onValueChange = { password = it },
                    label = { Text("Hasło") }, visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(Modifier.height(20.dp))
                Button(onClick = { message = "Logowanie nie jest jeszcze aktywne — najpierw podłącz Firebase Authentication." },
                    modifier = Modifier.fillMaxWidth()) { Text("Zaloguj się") }
                TextButton(onClick = { message = "Rejestracja będzie dostępna po podłączeniu Firebase Authentication." }) {
                    Text("Utwórz konto")
                }
                Spacer(Modifier.height(12.dp))
                Text(message, style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}
