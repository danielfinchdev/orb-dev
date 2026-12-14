package dev.orb.app.account

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ResolveInfo
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CustomTabsTest {
    private val app: Application get() = ApplicationProvider.getApplicationContext()

    @Test fun theDefaultBrowserIsUsedWhenItSupportsCustomTabs() {
        assertEquals(CustomTabs.Plan.Tab("com.brave"), CustomTabs.plan("com.brave", listOf("com.chrome", "com.brave")))
    }

    @Test fun aDefaultBrowserWithoutCustomTabsGetsAPlainView() {
        assertEquals(CustomTabs.Plan.Plain("com.other"), CustomTabs.plan("com.other", listOf("com.chrome")))
    }

    @Test fun withoutADefaultBrowserTheSystemChooserDecides() {
        assertEquals(CustomTabs.Plan.Chooser, CustomTabs.plan(null, listOf("com.chrome")))
        assertEquals(CustomTabs.Plan.Chooser, CustomTabs.plan("android", listOf("com.chrome")))
    }

    @Test fun onlyHttpsAndLoopbackHttpAreOpenable() {
        assertTrue(CustomTabs.isOpenable("https://id.example/authorize?x=1"))
        assertTrue(CustomTabs.isOpenable("http://127.0.0.1:8080/authorize"))
        assertTrue(CustomTabs.isOpenable("http://localhost/authorize"))
        for (bad in listOf("http://id.example/authorize", "javascript:alert(1)", "intent://x#Intent;end", "file:///etc/hosts", "content://x/y", "nonsense", "")) {
            assertFalse(bad, CustomTabs.isOpenable(bad))
        }
    }

    @Test fun theTabIntentTargetsTheBrowserAndCarriesTheSessionExtra() {
        val i = CustomTabs.tabIntent("https://id.example/a", "com.brave")
        assertEquals(Intent.ACTION_VIEW, i.action)
        assertEquals("com.brave", i.`package`)
        assertTrue(i.extras!!.containsKey("android.support.customtabs.extra.SESSION"))
        assertTrue(i.categories.contains(Intent.CATEGORY_BROWSABLE))
    }

    @Test fun anUnopenableUrlStartsNothing() {
        assertFalse(CustomTabs.open(app, "http://id.example/a"))
        assertFalse(CustomTabs.open(app, "javascript:alert(1)"))
        assertNull(shadowOf(app).nextStartedActivity)
    }

    private fun installBrowser(pkg: String) {
        val info = ResolveInfo().apply { activityInfo = ActivityInfo().apply { packageName = pkg; name = "Main" } }
        shadowOf(app.packageManager).addResolveInfoForIntent(CustomTabs.probeIntent(), info)
    }

    @Test fun withNoBrowserAtAllNothingIsStarted() {
        assertFalse(CustomTabs.open(app, "https://id.example/a"))
        assertNull(shadowOf(app).nextStartedActivity)
    }

    @Test fun aDefaultBrowserWithoutCustomTabsIsTargetedDirectly() {
        installBrowser("com.plain.browser")
        assertTrue(CustomTabs.open(app, "https://id.example/a"))
        assertEquals("com.plain.browser", shadowOf(app).nextStartedActivity.`package`)
    }

    @Test fun theChooserIsRestrictedToBrowsers() {
        // "android" is the system resolver: no default browser is set.
        installBrowser("android")
        assertTrue(CustomTabs.open(app, "https://id.example/a"))
        val started = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_CHOOSER, started.action)
        val inner = started.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
        assertEquals("https://id.example/a", inner.dataString)
        val selector = inner.selector!!
        assertTrue(selector.categories.contains(Intent.CATEGORY_BROWSABLE))
        assertEquals("https", selector.data!!.scheme)
    }

    @Test fun aFailureToStartIsReportedNotThrown() {
        val ctx: Context = object : ContextWrapper(app) {
            override fun startActivity(intent: Intent) { throw SecurityException("blocked") }
        }
        assertFalse(CustomTabs.open(ctx, "https://id.example/a"))
    }
}
