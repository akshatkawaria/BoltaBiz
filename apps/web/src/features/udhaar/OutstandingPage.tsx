import { useState } from 'react';
import { get } from '../../api/http';
import type { LedgerStatement, Outstanding, Party } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  ErrorBanner,
  Spinner,
  Stat,
  TableWrap,
  td,
  tdNum,
  th,
} from '../../components/ui';
import { abs, formatDateTime, formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

function Statement({ party, onClose }: { party: Party; onClose: () => void }) {
  const { t, lang } = useI18n();
  const state = useAsync(
    (signal) =>
      get<LedgerStatement>(`/parties/${party.id}/ledger?limit=50`, signal).then((r) => r.data),
    [party.id],
  );
  return (
    <Card
      title={`${t('udhaar.statement')}: ${party.name}`}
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
                    {t(`type.${e.transaction.type}`)} ·{' '}
                    {t('history.voucher', { no: e.transaction.voucherNo })}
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

export function OutstandingPage() {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Party | null>(null);
  const state = useAsync(
    (signal) => get<Outstanding>('/ledger/outstanding', signal).then((r) => r.data),
    [],
  );

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold">{t('udhaar.title')}</h1>
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.status === 'loading' && <Spinner label={t('common.loading')} />}
      {state.data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:max-w-xl">
            <Stat label={t('udhaar.receivable')} value={formatMoney(state.data.totalReceivable)} />
            <Stat label={t('udhaar.payable')} value={formatMoney(state.data.totalPayable)} />
          </div>
          <Card>
            {state.data.parties.length === 0 ? (
              <p className="text-sm text-stone-500">{t('udhaar.empty')}</p>
            ) : (
              <ul className="divide-y divide-stone-100">
                {state.data.parties.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(p)}
                      className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-stone-50"
                    >
                      <span className="font-medium">{p.name}</span>
                      <span className="text-right tabular-nums">
                        <span
                          className={`font-semibold ${p.balanceDirection === 'PAYABLE' ? 'text-red-700' : 'text-green-800'}`}
                        >
                          {formatMoney(abs(p.balance))}
                        </span>
                        <span className="block text-xs text-stone-500">
                          {t(`balance.${p.balanceDirection}`)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {selected && <Statement party={selected} onClose={() => setSelected(null)} />}
        </>
      )}
    </div>
  );
}
