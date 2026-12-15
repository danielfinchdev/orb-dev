package dev.orb.app.ui.chats

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.layout.positionInRoot
import org.junit.Assert.assertFalse
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import dev.orb.app.data.json
import dev.orb.app.link.net.LinkEvent
import dev.orb.app.ui.theme.OrbTheme
import dev.orb.app.ui.theme.OrbPaletteChoice
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DirectChatScreenTest {
    @get:Rule val rule = createComposeRule()

    private val thread = listOf(
        sitem(1, "user", "text", jstr("Pon un límite de 3 intentos al cobro y pasa los tests.")),
        sitem(2, "tool", "tool", """{"id":"t1","name":"Bash","input":{"command":"npm test"}}"""),
        sitem(3, "tool", "tool_result", """{"id":"t1","output":"32 pasaron"}"""),
        sitem(4, "assistant", "text", jstr("Listo y en verde. Tengo que **migrar** la base de datos.")),
        sitem(5, "system", "approval", approvalBody()),
    )

    private fun screen(b: FakeDirectChatBackend, mentions: MentionSource? = null): DirectChatViewModel {
        val vm = DirectChatViewModel(b, "s1", dispatcher = Dispatchers.Unconfined)
        rule.setContent {
            OrbTheme(OrbPaletteChoice.Grafito, dark = false) { DirectChatScreen(vm, onBack = {}, onOpenChat = {}, mentions = mentions) }
        }
        rule.waitForIdle()
        return vm
    }
    @Test fun paintsTheHeaderAndTheItems() {
        screen(FakeDirectChatBackend(thread.take(4)))
        rule.onNodeWithText("Límite de reintentos").assertIsDisplayed()
        rule.onNodeWithText("Codex · api-pagos · Aceptar ediciones").assertIsDisplayed()
        rule.onNodeWithText("Pon un límite de 3 intentos al cobro y pasa los tests.").assertIsDisplayed()
        rule.onNodeWithText("Ejecutó en el PC npm test").assertIsDisplayed()
        rule.onNodeWithText("Escribe a Codex…").assertIsDisplayed()
    }

    @Test fun theRequestCardShowsWhatTheAgentWantsAndTheThreeButtons() {
        // The list follows the end, where the card is; the older lines are not needed here.
        screen(FakeDirectChatBackend(listOf(thread[0], thread[4])))
        rule.onNodeWithText("Codex quiere ejecutar un comando").assertIsDisplayed()
        rule.onNodeWithText("Cambia la base de datos de desarrollo.").assertIsDisplayed()
        rule.onNodeWithText("Denegar").assertIsDisplayed()
        rule.onNodeWithText("Permitir").assertIsDisplayed()
        rule.onNodeWithText("Siempre").assertIsDisplayed()
        // «Siempre» is one tap from the main button: the card says how far it reaches, and a screen reader hears it too
        rule.onNodeWithText("«Siempre» vale solo en este chat.").assertIsDisplayed()
        rule.onNodeWithContentDescription("Permitir siempre aquí").assertIsDisplayed()
    }

    @Test fun theButtonsAreInTheOrderOfTheMockup() {
        screen(FakeDirectChatBackend(listOf(thread[0], thread[4])))
        val xs = listOf("Denegar", "Siempre", "Permitir").map { rule.onNodeWithText(it).fetchSemanticsNode().positionInRoot.x }
        assertEquals(xs.sorted(), xs)
    }
    @Test fun tappingPermitirAsksThePcAndClosesTheCard() {
        val b = FakeDirectChatBackend(thread)
        screen(b)
        rule.onNodeWithText("Permitir").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("decide s1 r1 allow"))
        rule.onNodeWithText("Permitido").assertIsDisplayed()
        assertEquals(0, rule.onAllNodesWithText("Siempre").fetchSemanticsNodes().size)
    }

    @Test fun denyAndAlwaysUseTheirOwnButtons() {
        val b = FakeDirectChatBackend(thread)
        screen(b)
        rule.onNodeWithText("Siempre").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("decide s1 r1 always"))
        rule.onNodeWithText("Permitido siempre").assertIsDisplayed()
    }

    @Test fun anActivityLineOpensToItsOutput() {
        screen(FakeDirectChatBackend(thread.take(4)))
        assertEquals(0, rule.onAllNodesWithText("32 pasaron").fetchSemanticsNodes().size)
        rule.onNodeWithText("Ejecutó en el PC npm test").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("32 pasaron").assertIsDisplayed()
    }

    @Test fun theQueueIsACardInTheThreadWhoseRowsOpenASheetWithEditRemoveAndMoves() {
        val b = FakeDirectChatBackend(thread.take(4))
        val vm = screen(b)
        b.infoOnPc = sessionInfo(status = "running")
        b.events.tryEmit(queueEvent("Documenta el cambio", "Sube la versión"))
        rule.waitForIdle()
        rule.onNodeWithText("En cola · 2").assertIsDisplayed()
        rule.onNodeWithText("Documenta el cambio").assertIsDisplayed()
        rule.onNodeWithText("Sube la versión").assertIsDisplayed()
        b.queueOnPc = vm.state.value.queue
        // No buttons on the rows: not even a «⋮».
        assertEquals(0, rule.onAllNodesWithContentDescription("Más opciones del mensaje en cola").fetchSemanticsNodes().size)
        assertEquals(0, rule.onAllNodesWithContentDescription("Quitar de la cola").fetchSemanticsNodes().size)
        // A tap opens the sheet: «Subir» and «Bajar» sit with «Editar» and «Quitar».
        rule.onNodeWithText("Sube la versión").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Editar").assertIsDisplayed()
        rule.onNodeWithText("Bajar").assertIsNotEnabled()
        rule.onNodeWithText("Subir").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("edit 2 - false up"))
        // A long press opens the same sheet.
        rule.onNodeWithText("Documenta el cambio").performTouchInput { longClick() }
        rule.waitForIdle()
        rule.onNodeWithText("Quitar de la cola").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("edit 1 - true -"))
    }

    @Test fun editingAQueuedMessageHappensInTheBoxAndSavesOrCancels() {
        val b = FakeDirectChatBackend(thread.take(4))
        val vm = screen(b)
        b.infoOnPc = sessionInfo(status = "running")
        b.events.tryEmit(queueEvent("Documenta el cambio", "Sube la versión"))
        rule.waitForIdle()
        b.queueOnPc = vm.state.value.queue
        rule.onNodeWithText("Documenta el cambio").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Editar").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Editando un mensaje de la cola").assertIsDisplayed()
        rule.onNodeWithText("Editando este mensaje de la cola").assertIsDisplayed()
        rule.onNode(hasSetTextAction()).assertTextContains("Documenta el cambio")
        rule.onNode(hasSetTextAction()).performTextReplacement("Documenta y sube")
        rule.onNodeWithText("Guardar").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("edit 1 Documenta y sube false -"))
        assertEquals(0, rule.onAllNodesWithText("Editando un mensaje de la cola").fetchSemanticsNodes().size)
        rule.onNodeWithText("Documenta el cambio").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Editar").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Cancelar").performClick()
        rule.waitForIdle()
        assertEquals(0, rule.onAllNodesWithText("Editando un mensaje de la cola").fetchSemanticsNodes().size)
        assertEquals(1, b.calls.count { it.startsWith("edit") })
    }

    @Test fun theContextBarShowsThePercentAndForks() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNodeWithText("Contexto 58 %").assertIsDisplayed()
        rule.onNodeWithText("Duplicar chat").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("fork"))
    }

    @Test fun whileWorkingTheContextBarOffersCompactingButNotYet() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.infoOnPc = sessionInfo(status = "running", agent = "claude")
        screen(b)
        rule.onNodeWithText("Compactar").assertIsDisplayed().assertIsNotEnabled()
    }

    @Test fun theSheetHasEverythingAndMoreOptionsHoldsTheRest() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNodeWithContentDescription("Más acciones del chat").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Chat con Codex").assertIsDisplayed()
        for (t in listOf("Duplicar chat desde aquí", "Compactar contexto", "Reanudar sesión", "Dar por terminado", "Parar")) rule.onNodeWithText(t).assertIsDisplayed()
        rule.onNodeWithText("58 %").assertIsDisplayed()
        rule.onNodeWithText("Omitir permisos, Usar mi móvil, bóveda y terminal: solo en el PC.").assertIsDisplayed()
        // nothing to resume and nothing running: those two are drawn but off, and say why
        rule.onNodeWithText("Reanudar sesión").assertIsNotEnabled()
        rule.onNodeWithText("Parar").assertIsNotEnabled()
        assertEquals(0, rule.onAllNodesWithText("Renombrar").fetchSemanticsNodes().size)
        rule.onNodeWithText("Más opciones").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Renombrar").assertExists()
        rule.onNodeWithText("GPT-5.5").assertExists()
        rule.onNodeWithText("Archivar").performScrollTo().performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("archive"))
    }

    @Test fun compactingAsksFirst() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNodeWithContentDescription("Más acciones del chat").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Compactar contexto").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("¿Compactar el contexto?").assertIsDisplayed()
        assertFalse(b.calls.contains("compact"))
        rule.onNodeWithText("Compactar").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("compact"))
    }

    @Test fun aStoppedSessionHasItsCardWithResume() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.infoOnPc = sessionInfo(status = "interrupted")
        screen(b)
        rule.onNodeWithText("Sesión parada").assertIsDisplayed()
        rule.onNodeWithContentDescription("Escribe para reanudar…").assertExists()
        rule.onNodeWithText("Duplicar chat desde aquí").assertIsDisplayed()
        rule.onNodeWithText("Reanudar").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("resume"))
    }

    @Test fun aLongPressOnAMessageOffersForkingFromThere() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNodeWithText("Pon un límite de 3 intentos al cobro y pasa los tests.").performTouchInput { longClick() }
        rule.waitForIdle()
        rule.onNodeWithText("Este mensaje").assertIsDisplayed()
        rule.onNodeWithText("Duplicar chat desde aquí").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.containsAll(listOf("rewindInfo 1", "fork from 1")))
    }

    @Test fun whenThePcCannotForkThereItSaysWhy() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.forkInfoOnPc = Result.success(ForkInfo(false, "El chat está trabajando"))
        screen(b)
        rule.onNodeWithText("Pon un límite de 3 intentos al cobro y pasa los tests.").performTouchInput { longClick() }
        rule.waitForIdle()
        rule.onNodeWithText("El chat está trabajando").assertIsDisplayed()
        rule.onNodeWithText("Duplicar chat desde aquí").assertIsNotEnabled()
        assertFalse(b.calls.any { it.startsWith("fork") })
    }

    @Test fun anOlderPcHasNoForkFromAMessage() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.rewindAvailable = false
        screen(b)
        rule.onNodeWithText("Pon un límite de 3 intentos al cobro y pasa los tests.").performTouchInput { longClick() }
        rule.waitForIdle()
        assertEquals(0, rule.onAllNodesWithText("Este mensaje").fetchSemanticsNodes().size)
    }

    @Test fun aMessageFromThePcHasTwoTicksAndTheOneJustSentOne() {
        val b = FakeDirectChatBackend(thread.take(4))
        val vm = screen(b)
        rule.onAllNodesWithContentDescription("Guardado en el PC", substring = true)[0].assertExists()
        vm.send("Hazlo"); rule.waitForIdle()
        b.loadError = dev.orb.app.link.net.LinkException(dev.orb.app.link.net.LinkError.Timeout)
        b.outbox.value = emptyList(); rule.waitForIdle()
        rule.onNodeWithContentDescription("Enviado", substring = true).assertExists()
    }

    @Test fun withoutALinkTheBandCountsDownAndTheThreadStaysReadable() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.goOffline()
        screen(b)
        rule.onNodeWithText("Sin conexión con tu PC", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Pon un límite de 3 intentos al cobro y pasa los tests.").assertIsDisplayed()
    }

    @Test fun theModeLabelOpensTheSheetWithTheFourModesAndAsksThePcForTheOneChosen() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNodeWithContentDescription("Permisos del agente: Aceptar ediciones").performClick()
        rule.waitForIdle()
        for (name in listOf("Automático", "Manual", "Planificar")) rule.onNodeWithText(name).assertIsDisplayed()
        rule.onNodeWithText("Te pregunta antes de cada paso.").assertIsDisplayed()
        // «Omitir permisos» is never offered on a phone, and the sheet says where it is
        assertEquals(0, rule.onAllNodesWithText("Omitir permisos").fetchSemanticsNodes().size)
        rule.onNodeWithText("«Omitir permisos» solo se activa desde el PC.").assertIsDisplayed()
        rule.onNodeWithText("Planificar").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("permission plan"))
        rule.onNodeWithContentDescription("Permisos del agente: Planificar").assertIsDisplayed()
    }

    @Test fun aModeThePcRefusesGoesBackToTheOneTheChatHad() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.actionResult = Result.failure(IllegalStateException("no"))
        screen(b)
        rule.onNodeWithContentDescription("Permisos del agente: Aceptar ediciones").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Automático").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("permission auto"))
        rule.onNodeWithContentDescription("Permisos del agente: Aceptar ediciones").assertIsDisplayed()
    }

    @Test fun theBoxShowsThePermissionAndADisabledMicrophone() {
        screen(FakeDirectChatBackend(thread.take(4)))
        rule.onNodeWithContentDescription("Permisos del agente: Aceptar ediciones").assertIsDisplayed()
        rule.onNodeWithContentDescription("Este móvil no tiene dictado por voz").assertIsNotEnabled()
    }

    @Test fun whileWorkingTheComposerOffersStopThenCorrectOrQueue() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.infoOnPc = sessionInfo(status = "running")
        screen(b)
        // Nothing typed: the button stops the turn on the PC.
        rule.onNodeWithContentDescription("Parar").assertIsDisplayed()
        rule.onNode(hasSetTextAction()).performTextInput("Mejor 5 intentos")
        rule.waitForIdle()
        rule.onNodeWithText("Corregir").assertIsDisplayed()
        rule.onNodeWithText("Encolar").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("send queue Mejor 5 intentos"))
    }

    @Test fun whenIdleThereAreNoSendChoices() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNode(hasSetTextAction()).performTextInput("Sigue")
        rule.waitForIdle()
        assertEquals(0, rule.onAllNodesWithText("Corregir").fetchSemanticsNodes().size)
        rule.onNodeWithContentDescription("Enviar mensaje").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("send - Sigue"))
    }

    @Test fun theStreamedTextShowsAndTheDeletedChatSaysSo() {
        val b = FakeDirectChatBackend(thread.take(4))
        b.infoOnPc = sessionInfo(status = "running")
        screen(b)
        b.events.tryEmit(deltaEvent("Voy a migrar"))
        rule.waitForIdle()
        rule.onNodeWithText("Voy a migrar").assertIsDisplayed()
        b.events.tryEmit(LinkEvent("session:removed", json("""{"id":"s1"}""")))
        rule.waitForIdle()
        rule.onNodeWithText("Este chat ya no existe").assertIsDisplayed()
    }

    @Test fun slashCompactAsksTheSameQuestionAsTheMenuBeforeCompacting() {
        val b = FakeDirectChatBackend(thread.take(4))
        screen(b)
        rule.onNode(hasSetTextAction()).performTextInput("/")
        rule.onNodeWithText("/compact").assertIsDisplayed()
        rule.onNodeWithText("/compact").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("¿Compactar el contexto?").assertIsDisplayed()
        assertFalse(b.calls.contains("compact"))
        rule.onNodeWithText("Compactar").performClick()
        rule.waitForIdle()
        assertTrue(b.calls.toString(), b.calls.contains("compact"))
    }

    @Test fun whatWasWrittenSurvivesEditingAQueuedMessage() {
        val b = FakeDirectChatBackend(thread.take(4))
        val vm = screen(b)
        b.infoOnPc = sessionInfo(status = "running")
        b.events.tryEmit(queueEvent("Documenta el cambio", "Sube la versión"))
        rule.waitForIdle()
        b.queueOnPc = vm.state.value.queue
        rule.onNode(hasSetTextAction()).performTextInput("borrador a medias")
        rule.onNodeWithText("Documenta el cambio").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Editar").performClick()
        rule.waitForIdle()
        rule.onNode(hasSetTextAction()).assertTextContains("Documenta el cambio")
        rule.onNodeWithText("Cancelar").performClick()
        rule.waitForIdle()
        rule.onNode(hasSetTextAction()).assertTextContains("borrador a medias")
        rule.onNodeWithText("Documenta el cambio").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Editar").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Guardar").performClick()
        rule.waitForIdle()
        rule.onNode(hasSetTextAction()).assertTextContains("borrador a medias")
    }
}
