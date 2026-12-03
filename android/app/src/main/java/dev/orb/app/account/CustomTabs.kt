package dev.orb.app.account

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Opens the provider's pages in the system browser as a Custom Tab, never in a WebView: the browser keeps the user's own
 * sessions and the app never sees what is typed there. This speaks the documented Custom Tabs intent protocol directly
 * (an ACTION_VIEW with the session extra) so no library is needed.
 */
object CustomTabs {
    private const val EXTRA_SESSION = "android.support.customtabs.extra.SESSION"
    private const val SERVICE_ACTION = "android.support.customtabs.action.CustomTabsService"
    private val LOOPBACK = setOf("127.0.0.1", "localhost", "::1")

    sealed interface Plan {
        /** The user's default browser supports Custom Tabs. */
        data class Tab(val pkg: String) : Plan
        /** A default browser without Custom Tabs: a plain view, which the system sends to that browser. */
        data object Plain : Plan
        /** No default browser is set: the system chooser, never a browser we picked for the user. */
        data object Chooser : Plan
    }

    /**
     * [supporting] must already be real browsers (they also resolve a generic https VIEW), not just any app that
     * happens to expose a Custom Tabs service.
     */
    fun plan(defaultPackage: String?, supporting: List<String>): Plan = when {
        defaultPackage == null || defaultPackage == "android" -> Plan.Chooser
        defaultPackage in supporting -> Plan.Tab(defaultPackage)
        else -> Plan.Plain
    }

    /** https always; http only for a loopback host (the local test provider). Anything else is never opened. */
    fun isOpenable(url: String): Boolean {
        val u = url.toHttpUrlOrNull() ?: return false
        return u.scheme == "https" || (u.scheme == "http" && u.host in LOOPBACK)
    }

    private fun view(url: String) = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        addCategory(Intent.CATEGORY_BROWSABLE)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** The Custom Tab intent for [url] aimed at [pkg]. */
    fun tabIntent(url: String, pkg: String): Intent = view(url).apply {
        putExtras(Bundle().apply { putBinder(EXTRA_SESSION, null) })
        setPackage(pkg)
    }

    fun intentFor(url: String, plan: Plan): Intent = when (plan) {
        is Plan.Tab -> tabIntent(url, plan.pkg)
        Plan.Plain -> view(url)
        Plan.Chooser -> Intent.createChooser(view(url), null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** Opens [url]; false when it must not be opened or nothing (or something forbidden) could show it. */
    fun open(context: Context, url: String): Boolean {
        if (!isOpenable(url)) return false
        return try {
            val pm = context.packageManager
            val probe = view("https://example.com")
            val browsers = pm.queryIntentActivities(probe, 0).map { it.activityInfo.packageName }.toSet()
            val supporting = pm.queryIntentServices(Intent(SERVICE_ACTION), 0).mapNotNull { it.serviceInfo?.packageName }.distinct().filter { it in browsers }
            val default = pm.resolveActivity(probe, android.content.pm.PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
            context.startActivity(intentFor(url, plan(default, supporting)))
            true
        } catch (e: Exception) {
            // ActivityNotFoundException, SecurityException and the like: the caller turns this into a typed error.
            false
        }
    }
}
