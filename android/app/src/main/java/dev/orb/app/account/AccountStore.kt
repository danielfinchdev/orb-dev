package dev.orb.app.account

import android.content.Context
import dev.orb.app.SecureStore
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** Where the account keeps its secrets; the app's Keystore-backed [SecureStore] in production, memory in tests. */
interface AccountStorage {
    fun get(key: String): String?
    fun set(key: String, value: String)
    fun remove(key: String)
}

class SecureAccountStorage(private val context: Context) : AccountStorage {
    override fun get(key: String): String? = SecureStore.get(context, key)
    override fun set(key: String, value: String) = SecureStore.set(context, key, value)
    override fun remove(key: String) = SecureStore.remove(context, key)
}

@Serializable
data class Profile(val sub: String, val name: String? = null, val email: String? = null)

/** The provider a stored session belongs to; a changed configuration never reuses its tokens. */
@Serializable
data class Binding(val issuer: String, val clientId: String)

/** A sign-in waiting for the browser. Kept only so it survives the process dying; every field is a secret. */
@Serializable
class Pending(val verifier: String, val state: String, val nonce: String, val issuer: String, val clientId: String, val startedAt: Long, val requireIss: Boolean = false) {
    fun withIssRequired(required: Boolean) = Pending(verifier, state, nonce, issuer, clientId, startedAt, required)

    override fun toString() = "Pending(redacted)"
}

/**
 * The `account.*` entries of the secure store. Reads may throw when the Keystore is busy: callers treat that as
 * "unknown", never as "signed out", so a passing error cannot wipe a session.
 */
class AccountStore(private val storage: AccountStorage) {
    private val json = Json { ignoreUnknownKeys = true }

    fun refreshToken(): String? = storage.get(REFRESH)
    fun idToken(): String? = storage.get(ID_TOKEN)
    fun profile(): Profile? = read(PROFILE) { json.decodeFromString<Profile>(it) }
    fun binding(): Binding? = read(BINDING) { json.decodeFromString<Binding>(it) }
    fun pending(): Pending? = read(PENDING) { json.decodeFromString<Pending>(it) }

    fun saveSession(binding: Binding, profile: Profile, idToken: String, refreshToken: String) {
        storage.set(BINDING, json.encodeToString(binding))
        storage.set(PROFILE, json.encodeToString(profile))
        storage.set(ID_TOKEN, idToken)
        storage.set(REFRESH, refreshToken)
    }

    fun saveRefreshToken(token: String) = storage.set(REFRESH, token)
    fun saveRefreshed(idToken: String, profile: Profile) {
        storage.set(ID_TOKEN, idToken)
        storage.set(PROFILE, json.encodeToString(profile))
    }

    fun savePending(p: Pending) = storage.set(PENDING, json.encodeToString(p))
    fun clearPending() = storage.remove(PENDING)

    /** Removes every account entry, the pending sign-in included. */
    fun wipe() { for (k in ALL) storage.remove(k) }

    private fun <T> read(key: String, parse: (String) -> T): T? {
        val raw = storage.get(key) ?: return null
        return try { parse(raw) } catch (e: Exception) { null }
    }

    companion object {
        const val REFRESH = "account.refresh"
        const val ID_TOKEN = "account.idToken"
        const val PROFILE = "account.profile"
        const val BINDING = "account.binding"
        const val PENDING = "account.pending"
        val ALL = listOf(REFRESH, ID_TOKEN, PROFILE, BINDING, PENDING)
    }
}
