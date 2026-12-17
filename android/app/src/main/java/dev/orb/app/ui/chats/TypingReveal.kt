package dev.orb.app.ui.chats

import java.text.BreakIterator
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/**
 * The typing of a streamed answer, the same as the PC's (src/ui/lib/typing.js). The engine sends the answer in pieces; drawn
 * as they come, the text jumps a piece at a time. Here the text on screen follows the received one at a steady, adaptive
 * pace: the text still to show divided by a short lag, never slower than a floor, smoothed so a pause between pieces does
 * not stutter. Pure Kotlin, no Compose, so the pace can be tested on the JVM.
 */
object TypingPace {
    const val LAG_S = 0.32
    const val MIN_CPS = 45.0
    const val RISE_S = 0.05
    const val FALL_S = 0.15
    const val DONE_LAG_S = 0.12
    const val DONE_MIN_CPS = 600.0
    const val MAX_BEHIND = 3000

    /** An answer already this long when its bubble appears (a chat reopened mid-turn) is shown at once. */
    const val FIRST_TYPED = 400

    private const val JOINS = "‍︎️"

    private fun isJoin(s: String, i: Int): Boolean {
        val cp = s.codePointAt(i)
        val type = Character.getType(cp)
        return cp in 0x1f3fb..0x1f3ff || cp in 0xe0020..0xe007f || JOINS.indexOf(cp.toChar()) >= 0 && cp < 0x10000 ||
            type == Character.NON_SPACING_MARK.toInt() || type == Character.ENCLOSING_MARK.toInt() || type == Character.COMBINING_SPACING_MARK.toInt()
    }

    /** The last grapheme boundary at or before [i]: a place where the text can be cut without splitting a character. */
    fun boundaryAtOrBefore(text: String, i: Int): Int {
        if (i <= 0) return 0
        if (i >= text.length) return text.length
        val from = max(0, i - 48)
        val to = min(text.length, i + 48)
        val it = BreakIterator.getCharacterInstance()
        it.setText(text.substring(from, to))
        val rel = i - from
        var b = if (it.isBoundary(rel)) rel else it.preceding(rel)
        if (b == BreakIterator.DONE) b = 0
        var j = from + b
        // The platform segmenter may still cut before a joiner, a variation selector or a skin tone.
        while (j > 0 && (Character.isLowSurrogate(text[j]) || isJoin(text, j) || text[j - 1] == '‍')) j--
        return j
    }
}

/** One answer's typing. Not thread-safe: one composable drives it from its own frame loop. */
class TypingReveal(private val reduced: Boolean = false, start: Int = 0) {
    var target: String = ""
        private set
    var done: Boolean = false
        private set
    var shown: Int = start
        private set
    private var pos: Double = start.toDouble()
    private var rate: Double = 0.0

    val finished: Boolean get() = done && shown >= target.length
    val caughtUp: Boolean get() = shown >= target.length

    /** The text received so far; [end] when the turn is over. Returns the length to show. */
    fun setTarget(text: String, end: Boolean = false): Int {
        val next = text
        // The answer was rewritten (it does not continue what was typed): typing restarts where both agree.
        if (shown > 0 && target.isNotEmpty() && !next.startsWith(target.substring(0, min(shown, target.length)))) {
            var k = 0
            val n = min(min(shown, target.length), next.length)
            while (k < n && next[k] == target[k]) k++
            shown = TypingPace.boundaryAtOrBefore(next, k)
            pos = shown.toDouble()
        }
        target = next
        done = end
        if (shown > target.length) { shown = target.length; pos = shown.toDouble() }
        if (reduced) { shown = target.length; pos = shown.toDouble() }
        return shown
    }

    /** Moves the typing on by [ms] milliseconds; returns the length to show. */
    fun advance(ms: Double): Int {
        if (shown >= target.length) { pos = shown.toDouble(); return shown }
        val dt = ms.coerceIn(0.0, 250.0) / 1000.0
        if (target.length - pos > TypingPace.MAX_BEHIND) pos = (target.length - TypingPace.MAX_BEHIND).toDouble()
        val left = target.length - pos
        val want = if (done) max(TypingPace.DONE_MIN_CPS, left / TypingPace.DONE_LAG_S) else max(TypingPace.MIN_CPS, left / TypingPace.LAG_S)
        // The first word shows in the first frame: the answer starts as soon as it comes.
        if (shown == 0) FIRST_WORD.find(target)?.let { pos = max(pos, it.value.length.toDouble()) }
        rate = if (done || rate == 0.0) max(rate, want)
        else rate + (want - rate) * (1 - exp(-dt / (if (want > rate) TypingPace.RISE_S else TypingPace.FALL_S)))
        pos = min(target.length.toDouble(), pos + max(rate, TypingPace.MIN_CPS) * dt)
        val cut = if (pos >= target.length) target.length else TypingPace.boundaryAtOrBefore(target, pos.toInt())
        if (cut > shown) shown = cut
        return shown
    }

    private companion object { val FIRST_WORD = Regex("^\\s*\\S{1,24}") }
}

/**
 * The shown part of an answer, tidied so its last line draws as it will when it is whole: a half-written bold, code or link,
 * a fence's first line, a table's header and a block marker alone are not drawn as stray symbols that change a moment later.
 * Only the end of the text changes. [complete]: the text is returned as it is.
 */
