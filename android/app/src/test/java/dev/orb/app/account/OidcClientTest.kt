package dev.orb.app.account

import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

class OidcClientTest {
    private lateinit var p: FakeProvider
    private lateinit var oidc: OidcClient

    @Before fun setUp() {
        p = FakeProvider().also { it.start() }
        oidc = OidcClient(OkHttpClient(), clock = { p.now.get() })
    }

    @After fun tearDown() { runCatching { p.stop() } }

    private fun <T> run(block: suspend () -> T): T = runBlocking { block() }

    private fun codeOf(block: suspend () -> Any?): String = try {
        runBlocking { block() }; fail("expected an OidcException"); ""
    } catch (e: OidcException) { e.code }

    private fun validate(token: String, nonce: String? = "n", skip: Boolean = false) = run { oidc.validateIdToken(token, p.meta(), CLIENT_ID, nonce, skip) }

    private fun claims(vararg over: Pair<String, Any?>): Map<String, Any?> = p.defaultClaims("n").also { m -> over.forEach { (k, v) -> if (v == REMOVE) m.remove(k) else m[k] = v } }

    // ---- PKCE ----------------------------------------------------------------------------------------------------------

    @Test fun pkceMatchesRfc7636AppendixB() {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", OidcClient.pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
    }

    @Test fun pkceVerifierIs32RandomBytesBase64Url() {
        val a = oidc.createPkce(); val b = oidc.createPkce()
        assertEquals(43, a.verifier.length)
        assertTrue(Regex("^[A-Za-z0-9_-]{43}$").matches(a.verifier))
        assertEquals(OidcClient.pkceChallenge(a.verifier), a.challenge)
        assertTrue(a.verifier != b.verifier)
        assertFalse(a.toString().contains(a.verifier))
    }

    @Test fun base64UrlHasNoPaddingAndRoundTrips() {
        val bytes = byteArrayOf(-5, -1, -2, 0, 1)
        val s = OidcClient.b64url(bytes)
        assertFalse(s.contains('=') || s.contains('+') || s.contains('/'))
        assertTrue(bytes.contentEquals(OidcClient.b64urlDecode(s)))
    }

    // ---- Discovery -----------------------------------------------------------------------------------------------------

    @Test fun discoveryReturnsEndpoints() {
        val m = run { oidc.discover(p.issuer) }
        assertEquals(p.issuer, m.issuer)
        assertEquals("${p.issuer}/token", m.tokenEndpoint)
        assertEquals("${p.issuer}/revoke", m.revocationEndpoint)
    }

    @Test fun discoveryIssuerMustMatchExactly() {
        p.discoveryIssuer = p.issuer + "/"
        assertEquals("bad_discovery", codeOf { oidc.discover(p.issuer) })
        p.discoveryIssuer = "http://other.example"
        assertEquals("bad_discovery", codeOf { oidc.discover(p.issuer) })
    }

    @Test fun discoveryRejectsIssuerWithQueryOrFragmentOrPlainHttp() {
        assertEquals("bad_discovery", codeOf { oidc.discover("${p.issuer}?x=1") })
        assertEquals("bad_discovery", codeOf { oidc.discover("${p.issuer}#frag") })
        assertEquals("bad_discovery", codeOf { oidc.discover("http://example.com") })
        assertEquals("bad_discovery", codeOf { oidc.discover("not a url") })
        assertEquals(0, p.count("/.well-known/openid-configuration"))
    }

    @Test fun discoveryRejectsInsecureEndpoints() {
        p.extraDiscovery = mapOf("token_endpoint" to "http://evil.example/token")
        assertEquals("bad_discovery", codeOf { oidc.discover(p.issuer) })
        p.extraDiscovery = mapOf("jwks_uri" to "ftp://x/jwks")
        assertEquals("bad_discovery", codeOf { oidc.discover(p.issuer) })
    }

    @Test fun discoveryRequiresS256WhenAdvertised() {
        p.methods = listOf("plain")
        assertEquals("bad_discovery", codeOf { oidc.discover(p.issuer) })
        p.methods = null
        assertNotNull(run { oidc.discover(p.issuer) })
    }

