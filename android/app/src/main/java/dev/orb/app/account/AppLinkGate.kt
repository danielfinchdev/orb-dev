package dev.orb.app.account

import android.content.Context
import android.content.pm.verify.domain.DomainVerificationManager
import android.os.Build

/**
 * The sign-in comes back as an App Link. If the phone does not route meet-orb.app to this app, the redirect would end in
 * a browser page and the sign-in could never finish, so the button is not offered in that case.
 */
object AppLinkGate {
    const val HOST = "meet-orb.app"

    // DomainVerificationUserState.DOMAIN_STATE_SELECTED / _VERIFIED (stable API values; the class only exists on API 31+).
    private const val STATE_SELECTED = 1
    private const val STATE_VERIFIED = 2

    /** [state] is the phone's state for [HOST] (null when unknown). Before API 31 there is nothing to ask, so it is allowed. */
    fun ready(sdk: Int, state: Int?): Boolean = sdk < 31 || state == STATE_VERIFIED || state == STATE_SELECTED

    fun check(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 31) return true
        val state = try {
            context.getSystemService(DomainVerificationManager::class.java)
                ?.getDomainVerificationUserState(context.packageName)?.hostToStateMap?.get(HOST)
        } catch (e: Exception) { null }
        return ready(Build.VERSION.SDK_INT, state)
    }
}
