package pl.leavemanager.android

import java.util.concurrent.atomic.AtomicBoolean

internal enum class UnregisterCompletionDecision {
    COMPLETE_LOGOUT,
    KEEP_SESSION,
    RESTORE_TOKEN
}

/**
 * Coordinates the timeout and Firebase callbacks for one logout attempt.
 *
 * Only one callback may own finalization. If the timeout already won while an
 * unregister request was in flight, its late result must restore the token
 * rather than signing out an otherwise active session.
 */
internal class LogoutCompletionGate {
    private val completed = AtomicBoolean(false)

    fun tryClaimCompletion(): Boolean = completed.compareAndSet(false, true)

    fun isCompleted(): Boolean = completed.get()

    fun onUnregisterCompleted(successful: Boolean): UnregisterCompletionDecision {
        if (tryClaimCompletion()) {
            return if (successful) {
                UnregisterCompletionDecision.COMPLETE_LOGOUT
            } else {
                UnregisterCompletionDecision.KEEP_SESSION
            }
        }
        return UnregisterCompletionDecision.RESTORE_TOKEN
    }
}
