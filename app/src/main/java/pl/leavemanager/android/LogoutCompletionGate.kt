package pl.leavemanager.android

import java.util.concurrent.atomic.AtomicBoolean

/**
 * Gives exactly one asynchronous logout outcome ownership of finalization.
 *
 * The timeout and Firebase callbacks can race on different threads. The winner
 * may sign out and clear the session; losing callbacks must only perform
 * recovery work and must never finalize the same attempt a second time.
 */
internal class LogoutCompletionGate {
    private val completed = AtomicBoolean(false)

    fun tryClaimCompletion(): Boolean = completed.compareAndSet(false, true)

    fun isCompleted(): Boolean = completed.get()
}