    @Test fun discoveryIsCachedForUpTo24Hours() {
        run { oidc.discover(p.issuer) }; run { oidc.discover(p.issuer) }
        assertEquals(1, p.count("/.well-known/openid-configuration"))
        p.now.addAndGet(TimeUnit.HOURS.toMillis(24) - 1000)
        run { oidc.discover(p.issuer) }
        assertEquals(1, p.count("/.well-known/openid-configuration"))
        p.now.addAndGet(2000)
        run { oidc.discover(p.issuer) }
        assertEquals(2, p.count("/.well-known/openid-configuration"))
    }

    @Test fun discoveryTimeoutAndOfflineAreTyped() {
        p.discoveryDelayMs = 1500
        assertEquals("timeout", codeOf { oidc.discover(p.issuer, 200) })
        // A port nobody listens on (the delayed request above may still be running in the fake provider).
        val dead = "http://127.0.0.1:${java.net.ServerSocket(0).use { it.localPort }}"
        assertEquals("offline", codeOf { OidcClient(OkHttpClient(), { p.now.get() }).discover(dead) })
    }

    // ---- Authorization URL and callback --------------------------------------------------------------------------------

    @Test fun authorizeUrlCarriesPkceStateAndNonce() {
        val u = oidc.buildAuthorizeUrl(p.meta(), CLIENT_ID, AccountConfig.REDIRECT_URI, "st", "no", "ch").toHttpUrl()
        assertEquals("code", u.queryParameter("response_type"))
        assertEquals(CLIENT_ID, u.queryParameter("client_id"))
        assertEquals(AccountConfig.REDIRECT_URI, u.queryParameter("redirect_uri"))
        assertEquals("S256", u.queryParameter("code_challenge_method"))
        assertEquals("ch", u.queryParameter("code_challenge"))
        assertEquals("st", u.queryParameter("state")); assertEquals("no", u.queryParameter("nonce"))
        assertEquals("openid profile email offline_access", u.queryParameter("scope"))
        assertEquals(null, u.queryParameter("prompt"))
    }

    private val cb = AccountConfig.REDIRECT_URI
    private fun parse(url: String, state: String = "st", iss: String = "https://issuer.example") = oidc.parseCallback(url, cb, state, iss)
    private fun parseCode(url: String, state: String = "st") = codeOf { parse(url, state) }

    @Test fun callbackReturnsTheCode() { assertEquals("abc", parse("$cb?code=abc&state=st")) }

    @Test fun callbackStateIsCheckedFirst() {
        assertEquals("state_mismatch", parseCode("$cb?code=abc&state=zz"))
        assertEquals("state_mismatch", parseCode("$cb?code=abc"))
        // A forged redirect cannot make us act on its error or issuer.
        assertEquals("state_mismatch", parseCode("$cb?error=access_denied&state=zz&iss=evil"))
        assertEquals("state_mismatch", parseCode("$cb?code=abc&state=st", state = ""))
    }

    @Test fun callbackIssuerParameterMustMatchWhenPresent() {
        assertEquals("abc", parse("$cb?code=abc&state=st&iss=https%3A%2F%2Fissuer.example"))
        assertEquals("issuer_mismatch", parseCode("$cb?code=abc&state=st&iss=https%3A%2F%2Fevil.example"))
        assertEquals("issuer_mismatch", parseCode("$cb?code=abc&state=st&iss="))
    }

    @Test fun callbackOnlyAcceptsTheExactAppLink() {
        for (bad in listOf(
            "https://meet-orb.app/app/orb/callback/?code=a&state=st", "https://meet-orb.app/app/orb/callbackx?code=a&state=st",
            "https://evil.example/app/orb/callback?code=a&state=st", "http://meet-orb.app/app/orb/callback?code=a&state=st",
            "https://meet-orb.app.evil.example/app/orb/callback?code=a&state=st", "https://user@meet-orb.app/app/orb/callback?code=a&state=st",
            "dev.orb.app://callback?code=a&state=st", "nonsense",
        )) {
            assertFalse(bad, oidc.isRedirect(bad, cb))
            assertEquals(bad, "bad_redirect", parseCode(bad))
        }
        assertTrue(oidc.isRedirect("$cb?x=1", cb))
    }

    @Test fun callbackErrorsAreTyped() {
        assertEquals("access_denied", parseCode("$cb?error=access_denied&state=st"))
        assertEquals("provider_error", parseCode("$cb?error=server_error&state=st"))
        assertEquals("provider_error", parseCode("$cb?error=%3Cscript%3E&state=st"))
        assertEquals("missing_code", parseCode("$cb?state=st"))
        assertEquals("missing_code", parseCode("$cb?state=st&code="))
    }

