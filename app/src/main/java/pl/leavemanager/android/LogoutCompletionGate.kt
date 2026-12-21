package pl.leavemanager.android

internal enum class UnregisterCompletionDecision {
    COMPLETE_LOGOUT,
    KEEP_SESSION,
    RESTORE_TOKEN
}

internal enum class LogoutTimeoutDecision {
    ABORT_BEFORE_UNREGISTER,
    WAIT_FOR_UNREGISTER,
    ALREADY_COMPLETED
}

/**
 * Coordinates token removal and the logout timeout.
 *
 * The unregister operation must be marked as started atomically with respect
 * to timeout handling. If timeout wins after unregister starts, the UID stays
 * blocked until the late unregister result has been compensated.
 */
internal class LogoutCompletionGate {
    private val lock = Any()
    private var completed = false
    private var unregisterStarted = false

    fun tryClaimCompletion(): Boolean = synchronized(lock) {
        if (completed) {
            false
        } else {
            completed = true
            true
        }
    }

    fun isCompleted(): Boolean = synchronized(lock) { completed }

    fun tryFinishWithoutUnregister(): Boolean = synchronized(lock) {
        if (completed || unregisterStarted) {
            false
        } else {
            completed = true
            true
        }
    }

    fun tryStartUnregister(): Boolean = synchronized(lock) {
        if (completed || unregisterStarted) {
            false
        } else {
            unregisterStarted = true
            true
        }
    }

    fun onTimeout(): LogoutTimeoutDecision = synchronized(lock) {
        if (completed) {
            LogoutTimeoutDecision.ALREADY_COMPLETED
        } else {
            completed = true
            if (unregisterStarted) {
                LogoutTimeoutDecision.WAIT_FOR_UNREGISTER
            } else {
                LogoutTimeoutDecision.ABORT_BEFORE_UNREGISTER
            }
        }
    }

    fun onUnregisterCompleted(successful: Boolean): UnregisterCompletionDecision =
        synchronized(lock) {
            if (!unregisterStarted) {
                return@synchronized UnregisterCompletionDecision.KEEP_SESSION
            }
            if (completed) {
                UnregisterCompletionDecision.RESTORE_TOKEN
            } else {
                completed = true
                if (successful) {
                    UnregisterCompletionDecision.COMPLETE_LOGOUT
                } else {
                    UnregisterCompletionDecision.KEEP_SESSION
                }
            }
        }
}
