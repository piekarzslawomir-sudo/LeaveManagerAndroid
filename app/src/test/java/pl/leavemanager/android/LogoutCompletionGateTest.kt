package pl.leavemanager.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class LogoutCompletionGateTest {
    @Test
    fun onlyOneConcurrentCallbackCanClaimLogoutCompletion() {
        val gate = LogoutCompletionGate()
        val ready = CountDownLatch(8)
        val start = CountDownLatch(1)
        val winners = AtomicInteger(0)
        val executor = Executors.newFixedThreadPool(8)

        try {
            repeat(8) {
                executor.submit {
                    ready.countDown()
                    check(start.await(5, TimeUnit.SECONDS))
                    if (gate.tryClaimCompletion()) winners.incrementAndGet()
                }
            }

            assertTrue("Workers did not become ready", ready.await(5, TimeUnit.SECONDS))
            start.countDown()
            executor.shutdown()
            assertTrue("Workers did not finish", executor.awaitTermination(5, TimeUnit.SECONDS))

            assertEquals(1, winners.get())
            assertTrue(gate.isCompleted())
            assertFalse(gate.tryClaimCompletion())
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun tokenLookupFailureKeepsSessionAndDoesNotStartUnregister() {
        val gate = LogoutCompletionGate()

        assertTrue(gate.tryFinishWithoutUnregister())
        assertFalse(gate.tryStartUnregister())
        assertFalse(gate.tryFinishWithoutUnregister())
        assertEquals(LogoutTimeoutDecision.ALREADY_COMPLETED, gate.onTimeout())
    }

    @Test
    fun timeoutWinsOverLateTokenLookupFailure() {
        val gate = LogoutCompletionGate()

        assertEquals(LogoutTimeoutDecision.ABORT_BEFORE_UNREGISTER, gate.onTimeout())
        assertFalse(gate.tryFinishWithoutUnregister())
        assertFalse(gate.tryStartUnregister())
    }

    @Test
    fun timeoutBeforeUnregisterReleasesLifecycleWithoutStartingUnregister() {
        val gate = LogoutCompletionGate()

        assertEquals(LogoutTimeoutDecision.ABORT_BEFORE_UNREGISTER, gate.onTimeout())
        assertFalse(gate.tryStartUnregister())
        assertEquals(LogoutTimeoutDecision.ALREADY_COMPLETED, gate.onTimeout())
    }

    @Test
    fun unregisterCanOnlyBeStartedOnce() {
        val gate = LogoutCompletionGate()

        assertTrue(gate.tryStartUnregister())
        assertFalse(gate.tryStartUnregister())
        assertEquals(LogoutTimeoutDecision.WAIT_FOR_UNREGISTER, gate.onTimeout())
    }

    @Test
    fun timeoutAfterUnregisterStartsKeepsLifecycleBlockedUntilCompensation() {
        val gate = LogoutCompletionGate()
        assertTrue(gate.tryStartUnregister())

        assertEquals(LogoutTimeoutDecision.WAIT_FOR_UNREGISTER, gate.onTimeout())
        assertEquals(
            UnregisterCompletionDecision.RESTORE_TOKEN,
            gate.onUnregisterCompleted(successful = true)
        )
        assertEquals(
            UnregisterCompletionDecision.RESTORE_TOKEN,
            gate.onUnregisterCompleted(successful = false)
        )
    }

    @Test
    fun successfulUnregisterOwnsLogoutWhenItFinishesBeforeTimeout() {
        val gate = LogoutCompletionGate()
        assertTrue(gate.tryStartUnregister())

        assertEquals(
            UnregisterCompletionDecision.COMPLETE_LOGOUT,
            gate.onUnregisterCompleted(successful = true)
        )
        assertEquals(LogoutTimeoutDecision.ALREADY_COMPLETED, gate.onTimeout())
    }

    @Test
    fun failedUnregisterKeepsSessionWhenItFinishesBeforeTimeout() {
        val gate = LogoutCompletionGate()
        assertTrue(gate.tryStartUnregister())

        assertEquals(
            UnregisterCompletionDecision.KEEP_SESSION,
            gate.onUnregisterCompleted(successful = false)
        )
        assertTrue(gate.isCompleted())
    }

    @Test
    fun completionCanBeClaimedOnceWhenTimeoutWinsBeforeFirebaseCallback() {
        val gate = LogoutCompletionGate()

        assertEquals(LogoutTimeoutDecision.ABORT_BEFORE_UNREGISTER, gate.onTimeout())
        assertTrue(gate.isCompleted())
        assertFalse(gate.tryClaimCompletion())
    }

    @Test
    fun completionCanBeClaimedOnceWhenFirebaseCallbackWinsBeforeTimeout() {
        val gate = LogoutCompletionGate()
        assertTrue(gate.tryStartUnregister())

        assertEquals(
            UnregisterCompletionDecision.COMPLETE_LOGOUT,
            gate.onUnregisterCompleted(successful = true)
        )
        assertTrue(gate.isCompleted())
        assertEquals(LogoutTimeoutDecision.ALREADY_COMPLETED, gate.onTimeout())
    }
}