object TypingMarkdown {
    private val FENCE = Regex("^ {0,3}(`{3,}|~{3,})")
    private val TABLE_RULE = Regex("^ {0,3}\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)*\\|?\\s*$")
    private val RICH_FENCE = Regex("^ {0,3}(`{3,}|~{3,})[ \\t]*(mermaid|math)\\b", RegexOption.IGNORE_CASE)
    private val MATH_FENCE = Regex("^ {0,3}\\$\\$\\s*$")
    private val BLOCK_MARK = Regex("^ {0,3}(#{1,6}|[-*+]|\\d+[.)]|>|--)\\s*$")
    private val TABLE_ROW = Regex("^ {0,3}\\|")

    private fun cells(line: String) = line.trim().removePrefix("|").removeSuffix("|").split("|").size

    fun safe(text: String, complete: Boolean = false): String {
        if (complete || text.isEmpty()) return text
        val lines = text.split("\n").toMutableList()
        var fence: String? = null
        var fenceLine = -1
        for (i in lines.indices) {
            val f = FENCE.find(lines[i])
            val open = fence
            if (open != null) {
                if (f != null && f.groupValues[1][0] == open[0] && f.groupValues[1].length >= open.length && lines[i].substring(f.value.length).isBlank()) fence = null
            } else if (f != null) { fence = f.groupValues[1]; fenceLine = i }
        }
        if (fence != null) {
            if (fenceLine == lines.size - 1) return lines.dropLast(1).joinToString("\n")
            // A diagram or formula still being written stays plain code until its fence closes.
            if (RICH_FENCE.containsMatchIn(lines[fenceLine])) { lines[fenceLine] = FENCE.find(lines[fenceLine])!!.value; return lines.joinToString("\n") }
            return text
        }
        val dollars = lines.indices.filter { MATH_FENCE.containsMatchIn(lines[it]) }
        if (dollars.size % 2 == 1) { lines[dollars.last()] = "```"; return lines.joinToString("\n") }
        var last = lines.last()
        if (BLOCK_MARK.containsMatchIn(last)) return lines.dropLast(1).joinToString("\n")
        if (TABLE_ROW.containsMatchIn(last)) {
            var k = lines.size - 1
            while (k >= 0 && TABLE_ROW.containsMatchIn(lines[k])) k--
            val table = lines.subList(k + 1, lines.size)
            if (!(table.size >= 2 && TABLE_RULE.containsMatchIn(table[1]) && cells(table[1]) == cells(table[0]))) return lines.subList(0, k + 1).joinToString("\n")
            if (table.size > 2 && !Regex("\\|\\s*$").containsMatchIn(last)) lines[lines.size - 1] = last.substring(0, last.lastIndexOf('|') + 1)
            return lines.joinToString("\n")
        }
        // A link still being written shows its words only; a picture still being written is not shown yet. «[ ]» and «[x]» stay.
        last = last.replace(Regex("(!?)\\[([^\\]\\n]*)\\](\\([^)\\s]*)?$")) { m ->
            val bang = m.groupValues[1]; val words = m.groupValues[2]; val open = m.groups[3]
            if (bang.isNotEmpty()) "" else if (open != null || words.length > 1) words else m.value
        }.replace(Regex("(!?)\\[([^\\]\\n]*)$")) { m -> if (m.groupValues[1].isNotEmpty()) "" else m.groupValues[2] }
        // Inline code, bold and strike left open are closed for now; they close for real a moment later.
        var tail = ""
        if (last.count { it == '`' } % 2 == 1) tail += "`"
        val plain = last.replace(Regex("`[^`]*`?"), "")
        for (mark in listOf("**", "~~")) {
            if ((plain.split(mark).size - 1) % 2 == 0) continue
            if (last.trimEnd().endsWith(mark)) last = last.trimEnd().dropLast(mark.length).trimEnd()
            else { last = last.trimEnd(); tail += mark }
        }
        // A single star (italics) left open, not one of a list item or a bold pair.
        val singles = Regex("(?<!^\\s{0,100})\\*(?!\\s)|(?<=\\S)\\*").findAll(plain.replace("**", "")).count()
        if (singles % 2 == 1 && !Regex("^ {0,3}\\* ").containsMatchIn(last)) {
            if (last.trimEnd().endsWith("*")) last = last.trimEnd().dropLast(1).trimEnd() else tail = "*$tail"
        }
        lines[lines.size - 1] = last + tail
        return lines.joinToString("\n")
    }
}

/**
 * The hand-over from the live answer to the saved message: while an answer is typed, what is on screen is noted here (by
 * chat); when the saved message replaces it, it goes on typing from there instead of jumping to the end. Only a message that
 * starts with that text, within a few seconds, takes it, and only once: a chat opened later or the history are drawn whole.
 */
object TypingTail {
    private class Entry(val text: String, val at: Long)
    private val tails = HashMap<Any, Entry>()
    private const val WINDOW_MS = 10_000L

    @Synchronized
    fun note(key: Any?, shown: String, now: Long = System.currentTimeMillis()) {
        if (key == null) return
        tails.values.removeAll { now - it.at > WINDOW_MS }
        tails[key] = Entry(shown, now)
    }

    /** The length already on screen for [body] in chat [key], or null. Consumed: a second call returns null. */
    @Synchronized
    fun take(body: String, key: Any?, now: Long = System.currentTimeMillis()): Int? {
        if (key == null) return null
        val e = tails[key] ?: return null
        if (now - e.at > WINDOW_MS) { tails.remove(key); return null }
        if (e.text.isEmpty() || !body.startsWith(e.text)) return null
        tails.remove(key)
        return e.text.length
    }

    @Synchronized
    fun clear() = tails.clear()
}
