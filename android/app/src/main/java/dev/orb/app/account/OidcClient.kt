package dev.orb.app.account

import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.io.InterruptedIOException
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.security.spec.RSAPublicKeySpec
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** A typed failure; [code] is the only thing callers and logs ever see, and the message never carries a secret. */
class OidcException(val code: String, message: String? = null) : Exception(message ?: code)

/** PKCE pair; the verifier is a secret, so it never shows up in toString. */
class Pkce(val verifier: String, val challenge: String) {
    override fun toString() = "Pkce(redacted)"
}

class ProviderMeta(
    val issuer: String,
    val authorizationEndpoint: String,
    val tokenEndpoint: String,
    val jwksUri: String,
    val revocationEndpoint: String?,
    val endSessionEndpoint: String?,
    /** RFC 9207: the provider says it always names itself in the authorization response, so a response without `iss` is refused. */
    val issParameterRequired: Boolean = false,
)

class TokenResponse(val idToken: String?, val refreshToken: String?) {
    override fun toString() = "TokenResponse(redacted)"
}

/**
 * OIDC public client (Authorization Code + PKCE S256, RFC 7636/8252/9207) with the same rules as the desktop client
 * (src/domain/account/oidc.mjs). Plain JVM code: HTTP goes through the injected OkHttp client and time through [clock],
 * so the whole thing runs in unit tests. Nothing here logs.
 */
