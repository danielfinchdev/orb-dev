package dev.orb.app.ui.settings

import dev.orb.app.account.AccountState
import dev.orb.app.account.AccountStatus

/** The texts of the optional «Cuenta Orb» card, in Spanish like the rest of the app. Provider words are never shown. */
object AccountTexts {
    const val SECTION = "Cuenta Orb"
    const val TITLE = "Cuenta Orb"
    const val SIGN_IN = "Entrar con tu cuenta Orb"
    const val SIGN_IN_HINT = "Opcional. Orb funciona igual sin cuenta."
    const val WAITING = "Esperando al navegador…"
    const val WAITING_HINT = "Termina el acceso en el navegador."
    const val CANCEL = "Cancelar"
    const val SIGN_OUT = "Salir"
    const val EXPIRED = "Sesión caducada"
    const val EXPIRED_HINT = "Vuelve a entrar con tu cuenta Orb."
    const val SIGN_IN_AGAIN = "Entrar de nuevo"
    const val OFFLINE = "Sin conexión: se vuelve a comprobar al reconectar."
    const val NOTE = "Solo identifica tu cuenta. Nada de lo que hace Orb en tu PC depende de ella."

    const val APP_LINK_PENDING = "Este móvil aún no puede recibir la vuelta de la cuenta."

    private const val MAX_SHOWN = 80
    private val INVISIBLE = Regex("""[\p{Cf}\p{Cc}]""")

    /** Provider text is shown plainly but bounded: no control or invisible formatting characters (bidi tricks), at most 80 characters. */
    fun clean(text: String?): String? = text?.replace(INVISIBLE, "")?.trim()?.take(MAX_SHOWN)?.trim()?.takeIf { it.isNotEmpty() }

    fun subtitle(s: AccountStatus): String? = when (s.state) {
        AccountState.SignedIn -> listOfNotNull(clean(s.name), clean(s.email)).joinToString(" · ").ifEmpty { null }
        AccountState.SigningIn -> WAITING_HINT
        AccountState.Expired -> EXPIRED_HINT
        else -> SIGN_IN_HINT
    }

    fun title(s: AccountStatus): String = when (s.state) {
        AccountState.SigningIn -> WAITING
        AccountState.Expired -> EXPIRED
        AccountState.SignedIn -> "Sesión iniciada"
        else -> SIGN_IN
    }

    /** Short text for a typed error code; anything unknown gets the generic line. */
    fun error(code: String?): String? = when (code) {
        null -> null
        "access_denied" -> "Acceso cancelado."
        "offline", "timeout" -> "No se pudo conectar con el servicio de cuentas. Comprueba la conexión."
        "open_failed" -> "No se pudo abrir el navegador."
        "state_mismatch", "issuer_mismatch", "nonce_mismatch", "bad_redirect" -> "La respuesta del acceso no es válida. Vuelve a probar."
        "bad_signature", "bad_issuer", "bad_audience", "bad_claims", "token_expired" -> "No se pudo verificar la respuesta del servicio de cuentas."
        "bad_discovery", "bad_config" -> "El servicio de cuentas no está bien configurado."
        "no_refresh_token" -> "El servicio no permite mantener la sesión."
        "app_link_unverified" -> APP_LINK_PENDING
        "storage", "storage_busy" -> "No se pudo guardar la sesión de forma segura. Vuelve a probar."
        "provider_error", "missing_code" -> "El servicio de cuentas rechazó el acceso."
        "cancelled", "busy", "signed_in" -> null
        else -> "No se pudo completar el acceso."
    }
}
