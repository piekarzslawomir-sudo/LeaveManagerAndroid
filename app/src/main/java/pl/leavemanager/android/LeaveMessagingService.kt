package pl.leavemanager.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class LeaveMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        if (BuildConfig.DEBUG) {
            com.google.firebase.functions.FirebaseFunctions.getInstance("europe-west1")
                .useEmulator(BuildConfig.FIREBASE_EMULATOR_HOST, 5001)
        }
        val auth = com.google.firebase.auth.FirebaseAuth.getInstance()
        val sessionUid = auth.currentUser?.uid ?: return
        if (auth.currentUser?.uid != sessionUid) return
        com.google.firebase.functions.FirebaseFunctions.getInstance("europe-west1")
            .getHttpsCallable("registerFcmToken")
            .call(mapOf("token" to token))
            .addOnFailureListener { error ->
                android.util.Log.w("LeaveManager", "Nie udało się zarejestrować odświeżonego tokenu FCM.", error)
            }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val channelId = "leave_updates"
        val manager = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(
                    channelId,
                    "Powiadomienia urlopowe",
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply {
                    description = "Informacje o nowych i rozpatrzonych wnioskach urlopowych."
                }
            )
        }

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pendingIntent = launchIntent?.let {
            PendingIntent.getActivity(
                this,
                0,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val notification = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.ic_menu_my_calendar)
            .setContentTitle(message.notification?.title ?: "Leave Manager")
            .setContentText(message.notification?.body ?: "Masz nową informację dotyczącą urlopu.")
            .setStyle(NotificationCompat.BigTextStyle().bigText(
                message.notification?.body ?: "Masz nową informację dotyczącą urlopu."
            ))
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .build()

        NotificationManagerCompat.from(this).notify(
            (System.currentTimeMillis() and 0x7FFFFFFF).toInt(),
            notification
        )
    }
}
