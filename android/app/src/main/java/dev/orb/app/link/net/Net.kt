package dev.orb.app.link.net

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Wall-clock source, injectable so tests control time (the sealed requests are stamped with it). */
fun interface Clock {
    fun nowMs(): Long

    companion object {
        val System = Clock { java.lang.System.currentTimeMillis() }
    }
}

/**
 * How long each kind of request may take before the next address is tried (ms), as `TIMEOUTS` in the phone client's
 * net.js. A call may do real work on the PC (git, GitHub), so it gets more room than the quick checks.
 * [eventsIdle]: a live stream with no bytes at all (not even the PC's ping every 15 s) is taken for dead.
 */
data class Timeouts(
    val call: Long = 45_000,
    val me: Long = 8_000,
    val hello: Long = 6_000,
    val pair: Long = 20_000,
    val upload: Long = 60_000,
    val events: Long = 10_000,
    val eventsIdle: Long = 40_000,
    // The engine waits up to 10 minutes for the methods in [LONG_CALLS]; every other call keeps [call].
    val longCall: Long = 11 * 60_000,
    // A connection that never opens fails fast whatever the request's own limit is.
    val connect: Long = 4_000,
)

/** The calls the PC may take minutes to answer (compacting a conversation). */
val LONG_CALLS: Set<String> = setOf("sessions.compact", "chat.compact")

private val RETRY_STEPS_MS = longArrayOf(1_000, 2_000, 5_000, 10_000, 30_000)

/** The pause before trying again while the PC cannot be reached: 1, 2, 5, 10 s, then 30 s for as long as it takes. */
fun retryDelay(attempt: Int): Long = RETRY_STEPS_MS[attempt.coerceIn(0, RETRY_STEPS_MS.size - 1)]

/** How long without a link before the phone stops saying «connecting» and tells the person what is going on. */
const val STUCK_AFTER_MS = 30_000L

/** What a [LinkClient] request can fail with. The PC's own words ([Refused.error]) are shown as they come. */
sealed class LinkError {
    /** The PC could not be reached (network down, PC off, Orb closed). */
    data object Offline : LinkError()

    /** No answer in time. The PC may have done it, so a request that changes something is not sent again. */
    data object Timeout : LinkError()

    /** The PC does not know this phone (401): the link is gone. */
    data object NotLinked : LinkError()

    /** The PC answered no. [status] is 0 when it gave none; [reason] is its machine-readable word, if any. */
    data class Refused(val status: Int, val error: String, val reason: String? = null) : LinkError()

    /** The PC is there but needs attention on its side (503 `{attention}`), never to be shown as «offline». */
    data class Attention(val code: String) : LinkError()

    /** One side must update first (426, or `min` above this client's protocol). */
    data class Update(val side: UpdateSide) : LinkError()

    /** The answer did not open with this phone's key, or did not echo the request. Never accepted. */
    data object BadAnswer : LinkError()

    /** The method needs a newer PC than the one linked (its `me.methods` does not list it). */
    data class Unsupported(val method: String) : LinkError()
}

enum class UpdateSide { App, Pc }

class LinkException(val error: LinkError) : Exception(error.toString())

/** The two protocols and the Orb's version the PC reported in `me`. */
data class PcVersions(val v: Int?, val min: Int?, val version: String?)

private val PC_VERSION = Regex("^\\d+(\\.\\d+){0,3}([-+][0-9A-Za-z.]{1,16})?$")

/** The PC's own version text only when it looks like one: it is shown to the person, so nothing else is let through. */
fun pcVersionOrNull(raw: String?): String? = raw?.takeIf { it.length <= 32 && PC_VERSION.matches(it) }

private const val PC_NAME_MAX = 60

/** The PC's own name as one short line: it is shown on several screens, so the PC cannot make it long or multi-line. */
fun pcNameOrNull(raw: String?): String? = oneLine(raw, PC_NAME_MAX).ifEmpty { null }

private const val PC_MESSAGE_MAX = 200

/**
 * A refusal's text from the PC as one short line, for painting only. An unauthenticated PC can send anything, so a long or
 * multi-line text cannot take over the screen. Phrases are matched on the raw text, never on this.
 */
