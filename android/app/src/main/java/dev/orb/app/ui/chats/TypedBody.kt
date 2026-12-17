package dev.orb.app.ui.chats

import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import dev.orb.app.ui.theme.OrbMotion

/** The chat the screen shows: the key under which the live answer hands over to its saved message (see [TypingTail]). */
val LocalTypingKey = compositionLocalOf<Any?> { null }

/** What a typed answer draws now: its blocks, whether it has all been shown, and from which block on a new one fades in. */
@Immutable
class TypedBlocks(val blocks: List<MdBlock>, val complete: Boolean, val fadeFrom: Int)

/** The system asks for no animation (developer option or battery saver sets the animator scale to 0): text shows at once. */
@Composable
private fun rememberStillMotion(): Boolean {
    val resolver = LocalContext.current.contentResolver
    return remember { runCatching { Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }.getOrDefault(false) }
}

/**
 * The text of an answer typed on screen: it follows [text] at the pace of [TypingReveal], one frame loop for this bubble
 * only (the caller reads it, so the rest of the list is not drawn again). [done]: the turn is over, what is left shows fast.
 * [start]: what is already on screen (the saved message goes on from the live one); null starts at the beginning, or at the
 * end when the answer is already long when the bubble appears. [tailKey]: note what is shown for the hand-over.
 */
@Composable
fun rememberTypedBlocks(text: String, done: Boolean, start: Int? = null, tailKey: Any? = null): TypedBlocks {
    val still = rememberStillMotion()
    // How much was on screen survives the bubble leaving the list (scrolled away) and a rotation: it goes on from there
    // instead of typing the answer again from its first letter.
    val saved = rememberSaveable { intArrayOf(-1) }
    val rev = remember { TypingReveal(still, start ?: if (saved[0] >= 0) saved[0].coerceAtMost(text.length) else if (text.length > TypingPace.FIRST_TYPED) text.length else 0) }
    var tick by remember { mutableIntStateOf(0) }
    val lastFrame = remember { longArrayOf(0L) }
    rev.setTarget(text, done)
    // The first word is on screen in the same composition the text arrives in, so the row never goes empty for a frame.
    if (rev.shown == 0 && text.isNotEmpty()) rev.advance(0.0)
    LaunchedEffect(text, done) {
        while (!rev.caughtUp) {
            val t = androidx.compose.runtime.withFrameNanos { it }
            val ms = if (lastFrame[0] == 0L) 16.0 else (t - lastFrame[0]) / 1e6
            lastFrame[0] = t
            // Frames stop while the app is in the background: what was missed shows at once on return.
            val before = rev.shown
            rev.advance(if (ms > 1000) 1e9 else ms)
            if (rev.shown != before) tick = rev.shown
        }
        lastFrame[0] = 0L
    }
    @Suppress("UNUSED_VARIABLE") val observed = tick
    val shownText = rev.target.substring(0, rev.shown.coerceIn(0, rev.target.length))
    val complete = done && rev.caughtUp
    SideEffect { saved[0] = rev.shown }
    if (tailKey != null) SideEffect { TypingTail.note(tailKey, shownText) }
    val blocks = remember(shownText, complete) {
        val safe = TypingMarkdown.safe(shownText, complete)
        if (safe.isEmpty()) emptyList() else LightMarkdown.parse(safe)
    }
    val initial = remember { if (rev.shown > 0 || still) blocks.size else 0 }
    return TypedBlocks(blocks, complete, if (still) Int.MAX_VALUE else initial)
}

/** A block that fades in once when it appears (opacity only, 200 ms), like the PC's new paragraph. */
internal fun Modifier.fadeInOnce(): Modifier = composed {
    val alpha = remember { Animatable(0f) }
    LaunchedEffect(Unit) { alpha.animateTo(1f, tween(OrbMotion.FadeIn)) }
    graphicsLayer { this.alpha = alpha.value }
}

/**
 * A saved message of the assistant. Just after its live answer was typed on screen it goes on typing from where that one
 * was, fast (the turn has ended), so the text neither jumps back nor shows twice; otherwise (history, a reopened chat) it
 * is drawn whole.
 */
@Composable
fun SavedMarkdownBody(text: String, blocks: List<MdBlock>, modifier: Modifier = Modifier) {
    val key = LocalTypingKey.current
    val from = remember { TypingTail.take(text, key) }
    if (from == null) {
        MarkdownBody(blocks, modifier)
    } else {
        val typed = rememberTypedBlocks(text, done = true, start = from)
        MarkdownBody(typed.blocks, modifier, caret = false, fadeFrom = typed.fadeFrom)
    }
}
