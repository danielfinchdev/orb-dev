package dev.orb.app.account

import android.content.Intent
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Decides which incoming intents may reach the account as a sign-in redirect. */
object AccountCallback {
    /** The redirect URI of [action]/[data]/[flags], or null when the intent is not the App Link coming back fresh. */
    fun extract(action: String?, data: String?, flags: Int, redirectUri: String = AccountConfig.REDIRECT_URI): String? {
        if (action != Intent.ACTION_VIEW || data == null) return null
        // Reopened from the recents list: the old redirect must not be replayed.
        if (flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
        val u = data.toHttpUrlOrNull() ?: return null
        val r = redirectUri.toHttpUrlOrNull() ?: return null
        val exact = u.scheme == r.scheme && u.host == r.host && u.port == r.port && u.encodedPath == r.encodedPath && u.username.isEmpty() && u.password.isEmpty()
        return if (exact) data else null
    }
}