    @Test fun constantTimeEqualsBehavesLikeEquals() {
        assertTrue(OidcClient.constantTimeEquals("abc", "abc"))
        assertFalse(OidcClient.constantTimeEquals("abc", "abd"))
        assertFalse(OidcClient.constantTimeEquals("abc", "abcd"))
    }

    // ---- ID token ------------------------------------------------------------------------------------------------------

    @Test fun validRs256TokenPasses() {
        val c = validate(p.mint(claims()))
        assertEquals("user-1", (c["sub"] as kotlinx.serialization.json.JsonPrimitive).content)
    }

    @Test fun validEs256TokenPasses() {
        validate(p.mint(claims(), alg = "ES256"))
    }

    @Test fun nonceIsRequiredAndCompared() {
        assertEquals("nonce_mismatch", codeOf { validate(p.mint(claims("nonce" to "other"))) })
        assertEquals("nonce_mismatch", codeOf { validate(p.mint(claims("nonce" to REMOVE))) })
        assertEquals("nonce_mismatch", codeOf { validate(p.mint(claims()), nonce = null) })
        assertEquals("nonce_mismatch", codeOf { validate(p.mint(claims()), nonce = "") })
        // Refresh answers carry no nonce and say so explicitly.
        validate(p.mint(claims("nonce" to REMOVE)), nonce = null, skip = true)
    }

    @Test fun expiryAndSkew() {
        val sec = p.now.get() / 1000
        assertEquals("token_expired", codeOf { validate(p.mint(claims("exp" to sec - 121))) })
        validate(p.mint(claims("exp" to sec - 60)))
        assertEquals("bad_claims", codeOf { validate(p.mint(claims("exp" to REMOVE))) })
        assertEquals("bad_claims", codeOf { validate(p.mint(claims("exp" to "9999999999"))) })
    }

    @Test fun millisecondsLookingExpIsRejected() {
        assertEquals("bad_claims", codeOf { validate(p.mint(claims("exp" to p.now.get() + 3_600_000))) })
    }

    @Test fun notBeforeAndIssuedAtAreChecked() {
        val sec = p.now.get() / 1000
        assertEquals("token_expired", codeOf { validate(p.mint(claims("nbf" to sec + 500))) })
        validate(p.mint(claims("nbf" to sec + 60)))
        assertEquals("token_expired", codeOf { validate(p.mint(claims("nbf" to "soon"))) })
        assertEquals("token_expired", codeOf { validate(p.mint(claims("iat" to sec + 500))) })
        assertEquals("bad_claims", codeOf { validate(p.mint(claims("iat" to REMOVE))) })
    }

    @Test fun audienceMustBeExactlyThisClient() {
        assertEquals("bad_audience", codeOf { validate(p.mint(claims("aud" to "someone-else"))) })
        assertEquals("bad_audience", codeOf { validate(p.mint(claims("aud" to listOf(CLIENT_ID, "other")))) })
        assertEquals("bad_audience", codeOf { validate(p.mint(claims("aud" to emptyList<String>()))) })
        assertEquals("bad_audience", codeOf { validate(p.mint(claims("aud" to REMOVE))) })
        validate(p.mint(claims("aud" to listOf(CLIENT_ID))))
    }

    @Test fun authorizedPartyMustBeThisClientWhenPresent() {
        assertEquals("bad_audience", codeOf { validate(p.mint(claims("azp" to "other"))) })
        validate(p.mint(claims("azp" to CLIENT_ID)))
    }

    @Test fun issuerMustMatchExactly() {
        assertEquals("bad_issuer", codeOf { validate(p.mint(claims("iss" to p.issuer + "/"))) })
        assertEquals("bad_issuer", codeOf { validate(p.mint(claims("iss" to "https://evil.example"))) })
    }

