import { useState } from 'react';
import { get } from '../../api/http';
import type { LedgerStatement, Outstanding, Party } from '../../api/types';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Spinner,
  Stat,
  TableWrap,
  td,
  tdNum,
  th,
  TXN_STYLE,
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

export function OutstandingPage() {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Party | null>(null);
  const state = useAsync(
    (signal) => get<Outstanding>('/ledger/outstanding', signal).then((r) => r.data),
    [],
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('udhaar.title')} icon="wallet" />
      {state.status === 'error' && <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.status === 'loading' && <Spinner label={t('common.loading')} />}
      {state.data && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-3xl">
            <Stat
              emphasis="green"
              icon="arrowIn"
              tone="green"
              label={t('udhaar.receivable')}
              value={formatMoney(state.data.totalReceivable)}
            />
            <Stat
              emphasis="red"
              icon="arrowOut"
              tone="red"
              label={t('udhaar.payable')}
              value={formatMoney(state.data.totalPayable)}
            />
          </div>
          <Card>
            {state.data.parties.length === 0 ? (
              <EmptyState icon="wallet">{t('udhaar.empty')}</EmptyState>
            ) : (
              <ul className="-mx-2 flex flex-col">
                {state.data.parties.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(p)}
                      aria-pressed={selected?.id === p.id}
                      className={`flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left transition-colors hover:bg-stone-50 ${selected?.id === p.id ? 'bg-stone-50' : ''}`}
                    >
                      <Avatar
                        name={p.name}
                        tone={p.balanceDirection === 'PAYABLE' ? 'red' : 'green'}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-stone-900">
                          {p.name}
                        </span>
                        {p.phone && <span className="block text-xs text-stone-500">{p.phone}</span>}
                      </span>
                      <span className="text-right tabular-nums">
                        <span
                          className={`block text-base font-bold ${p.balanceDirection === 'PAYABLE' ? 'text-red-700' : 'text-brand-800'}`}
                        >
                          {formatMoney(abs(p.balance))}
                        </span>
                        <Badge tone={p.balanceDirection === 'PAYABLE' ? 'red' : 'green'}>
                          {t(`balance.${p.balanceDirection}`)}
                        </Badge>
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
