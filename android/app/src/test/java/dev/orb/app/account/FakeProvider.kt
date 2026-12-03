package dev.orb.app.account

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.math.BigInteger
import java.net.InetAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

const val CLIENT_ID = "orb-android"
const val T0 = 1_900_000_000_000L

fun toJson(v: Any?): JsonElement = when (v) {
    null -> JsonNull
    is JsonElement -> v
    is String -> JsonPrimitive(v)
    is Number -> JsonPrimitive(v)
    is Boolean -> JsonPrimitive(v)
    is List<*> -> JsonArray(v.map(::toJson))
    is Map<*, *> -> JsonObject(v.entries.associate { it.key as String to toJson(it.value) })
    else -> error("unsupported")
}

private fun unsigned(b: BigInteger, size: Int? = null): ByteArray {
    var a = b.toByteArray()
    if (a.size > 1 && a[0].toInt() == 0) a = a.copyOfRange(1, a.size)
    return if (size != null && a.size < size) ByteArray(size - a.size) + a else a
}

private fun derToRaw(der: ByteArray): ByteArray {
    var i = 2
    fun read(): ByteArray { val len = der[i + 1].toInt(); val v = der.copyOfRange(i + 2, i + 2 + len); i += 2 + len; return v }
    fun fix(b: ByteArray): ByteArray = unsigned(BigInteger(1, b), 32)
    return fix(read()) + fix(read())
}

/** An OIDC provider on MockWebServer: discovery, JWKS (RSA and EC keys), token endpoint with PKCE and rotation, revoke. */
class FakeProvider : Dispatcher() {
    val server = MockWebServer()
    val rsa: KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    val ec: KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val other: KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()

    val now = AtomicLong(T0)
    val hits = ConcurrentHashMap<String, AtomicInteger>()
    val revoked = CopyOnWriteArrayList<String>()
    val tokenForms = CopyOnWriteArrayList<Map<String, String>>()

    var discoveryIssuer: String? = null
    var methods: List<String>? = listOf("S256")
    var extraDiscovery: Map<String, Any?> = emptyMap()
    var jwks: () -> List<Map<String, Any?>> = { listOf(rsaJwk("rsa1"), ecJwk("ec1")) }
    var tokenDelayMs = 0L
    var discoveryDelayMs = 0L
    var tokenStatusOverride: Int? = null
    /** Claims the id token gets on top of the defaults (nonce is set from the authorization request). */
    var claimOverrides: Map<String, Any?> = emptyMap()
    var alg = "RS256"
    var refreshCounter = 0

    /** code -> (nonce, challenge) */
    private val codes = ConcurrentHashMap<String, Triple<String, String, String>>()
    val validRefresh: MutableSet<String> = ConcurrentHashMap.newKeySet()

    val issuer: String get() = "http://127.0.0.1:${server.port}"

    fun start() { server.dispatcher = this; server.start(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0) }
    fun stop() = server.shutdown()
    fun count(path: String) = hits[path]?.get() ?: 0

    fun rsaJwk(kid: String, key: KeyPair = rsa, extra: Map<String, Any?> = emptyMap()): Map<String, Any?> {
        val pub = key.public as RSAPublicKey
        return mapOf("kty" to "RSA", "kid" to kid, "use" to "sig", "n" to OidcClient.b64url(unsigned(pub.modulus)), "e" to OidcClient.b64url(unsigned(pub.publicExponent))) + extra
    }

    fun ecJwk(kid: String, key: KeyPair = ec, extra: Map<String, Any?> = emptyMap()): Map<String, Any?> {
        val pub = key.public as ECPublicKey
        return mapOf("kty" to "EC", "crv" to "P-256", "kid" to kid, "use" to "sig", "x" to OidcClient.b64url(unsigned(pub.w.affineX, 32)), "y" to OidcClient.b64url(unsigned(pub.w.affineY, 32))) + extra
    }

    fun expectCode(code: String, nonce: String, challenge: String, refresh: String = "rt-0") {
        codes[code] = Triple(nonce, challenge, refresh)
        validRefresh.add(refresh)
    }

    fun defaultClaims(nonce: String? = null): MutableMap<String, Any?> {
        val sec = now.get() / 1000
        val c = mutableMapOf<String, Any?>("iss" to issuer, "sub" to "user-1", "aud" to CLIENT_ID, "iat" to sec, "exp" to sec + 3600, "name" to "Ada", "email" to "ada@example.com")
        if (nonce != null) c["nonce"] = nonce
        return c
    }

