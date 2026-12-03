package dev.orb.app.account

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.security.MessageDigest

enum class AccountState { Off, SignedOut, SigningIn, SignedIn, Expired }

/** What the UI shows. [error] is a typed code (see AccountTexts), never provider text. */
data class AccountStatus(
    val state: AccountState,
    val name: String? = null,
    val email: String? = null,
    val subHash: String? = null,
    val offline: Boolean = false,
    val error: String? = null,
)

class LoginResult(val started: Boolean, val error: String? = null)

// The subject is compared as a string whatever its JSON type, like the desktop client does.
private fun JsonObject.sub(): String? = (get("sub") as? JsonPrimitive)?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.content

private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

/** Only the first 16 hex characters of SHA-256(sub) are ever logged or shown, so a log line cannot identify the account. */
fun subHashOf(sub: String?): String? =
    if (sub.isNullOrEmpty()) null else MessageDigest.getInstance("SHA-256").digest(sub.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }.take(16)

/**
 * The optional Orb account: one sign-in at a time, refresh, sign-out. Nothing else in the app depends on it and no step
 * blocks the UI: every network call runs in a coroutine under a timeout. Tokens, the code, verifier, state and nonce are
 * never logged or put in an error; only typed codes are.
 *
 * [openBrowser] opens a URL in a Custom Tab and returns false when nothing could show it.
 */
