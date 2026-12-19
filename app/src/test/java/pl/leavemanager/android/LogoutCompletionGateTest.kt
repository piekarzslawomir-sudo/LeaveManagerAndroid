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
    fun successfulUnregisterOwnsLogoutWhenItFinishesFirst() {
        val gate = LogoutCompletionGate()

        assertEquals(
            UnregisterCompletionDecision.COMPLETE_LOGOUT,
            gate.onUnregisterCompleted(successful = true)
        )
        assertEquals(
            UnregisterCompletionDecision.RESTORE_TOKEN,
            gate.onUnregisterCompleted(successful = true)
        )
    }

    @Test
    fun failedUnregisterKeepsSessionWhenItFinishesFirst() {
        val gate = LogoutCompletionGate()

        assertEquals(
            UnregisterCompletionDecision.KEEP_SESSION,
            gate.onUnregisterCompleted(successful = false)
        )
        assertTrue(gate.isCompleted())
    }

    @Test
    fun lateUnregisterRestoresTokenRegardlessOfServerResultAfterTimeout() {
        listOf(true, false).forEach { unregisterSucceeded ->
            val gate = LogoutCompletionGate()
            assertTrue(gate.tryClaimCompletion()) // timeout wins

            assertEquals(
                UnregisterCompletionDecision.RESTORE_TOKEN,
                gate.onUnregisterCompleted(successful = unregisterSucceeded)
            )
        }
    }

    @Test
    fun completionCanBeClaimedOnceWhenTimeoutWinsBeforeFirebaseCallback() {
        val gate = LogoutCompletionGate()

        assertTrue(gate.tryClaimCompletion()) // timeout
        assertTrue(gate.isCompleted())
        assertFalse(gate.tryClaimCompletion()) // late Firebase callback
    }

    @Test
    fun completionCanBeClaimedOnceWhenFirebaseCallbackWinsBeforeTimeout() {
        val gate = LogoutCompletionGate()

        assertTrue(gate.tryClaimCompletion()) // unregister callback
        assertTrue(gate.isCompleted())
        assertFalse(gate.tryClaimCompletion()) // late timeout
    }
}
