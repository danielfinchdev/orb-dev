package dev.orb.app.account

import dev.orb.app.ui.settings.AccountTexts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class AccountTextsTest {
    @Test fun unknownErrorCodesGetTheGenericLine() {
        assertEquals("No se pudo completar el acceso.", AccountTexts.error("something_new"))
        assertNotNull(AccountTexts.error("access_denied"))
        assertNull(AccountTexts.error(null))
        assertNull(AccountTexts.error("cancelled"))
    }

    @Test fun providerWordsNeverReachTheText() {
        val s = AccountStatus(AccountState.SignedIn, name = "Ada", email = "a@x.org")
        assertEquals("Ada · a@x.org", AccountTexts.subtitle(s))
        assertEquals("Sesión caducada", AccountTexts.title(AccountStatus(AccountState.Expired)))
        assertEquals("Esperando al navegador…", AccountTexts.title(AccountStatus(AccountState.SigningIn)))
    }
}
