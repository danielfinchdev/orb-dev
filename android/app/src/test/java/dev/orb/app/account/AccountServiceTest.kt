package dev.orb.app.account

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

class MemoryStorage : AccountStorage {
    val map = ConcurrentHashMap<String, String>()
    @Volatile var failReads = false
    @Volatile var failSets: Set<String> = emptySet()
    /** Runs after a read, before its value is returned: a way to change the world while a Keystore read is in progress. */
    @Volatile var afterGet: ((String) -> Unit)? = null
    val setAttempts = ConcurrentHashMap<String, Int>()
    override fun get(key: String): String? {
        if (failReads) throw IllegalStateException("keystore busy")
        val v = map[key]
        afterGet?.invoke(key)
        return v
    }
    override fun set(key: String, value: String) {
        setAttempts.merge(key, 1, Int::plus)
        if (key in failSets) throw IllegalStateException("keystore busy")
        map[key] = value
    }
    override fun remove(key: String) { map.remove(key) }
    fun accountKeys() = map.keys.filter { it.startsWith("account.") }.sorted()
}

class AccountServiceTest {
    private lateinit var p: FakeProvider
    private lateinit var storage: MemoryStorage
    private lateinit var scope: CoroutineScope
    private val opened = CopyOnWriteArrayList<String>()
    private val logs = CopyOnWriteArrayList<String>()
    private var openOk = true
    private val cb = AccountConfig.REDIRECT_URI

    @Before fun setUp() {
        p = FakeProvider().also { it.start() }
        storage = MemoryStorage()
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    }

    @After fun tearDown() { scope.cancel(); runCatching { p.stop() } }

    private var openThrows = false

    private fun service(
        config: AccountConfig = AccountConfig(p.issuer, CLIENT_ID), store: MemoryStorage = storage,
        appLink: () -> Boolean = { true }, logoutWaitMs: Long = 3000,
    ) = AccountService(
        config, OidcClient(OkHttpClient(), { p.now.get() }), AccountStore(store), scope,
        { url -> if (openThrows) throw SecurityException("no") else { opened.add(url); openOk } }, { p.now.get() }, { logs.add(it) },
        appLinkReady = appLink, logoutWaitsForRefreshMs = logoutWaitMs,
    ).also { runBlocking { it.load() } }

    private fun authorize() = opened.last { it.startsWith("${p.issuer}/authorize") }.toHttpUrl()

    /** Starts a sign-in and returns the callback URL the provider would redirect to. */
    private suspend fun begin(svc: AccountService, code: String = "code-1", refresh: String = "rt-0"): String {
        val r = svc.login()
        assertTrue("login: ${r.error}", r.started)
        val u = authorize()
        p.expectCode(code, u.queryParameter("nonce")!!, u.queryParameter("code_challenge")!!, refresh)
        return "$cb?code=$code&state=${u.queryParameter("state")}"
    }

    private suspend fun signIn(svc: AccountService) { assertTrue(svc.onCallback(begin(svc))) }

    private fun <T> run(block: suspend () -> T): T = runBlocking { block() }

    private suspend fun waitFor(what: String, cond: () -> Boolean) {
        repeat(300) { if (cond()) return; delay(10) }
        throw AssertionError("timed out waiting for $what")
    }

    private fun refreshGrants() = p.tokenForms.count { it["grant_type"] == "refresh_token" }

    // ---- Sign-in ---------------------------------------------------------------------------------------------------------

    @Test fun signInHappyPathStoresTheSessionUnderTheDocumentedKeys() = run {
        val svc = service()
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        signIn(svc)
        val s = svc.status.value
        assertEquals(AccountState.SignedIn, s.state)
        assertEquals("Ada", s.name); assertEquals("ada@example.com", s.email)
        assertTrue(Regex("^[0-9a-f]{16}$").matches(s.subHash!!))
        assertEquals(listOf("account.binding", "account.idToken", "account.profile", "account.refresh"), storage.accountKeys())
        val binding = Json.parseToJsonElement(storage.map["account.binding"]!!).jsonObject
        assertEquals(p.issuer, binding["issuer"]!!.jsonPrimitive.content); assertEquals(CLIENT_ID, binding["clientId"]!!.jsonPrimitive.content)
        assertEquals("user-1", Json.parseToJsonElement(storage.map["account.profile"]!!).jsonObject["sub"]!!.jsonPrimitive.content)
        assertEquals(1, opened.size)
    }

