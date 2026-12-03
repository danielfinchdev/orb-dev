package dev.orb.app.ui.settings

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.orb.app.account.AccountService
import dev.orb.app.account.AccountState
import dev.orb.app.ui.kit.OrbButton
import dev.orb.app.ui.kit.OrbButtonKind
import dev.orb.app.ui.kit.OrbCard
import dev.orb.app.ui.kit.OrbKit
import dev.orb.app.ui.kit.OrbSettingRow
import kotlinx.coroutines.launch

/**
 * The optional «Cuenta Orb» card of «Este móvil». The caller only shows it when the account is configured. The name and
 * email are provider data and are drawn as plain text; every network step runs in the background, so offline never
 * blocks the screen.
 */
@Composable
fun AccountCard(service: AccountService, modifier: Modifier = Modifier) {
    val status by service.status.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    // The state of a session is checked each time the card appears; offline simply leaves the stored one in place.
    LaunchedEffect(Unit) {
        service.expirePending()
        service.refreshNow()
    }
    OrbCard(modifier) {
        OrbSettingRow(
            AccountTexts.title(status), subtitle = AccountTexts.subtitle(status), divider = false,
            trailing = {
                when (status.state) {
                    AccountState.SigningIn -> OrbButton(AccountTexts.CANCEL, service::cancel, small = true)
                    AccountState.SignedIn -> OrbButton(AccountTexts.SIGN_OUT, { scope.launch { service.logout() } }, small = true, kind = OrbButtonKind.Danger)
                    AccountState.Expired -> OrbButton(AccountTexts.SIGN_IN_AGAIN, { scope.launch { service.login() } }, small = true)
                    else -> OrbButton(AccountTexts.SIGN_IN, { scope.launch { service.login() } }, small = true)
                }
            },
        )
        val note = AccountTexts.error(status.error) ?: if (status.state == AccountState.SignedIn && status.offline) AccountTexts.OFFLINE else null
        if (note != null) Text(note, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), color = OrbKit.warningInk, fontSize = 13.sp, lineHeight = 18.sp)
    }
}
