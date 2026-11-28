import { useState } from 'react';
import { get } from '../../api/http';
import type { Godown, StockRow } from '../../api/types';
import { Icon } from '../../components/icons';
import {
  Badge,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  pillClass,
  Spinner,
  TableWrap,
  td,
  tdNum,
  th,
} from '../../components/ui';
import { formatInUnit, formatQty, type Packages } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

function Qty({
  base,
  baseUnit,
  inUnits,
  negative,
}: {
  base: string;
  baseUnit: string;
  inUnits: { unit: string; quantity: string; packages?: Packages }[];
  negative?: boolean;
}) {
  // Show the bag unit first (what traders count in), with the base unit underneath.
  const bag = inUnits.find((u) => u.unit !== 'quintal') ?? inUnits[0];
  const empty = /^0+(\.0+)?$/.test(base);
  const tone = negative ? 'text-red-700' : empty ? 'text-stone-400' : 'text-stone-900';
  return (
    <div className={tone}>
      {bag ? (
        <>
          <div className="text-base font-bold">
            {formatInUnit(bag.quantity, bag.unit, bag.packages)}
          </div>
          <div className={`text-xs ${negative ? 'text-red-700' : 'text-stone-500'}`}>
            {formatQty(base)} {baseUnit}
          </div>
        </>
      ) : (
        <div className="text-base font-bold">
          {formatQty(base)} <span className="text-sm font-medium">{baseUnit}</span>
        </div>
      )}
    </div>
  );
}

export function InventoryPage() {
  const { t, lang } = useI18n();
  const [godownId, setGodownId] = useState('');
  const godowns = useAsync((signal) => get<Godown[]>('/godowns', signal).then((r) => r.data), []);
  const stock = useAsync(
    (signal) => get<StockRow[]>('/inventory/stock', signal).then((r) => r.data),
    [],
  );

  const shown = godowns.data?.filter((g) => !godownId || g.id === godownId) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('stock.title')} icon="box" />
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('preview.godown')}>
        {[
          { id: '', label: t('stock.allGodowns') },
          ...(godowns.data ?? []).map((g) => ({ id: g.id, label: `${g.code} · ${g.name}` })),
        ].map((g) => (
          <button
            key={g.id}
            type="button"
            aria-pressed={godownId === g.id}
            onClick={() => setGodownId(g.id)}
            className={pillClass(godownId === g.id)}
          >
            <Icon name={g.id ? 'warehouse' : 'box'} size={16} />
            {g.label}
          </button>
        ))}
      </div>

      {stock.status === 'error' && <ErrorBanner error={stock.error} onRetry={stock.reload} />}
      {(stock.status === 'loading' || godowns.status === 'loading') && (
        <Spinner label={t('common.loading')} />
      )}

      {stock.data && godowns.data && (
        <Card>
          {stock.data.length === 0 ? (
            <EmptyState icon="box">{t('stock.empty')}</EmptyState>
          ) : (
            <TableWrap>
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={th}>{t('preview.item')}</th>
                    {shown.map((g) => (
                      <th key={g.id} className={`${th} text-right`}>
                        {g.code}
                      </th>
                    ))}
                    {!godownId && (
                      <th className={`${th} bg-brand-50 text-brand-800 text-right`}>
                        {t('common.total')}
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {stock.data.map((row) => (
                    <tr key={row.item.id} className="transition-colors hover:bg-stone-50/70">
                      <td className={td}>
                        <div className="flex items-center gap-3">
                          <span
                            aria-hidden
                            className="bg-peach-50 text-peach-700 grid h-9 w-9 place-items-center rounded-xl text-sm font-bold"
                          >
                            {(lang === 'hi' && row.item.nameHi
                              ? row.item.nameHi
                              : row.item.name
                            ).slice(0, 1)}
                          </span>
                          <div>
                            <div className="font-semibold text-stone-900">
                              {lang === 'hi' && row.item.nameHi ? row.item.nameHi : row.item.name}
                            </div>
                            {lang === 'hi' && row.item.nameHi && (
                              <div className="text-xs text-stone-500">{row.item.name}</div>
                            )}
                            {row.godowns.some((g) => g.isNegative) && (
                              <Badge tone="red">{t('dashboard.negativeStock')}</Badge>
                            )}
                          </div>
                        </div>
                      </td>
                      {shown.map((g) => {
                        const cell = row.godowns.find((x) => x.godown.id === g.id);
                        return (
                          <td key={g.id} className={tdNum}>
                            {cell ? (
                              <Qty
                                base={cell.quantityBase}
                                baseUnit={row.baseUnit}
                                inUnits={cell.inUnits}
                                negative={cell.isNegative}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                        );
                      })}
                      {!godownId && (
                        <td className={`${tdNum} bg-brand-50/50`}>
                          <Qty
                            base={row.totalBase}
                            baseUnit={row.baseUnit}
                            inUnits={row.totalInUnits}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Card>
      )}
    </div>
  );
}