@OptIn(ExperimentalEncodingApi::class)
class OidcClient(
    http: OkHttpClient,
    private val clock: () -> Long = System::currentTimeMillis,
    private val random: SecureRandom = SecureRandom(),
) {
    // A provider answer that redirects is an answer we do not trust: never follow it, least of all to plain http.
    private val http = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
    private val cacheLock = Any()
    private val metaCache = HashMap<String, Pair<ProviderMeta, Long>>()
    private val jwksCache = HashMap<String, Pair<List<JsonObject>, Long>>()

    // ---- PKCE, state, nonce ------------------------------------------------------------------------------------------

    fun createPkce(): Pkce {
        val verifier = randomUrlSafe()
        return Pkce(verifier, pkceChallenge(verifier))
    }

    fun randomUrlSafe(bytes: Int = 32): String = b64url(ByteArray(bytes).also(random::nextBytes))

    // ---- Discovery ---------------------------------------------------------------------------------------------------

    /** The provider metadata; cached up to 24 h unless [timeoutMs] asks for a fresh, quick look (sign-out). */
    suspend fun discover(issuer: String, timeoutMs: Long? = null): ProviderMeta {
        if (timeoutMs == null) synchronized(cacheLock) { metaCache[issuer] }?.let { (meta, at) -> if (clock() - at < MAX_AGE_MS) return meta }
        val issuerUrl = issuer.toHttpUrlOrNull() ?: throw OidcException("bad_discovery", "Invalid issuer")
        if (issuerUrl.scheme != "https" && !(issuerUrl.scheme == "http" && isLoopback(issuerUrl))) throw OidcException("bad_discovery", "Issuer must use https")
        if ('?' in issuer || '#' in issuer) throw OidcException("bad_discovery", "Issuer must not carry a query or fragment")
        val reply = send(Request.Builder().url("${issuer.trimEnd('/')}/.well-known/openid-configuration").header("Accept", "application/json").build(), timeoutMs ?: TIMEOUT_MS)
        if (!reply.ok) throw OidcException("bad_discovery", "Discovery document unavailable")
        val doc = parseObject(reply.body) ?: throw OidcException("bad_discovery", "Discovery document is not JSON")
        // Exact string match, no normalisation: a mismatch is how a mix-up between providers shows.
        if (str(doc["issuer"]) != issuer) throw OidcException("bad_discovery", "Issuer in discovery does not match")
        for (k in listOf("authorization_endpoint", "token_endpoint", "jwks_uri")) if (str(doc[k]) == null) throw OidcException("bad_discovery", "Discovery lacks $k")
        val methods = doc["code_challenge_methods_supported"]
        if (methods is JsonArray && methods.none { str(it) == "S256" }) throw OidcException("bad_discovery", "Provider does not support PKCE S256")
        fun endpoint(k: String): String? = doc[k]?.takeIf { it !is JsonNull }?.let { checkEndpoint(str(it), issuerUrl) }
        val meta = ProviderMeta(
            issuer, endpoint("authorization_endpoint")!!, endpoint("token_endpoint")!!, endpoint("jwks_uri")!!,
            endpoint("revocation_endpoint"), endpoint("end_session_endpoint"),
            issParameterRequired = (doc["authorization_response_iss_parameter_supported"] as? JsonPrimitive)?.takeIf { !it.isString }?.content == "true",
        )
        synchronized(cacheLock) { metaCache[issuer] = meta to clock() }
        return meta
    }

    private fun checkEndpoint(value: String?, issuerUrl: HttpUrl): String {
        val u = value?.toHttpUrlOrNull() ?: throw OidcException("bad_discovery", "Invalid endpoint URL")
        if (u.scheme == "https" || (u.scheme == "http" && isLoopback(issuerUrl) && isLoopback(u))) return value
        throw OidcException("bad_discovery", "Endpoint must use https")
    }

    // ---- Authorization request and callback --------------------------------------------------------------------------

    fun buildAuthorizeUrl(meta: ProviderMeta, clientId: String, redirectUri: String, state: String, nonce: String, challenge: String, scope: String = SCOPE): String =
        meta.authorizationEndpoint.toHttpUrl().newBuilder()
            .setQueryParameter("response_type", "code")
            .setQueryParameter("client_id", clientId)
            .setQueryParameter("redirect_uri", redirectUri)
            .setQueryParameter("scope", scope)
            .setQueryParameter("state", state)
            .setQueryParameter("nonce", nonce)
            .setQueryParameter("code_challenge", challenge)
            .setQueryParameter("code_challenge_method", "S256")
            .build().toString()

    /** Whether [url] is the app's own redirect: exact scheme, host and path (no userinfo, no look-alike). */
    fun isRedirect(url: String, redirectUri: String): Boolean {
        val u = url.toHttpUrlOrNull() ?: return false
        val r = redirectUri.toHttpUrlOrNull() ?: return false
        return u.scheme == r.scheme && u.host == r.host && u.port == r.port && u.encodedPath == r.encodedPath && u.username.isEmpty() && u.password.isEmpty()
    }

    /** The authorization code of a callback. State is checked first so a forged redirect cannot make us act on its error or code. */
    fun parseCallback(url: String, redirectUri: String, expectedState: String, expectedIssuer: String, requireIss: Boolean = false): String {
        if (!isRedirect(url, redirectUri)) throw OidcException("bad_redirect", "Not the sign-in redirect")
        val u = url.toHttpUrl()
        if (expectedState.isEmpty() || !constantTimeEquals(u.queryParameter("state") ?: "", expectedState)) {
            throw OidcException("state_mismatch", "The sign-in response does not match this request")
        }
        // RFC 9207: a provider that names itself must be the one we asked.
        if (requireIss && "iss" !in u.queryParameterNames) throw OidcException("issuer_mismatch", "The sign-in response does not name its issuer")
        if ("iss" in u.queryParameterNames && !constantTimeEquals(u.queryParameter("iss") ?: "", expectedIssuer)) {
            throw OidcException("issuer_mismatch", "The sign-in response comes from another issuer")
        }
        val err = u.queryParameter("error")
        if (!err.isNullOrEmpty()) {
            val std = if (STD_ERROR.matches(err)) err else "unknown"
            throw OidcException(if (std == "access_denied") "access_denied" else "provider_error", "The provider returned an error ($std)")
        }
        return u.queryParameter("code")?.takeIf { it.isNotEmpty() } ?: throw OidcException("missing_code", "The sign-in response has no code")
    }

    // ---- Token endpoint ----------------------------------------------------------------------------------------------

    suspend fun exchangeCode(meta: ProviderMeta, clientId: String, code: String, redirectUri: String, verifier: String, timeoutMs: Long = TIMEOUT_MS): TokenResponse =
        tokenRequest(meta, linkedMapOf("grant_type" to "authorization_code", "client_id" to clientId, "code" to code, "redirect_uri" to redirectUri, "code_verifier" to verifier), timeoutMs)

    suspend fun refresh(meta: ProviderMeta, clientId: String, refreshToken: String, timeoutMs: Long = TIMEOUT_MS): TokenResponse =
        tokenRequest(meta, linkedMapOf("grant_type" to "refresh_token", "client_id" to clientId, "refresh_token" to refreshToken), timeoutMs)

    private suspend fun tokenRequest(meta: ProviderMeta, fields: Map<String, String>, timeoutMs: Long): TokenResponse {
        val form = FormBody.Builder().also { b -> fields.forEach { (k, v) -> b.add(k, v) } }.build()
        val reply = send(Request.Builder().url(meta.tokenEndpoint).header("Accept", "application/json").post(form).build(), timeoutMs)
        val body = parseObject(reply.body)
        if (!reply.ok) {
            val std = standardError(body)
            if (std == "invalid_grant") throw OidcException("invalid_grant", "The grant is invalid, expired or revoked")
            throw OidcException("provider_error", "Token request failed" + if (std.isNotEmpty()) " ($std)" else "")
        }
        if (body == null || str(body["access_token"]) == null) throw OidcException("provider_error", "Malformed token response")
        return TokenResponse(str(body["id_token"]), str(body["refresh_token"]))
    }

    /** Best effort revoke of a refresh token; false when the provider has no revocation endpoint. */
    suspend fun revoke(meta: ProviderMeta, clientId: String, token: String, timeoutMs: Long = TIMEOUT_MS): Boolean {
        val endpoint = meta.revocationEndpoint ?: return false
        val form = FormBody.Builder().add("token", token).add("token_type_hint", "refresh_token").add("client_id", clientId).build()
        if (!send(Request.Builder().url(endpoint).post(form).build(), timeoutMs).ok) throw OidcException("provider_error", "Revocation failed")
        return true
    }

    fun endSessionUrl(meta: ProviderMeta, clientId: String, idTokenHint: String?): String? {
        val endpoint = meta.endSessionEndpoint ?: return null
        val b = endpoint.toHttpUrl().newBuilder().setQueryParameter("client_id", clientId)
        if (!idTokenHint.isNullOrEmpty()) b.setQueryParameter("id_token_hint", idTokenHint)
        return b.build().toString()
    }

    // ---- ID token ----------------------------------------------------------------------------------------------------

    /**
     * Validates the signature (RS256/ES256 only, key only from the discovery `jwks_uri`) and the claims. [skipNonce] is for
     * refresh answers, which carry no nonce by design; a code-flow sign-in never sets it.
     */
    suspend fun validateIdToken(idToken: String, meta: ProviderMeta, clientId: String, nonce: String?, skipNonce: Boolean = false, skewSec: Long = 120): JsonObject {
        if (meta.issuer.isEmpty() || clientId.isEmpty()) throw OidcException("bad_config", "Issuer and client id are required to validate an ID token")
        val parts = idToken.split('.')
        if (parts.size != 3) throw OidcException("bad_signature", "Malformed ID token")
        val header: JsonObject; val claims: JsonObject; val sig: ByteArray
        try {
            header = Json.parseToJsonElement(String(b64urlDecode(parts[0]), Charsets.UTF_8)) as JsonObject
            claims = Json.parseToJsonElement(String(b64urlDecode(parts[1]), Charsets.UTF_8)) as JsonObject
            sig = b64urlDecode(parts[2])
        } catch (e: Exception) {
            throw OidcException("bad_signature", "Malformed ID token")
        }
        val alg = str(header["alg"])
        if (alg != "RS256" && alg != "ES256") throw OidcException("bad_signature", "Unsupported signing algorithm")
        // jku, x5u, jwk and x5c in the header are never read: the key comes only from the provider's own key set.
        val jwk = findKey(meta.jwksUri, str(header["kid"]), alg) ?: throw OidcException("bad_signature", "Signing key not found")
        if (!verifySignature(alg, jwk, "${parts[0]}.${parts[1]}".toByteArray(Charsets.US_ASCII), sig)) throw OidcException("bad_signature", "ID token signature is invalid")

        if (str(claims["iss"]) != meta.issuer) throw OidcException("bad_issuer", "ID token issuer is not the expected one")
        // Exactly one audience, and it is this client: a token minted for several parties is never accepted.
        val aud = claims["aud"]
        val audOk = (aud is JsonPrimitive && aud.isString && aud.content == clientId) ||
            (aud is JsonArray && aud.size == 1 && str(aud[0]) == clientId)
        if (!audOk) throw OidcException("bad_audience", "ID token is not meant for this client")
        val azp = claims["azp"]
        if (azp != null && azp !is JsonNull && str(azp) != clientId) throw OidcException("bad_audience", "ID token authorized party is wrong")
        val nowSec = clock() / 1000
        val exp = number(claims["exp"])
        // exp beyond year ~5138 is a milliseconds value, not a lifetime: never accept it as "valid for ever".
        if (exp == null || exp > 1e11) throw OidcException("bad_claims", "ID token expiry is malformed")
        if (exp <= nowSec - skewSec) throw OidcException("token_expired", "ID token has expired")
        val iat = number(claims["iat"]) ?: throw OidcException("bad_claims", "ID token has no issue time")
        if (iat > nowSec + skewSec) throw OidcException("token_expired", "ID token was issued in the future")
        if (claims.containsKey("nbf")) {
            val nbf = number(claims["nbf"])
            if (nbf == null || nbf > nowSec + skewSec) throw OidcException("token_expired", "ID token is not valid yet")
        }
        if (!skipNonce && (nonce.isNullOrEmpty() || !constantTimeEquals(str(claims["nonce"]) ?: "", nonce))) {
            throw OidcException("nonce_mismatch", "ID token does not belong to this sign-in")
        }
        return claims
    }

    // The set is cached up to 24 h; an unknown kid costs exactly one refetch (key rotation), never a loop.
    private suspend fun findKey(jwksUri: String, kid: String?, alg: String): JsonObject? {
        var fresh = false
        var keys = synchronized(cacheLock) { jwksCache[jwksUri] }?.takeIf { clock() - it.second < MAX_AGE_MS }?.first
        if (keys == null) { keys = fetchJwks(jwksUri); fresh = true }
        keys.firstOrNull { str(it["kid"]) == kid && keyFits(it, alg) }?.let { return it }
        if (fresh) return null
        return fetchJwks(jwksUri).firstOrNull { str(it["kid"]) == kid && keyFits(it, alg) }
    }

    private suspend fun fetchJwks(jwksUri: String): List<JsonObject> {
        val reply = send(Request.Builder().url(jwksUri).header("Accept", "application/json").build(), TIMEOUT_MS)
        val keys = (if (reply.ok) parseObject(reply.body) else null)?.get("keys") as? JsonArray ?: throw OidcException("provider_error", "Key set unavailable")
        val list = keys.filterIsInstance<JsonObject>()
        synchronized(cacheLock) { jwksCache[jwksUri] = list to clock() }
        return list
    }

    // A key must be meant for signatures and match the token's algorithm (kty, curve and any `alg` it declares).
    private fun keyFits(jwk: JsonObject, alg: String): Boolean {
        if (str(jwk["use"]) == "enc") return false
        val declared = jwk["alg"]
        if (declared != null && str(declared) != alg) return false
        return when (alg) {
            "RS256" -> str(jwk["kty"]) == "RSA"
            "ES256" -> str(jwk["kty"]) == "EC" && str(jwk["crv"]) == "P-256"
            else -> false
        }
    }

    private fun verifySignature(alg: String, jwk: JsonObject, signed: ByteArray, sig: ByteArray): Boolean = try {
        if (alg == "RS256") {
            val modulus = bigInt(jwk["n"])
            // A short modulus is forgeable; the provider's key set is trusted for who signs, not for how strongly.
            if (modulus.bitLength() < MIN_RSA_BITS) throw IllegalArgumentException("weak key")
            val key = KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(modulus, bigInt(jwk["e"])))
            Signature.getInstance("SHA256withRSA").run { initVerify(key); update(signed); verify(sig) }
        } else {
            // A JWS ES256 signature is raw r||s; java.security wants it DER encoded.
            if (sig.size != 64) false else {
                val key = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(bigInt(jwk["x"]), bigInt(jwk["y"])), p256))
                Signature.getInstance("SHA256withECDSA").run { initVerify(key); update(signed); verify(rawToDer(sig)) }
            }
        }
    } catch (e: Exception) {
        false
    }

    // ---- HTTP --------------------------------------------------------------------------------------------------------

    private class Reply(val ok: Boolean, val body: String)

    private suspend fun send(request: Request, timeoutMs: Long): Reply {
        val call = http.newCall(request).also { it.timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS) }
        val response = try {
            call.await()
        } catch (e: InterruptedIOException) {
            throw OidcException("timeout", "The provider did not answer in time")
        } catch (e: IOException) {
            throw OidcException("offline", "Could not reach the provider")
        }
        return response.use { Reply(it.isSuccessful, try { it.peekBody(MAX_BODY).string() } catch (e: IOException) { "" }) }
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { cont.resumeWithException(e) }
            override fun onResponse(call: Call, response: Response) {
                if (cont.isActive) cont.resume(response) else response.close()
            }
        })
        cont.invokeOnCancellation { cancel() }
    }

    companion object {
        const val SCOPE = "openid profile email offline_access"
        const val TIMEOUT_MS = 10_000L
        const val MAX_AGE_MS = 24L * 60 * 60 * 1000
        private const val MIN_RSA_BITS = 2048
        private const val MAX_BODY = 1L shl 20
        private val STD_ERROR = Regex("^[a-z_]{1,40}$")
        private val LOOPBACK = setOf("127.0.0.1", "localhost", "::1", "[::1]")

        private val p256: ECParameterSpec by lazy {
            AlgorithmParameters.getInstance("EC").run { init(ECGenParameterSpec("secp256r1")); getParameterSpec(ECParameterSpec::class.java) }
        }

        private fun isLoopback(u: HttpUrl) = u.host in LOOPBACK

        private fun String.toHttpUrl(): HttpUrl = toHttpUrlOrNull() ?: throw OidcException("bad_discovery", "Invalid URL")

        fun b64url(bytes: ByteArray): String = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT).encode(bytes)

        fun b64urlDecode(s: String): ByteArray = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL).decode(s)

        fun pkceChallenge(verifier: String): String = b64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

        /** Compares without exiting on the first differing byte. */
        fun constantTimeEquals(a: String, b: String): Boolean =
            MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

        private fun str(e: JsonElement?): String? = (e as? JsonPrimitive)?.takeIf { it.isString }?.content

        private fun number(e: JsonElement?): Double? = (e as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }

        private fun bigInt(e: JsonElement?): BigInteger = BigInteger(1, b64urlDecode(str(e) ?: throw IllegalArgumentException("missing")))

        private fun parseObject(body: String): JsonObject? = try { Json.parseToJsonElement(body) as? JsonObject } catch (e: Exception) { null }

        // Only the standard `error` code of a provider body is ever surfaced.
        private fun standardError(body: JsonObject?): String = str(body?.get("error"))?.takeIf { STD_ERROR.matches(it) } ?: ""

        private fun rawToDer(raw: ByteArray): ByteArray {
            fun int(b: ByteArray): ByteArray {
                var i = 0
                while (i < b.size - 1 && b[i].toInt() == 0) i++
                val v = b.copyOfRange(i, b.size)
                val body = if (v[0] < 0) byteArrayOf(0) + v else v
                return byteArrayOf(0x02, body.size.toByte()) + body
            }
            val seq = int(raw.copyOfRange(0, 32)) + int(raw.copyOfRange(32, 64))
            return byteArrayOf(0x30, seq.size.toByte()) + seq
        }
    }
}
