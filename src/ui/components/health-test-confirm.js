// What «Iniciar test» asks before it spends anything (lib/health-test.js does the work once accepted).
import { confirm } from '@/components/dialogs.jsx';
import { t } from '@/lib/i18n.js';

// The focus starts on «Cancelar»: it spends the subscription's usage.
export const confirmTest = () => confirm(t('test.confirmTitle'), t('test.confirmBody'), { ok: t('test.confirmOk'), danger: true, tone: 'primary' }).then(Boolean);
