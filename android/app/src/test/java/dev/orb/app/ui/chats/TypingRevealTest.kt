package dev.orb.app.ui.chats

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TypingRevealTest {
    private val frame = 1000.0 / 60

    private data class Tick(val t: Double, val got: Int, val shown: Int)

    /** A stream of [cps] characters per second in pieces every [every] ms; the reveal steps once per frame. */
    private fun stream(rev: TypingReveal, text: String, cps: Int = 150, every: Int = 50): List<Tick> {
        val out = ArrayList<Tick>()
        var t = 0.0; var got = 0; var next = 0.0
        while (got < text.length || rev.shown < got) {
            if (t >= next && got < text.length) { got = minOf(text.length, got + Math.round(cps * every / 1000.0).toInt()); rev.setTarget(text.substring(0, got)); next += every }
            out += Tick(t, got, rev.advance(frame))
            t += frame
            if (t > 60000) break
        }
        return out
    }

    private val prose = "Hola, esto es una respuesta larga que llega por trozos y debe escribirse con un ritmo constante. ".repeat(12)

    @Test fun followsTheAgentCloseBehindWithoutJumps() {
        val ticks = stream(TypingReveal(), prose)
        var prev = 0
        var biggest = 0
        for (k in ticks) { assertTrue(k.shown >= prev); biggest = maxOf(biggest, k.shown - prev); prev = k.shown }
        // A steady pace: never more than a few characters per frame at 150 cps.
        assertTrue("jump of $biggest", biggest <= 8)
        // Close behind the received text once settled (lag around LAG_S).
        val mid = ticks[ticks.size / 2]
        assertTrue(mid.got - mid.shown <= 150 * TypingPace.LAG_S * 2)
        assertEquals(prose.length, ticks.last().shown)
    }

    @Test fun aBigPieceIsCaughtUpAndNeverFallsPastMaxBehind() {
        val big = "palabra ".repeat(1500)
        val rev = TypingReveal()
        rev.setTarget(big)
        rev.advance(frame)
        assertTrue(rev.target.length - rev.shown <= TypingPace.MAX_BEHIND + 60)
        var n = 0
        while (!rev.caughtUp && n++ < 100000) rev.advance(frame)
        assertTrue(rev.caughtUp)
    }

    @Test fun endOfTurnShowsWhatIsLeftQuickly() {
        val rev = TypingReveal()
        rev.setTarget(prose)
        rev.advance(frame)
        rev.setTarget(prose, end = true)
        var ms = 0.0
        while (!rev.finished && ms < 5000) { rev.advance(frame); ms += frame }
        assertTrue(rev.finished)
        assertTrue("took $ms ms", ms < 600)
    }

    @Test fun neverHalfACharacter() {
        val text = "ab 👨‍👩‍👧‍👦 cd 👍🏽 e\u0301 f 🇪🇸 g"
        val rev = TypingReveal()
        rev.setTarget(text)
        val seen = HashSet<Int>()
        while (!rev.caughtUp) { seen += rev.advance(7.0) }
        for (n in seen) {
            if (n in 1 until text.length) {
                assertFalse("cut a surrogate pair at $n", Character.isLowSurrogate(text[n]))
                assertFalse("cut before a mark at $n", Character.getType(text[n]) == Character.NON_SPACING_MARK.toInt())
                assertFalse("cut a joined emoji at $n", text[n] == '\u200d' || text[n - 1] == '\u200d')
            }
        }
    }

    @Test fun reducedMotionShowsEverythingAtOnce() {
        val rev = TypingReveal(reduced = true)
        assertEquals(prose.length, rev.setTarget(prose))
    }

    @Test fun startOffsetKeepsWhatIsAlreadyOnScreen() {
        val rev = TypingReveal(start = 40)
        assertEquals(40, rev.shown)
        rev.setTarget(prose, end = true)
        assertEquals(40, rev.shown)
        assertTrue(rev.advance(frame) > 40)
    }

    @Test fun rewrittenTextRestartsWhereBothAgree() {
        val rev = TypingReveal()
        rev.setTarget("Primera frase completa. Segunda")
        while (!rev.caughtUp) rev.advance(frame)
        rev.setTarget("Primera frase completa, otra cosa distinta")
        assertEquals("Primera frase completa".length, rev.shown)
    }

    @Test fun halfWrittenMarkdownIsTidied() {
        assertEquals("hola **mundo**", TypingMarkdown.safe("hola **mundo"))
        assertEquals("hola", TypingMarkdown.safe("hola **"))
        assertEquals("usa `code`", TypingMarkdown.safe("usa `code"))
        assertEquals("mira esto", TypingMarkdown.safe("mira [esto](https://ejem"))
        assertEquals("[ ] tarea", TypingMarkdown.safe("[ ] tarea"))
        assertEquals("texto", TypingMarkdown.safe("texto\n#"))
        assertEquals("texto", TypingMarkdown.safe("texto\n- "))
        assertEquals("texto", TypingMarkdown.safe("texto\n```kotlin"))
        assertEquals("a **b**", TypingMarkdown.safe("a **b**"))
        assertEquals("**hola", TypingMarkdown.safe("**hola", complete = true))
    }

    @Test fun tablesAndFencesWaitUntilTheyCanDraw() {
        assertEquals("texto", TypingMarkdown.safe("texto\n| a | b |"))
        assertEquals("| a | b |\n|---|---|", TypingMarkdown.safe("| a | b |\n|---|---|"))
        assertEquals("```\ngraph TD\nA-->B", TypingMarkdown.safe("```mermaid\ngraph TD\nA-->B"))
        val code = "```js\nlet a = **1"
        assertEquals(code, TypingMarkdown.safe(code))
    }

    @Test fun savedMessageTakesTheTailOnlyOnce() {
        TypingTail.clear()
        val key = Any()
        TypingTail.note(key, "Hola mun")
        assertNull(TypingTail.take("Hola mundo", Any()))
        assertNull(TypingTail.take("Otra cosa", key))
        assertEquals(8, TypingTail.take("Hola mundo", key))
        assertNull(TypingTail.take("Hola mundo", key))
        TypingTail.note(key, "Hola", now = 0L)
        assertNull(TypingTail.take("Hola mundo", key, now = 60_000L))
    }
}
