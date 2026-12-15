package dev.orb.app.account

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AccountCallbackTest {
    private val ok = "https://meet-orb.app/app/orb/callback?code=a&state=b"
    private fun extract(action: String? = Intent.ACTION_VIEW, data: String? = ok, flags: Int = 0) = AccountCallback.extract(action, data, flags)

    @Test fun theExactAppLinkIsPassedOn() { assertEquals(ok, extract()) }

    @Test fun onlyViewIntentsCount() {
        assertNull(extract(action = Intent.ACTION_SEND))
        assertNull(extract(action = null))
        assertNull(extract(data = null))
    }

    @Test fun lookAlikeUrisAreIgnored() {
        for (bad in listOf(
            "https://meet-orb.app/app/orb/callback/x?code=a", "https://meet-orb.app/app/orb/callbackx", "https://meet-orb.app/app/orb",
            "http://meet-orb.app/app/orb/callback", "https://evil.example/app/orb/callback", "https://meet-orb.app.evil.example/app/orb/callback",
            "https://user@meet-orb.app/app/orb/callback", "https://meet-orb.app:8443/app/orb/callback", "dev.orb.app://callback",
        )) assertNull(bad, extract(data = bad))
    }

    @Test fun anIntentReopenedFromTheRecentsListIsIgnored() {
        assertNull(extract(flags = Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY))
        assertEquals(ok, extract(flags = Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