fun pcMessage(raw: String?, fallback: String): String = oneLine(raw, PC_MESSAGE_MAX).ifEmpty { fallback }

/** Line breaks and control characters become one space, format characters (right-to-left override, zero-width) are dropped, then it is cut to [max]. */
private fun oneLine(raw: String?, max: Int): String {
    if (raw == null) return ""
    val sb = StringBuilder()
    var gap = false
    for (ch in raw) {
        val type = Character.getType(ch)
        val breaks = Character.isISOControl(ch) || type == Character.LINE_SEPARATOR.toInt() || type == Character.PARAGRAPH_SEPARATOR.toInt()
        // Format characters draw nothing or reorder the line, so they are dropped, not turned into a gap.
        if (type == Character.FORMAT.toInt()) continue
        if (breaks) gap = true else { if (gap && sb.isNotEmpty()) sb.append(' '); gap = false; sb.append(ch) }
    }
    var line = sb.toString().trim()
    if (line.length > max) {
        var end = max
        if (Character.isHighSurrogate(line[end - 1])) end--
        line = line.substring(0, end).trimEnd()
    }
    return line
}

/** The PC's name for a screen, from one place: the live answer first, then the saved session name (an older version may have stored it unbounded). */
fun LinkClient.pcDisplayName(state: ConnectionState = connection.value): String? =
    (state as? ConnectionState.Online)?.pcName ?: pcInfo.value?.name ?: pcNameOrNull(currentSession.name)

sealed class ConnectionState {
    data object Connecting : ConnectionState()
    data class Online(val base: String, val pcName: String?, val versions: PcVersions) : ConnectionState()
    /** [since]: when the link was lost (first failure in a row), so a screen can tell «still trying» from «something is wrong». */
    data class Offline(val nextRetryAt: Long?, val lastSeen: Long?, val since: Long? = null) : ConnectionState()
    data object UpdateApp : ConnectionState()
    data object UpdatePc : ConnectionState()
    data object Unlinked : ConnectionState()
    data class Attention(val code: String) : ConnectionState()
}

/** One live event of the PC: `{e, p}` opened from the stream. */
data class LinkEvent(val name: String, val payload: JsonElement) {
    companion object {
        /** Synthetic: a streamed answer lost its place; the conversation (payload `{conversation}`) must be read again. */
        const val RELOAD = "orb:reload"

        /** Synthetic: the PC could not replay what this phone missed, so everything on screen must be read again. */
        const val RESYNC = "orb:resync"
    }
}

/** What `me` says about the linked PC. */
data class PcInfo(val device: String?, val name: String?, val pc: String?, val versions: PcVersions, val methods: Set<String>?, val raw: JsonObject)

/** The words a path's last failure is told with; plain, because they are shown (and never carry an address, key or body). */
object PathError {
    const val UNREACHABLE = "unreachable"
    const val NO_ANSWER = "no-answer"
    const val REFUSED = "refused"
}

/** What this phone knows of one address of the PC: when it last answered and why the last try failed (null when it has not). */
data class PathStatus(val url: String, val lastOkAt: Long?, val lastTryAt: Long?, val lastError: String?)

/** One door of the PC as the PC itself reports it in `entries`: `{ tipo, url, abierta, ultimoOk, ultimoError }`. */
data class PcEntry(val type: String, val url: String?, val open: Boolean?, val lastOk: String?, val lastError: String?) {
    companion object {
        /** Anything that is not a list of such objects is an empty list: an older PC says nothing and a wrong one must not break the screen. */
        fun parse(raw: JsonElement?): List<PcEntry> = (raw as? kotlinx.serialization.json.JsonArray).orEmpty().mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val type = o["tipo"].str() ?: return@mapNotNull null
            PcEntry(
                type = type.take(16),
                url = o["url"].str()?.take(200),
                open = (o["abierta"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { !it.isString }?.content?.let { it == "true" },
                lastOk = o["ultimoOk"].let { it.str() ?: it.num()?.toLong()?.toString() }?.take(40),
                lastError = o["ultimoError"].str()?.let { oneLine(it, 80) }?.ifEmpty { null },
            )
        }
    }
}
