package dev.orb.app.notify

import android.app.NotificationManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat

/** What the phone is doing at the moment a notice is posted; every field is read from Android by [AndroidScreenWake]. */
data class WakeContext(
    val settingOn: Boolean,
    val notificationsOn: Boolean,
    val channelOn: Boolean,
    val screenOn: Boolean,
    /** Do Not Disturb (or its «alarms only» / «total silence» forms) is filtering notices. */
    val doNotDisturb: Boolean,
    val batterySaver: Boolean,
)

object WakeRule {
    /** How long the screen is kept lit by the notice. */
    const val LIGHT_MS = 5_000L

    /**
     * Whether a notice lights the screen: only the notices a person waits for (chats and approvals; never the status one,
     * the keep-alive line or a quiet update), and never when the setting is off, Android would not show or sound the notice,
     * the screen is already on, or battery saver asks to spare the battery.
     */
    fun shouldWake(channel: NoteChannel, silent: Boolean, c: WakeContext): Boolean =
        (channel == NoteChannel.Messages || channel == NoteChannel.Approvals) && !silent &&
            c.settingOn && c.notificationsOn && c.channelOn && !c.screenOn && !c.doNotDisturb && !c.batterySaver
}

/** Lights the screen for a few seconds after a notice was posted. Behind an interface so the rest never touches PowerManager. */
interface ScreenWake {
    fun afterShown(plan: NotificationPlan)

    object None : ScreenWake {
        override fun afterShown(plan: NotificationPlan) {}
    }
}

/**
 * Uses a short timed wake lock that turns the screen on and lets go by itself. It never shows over the lock screen or
 * unlocks the phone: the person sees the notice on the lock screen like any other.
 */
class AndroidScreenWake(private val context: Context, private val enabled: () -> Boolean) : ScreenWake {
    override fun afterShown(plan: NotificationPlan) {
        try {
            if (!WakeRule.shouldWake(plan.channel, plan.silent, read(plan.channel))) return
            val power = context.getSystemService(PowerManager::class.java) ?: return
            @Suppress("DEPRECATION")
            val flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP
            val lock = power.newWakeLock(flags, "orb:notice")
            lock.setReferenceCounted(false)
            lock.acquire(WakeRule.LIGHT_MS)
        } catch (e: Exception) {
            // Lighting the screen is a courtesy: the notice is already posted whatever happens here.
        }
    }

    private fun read(channel: NoteChannel): WakeContext {
        val power = context.getSystemService(PowerManager::class.java)
        val nm = context.getSystemService(NotificationManager::class.java)
        return WakeContext(
            settingOn = enabled(),
            notificationsOn = NotificationManagerCompat.from(context).areNotificationsEnabled(),
            channelOn = channelOn(channel),
            screenOn = power?.isInteractive != false,
            doNotDisturb = nm != null && nm.currentInterruptionFilter.let { it != NotificationManager.INTERRUPTION_FILTER_ALL && it != NotificationManager.INTERRUPTION_FILTER_UNKNOWN },
            batterySaver = power?.isPowerSaveMode == true,
        )
    }

    /** The channel can be turned off in Android's settings while notices in general stay on. */
    private fun channelOn(channel: NoteChannel): Boolean {
        if (Build.VERSION.SDK_INT < 26) return true
        val nm = context.getSystemService(NotificationManager::class.java) ?: return true
        val c = nm.getNotificationChannel(channel.id) ?: return true
        return c.importance != NotificationManager.IMPORTANCE_NONE
    }
}