    @Test fun badSignaturesAreRejected() {
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), tamper = true)) })
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), alg = "ES256", tamper = true)) })
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), signWith = p.other)) })
        assertEquals("bad_signature", codeOf { validate("a.b") })
        assertEquals("bad_signature", codeOf { validate("a.b.c") })
    }

    @Test fun tamperedClaimsBreakTheSignature() {
        val good = p.mint(claims())
        val forged = p.mint(claims("sub" to "admin")).split('.')
        val spliced = listOf(good.split('.')[0], forged[1], good.split('.')[2]).joinToString(".")
        assertEquals("bad_signature", codeOf { validate(spliced) })
    }

    @Test fun algNoneAndHmacAreRejectedBeforeAnyKeyFetch() {
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), alg = "none")) })
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), alg = "HS256")) })
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), alg = "none").trimEnd('.')) })
        assertEquals(0, p.count("/jwks"))
    }

    @Test fun keyHeadersInTheTokenAreIgnored() {
        // An attacker signs with their own key and ships it in the header: it must never be used.
        val attackerJwk = p.rsaJwk("rsa1", p.other)
        val t = p.mint(claims(), signWith = p.other, header = mapOf("jwk" to attackerJwk, "jku" to "${p.issuer}/evil", "x5u" to "${p.issuer}/evil", "x5c" to listOf("AAAA")))
        assertEquals("bad_signature", codeOf { validate(t) })
        assertEquals(0, p.count("/evil"))
    }

    @Test fun algMustMatchTheKeyType() {
        // ES256 header pointing at the RSA key, and RS256 header pointing at the EC key.
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), alg = "ES256", kid = "rsa1")) })
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), alg = "RS256", kid = "ec1")) })
        // A key that declares another alg, or is for encryption, is not a candidate.
        p.now.addAndGet(TimeUnit.HOURS.toMillis(25)) // drop the cached key set
        p.jwks = { listOf(p.rsaJwk("rsa1", extra = mapOf("alg" to "RS512"))) }
        assertEquals("bad_signature", codeOf { validate(p.mint(claims())) })
        p.now.addAndGet(TimeUnit.HOURS.toMillis(25))
        p.jwks = { listOf(p.rsaJwk("rsa1", extra = mapOf("use" to "enc"))) }
        assertEquals("bad_signature", codeOf { validate(p.mint(claims())) })
    }

    @Test fun jwksIsCachedForUpTo24Hours() {
        validate(p.mint(claims())); validate(p.mint(claims()))
        assertEquals(1, p.count("/jwks"))
        p.now.addAndGet(TimeUnit.HOURS.toMillis(24) + 1000)
        validate(p.mint(claims()))
        assertEquals(2, p.count("/jwks"))
    }

    @Test fun unknownKidRefetchesExactlyOnce() {
        validate(p.mint(claims()))
        assertEquals(1, p.count("/jwks"))
        // Key rotation: the new key shows up after one refetch.
        p.jwks = { listOf(p.rsaJwk("rsa1"), p.rsaJwk("rot", p.other)) }
        validate(p.mint(claims(), kid = "rot", signWith = p.other))
        assertEquals(2, p.count("/jwks"))
        // A kid that does not exist costs one refetch and then a soft failure.
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), kid = "nope")) })
        assertEquals(3, p.count("/jwks"))
    }

    @Test fun coldCacheUnknownKidDoesNotFetchTwice() {
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), kid = "nope")) })
        assertEquals(1, p.count("/jwks"))
    }

    @Test fun issuerAndClientIdAreRequired() {
        assertEquals("bad_config", codeOf { oidc.validateIdToken(p.mint(claims()), p.meta(), "", "n") })
    }

    @Test fun es256SignaturesWithLeadingZeroBytesVerify() {
        // About 1 signature in 64 has a leading zero byte in r or s, which makes its DER form shorter than the usual one.
        var found = 0
        for (i in 0 until 6000) {
            val t = p.mint(claims("jti" to "j$i"), alg = "ES256")
            val sig = OidcClient.b64urlDecode(t.substringAfterLast('.'))
            if (sig[0].toInt() == 0 || sig[32].toInt() == 0) {
                validate(t)
                if (++found == 3) break
            }
        }
        assertEquals(3, found)
    }

    @Test fun rsaKeysShorterThan2048BitsAreRefused() {
        val weak = java.security.KeyPairGenerator.getInstance("RSA").apply { initialize(1024) }.generateKeyPair()
        p.jwks = { listOf(p.rsaJwk("weak", weak)) }
        assertEquals("bad_signature", codeOf { validate(p.mint(claims(), kid = "weak", signWith = weak)) })
    }

    @Test fun callbackWithoutIssIsRefusedWhenTheProviderAlwaysSendsIt() {
        assertEquals("issuer_mismatch", codeOf { oidc.parseCallback("$cb?code=a&state=st", cb, "st", "https://issuer.example", requireIss = true) })
        assertEquals("a", oidc.parseCallback("$cb?code=a&state=st&iss=https%3A%2F%2Fissuer.example", cb, "st", "https://issuer.example", requireIss = true))
        // State still comes first.
        assertEquals("state_mismatch", codeOf { oidc.parseCallback("$cb?code=a&state=zz", cb, "st", "https://issuer.example", requireIss = true) })
    }

    @Test fun discoveryReadsTheIssParameterFlag() {
        assertFalse(run { oidc.discover(p.issuer) }.issParameterRequired)
        p.now.addAndGet(TimeUnit.HOURS.toMillis(25))
        p.extraDiscovery = mapOf("authorization_response_iss_parameter_supported" to true)
        assertTrue(run { oidc.discover(p.issuer) }.issParameterRequired)
    }

    // ---- Token endpoint ------------------------------------------------------------------------------------------------

    @Test fun invalidGrantIsTyped() {
        assertEquals("invalid_grant", codeOf { oidc.refresh(p.meta(), CLIENT_ID, "never-issued") })
    }

    @Test fun serverErrorIsAProviderError() {
        p.tokenStatusOverride = 500
        assertEquals("provider_error", codeOf { oidc.refresh(p.meta(), CLIENT_ID, "x") })
    }

    @Test fun refreshRotatesAndSendsTheClientId() {
        p.validRefresh.add("rt-a")
        val t = run { oidc.refresh(p.meta(), CLIENT_ID, "rt-a") }
        assertEquals("rt-1", t.refreshToken)
        assertNotNull(t.idToken)
        assertEquals(CLIENT_ID, p.tokenForms.last()["client_id"])
        assertFalse(t.toString().contains("rt-1"))
    }

    @Test fun revokePostsTheRefreshToken() {
        assertTrue(run { oidc.revoke(p.meta(), CLIENT_ID, "rt-z") })
        assertEquals(listOf("rt-z"), p.revoked)
        val none = ProviderMeta(p.issuer, "", "", "", null, null)
        assertFalse(run { oidc.revoke(none, CLIENT_ID, "x") })
    }

    @Test fun endSessionUrlCarriesTheHint() {
        val u = oidc.endSessionUrl(p.meta(), CLIENT_ID, "idt")!!
        assertTrue(u.startsWith("${p.issuer}/logout?"))
        assertTrue(u.contains("id_token_hint=idt") && u.contains("client_id=$CLIENT_ID"))
        assertEquals(null, oidc.endSessionUrl(ProviderMeta(p.issuer, "", "", "", null, null), CLIENT_ID, "idt"))
    }

    @Test fun providerRedirectsAreNeverFollowed() {
        p.extraDiscovery = emptyMap()
        val m = p.meta()
        // The fake answers 404 for unknown paths; a redirecting provider would be reported as an error too.
        assertEquals("provider_error", codeOf { oidc.refresh(ProviderMeta(p.issuer, "", "${p.issuer}/nowhere", m.jwksUri, null, null), CLIENT_ID, "x") })
    }

    // ---- Hygiene ----------------------------------------------------------------------------------------------------------

    @Test fun noExceptionMessageCarriesASecret() {
        val secrets = listOf("n", "SECRET-CODE-123", "SECRET-VERIFIER", "SECRET-REFRESH", "st-secret")
        val errors = mutableListOf<OidcException>()
        fun grab(b: suspend () -> Any?) { try { runBlocking { b() } } catch (e: OidcException) { errors.add(e) } }
        grab { validate(p.mint(claims("nonce" to "SECRET-NONCE"))) }
        grab { validate(p.mint(claims(), tamper = true)) }
        grab { parse("$cb?code=SECRET-CODE-123&state=wrong") }
        grab { parse("$cb?code=SECRET-CODE-123&state=st-secret&iss=evil", state = "st-secret") }
        grab { oidc.refresh(p.meta(), CLIENT_ID, "SECRET-REFRESH") }
        grab { oidc.exchangeCode(p.meta(), CLIENT_ID, "SECRET-CODE-123", cb, "SECRET-VERIFIER") }
        grab { parse("$cb?error=SECRET-CODE-123&state=st-secret", state = "st-secret") }
        assertTrue(errors.size >= 6)
        for (e in errors) for (s in secrets.drop(1) + "SECRET-NONCE") assertFalse("${e.code}: ${e.message}", e.message!!.contains(s))
    }

    private companion object { val REMOVE = Any() }
}
