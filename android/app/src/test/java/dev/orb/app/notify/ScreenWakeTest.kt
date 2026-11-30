package dev.orb.app.notify

import android.app.NotificationManager
import android.content.Context
import android.os.PowerManager
import androidx.test.core.app.ApplicationProvider
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.annotation.Config

private val READY = WakeContext(settingOn = true, notificationsOn = true, channelOn = true, screenOn = false, doNotDisturb = false, batterySaver = false)

class WakeRuleTest {
    private fun wake(channel: NoteChannel = NoteChannel.Messages, silent: Boolean = false, c: WakeContext = READY) = WakeRule.shouldWake(channel, silent, c)

    @Test fun chatsAndApprovalsLightAnOffScreen() {
        assertTrue(wake(NoteChannel.Messages))
        assertTrue(wake(NoteChannel.Approvals))
    }

    @Test fun theStatusChannelAndSilentNoticesNeverDo() {
        assertFalse(wake(NoteChannel.Status))
        assertFalse(wake(silent = true))
    }

    @Test fun everyBlockerStopsIt() {
        assertFalse(wake(c = READY.copy(settingOn = false)))
        assertFalse(wake(c = READY.copy(notificationsOn = false)))
        assertFalse(wake(c = READY.copy(channelOn = false)))
        assertFalse(wake(c = READY.copy(screenOn = true)))
        assertFalse(wake(c = READY.copy(doNotDisturb = true)))
        assertFalse(wake(c = READY.copy(batterySaver = true)))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AndroidScreenWakeTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val power get() = context.getSystemService(PowerManager::class.java)
    private val nm get() = context.getSystemService(NotificationManager::class.java)
    private var on = true
    private val wake = AndroidScreenWake(context) { on }

    private fun plan(channel: String = "orb-chats"): NotificationPlan {
        val raw = """{"key":"conversation:5","route":{"view":"chat","id":5},"title":"Orbe","body":"hola"}"""
        return NotePlanner.plan(PcNotes.parse(Json.parseToJsonElement(raw))!!, NotifySettings()).let {
            if (channel == "orb-chats") it else it.copy(channel = NoteChannel.Status)
        }
    }

    @org.junit.Before fun fresh() = ShadowPowerManager.clearWakeLocks()

    private fun screenOff() = shadowOf(power).setIsInteractive(false)

    @Test fun anOffScreenGetsATimedWakeLock() {
        screenOff()
        wake.afterShown(plan())
        val lock = ShadowPowerManager.getLatestWakeLock()
        assertNotNull(lock)
        assertTrue(lock!!.isHeld)
    }

    @Test fun anOnScreenGetsNothing() {
        wake.afterShown(plan())
        assertNull(ShadowPowerManager.getLatestWakeLock())
    }

    @Test fun theSettingTurnsItOff() {
        screenOff()
        on = false
        wake.afterShown(plan())
        assertNull(ShadowPowerManager.getLatestWakeLock())
    }

    @Test fun doNotDisturbBlocksIt() {
        screenOff()
        nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_NONE)
        wake.afterShown(plan())
        assertNull(ShadowPowerManager.getLatestWakeLock())
    }

    @Test fun batterySaverBlocksIt() {
        screenOff()
        shadowOf(power).setIsPowerSaveMode(true)
        wake.afterShown(plan())
        assertNull(ShadowPowerManager.getLatestWakeLock())
    }

    @Test fun aChannelTurnedOffBlocksIt() {
        screenOff()
        NotifyChannels.ensure(context)
        nm.deleteNotificationChannel("orb-chats")
        nm.createNotificationChannel(android.app.NotificationChannel("orb-chats", "x", NotificationManager.IMPORTANCE_NONE))
        wake.afterShown(plan())
        assertNull(ShadowPowerManager.getLatestWakeLock())
    }

    @Test fun theStatusChannelNeverWakes() {
        screenOff()
        wake.afterShown(plan("status"))
        assertNull(ShadowPowerManager.getLatestWakeLock())
    }

    @Test fun aFailureInThePosterWakeIsSwallowed() {
        val boom = object : ScreenWake { override fun afterShown(plan: NotificationPlan) = throw IllegalStateException("no power service") }
        val poster = AndroidNotePoster(context, NoteJobs(MemoryJobStorage()), screenWake = boom)
        poster.show(plan())
        assertEquals(1, shadowOf(nm).allNotifications.size)
    }

    @Test fun thePosterAsksForTheWakeOnlyAfterPostingAShownNotice() {
        val seen = ArrayList<NoteChannel>()
        val spy = object : ScreenWake { override fun afterShown(plan: NotificationPlan) { seen += plan.channel } }
        val poster = AndroidNotePoster(context, NoteJobs(MemoryJobStorage()), screenWake = spy)
        poster.show(plan())
        assertEquals(listOf(NoteChannel.Messages), seen)
        poster.say(NoteJob(5, "tap", "Orbe"), "Enviado", null)
        assertEquals(1, seen.size)
    }
}
