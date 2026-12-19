package pl.leavemanager.android

import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.HttpsCallableResult

/**
 * Serializes FCM token registration with logout for each signed-in UID.
 *
 * A registration that was already sent is allowed to finish before unregister
 * runs. New registrations are rejected from beginLogout() until endLogout().
 */
internal object FcmTokenLifecycle {
    private val lock = Any()
    private val loggingOut = mutableSetOf<String>()
    private val pendingRegistrations = mutableMapOf<String, MutableSet<Task<HttpsCallableResult>>>()

    fun register(uid: String, token: String): Task<HttpsCallableResult>? = synchronized(lock) {
        if (token.isBlank() || loggingOut.contains(uid) ||
            FirebaseAuth.getInstance().currentUser?.uid != uid
        ) return@synchronized null

        val task = FirebaseFunctions.getInstance("europe-west1")
            .getHttpsCallable("registerFcmToken")
            .call(mapOf("token" to token))
        val tasks = pendingRegistrations.getOrPut(uid) { mutableSetOf() }
        tasks.add(task)
        task.addOnCompleteListener {
            synchronized(lock) {
                pendingRegistrations[uid]?.let { pending ->
                    pending.remove(task)
                    if (pending.isEmpty()) pendingRegistrations.remove(uid)
                }
            }
        }
        task
    }

    fun beginLogout(uid: String) {
        synchronized(lock) { loggingOut.add(uid) }
    }

    fun unregisterAfterPending(uid: String, token: String): Task<HttpsCallableResult> {
        val pending = synchronized(lock) {
            pendingRegistrations[uid]?.toList().orEmpty()
        }
        return Tasks.whenAllComplete(pending).continueWithTask {
            if (FirebaseAuth.getInstance().currentUser?.uid != uid) {
                Tasks.forException(IllegalStateException("Sesja użytkownika uległa zmianie."))
            } else {
                FirebaseFunctions.getInstance("europe-west1")
                    .getHttpsCallable("unregisterFcmToken")
                    .call(mapOf("token" to token))
            }
        }
    }

    /**
     * A logout can time out in the UI after unregister has already reached the
     * server. If the same session is still active, restore its token before
     * allowing normal registrations again. The backend register operation is
     * idempotent for a UID/token pair.
     */
    fun restoreAfterAbortedLogout(uid: String, token: String): Task<HttpsCallableResult>? {
        val completion = TaskCompletionSource<HttpsCallableResult>()
        val reserved = synchronized(lock) {
            if (token.isBlank() || FirebaseAuth.getInstance().currentUser?.uid != uid) {
                loggingOut.remove(uid)
                false
            } else {
                // Reserve atomically with the session check. A concurrent
                // logout cannot miss this restoration in its pending snapshot.
                pendingRegistrations.getOrPut(uid) { mutableSetOf() }.add(completion.task)
                true
            }
        }
        if (!reserved) return null

        completion.task.addOnCompleteListener {
            synchronized(lock) {
                pendingRegistrations[uid]?.let { pending ->
                    pending.remove(completion.task)
                    if (pending.isEmpty()) pendingRegistrations.remove(uid)
                }
                loggingOut.remove(uid)
            }
        }

        // Firebase work runs outside the lifecycle monitor. The reserved task
        // keeps registrations blocked until the restoration has completed.
        try {
            FirebaseFunctions.getInstance("europe-west1")
                .getHttpsCallable("registerFcmToken")
                .call(mapOf("token" to token))
                .addOnCompleteListener { result ->
                    if (result.isSuccessful) {
                        completion.trySetResult(result.result)
                    } else {
                        completion.trySetException(
                            result.exception ?: IllegalStateException("Nie udało się przywrócić tokenu FCM.")
                        )
                    }
                }
        } catch (error: Exception) {
            completion.trySetException(error)
            android.util.Log.w(
                "LeaveManager",
                "Nie udało się rozpocząć przywracania tokenu FCM.",
                error
            )
        }
        return completion.task
    }
    fun awaitPendingRegistrations(uid: String): Task<Void> {
        val pending = synchronized(lock) {
            pendingRegistrations[uid]?.toList().orEmpty()
        }
        return Tasks.whenAllComplete(pending).continueWithTask { Tasks.forResult<Void>(null) }
    }

    fun endLogout(uid: String) {
        synchronized(lock) { loggingOut.remove(uid) }
    }
}
