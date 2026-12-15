package dev.orb.app.account

import dev.orb.app.BuildConfig

/**
 * Which provider the optional Orb account talks to. Both values come from Gradle properties (orbAccountIssuer,
 * orbAccountClientId); empty means not configured, and then nothing of the account is offered.
 */
data class AccountConfig(val issuer: String, val clientId: String, val redirectUri: String = REDIRECT_URI) {
    val configured: Boolean get() = issuer.isNotBlank() && clientId.isNotBlank()

    companion object {
        /** The verified App Link the provider redirects back to; it must match the manifest and the registered redirect. */
        const val REDIRECT_URI = "https://meet-orb.app/app/orb/callback"

        fun fromBuild() = AccountConfig(BuildConfig.ORB_ACCOUNT_ISSUER.trim(), BuildConfig.ORB_ACCOUNT_CLIENT_ID.trim())
    }
}
