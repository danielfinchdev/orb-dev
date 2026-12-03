package dev.orb.app.account

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle

/**
 * Opens the provider's pages in the system browser as a Custom Tab, never in a WebView: the browser keeps the user's own
 * sessions and the app never sees what is typed there. This speaks the documented Custom Tabs intent protocol directly
 * (an ACTION_VIEW with the session extra) so no library is needed; a browser without Custom Tabs just shows a normal tab.
 */
object CustomTabs {
    private const val EXTRA_SESSION = "android.support.customtabs.extra.SESSION"
    private const val SERVICE_ACTION = "android.support.customtabs.action.CustomTabsService"

    /** The browser to prefer: the user's default when it supports Custom Tabs, else the first that does, else none. */
    fun chooseBrowser(defaultPackage: String?, supporting: List<String>): String? =
        if (defaultPackage != null && defaultPackage in supporting) defaultPackage else supporting.firstOrNull()

    /** Builds the intent for [url]; [pkg] is the Custom Tabs capable browser, or null for the default one. */
    fun intent(url: String, pkg: String?): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        putExtras(Bundle().apply { putBinder(EXTRA_SESSION, null) })
        if (pkg != null) setPackage(pkg)
        addCategory(Intent.CATEGORY_BROWSABLE)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** Opens [url]; false when no browser could show it. Only https (and loopback http for tests) is ever opened. */
    fun open(context: Context, url: String): Boolean {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" && uri.scheme != "http") return false
        val pm = context.packageManager
        val pkg = try {
            val supporting = pm.queryIntentServices(Intent(SERVICE_ACTION), 0).mapNotNull { it.serviceInfo?.packageName }.distinct()
            val default = pm.resolveActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")), PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
            chooseBrowser(default, supporting)
        } catch (e: Exception) {
            null
        }
        return try {
            context.startActivity(intent(url, pkg))
            true
        } catch (e: ActivityNotFoundException) {
            // The chosen package vanished or cannot handle it: one more try with whatever browser the system picks.
            try { context.startActivity(intent(url, null)); true } catch (e2: ActivityNotFoundException) { false }
        }
    }
}
