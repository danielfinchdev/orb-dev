// The optional Orb account part of the engine's API (identity only). This PC only (src/domain/security/permissions.mjs).
import { ctx } from '../../platform/context.mjs';
import { hostCall } from '../host/host.mjs';
import { createAccount } from '../../domain/account/account.mjs';
import { accountConfig } from '../../domain/account/config.mjs';

export function createOrbAccount({ board, emit, log, openUrl = (url) => hostCall('host.openUrl', { url }), fetch }) {
  const account = createAccount({ master: () => ctx.master ?? null, config: () => accountConfig(board), openUrl, emit, log, ...(fetch ? { fetch } : {}) });
  const methods = {
    'account.status': () => account.status(),
    'account.login': () => account.login(),
    'account.cancel': () => account.cancel(),
    'account.logout': () => account.logout(),
    'account.refresh': () => account.refreshNow()
  };
  return { methods, account };
}