class AccountService(
    private val config: AccountConfig,
    private val oidc: OidcClient,
    private val store: AccountStore,
    private val scope: CoroutineScope,
    private val openBrowser: (String) -> Boolean,
    private val clock: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    private class Flow(val gen: Int, val pending: Pending) {
        var consumed = false
        var job: Job? = null
    }

    private val lock = Any()
    private var flow: Flow? = null
    private var expired = false
    private var lastError: String? = null
    private var offline = false
    private var refreshing: Deferred<Unit>? = null

    // Bumped whenever the session changes under a request in flight (sign-in start, sign-out, cancel): a late answer from
    // an older generation must not write, wipe or change anything.
    private var generation = 0

    private val _status = MutableStateFlow(AccountStatus(AccountState.Off))
    val status: StateFlow<AccountStatus> = _status.asStateFlow()

    init {
        restorePending()
        publish()
    }

    // A sign-in whose browser tab outlived the process is picked up again, unless it is stale or for another provider.
    private fun restorePending() {
        if (!config.configured) return
        val p = try { store.pending() } catch (e: Exception) { return } ?: return
        synchronized(lock) {
            if (isStale(p) || p.issuer != config.issuer || p.clientId != config.clientId) safely { store.clearPending() }
            else flow = Flow(generation, p)
        }
    }

    private fun isStale(p: Pending): Boolean {
        val age = clock() - p.startedAt
        return age > PENDING_TTL_MS || age < -SKEW_MS
    }

    private inline fun safely(block: () -> Unit) { try { block() } catch (e: Exception) { log("account: storage error") } }

    private fun bump() { generation += 1; refreshing = null }

    private fun boundTo(): Binding? = store.binding()?.takeIf { it.issuer == config.issuer && it.clientId == config.clientId }

    private fun computeStatus(): AccountStatus {
        if (!config.configured) return AccountStatus(AccountState.Off)
        if (flow != null) return AccountStatus(AccountState.SigningIn, error = lastError)
        val profile: Profile?; val hasRefresh: Boolean; val bound: Boolean
        try {
            profile = store.profile(); hasRefresh = store.refreshToken() != null; bound = boundTo() != null
        } catch (e: Exception) {
            return AccountStatus(AccountState.SignedOut, error = "storage_busy")
        }
        if (profile == null || !bound) return AccountStatus(if (expired) AccountState.Expired else AccountState.SignedOut, error = lastError)
        return AccountStatus(
            if (hasRefresh) AccountState.SignedIn else AccountState.Expired,
            name = profile.name, email = profile.email, subHash = subHashOf(profile.sub), offline = offline, error = lastError,
        )
    }

    private fun publish() { synchronized(lock) { _status.value = computeStatus() } }

    /** Drops a sign-in the user never finished in the browser (10 minutes). */
    fun expirePending() {
        synchronized(lock) {
            val f = flow ?: return
            if (f.consumed || !isStale(f.pending)) return
            bump(); flow = null; safely { store.clearPending() }
        }
        publish()
    }

    // ---- Sign-in -----------------------------------------------------------------------------------------------------

    /** Starts the browser sign-in. Returns once the browser was asked to open; the callback finishes it. */
    suspend fun login(): LoginResult {
        if (!config.configured) return LoginResult(false, "not_configured")
        val signedIn = try { store.profile() != null && store.refreshToken() != null && boundTo() != null } catch (e: Exception) { return LoginResult(false, "storage_busy") }
        if (signedIn) return LoginResult(false, "signed_in")
        val f: Flow
        synchronized(lock) {
            if (flow != null) return LoginResult(false, "busy")
            // Leftovers of a session bound to another provider are dropped without contacting anyone.
            safely { store.wipe() }
            bump()
            lastError = null; offline = false; expired = false
            val pkce = oidc.createPkce()
            f = Flow(generation, Pending(pkce.verifier, oidc.randomUrlSafe(24), oidc.randomUrlSafe(24), config.issuer, config.clientId, clock()))
            flow = f
        }
        publish()
        val url = try {
            val meta = oidc.discover(config.issuer)
            oidc.buildAuthorizeUrl(meta, config.clientId, config.redirectUri, f.pending.state, f.pending.nonce, OidcClient.pkceChallenge(f.pending.verifier))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return fail(f, codeOf(e))
        }
        synchronized(lock) {
            if (flow !== f) return LoginResult(false, "cancelled")
            try { store.savePending(f.pending) } catch (e: Exception) { return fail(f, "storage") }
        }
        if (!openBrowser(url)) return fail(f, "open_failed")
        return LoginResult(true)
    }

    private fun fail(f: Flow, code: String): LoginResult {
        synchronized(lock) {
            if (flow === f) {
                flow = null; lastError = code
                safely { store.clearPending() }
                log("account: sign-in failed ($code)")
            }
        }
        publish()
        return LoginResult(false, code)
    }

    /** Fire and forget entry for the Activity: the work outlives the screen. */
    fun handleCallback(uri: String) { scope.launch { onCallback(uri) } }

    /**
     * The App Link the browser came back with. Returns whether the URI was consumed. Anything that is not our redirect,
     * arrives with no pending sign-in or carries a wrong state is ignored, so it cannot disturb a sign-in in progress.
     */
    suspend fun onCallback(uri: String): Boolean {
        if (!oidc.isRedirect(uri, config.redirectUri)) return false
        val f: Flow; val code: String
        synchronized(lock) {
            val cur = flow ?: return false
            if (cur.consumed) return false
            if (isStale(cur.pending)) {
                bump(); flow = null; safely { store.clearPending() }
                publish(); return false
            }
            val parsed = try {
                oidc.parseCallback(uri, config.redirectUri, cur.pending.state, cur.pending.issuer)
            } catch (e: OidcException) {
                if (e.code == "state_mismatch") return false
                flow = null; lastError = e.code; safely { store.clearPending() }
                log("account: sign-in failed (${e.code})")
                publish(); return true
            }
            // The verifier lives on only in memory from here; the stored copy is gone as soon as the callback is accepted.
            cur.consumed = true
            safely { store.clearPending() }
            f = cur; code = parsed
        }
        val job = scope.async { complete(f, code) }
        synchronized(lock) { f.job = job }
        try {
            job.await()
        } catch (e: CancellationException) {
            if (!currentCoroutineContext().isActive) throw e
        }
        return true
    }

    private suspend fun complete(f: Flow, code: String) {
        try {
            val p = f.pending
            val meta = oidc.discover(p.issuer)
            val tokens = oidc.exchangeCode(meta, p.clientId, code, config.redirectUri, p.verifier)
            val idToken = tokens.idToken ?: throw OidcException("provider_error", "No ID token")
            val refresh = tokens.refreshToken ?: throw OidcException("no_refresh_token", "No refresh token")
            val claims = oidc.validateIdToken(idToken, meta, p.clientId, p.nonce)
            val sub = claims.sub() ?: ""
            synchronized(lock) {
                if (generation != f.gen) return
                // Written only now that everything checked out: a failed sign-in leaves nothing behind.
                store.saveSession(Binding(p.issuer, p.clientId), Profile(sub, claims.text("name"), claims.text("email")), idToken, refresh)
                flow = null; expired = false; lastError = null; offline = false
            }
            log("account: signed in (${subHashOf(sub)})")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val code = if (e is OidcException) e.code else "storage"
            synchronized(lock) {
                if (generation == f.gen && flow === f) {
                    flow = null; lastError = code
                    safely { store.wipe() }
                    log("account: sign-in failed ($code)")
                }
            }
        } finally {
            publish()
        }
    }

    /** Gives up the sign-in in progress (the Cancel button, or the user left the browser). */
    fun cancel() {
        synchronized(lock) {
            // Only a running sign-in is cancelled: bumping without one would drop a refresh the provider already rotated.
            flow?.let { bump(); it.job?.cancel(); flow = null }
            safely { store.clearPending() }
            lastError = null
        }
        publish()
    }

    // ---- Refresh -----------------------------------------------------------------------------------------------------

    /** Refreshes the session; concurrent callers share one request (a rotated refresh token must not be spent twice). */
    suspend fun refreshNow(): AccountStatus {
        if (!config.configured) return status.value
        val d: Deferred<Unit>
        synchronized(lock) {
            if (flow != null) return status.value
            d = refreshing ?: scope.async(start = CoroutineStart.LAZY) { doRefresh() }.also { mine ->
                refreshing = mine
                mine.invokeOnCompletion { synchronized(lock) { if (refreshing === mine) refreshing = null } }
            }
        }
        try { d.await() } catch (e: CancellationException) { if (!currentCoroutineContext().isActive) throw e }
        publish()
        return status.value
    }

    private suspend fun doRefresh() {
        val read = try { store.refreshToken()?.let { it to boundTo() } } catch (e: Exception) { null }
        // No session, or one that belongs to another provider: nobody is contacted.
        val old = read?.first ?: return
        val bound = read.second ?: return
        val gen = synchronized(lock) { generation }
        fun stale() = synchronized(lock) { gen != generation }
        try {
            val meta = oidc.discover(bound.issuer)
            val tokens = oidc.refresh(meta, bound.clientId, old)
            if (stale()) return
            // A rotated refresh token is saved first: if anything below fails, the old one is already spent.
            tokens.refreshToken?.let { synchronized(lock) { if (!stale()) store.saveRefreshToken(it) } }
            if (tokens.idToken != null) {
                val claims = oidc.validateIdToken(tokens.idToken, meta, bound.clientId, nonce = null, skipNonce = true)
                val prev = store.profile()
                val sub = claims.sub()
                if (sub == null || sub != prev?.sub) throw OidcException("invalid_grant", "Different account")
                synchronized(lock) {
                    if (stale()) return
                    store.saveRefreshed(tokens.idToken, Profile(sub, claims.text("name") ?: prev.name, claims.text("email") ?: prev.email))
                }
            }
            synchronized(lock) { if (!stale()) { offline = false; lastError = null } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (stale()) return
            val code = if (e is OidcException) e.code else "unknown"
            synchronized(lock) {
                when (code) {
                    "offline", "timeout" -> offline = true
                    // A refused refresh token (also what reuse detection looks like) ends the whole session.
                    "invalid_grant" -> { safely { store.wipe() }; expired = true; offline = false; lastError = null }
                    else -> { lastError = code; log("account: refresh failed ($code)") }
                }
            }
        }
    }

    // ---- Sign-out ----------------------------------------------------------------------------------------------------

    /** Wipes the session at once, then tells the provider (best effort) and ends its browser session if it has one. */
    suspend fun logout(): AccountStatus {
        val gen: Int
        synchronized(lock) { bump(); gen = generation; flow?.job?.cancel(); flow = null }
        // A sign-in started while this sign-out waits on the network must not be ended by it.
        fun superseded() = synchronized(lock) { gen != generation }
        var token: String? = null; var idToken: String? = null; var binding: Binding? = null
        try {
            // Only a session bound to the current provider is revoked, and always with the values it was created with.
            binding = boundTo()
            if (binding != null) { token = store.refreshToken(); idToken = store.idToken() }
        } catch (e: Exception) { /* nothing to revoke */ }
        safely { store.wipe() }
        synchronized(lock) { lastError = null; offline = false; expired = false }
        publish()
        if (binding != null && (token != null || idToken != null)) {
            try {
                val meta = oidc.discover(binding.issuer, LOGOUT_TIMEOUT_MS)
                if (superseded()) return status.value
                if (token != null) { try { oidc.revoke(meta, binding.clientId, token, LOGOUT_TIMEOUT_MS) } catch (e: CancellationException) { throw e } catch (e: Exception) { /* the provider may be offline */ } }
                val end = oidc.endSessionUrl(meta, binding.clientId, idToken)
                if (end != null && !superseded()) openBrowser(end)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) { /* offline: the local sign-out is what counts */ }
        }
        publish()
        return status.value
    }

    private fun codeOf(e: Exception) = if (e is OidcException) e.code else "unknown"

    companion object {
        const val PENDING_TTL_MS = 10L * 60 * 1000
        private const val SKEW_MS = 120_000L
        private const val LOGOUT_TIMEOUT_MS = 3000L
    }
}