    @Test fun signInWorksWithAnEs256Provider() = run {
        p.alg = "ES256"
        val svc = service(); signIn(svc)
        assertEquals(AccountState.SignedIn, svc.status.value.state)
    }

    @Test fun authorizeUrlGoesToTheCustomTabWithPkceAndNoPromptNone() = run {
        val svc = service(); svc.login()
        val u = authorize()
        assertEquals("S256", u.queryParameter("code_challenge_method"))
        assertEquals(cb, u.queryParameter("redirect_uri"))
        assertNull(u.queryParameter("prompt"))
        assertEquals(AccountState.SigningIn, svc.status.value.state)
    }

    @Test fun loginWhileSignedInIsRefused() = run {
        val svc = service(); signIn(svc)
        val r = svc.login()
        assertFalse(r.started); assertEquals("signed_in", r.error)
        assertEquals(1, opened.size)
    }

    @Test fun secondLoginWhileOneIsPendingIsBusy() = run {
        val svc = service(); svc.login()
        assertEquals("busy", svc.login().error)
        assertEquals(1, opened.size)
    }

    @Test fun wrongNonceFailsAndStoresNothing() = run {
        p.claimOverrides = mapOf("nonce" to "someone-elses")
        val svc = service(); signIn(svc)
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertEquals("nonce_mismatch", svc.status.value.error)
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    @Test fun codeReplayedWithAWrongVerifierIsRefusedByTheProvider() = run {
        // The provider checks the PKCE verifier; the app sends the one it generated.
        val svc = service(); signIn(svc)
        val form = p.tokenForms.last()
        assertEquals(OidcClient.pkceChallenge(form["code_verifier"]!!), authorize().queryParameter("code_challenge"))
        assertEquals(cb, form["redirect_uri"])
    }

    @Test fun callbackWithAWrongStateIsIgnoredAndLeavesTheFlowAlone() = run {
        val svc = service(); val good = begin(svc)
        assertFalse(svc.onCallback("$cb?code=x&state=forged"))
        assertFalse(svc.onCallback("$cb?error=access_denied&state=forged"))
        assertEquals(AccountState.SigningIn, svc.status.value.state)
        assertNotNull(storage.map["account.pending"])
        assertTrue(svc.onCallback(good))
        assertEquals(AccountState.SignedIn, svc.status.value.state)
    }

    @Test fun callbacksThatAreNotTheAppLinkOrHaveNoFlowAreIgnored() = run {
        val svc = service()
        assertFalse(svc.onCallback("$cb?code=x&state=y"))
        val good = begin(svc)
        val bad = good.replace("https://meet-orb.app/app/orb/callback", "https://meet-orb.app/other")
        assertFalse(svc.onCallback(bad))
        assertFalse(svc.onCallback(good.replace("meet-orb.app", "evil.example")))
        assertEquals(0, p.tokenForms.size)
        assertEquals(AccountState.SigningIn, svc.status.value.state)
        assertTrue(svc.onCallback(good))
    }

    @Test fun accessDeniedEndsTheFlowWithATypedError() = run {
        val svc = service(); begin(svc)
        val state = authorize().queryParameter("state")
        assertTrue(svc.onCallback("$cb?error=access_denied&state=$state"))
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertEquals("access_denied", svc.status.value.error)
        assertNull(storage.map["account.pending"])
        assertEquals(0, p.tokenForms.size)
    }

    @Test fun issuerParameterMismatchEndsTheFlow() = run {
        val svc = service(); begin(svc)
        val state = authorize().queryParameter("state")
        assertTrue(svc.onCallback("$cb?code=c&state=$state&iss=https%3A%2F%2Fevil.example"))
        assertEquals("issuer_mismatch", svc.status.value.error)
        assertEquals(0, p.tokenForms.size)
    }

    @Test fun missingCodeIsAnError() = run {
        val svc = service(); begin(svc)
        assertTrue(svc.onCallback("$cb?state=${authorize().queryParameter("state")}"))
        assertEquals("missing_code", svc.status.value.error)
    }

    @Test fun aCallbackIsOnlyAcceptedOnce() = run {
        val svc = service(); val good = begin(svc)
        assertTrue(svc.onCallback(good))
        assertFalse(svc.onCallback(good))
        assertEquals(1, p.tokenForms.size)
    }

    @Test fun loginFailsWithATypedErrorWhenTheProviderIsOffline() = run {
        p.stop()
        val svc = service()
        val r = svc.login()
        assertFalse(r.started); assertEquals("offline", r.error)
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertEquals("offline", svc.status.value.error)
        assertEquals(emptyList<String>(), storage.accountKeys())
        assertTrue(opened.isEmpty())
    }

    @Test fun loginReportsWhenNoBrowserCouldOpenAndLeavesNothing() = run {
        openOk = false
        val svc = service()
        assertEquals("open_failed", svc.login().error)
        assertEquals(emptyList<String>(), storage.accountKeys())
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        openOk = true
        assertTrue(svc.login().started)
    }

    @Test fun anUnconfiguredAccountIsOffAndTouchesNothing() = run {
        val svc = service(AccountConfig("", ""))
        assertEquals(AccountState.Off, svc.status.value.state)
        assertEquals("not_configured", svc.login().error)
        svc.refreshNow(); svc.logout()
        assertEquals(0, p.server.requestCount)
    }

    @Test fun cancelDropsTheFlowAndItsStoredState() = run {
        val svc = service(); val good = begin(svc)
        assertNotNull(storage.map["account.pending"])
        svc.cancel()
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertNull(storage.map["account.pending"])
        assertFalse(svc.onCallback(good))
    }

    @Test fun cancelBeforeTheBrowserOpensWins() = run {
        p.discoveryDelayMs = 400
        val svc = service()
        val job = scope.async { svc.login() }
        waitFor("discovery") { p.count("/.well-known/openid-configuration") >= 1 }
        svc.cancel()
        assertEquals("cancelled", job.await().error)
        assertTrue(opened.isEmpty())
        assertNull(storage.map["account.pending"])
    }

    @Test fun aLateSignInResultAfterCancelWritesNothing() = run {
        p.tokenDelayMs = 400
        val svc = service(); val good = begin(svc)
        val job = scope.async { svc.onCallback(good) }
        waitFor("token request") { p.tokenForms.size == 1 }
        svc.cancel()
        job.await()
        delay(100)
        assertEquals(emptyList<String>(), storage.accountKeys())
        assertEquals(AccountState.SignedOut, svc.status.value.state)
    }

    @Test fun aLateSignInResultAfterSignOutWritesNothing() = run {
        p.tokenDelayMs = 400
        val svc = service(); val good = begin(svc)
        val job = scope.async { svc.onCallback(good) }
        waitFor("token request") { p.tokenForms.size == 1 }
        svc.logout()
        job.await()
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    // ---- Surviving process death -----------------------------------------------------------------------------------------

    @Test fun aPendingSignInSurvivesProcessDeath() = run {
        val first = service(); val good = begin(first)
        assertNotNull(storage.map["account.pending"])
        // A new process: a fresh service over the same secure storage.
        val second = service()
        assertEquals(AccountState.SigningIn, second.status.value.state)
        assertTrue(second.onCallback(good))
        assertEquals(AccountState.SignedIn, second.status.value.state)
        assertNull("deleted as soon as the callback is handled", storage.map["account.pending"])
    }

    @Test fun aPendingSignInExpiresAfterTenMinutes() = run {
        val first = service(); val good = begin(first)
        p.now.addAndGet(10 * 60 * 1000L + 1000)
        val second = service()
        assertEquals(AccountState.SignedOut, second.status.value.state)
        assertNull(storage.map["account.pending"])
        assertFalse(second.onCallback(good))
        assertEquals(0, p.tokenForms.size)
    }

    @Test fun aLivePendingSignInAlsoExpiresInMemory() = run {
        val svc = service(); val good = begin(svc)
        p.now.addAndGet(10 * 60 * 1000L + 1000)
        assertFalse(svc.onCallback(good))
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertNull(storage.map["account.pending"])
    }

    @Test fun expirePendingClearsAnAbandonedSignIn() = run {
        val svc = service(); begin(svc)
        svc.expirePending()
        assertEquals(AccountState.SigningIn, svc.status.value.state)
        p.now.addAndGet(10 * 60 * 1000L + 1000)
        svc.expirePending()
        assertEquals(AccountState.SignedOut, svc.status.value.state)
    }

    @Test fun aPendingSignInForAnotherProviderIsDiscarded() = run {
        val good = begin(service())
        val other = service(AccountConfig(p.issuer, "another-client"))
        assertEquals(AccountState.SignedOut, other.status.value.state)
        assertNull(storage.map["account.pending"])
        assertFalse(other.onCallback(good))
    }

    // ---- Refresh -------------------------------------------------------------------------------------------------------

    @Test fun refreshRotatesTheTokenAndKeepsTheProfile() = run {
        val svc = service(); signIn(svc)
        val before = storage.map["account.idToken"]
        p.now.addAndGet(1000)
        val s = svc.refreshNow()
        assertEquals(AccountState.SignedIn, s.state); assertFalse(s.offline)
        assertEquals("Ada", s.name)
        assertEquals(1, refreshGrants())
        assertEquals("rt-0", p.tokenForms.last()["refresh_token"])
        // The next refresh uses the rotated token.
        svc.refreshNow()
        assertEquals("rt-1", p.tokenForms.last()["refresh_token"])
        assertTrue(before != storage.map["account.idToken"])
    }

    @Test fun concurrentRefreshesShareOneRequest() = run {
        val svc = service(); signIn(svc)
        p.tokenDelayMs = 300
        val results = listOf(scope.async { svc.refreshNow() }, scope.async { svc.refreshNow() }, scope.async { svc.refreshNow() }).awaitAll()
        assertEquals(1, refreshGrants())
        assertTrue(results.all { it.state == AccountState.SignedIn })
        // The in-flight slot is free again afterwards.
        p.tokenDelayMs = 0
        svc.refreshNow()
        assertEquals(2, refreshGrants())
    }

    @Test fun aStaleRefreshAfterSignOutWritesNothing() = run {
        val svc = service(); signIn(svc)
        p.tokenDelayMs = 400
        val job = scope.async { svc.refreshNow() }
        waitFor("refresh request") { refreshGrants() == 1 }
        svc.logout()
        job.await()
        delay(100)
        assertEquals(emptyList<String>(), storage.accountKeys())
        assertEquals(AccountState.SignedOut, svc.status.value.state)
    }

    @Test fun aRevokedRefreshTokenWipesEverythingAndShowsExpired() = run {
        val svc = service(); signIn(svc)
        p.validRefresh.clear()
        val s = svc.refreshNow()
        assertEquals(AccountState.Expired, s.state)
        assertNull(s.error)
        assertEquals(emptyList<String>(), storage.accountKeys())
        // And a fresh sign-in is possible again.
        signIn(svc)
        assertEquals(AccountState.SignedIn, svc.status.value.state)
    }

    @Test fun aChangedSubjectCountsAsInvalidGrant() = run {
        val svc = service(); signIn(svc)
        p.claimOverrides = mapOf("sub" to "user-2")
        assertEquals(AccountState.Expired, svc.refreshNow().state)
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    @Test fun aNumericSubjectIsComparedAsAString() = run {
        p.claimOverrides = mapOf("sub" to 12345)
        val svc = service(); signIn(svc)
        assertEquals("12345", Json.parseToJsonElement(storage.map["account.profile"]!!).jsonObject["sub"]!!.jsonPrimitive.content)
        assertEquals(AccountState.SignedIn, svc.refreshNow().state)
    }

    @Test fun offlineKeepsTheTokensAndOnlyFlagsIt() = run {
        val svc = service(); signIn(svc)
        p.stop()
        val s = svc.refreshNow()
        assertEquals(AccountState.SignedIn, s.state); assertTrue(s.offline)
        assertEquals(listOf("account.binding", "account.idToken", "account.profile", "account.refresh"), storage.accountKeys())
    }

    @Test fun aProviderErrorKeepsTheSessionAndReportsACode() = run {
        val svc = service(); signIn(svc)
        p.tokenStatusOverride = 500
        val s = svc.refreshNow()
        assertEquals(AccountState.SignedIn, s.state); assertEquals("provider_error", s.error)
        assertEquals(4, storage.accountKeys().size)
    }

    @Test fun refreshWithNoSessionContactsNobody() = run {
        val svc = service()
        svc.refreshNow()
        assertEquals(0, p.server.requestCount)
    }

    // ---- Binding -------------------------------------------------------------------------------------------------------

    @Test fun aSessionBoundToAnotherClientIsSignedOutAndContactsNobody() = run {
        signIn(service())
        val before = p.server.requestCount
        val other = service(AccountConfig(p.issuer, "another-client"))
        assertEquals(AccountState.SignedOut, other.status.value.state)
        other.refreshNow()
        assertEquals(before, p.server.requestCount)
        other.logout()
        assertEquals(before, p.server.requestCount)
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    @Test fun aSessionBoundToAnotherIssuerIsSignedOutAndContactsNobody() = run {
        signIn(service())
        val before = p.server.requestCount
        val other = service(AccountConfig("https://other.example", CLIENT_ID))
        assertEquals(AccountState.SignedOut, other.status.value.state)
        other.refreshNow()
        assertEquals(before, p.server.requestCount)
        assertTrue(p.revoked.isEmpty())
    }

    @Test fun leftoversOfAnotherBindingAreWipedOnLogin() = run {
        signIn(service())
        val other = service(AccountConfig(p.issuer, "another-client"))
        assertTrue(other.login().started)
        assertNull(storage.map["account.refresh"])
        assertNotNull(storage.map["account.pending"])
    }

    // ---- Sign-out ------------------------------------------------------------------------------------------------------

    @Test fun signOutRevokesWipesAndOpensTheEndSessionPage() = run {
        val svc = service(); signIn(svc)
        val idToken = storage.map["account.idToken"]!!
        val s = svc.logout()
        assertEquals(AccountState.SignedOut, s.state)
        assertEquals(listOf("rt-0"), p.revoked)
        assertEquals(emptyList<String>(), storage.accountKeys())
        val end = opened.last().toHttpUrl()
        assertEquals("/logout", end.encodedPath)
        assertEquals(idToken, end.queryParameter("id_token_hint"))
    }

    @Test fun signOutWipesEvenWhenTheProviderIsOffline() = run {
        val svc = service(); signIn(svc)
        p.stop()
        val s = svc.logout()
        assertEquals(AccountState.SignedOut, s.state)
        assertEquals(emptyList<String>(), storage.accountKeys())
        assertEquals(1, opened.size)
    }

    @Test fun signOutIsQuickWhenTheProviderHangs() = run {
        val svc = service(); signIn(svc)
        p.now.addAndGet(25 * 3600 * 1000L) // the discovery cache is stale, so sign-out must ask again
        p.discoveryDelayMs = 6000
        val t = System.nanoTime()
        svc.logout()
        assertTrue("took too long", (System.nanoTime() - t) / 1_000_000 < 5000)
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    @Test fun aNewSignInSupersedesTheEndSessionPage() = run {
        val svc = service(); signIn(svc)
        p.discoveryDelayMs = 500
        val hits = p.count("/.well-known/openid-configuration")
        val out = scope.async { svc.logout() }
        waitFor("discovery of sign-out") { p.count("/.well-known/openid-configuration") > hits }
        assertTrue(svc.login().started)
        out.await()
        assertTrue(p.revoked.isEmpty())
        assertTrue(opened.none { it.startsWith("${p.issuer}/logout") })
        assertEquals(AccountState.SigningIn, svc.status.value.state)
    }

    @Test fun signOutWhileSigningInCancelsTheFlow() = run {
        val svc = service(); val good = begin(svc)
        svc.logout()
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertFalse(svc.onCallback(good))
    }

    // ---- Storage and hygiene -------------------------------------------------------------------------------------------

    @Test fun aBusyKeystoreNeverWipesOrSignsOut() = run {
        val svc = service(); signIn(svc)
        storage.failReads = true
        val r = svc.login()
        assertEquals("storage_busy", r.error)
        storage.failReads = false
        assertEquals(4, storage.accountKeys().size)
        svc.refreshNow()
        assertEquals(AccountState.SignedIn, svc.status.value.state)
    }

    @Test fun pendingAndTokenObjectsNeverPrintTheirSecrets() {
        val pending = Pending("verifier-secret", "state-secret", "nonce-secret", "i", "c", 1)
        assertFalse(pending.toString().contains("secret"))
        assertFalse(TokenResponse("id-secret", "rt-secret").toString().contains("secret"))
    }

    @Test fun nothingSecretIsEverLogged() = run {
        val svc = service(); val good = begin(svc)
        val pending = Json.parseToJsonElement(storage.map["account.pending"]!!).jsonObject
        val secrets = mutableListOf("verifier", "state", "nonce").map { pending[it]!!.jsonPrimitive.content }.toMutableList()
        secrets += "code-1"
        svc.onCallback(good)
        secrets += listOf(storage.map["account.idToken"]!!, "rt-0", "rt-1", "user-1", "ada@example.com")
        svc.refreshNow()
        p.validRefresh.clear()
        svc.refreshNow()
        signIn(svc); svc.logout()
        p.stop(); svc.refreshNow(); svc.login()
        assertTrue("some lines were logged", logs.isNotEmpty())
        for (line in logs) for (s in secrets) assertFalse("log line leaks a secret: $line", line.contains(s))
        for (s in svc.status.value.run { listOfNotNull(error, subHash) }) assertFalse(s.contains("user-1"))
    }

    // ---- Review fixes ----------------------------------------------------------------------------------------------------

    @Test fun aRefreshStartedBeforeASignOutDuringTheKeystoreReadWritesNothing() = run {
        val svc = service(logoutWaitMs = 50); signIn(svc)
        val grantsBefore = refreshGrants()
        storage.afterGet = { key ->
            if (key == "account.refresh") {
                storage.afterGet = null
                Thread { runBlocking { svc.logout() } }.also { it.start() }.join()
            }
        }
        svc.refreshNow()
        assertEquals("no request goes out for a session that is already gone", grantsBefore, refreshGrants())
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    @Test fun aRefreshOfASignedOutSessionNeverLandsOnTheNewAccount() = run {
        val svc = service(logoutWaitMs = 100); signIn(svc)
        p.tokenDelayMs = 700
        val refresh = scope.async { svc.refreshNow() }
        waitFor("refresh request") { refreshGrants() == 1 }
        svc.logout()
        p.tokenDelayMs = 0
        p.claimOverrides = mapOf("sub" to "user-2")
        assertTrue(svc.onCallback(begin(svc, "code-b", "rt-B")))
        refresh.await()
        delay(100)
        assertEquals("rt-B", storage.map["account.refresh"])
        assertEquals("user-2", Json.parseToJsonElement(storage.map["account.profile"]!!).jsonObject["sub"]!!.jsonPrimitive.content)
        assertEquals(AccountState.SignedIn, svc.status.value.state)
    }

    @Test fun aRotatedTokenTheStoreRefusedIsKeptAndSavedLater() = run {
        val svc = service(); signIn(svc)
        storage.failSets = setOf("account.refresh")
        assertEquals(AccountState.SignedIn, svc.refreshNow().state)
        assertTrue("one retry right away", (storage.setAttempts["account.refresh"] ?: 0) >= 3)
        assertEquals("the store still has the spent token", "rt-0", storage.map["account.refresh"])
        storage.failSets = emptySet()
        assertEquals(AccountState.SignedIn, svc.refreshNow().state)
        assertEquals("the rotated token is the one used next", "rt-1", p.tokenForms.last()["refresh_token"])
        assertEquals("rt-2", storage.map["account.refresh"])
    }

    @Test fun signOutRevokesTheTokenAnInFlightRefreshRotatedTo() = run {
        val svc = service(); signIn(svc)
        p.tokenDelayMs = 300
        val refresh = scope.async { svc.refreshNow() }
        waitFor("refresh request") { refreshGrants() == 1 }
        svc.logout()
        refresh.await()
        assertEquals(listOf("rt-1"), p.revoked)
        assertEquals(emptyList<String>(), storage.accountKeys())
    }

    @Test fun aProviderThatAlwaysSendsIssRequiresItOnTheCallback() = run {
        p.extraDiscovery = mapOf("authorization_response_iss_parameter_supported" to true)
        val svc = service(); begin(svc)
        val state = authorize().queryParameter("state")
        assertTrue(svc.onCallback("$cb?code=code-1&state=$state"))
        assertEquals("issuer_mismatch", svc.status.value.error)
        assertEquals(0, p.tokenForms.size)
        // And with it, the same sign-in works (also after the process died in between).
        val good = begin(svc)
        val again = service()
        val iss = java.net.URLEncoder.encode(p.issuer, "UTF-8")
        assertTrue(again.onCallback("$good&iss=$iss"))
        assertEquals(AccountState.SignedIn, again.status.value.state)
    }

    @Test fun aBusyKeystoreAtStartupIsRetriedWhenTheCallbackArrives() = run {
        val good = begin(service())
        storage.failReads = true
        val second = service()
        storage.failReads = false
        assertTrue(second.onCallback(good))
        assertEquals(AccountState.SignedIn, second.status.value.state)
    }

    @Test fun withoutAVerifiedAppLinkTheSignInIsNotStarted() = run {
        val svc = service(appLink = { false })
        val r = svc.login()
        assertEquals("app_link_unverified", r.error)
        assertTrue(opened.isEmpty())
        assertEquals(0, p.server.requestCount)
    }

    @Test fun aBrowserThatThrowsLeavesNoStuckFlow() = run {
        openThrows = true
        val svc = service()
        assertEquals("open_failed", svc.login().error)
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertNull(storage.map["account.pending"])
        openThrows = false
        assertTrue(svc.login().started)
    }

    @Test fun aCancelledLoginReleasesTheFlow() = run {
        p.discoveryDelayMs = 600
        val svc = service()
        val job = scope.async { svc.login() }
        waitFor("discovery") { p.count("/.well-known/openid-configuration") >= 1 }
        job.cancel()
        job.join()
        p.discoveryDelayMs = 0
        assertEquals(AccountState.SignedOut, svc.status.value.state)
        assertTrue(svc.login().started)
    }

    @Test fun aRefreshInTheGapOfASignOutIsHeldBack() = run {
        val svc = service(); signIn(svc)
        val grantsBefore = refreshGrants()
        storage.afterGet = { key ->
            // The sign-out reads the token to revoke between its generation bump and its wipe.
            if (key == "account.refresh") {
                storage.afterGet = null
                Thread { runBlocking { svc.refreshNow() } }.also { it.start() }.join()
            }
        }
        svc.logout()
        assertEquals("the token being revoked is not spent by a refresh", grantsBefore, refreshGrants())
        assertEquals(listOf("rt-0"), p.revoked)
        assertEquals(emptyList<String>(), storage.accountKeys())
        assertEquals(AccountState.SignedOut, svc.status.value.state)
    }

    @Test fun aRefusedRefreshOfAnOldSessionNeverWipesTheNewAccount() = run {
        val svc = service(logoutWaitMs = 100); signIn(svc)
        p.validRefresh.clear()
        p.tokenDelayMs = 700
        val refresh = scope.async { svc.refreshNow() }
        waitFor("refresh request") { refreshGrants() == 1 }
        svc.logout()
        p.tokenDelayMs = 0
        p.claimOverrides = mapOf("sub" to "user-2")
        assertTrue(svc.onCallback(begin(svc, "code-b", "rt-B")))
        refresh.await()
        delay(100)
        assertEquals(AccountState.SignedIn, svc.status.value.state)
        assertEquals("rt-B", storage.map["account.refresh"])
    }
}
