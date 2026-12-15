package dev.orb.app.account

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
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
    /** Whether the phone will route the sign-in redirect to this app (a verified App Link); false hides the sign-in. */
    private val appLinkReady: () -> Boolean = { true },
    /** Secure-storage reads decrypt with the Keystore, so every public call hops here and never runs on the main thread. */
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val logoutWaitsForRefreshMs: Long = 3000,
) {
    private class Flow(val gen: Int, var pending: Pending) {
        var consumed = false
        var job: Job? = null
    }

    private val lock = Any()
    private var flow: Flow? = null
    private var expired = false
    private var lastError: String? = null
    private var offline = false
    private var refreshing: Deferred<Unit>? = null
    private var restored = false

    // Set under the same lock as the generation bump of a sign-out and cleared once the wipe is done: a refresh that starts
    // in that gap would carry the new generation, spend the token being revoked and write a rotated one after the wipe.
    private var signingOut = 0

    // A rotated refresh token the secure store refused to take. It is the only valid one, so it is kept here and written
    // again before the next use, instead of falling back to the store's (already spent) copy.
    private var unsaved: String? = null

    // Bumped whenever the session changes under a request in flight (sign-in start, sign-out, cancel): a late answer from
    // an older generation must not write, wipe or change anything.
    private var generation = 0

    private val _status = MutableStateFlow(AccountStatus(if (config.configured) AccountState.SignedOut else AccountState.Off))
    val status: StateFlow<AccountStatus> = _status.asStateFlow()

    /** Reads the stored session (and any sign-in the process lost) into [status]. Idempotent; every other call does it first. */
    suspend fun load() { withContext(io) { synchronized(lock) { ensureRestored() }; publish() } }

    fun appLinkReady(): Boolean = appLinkReady.invoke()

    // A sign-in whose browser tab outlived the process is picked up again, unless it is stale or for another provider.
    // A busy Keystore leaves it undone, and the next call (the callback itself, usually) tries again.
    private fun ensureRestored() {
        if (restored || !config.configured) return
        val p = try { store.pending() } catch (e: Exception) { return }
        restored = true
        if (p == null || flow != null) return
        if (isStale(p) || p.issuer != config.issuer || p.clientId != config.clientId) safely { store.clearPending() }
        else flow = Flow(generation, p)
    }

    private fun isStale(p: Pending): Boolean {
        val age = clock() - p.startedAt
        return age > PENDING_TTL_MS || age < -SKEW_MS
    }

    private inline fun safely(block: () -> Unit) { try { block() } catch (e: Exception) { log("account: storage error") } }

    private fun bump() { generation += 1; refreshing = null; unsaved = null }

    private fun boundTo(): Binding? = store.binding()?.takeIf { it.issuer == config.issuer && it.clientId == config.clientId }

    private fun computeStatus(): AccountStatus {
        if (!config.configured) return AccountStatus(AccountState.Off)
        if (flow != null) return AccountStatus(AccountState.SigningIn, error = lastError)
        val profile: Profile?; val hasRefresh: Boolean; val bound: Boolean
        try {
            flushUnsaved()
            profile = store.profile(); hasRefresh = unsaved != null || store.refreshToken() != null; bound = boundTo() != null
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
    suspend fun expirePending() { withContext(io) { expirePendingNow() } }

    private fun expirePendingNow() {
        synchronized(lock) {
            val f = flow ?: return
            if (f.consumed || !isStale(f.pending)) return
            bump(); flow = null; safely { store.clearPending() }
        }
        publish()
    }

    // ---- Sign-in -----------------------------------------------------------------------------------------------------

    /** Starts the browser sign-in. Returns once the browser was asked to open; the callback finishes it. */
    suspend fun login(): LoginResult = withContext(io) { loginNow() }

    private suspend fun loginNow(): LoginResult {
        if (!config.configured) return LoginResult(false, "not_configured")
        if (!appLinkReady()) return LoginResult(false, "app_link_unverified")
        synchronized(lock) { ensureRestored() }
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
        try {
            val url = try {
                val meta = oidc.discover(config.issuer)
                synchronized(lock) { f.pending = f.pending.withIssRequired(meta.issParameterRequired) }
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
            val opened = try { openBrowser(url) } catch (e: Exception) { false }
            if (!opened) return fail(f, "open_failed")
            return LoginResult(true)
        } catch (e: CancellationException) {
            // The caller went away: never leave the flow half open.
            release(f)
            throw e
        }
    }

    private fun release(f: Flow) {
        synchronized(lock) { if (flow === f) { flow = null; safely { store.clearPending() } } }
        publish()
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
    suspend fun onCallback(uri: String): Boolean = withContext(io) { onCallbackNow(uri) }

    private suspend fun onCallbackNow(uri: String): Boolean {
        if (!oidc.isRedirect(uri, config.redirectUri)) return false
        val f: Flow; val code: String
        synchronized(lock) {
            ensureRestored()
            val cur = flow ?: return false
            if (cur.consumed) return false
            if (isStale(cur.pending)) {
                bump(); flow = null; safely { store.clearPending() }
                publish(); return false
            }
            val parsed = try {
                oidc.parseCallback(uri, config.redirectUri, cur.pending.state, cur.pending.issuer, cur.pending.requireIss)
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
                // A refresh that started for an earlier session must not land on this one.
                bump()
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
    suspend fun cancel() { withContext(io) { cancelNow() } }

    private fun cancelNow() {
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
    suspend fun refreshNow(): AccountStatus = withContext(io) { refreshNowImpl() }

    private suspend fun refreshNowImpl(): AccountStatus {
        if (!config.configured) return status.value
        synchronized(lock) { ensureRestored() }
        val d: Deferred<Unit>
        synchronized(lock) {
            if (flow != null || signingOut > 0) return status.value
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
        // The generation is taken before anything is read: a sign-out or new sign-in during the (slow) Keystore reads
        // must make this refresh stale, not leave it free to write over the new session.
        val gen = synchronized(lock) { generation }
        fun stale() = synchronized(lock) { gen != generation }
        val read = try { (synchronized(lock) { flushUnsaved(); unsaved } ?: store.refreshToken())?.let { it to boundTo() } } catch (e: Exception) { null }
        if (stale()) return
        // No session, or one that belongs to another provider: nobody is contacted.
        val old = read?.first ?: return
        val bound = read.second ?: return
        try {
            val meta = oidc.discover(bound.issuer)
            val tokens = oidc.refresh(meta, bound.clientId, old)
            if (stale()) return
            // A rotated refresh token is saved first: if anything below fails, the old one is already spent.
            tokens.refreshToken?.let { persistRotated(it, gen) }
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
            val code = if (e is OidcException) e.code else "unknown"
            synchronized(lock) {
                // Checked here, under the lock, so a sign-out or new sign-in that landed meanwhile is never wiped or flagged.
                if (gen != generation) return
                when (code) {
                    "offline", "timeout" -> offline = true
                    // A refused refresh token (also what reuse detection looks like) ends the whole session.
                    "invalid_grant" -> { unsaved = null; safely { store.wipe() }; expired = true; offline = false; lastError = null }
                    else -> { lastError = code; log("account: refresh failed ($code)") }
                }
            }
        }
    }

    private fun persistRotated(token: String, gen: Int) {
        synchronized(lock) {
            if (gen != generation) return
            unsaved = token
            flushUnsaved(attempts = 2)
            if (unsaved != null) log("account: could not save the refresh token")
        }
    }

    // Caller holds the lock.
    private fun flushUnsaved(attempts: Int = 1) {
        val t = unsaved ?: return
        repeat(attempts) { try { store.saveRefreshToken(t); unsaved = null; return } catch (e: Exception) { /* keep it in memory */ } }
    }

    // ---- Sign-out ----------------------------------------------------------------------------------------------------

    /** Wipes the session at once, then tells the provider (best effort) and ends its browser session if it has one. */
    suspend fun logout(): AccountStatus = withContext(io) { logoutNow() }

    private suspend fun logoutNow(): AccountStatus {
        // A refresh in flight may be rotating the token: let it land first, so the token revoked below is the live one.
        val inflight = synchronized(lock) { refreshing }
        if (inflight != null) withTimeoutOrNull(logoutWaitsForRefreshMs) {
            try { inflight.await() } catch (e: Exception) { if (e is CancellationException && !currentCoroutineContext().isActive) throw e }
        }
        val gen: Int; val rotated: String?
        synchronized(lock) { rotated = unsaved; bump(); gen = generation; flow?.job?.cancel(); flow = null; signingOut++ }
        // A sign-in started while this sign-out waits on the network must not be ended by it.
        fun superseded() = synchronized(lock) { gen != generation }
        var token: String? = null; var idToken: String? = null; var binding: Binding? = null
        try {
            try {
                // Only a session bound to the current provider is revoked, and always with the values it was created with.
                binding = boundTo()
                if (binding != null) { token = rotated ?: store.refreshToken(); idToken = store.idToken() }
            } catch (e: Exception) { /* nothing to revoke */ }
            safely { store.wipe() }
            synchronized(lock) { lastError = null; offline = false; expired = false }
        } finally {
            synchronized(lock) { signingOut-- }
        }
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
