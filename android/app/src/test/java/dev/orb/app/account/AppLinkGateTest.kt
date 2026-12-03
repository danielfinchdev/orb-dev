package dev.orb.app.account

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLinkGateTest {
    @Test fun beforeApi31ThereIsNothingToAskSoItIsAllowed() {
        assertTrue(AppLinkGate.ready(30, null))
        assertTrue(AppLinkGate.ready(24, 0))
    }

    @Test fun fromApi31TheDomainMustBeVerifiedOrChosenByTheUser() {
        assertTrue(AppLinkGate.ready(34, 2))
        assertTrue(AppLinkGate.ready(34, 1))
        assertFalse(AppLinkGate.ready(34, 0))
        assertFalse(AppLinkGate.ready(34, null))
    }
}
