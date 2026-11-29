import { get } from '../../api/http';
import type { LedgerStatement, Party } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  Spinner,
  TableWrap,
  td,
  tdNum,
  th,
  TXN_STYLE,
} from '../../components/ui';
import { formatDateTime, formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

/** A party's ledger statement (append-only entries with the running balance). */
export function Statement({
  party,
  onClose,
}: {
  party: Pick<Party, 'id' | 'name'>;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const state = useAsync(
    (signal) =>
      get<LedgerStatement>(`/parties/${party.id}/ledger?limit=50`, signal).then((r) => r.data),
    [party.id],
  );
  return (
    <Card
      title={`${t('udhaar.statement')}: ${party.name}`}
      icon="user"
      actions={
        <Button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      {state.status === 'loading' && <Spinner label={t('common.loading')} />}
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.data && (
        <TableWrap>
          <table className="w-full">
            <thead>
              <tr>
                <th className={th} />
                <th className={th}>{t('preview.item')}</th>
                <th className={`${th} text-right`}>{t('preview.amount')}</th>
                <th className={`${th} text-right`}>{t('udhaar.balanceAfter')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {state.data.entries.map((e) => (
                <tr key={e.id}>
                  <td className={`${td} text-xs text-stone-500`}>
                    {formatDateTime(e.occurredAt, lang)}
                  </td>
                  <td className={td}>
                    <Badge tone={TXN_STYLE[e.transaction.type].tone}>
                      {t(`type.${e.transaction.type}`)}
                    </Badge>{' '}
                    <span className="text-xs text-stone-500">
                      {t('history.voucher', { no: e.transaction.voucherNo })}
                    </span>
                    {e.transaction.status === 'VOID' && (
                      <span className="ml-1">
                        <Badge tone="red">{t('history.voided')}</Badge>
                      </span>
                    )}
                  </td>
                  <td className={tdNum}>{formatMoney(e.amount)}</td>
                  <td className={`${tdNum} font-semibold`}>{formatMoney(e.balanceAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Card>
  );
}
