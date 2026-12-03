package dev.orb.app.account

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CustomTabsTest {
    @Test fun prefersTheDefaultBrowserWhenItSupportsCustomTabs() {
        assertEquals("com.brave", CustomTabs.chooseBrowser("com.brave", listOf("com.chrome", "com.brave")))
    }

    @Test fun fallsBackToAnyBrowserThatSupportsThem() {
        assertEquals("com.chrome", CustomTabs.chooseBrowser("com.other", listOf("com.chrome", "com.brave")))
        assertEquals("com.chrome", CustomTabs.chooseBrowser(null, listOf("com.chrome")))
    }

    @Test fun usesTheSystemDefaultWhenNoneSupportsThem() {
        assertNull(CustomTabs.chooseBrowser("com.other", emptyList()))
    }
}