    /** A signed JWT. [claims] fully replaces the defaults when given; [tamper] flips a signature bit. */
    fun mint(
        claims: Map<String, Any?> = defaultClaims("n"), alg: String = this.alg, kid: String? = if (alg == "ES256") "ec1" else "rsa1",
        header: Map<String, Any?> = emptyMap(), signWith: KeyPair? = null, tamper: Boolean = false,
    ): String {
        val h = mutableMapOf<String, Any?>("alg" to alg, "typ" to "JWT")
        if (kid != null) h["kid"] = kid
        h.putAll(header)
        fun enc(m: Map<String, Any?>) = OidcClient.b64url(toJson(m).toString().toByteArray())
        val signed = "${enc(h)}.${enc(claims)}"
        var sig = when (alg) {
            "RS256" -> Signature.getInstance("SHA256withRSA").run { initSign((signWith ?: rsa).private); update(signed.toByteArray()); sign() }
            "ES256" -> derToRaw(Signature.getInstance("SHA256withECDSA").run { initSign((signWith ?: ec).private); update(signed.toByteArray()); sign() })
            "HS256" -> MessageDigest.getInstance("SHA-256").digest(signed.toByteArray())
            else -> ByteArray(0)
        }
        if (tamper) sig = sig.copyOf().also { it[it.size / 2] = (it[it.size / 2].toInt() xor 1).toByte() }
        return "$signed.${OidcClient.b64url(sig)}"
    }

    fun meta(): ProviderMeta = ProviderMeta(issuer, "$issuer/authorize", "$issuer/token", "$issuer/jwks", "$issuer/revoke", "$issuer/logout")

    private fun json(body: Map<String, Any?>, status: Int = 200) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(toJson(body).toString())

    override fun dispatch(request: RecordedRequest): MockResponse {
        val path = request.requestUrl!!.encodedPath
        hits.computeIfAbsent(path) { AtomicInteger() }.incrementAndGet()
        return when (path) {
            "/.well-known/openid-configuration" -> {
                if (discoveryDelayMs > 0) Thread.sleep(discoveryDelayMs)
                val doc = mutableMapOf<String, Any?>(
                    "issuer" to (discoveryIssuer ?: issuer), "authorization_endpoint" to "$issuer/authorize", "token_endpoint" to "$issuer/token",
                    "jwks_uri" to "$issuer/jwks", "revocation_endpoint" to "$issuer/revoke", "end_session_endpoint" to "$issuer/logout",
                )
                methods?.let { doc["code_challenge_methods_supported"] = it }
                doc.putAll(extraDiscovery)
                json(doc)
            }
            "/jwks" -> json(mapOf("keys" to jwks()))
            "/token" -> token(request)
            "/revoke" -> { revoked.add(form(request)["token"] ?: ""); MockResponse().setResponseCode(200) }
            else -> MockResponse().setResponseCode(404)
        }
    }

    private fun form(r: RecordedRequest): Map<String, String> =
        "http://x/?${r.body.readUtf8()}".toHttpUrl().let { u -> u.queryParameterNames.associateWith { u.queryParameter(it) ?: "" } }

    private fun token(r: RecordedRequest): MockResponse {
        val f = form(r)
        tokenForms.add(f)
        if (tokenDelayMs > 0) Thread.sleep(tokenDelayMs)
        tokenStatusOverride?.let { return json(mapOf("error" to "server_error"), it) }
        if (f["client_id"] != CLIENT_ID) return json(mapOf("error" to "invalid_client"), 401)
        return when (f["grant_type"]) {
            "authorization_code" -> {
                val (nonce, challenge, issuedRefresh) = codes.remove(f["code"]) ?: return json(mapOf("error" to "invalid_grant"), 400)
                val verifier = f["code_verifier"] ?: ""
                val ok = OidcClient.pkceChallenge(verifier) == challenge && f["redirect_uri"] == AccountConfig.REDIRECT_URI
                if (!ok) return json(mapOf("error" to "invalid_grant"), 400)
                json(mapOf("access_token" to "at", "token_type" to "Bearer", "id_token" to mint(defaultClaims(nonce) + claimOverrides), "refresh_token" to issuedRefresh))
            }
            "refresh_token" -> {
                val old = f["refresh_token"] ?: ""
                if (!validRefresh.remove(old)) return json(mapOf("error" to "invalid_grant"), 400)
                val next = "rt-${++refreshCounter}"
                validRefresh.add(next)
                json(mapOf("access_token" to "at", "id_token" to mint(defaultClaims() + claimOverrides), "refresh_token" to next))
            }
            else -> json(mapOf("error" to "unsupported_grant_type"), 400)
        }
    }
}
