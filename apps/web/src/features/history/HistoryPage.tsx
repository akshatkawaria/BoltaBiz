import { useState } from 'react';
import { get, qs } from '../../api/http';
import type { TransactionSummary, TxnType } from '../../api/types';
import { Icon } from '../../components/icons';
import {
  Button,
  Card,
  ErrorBanner,
  PageHeader,
  pillClass,
  Spinner,
  TXN_STYLE,
} from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { useSession } from '../../app/session';
import { TransactionList } from './TransactionList';

const FILTERS: (TxnType | '')[] = [
  '',
  'SALE',
  'PURCHASE',
  'PAYMENT_IN',
  'PAYMENT_OUT',
  'STOCK_TRANSFER',
];

type Page = { rows: TransactionSummary[]; nextCursor: string | null };

export function HistoryPage() {
  const { t } = useI18n();
  const { session } = useSession();
  const [type, setType] = useState<TxnType | ''>('');
  const [extra, setExtra] = useState<Page | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);

  const first = useAsync<Page>(
    async (signal) => {
      const res = await get<TransactionSummary[]>(
        `/transactions${qs({ type, limit: 25 })}`,
        signal,
      );
      return { rows: res.data, nextCursor: res.nextCursor };
    },
    [type],
  );

  const rows = [...(first.data?.rows ?? []), ...(extra?.rows ?? [])];
  const nextCursor = extra ? extra.nextCursor : (first.data?.nextCursor ?? null);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const res = await get<TransactionSummary[]>(
        `/transactions${qs({ type, limit: 25, cursor: nextCursor })}`,
      );
      setExtra((prev) => ({
        rows: [...(prev?.rows ?? []), ...res.data],
        nextCursor: res.nextCursor,
      }));
    } catch (e) {
      setMoreError(e);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('history.title')} icon="receipt" />
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('history.title')}>
        {FILTERS.map((f) => (
          <button
            key={f || 'all'}
            type="button"
            aria-pressed={type === f}
            onClick={() => {
              setType(f);
              setExtra(null);
            }}
            className={pillClass(type === f)}
          >
            {f && <Icon name={TXN_STYLE[f].icon} size={16} />}
            {f ? t(`type.${f}`) : t('common.all')}
          </button>
        ))}
      </div>
      {first.status === 'error' && <ErrorBanner error={first.error} onRetry={first.reload} />}
      {first.status === 'loading' && <Spinner label={t('common.loading')} />}
      {first.data && (
        <Card>
          <TransactionList
            rows={rows}
            {...(session.role === 'OWNER' && {
              onVoided: () => {
                setExtra(null);
                first.reload();
              },
            })}
          />
          {moreError !== null && <ErrorBanner error={moreError} />}
          {nextCursor && (
            <div className="mt-3 flex justify-center">
              <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? t('common.loading') : t('common.loadMore')}
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
