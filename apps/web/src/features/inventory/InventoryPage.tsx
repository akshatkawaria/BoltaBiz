import { useState } from 'react';
import { get } from '../../api/http';
import type { Godown, StockRow } from '../../api/types';
import { Card, ErrorBanner, Spinner, TableWrap, td, tdNum, th } from '../../components/ui';
import { formatQty } from '../../lib/format';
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
  inUnits: { unit: string; quantity: string }[];
  negative?: boolean;
}) {
  // Show the bag unit first (what traders count in), with the base unit underneath.
  const bag = inUnits.find((u) => u.unit !== 'quintal') ?? inUnits[0];
  return (
    <div className={negative ? 'text-red-700' : ''}>
      {bag ? (
        <>
          <div className="font-medium">
            {formatQty(bag.quantity)} {bag.unit}
          </div>
          <div className="text-xs text-stone-500">
            {formatQty(base)} {baseUnit}
          </div>
        </>
      ) : (
        <div className="font-medium">
          {formatQty(base)} {baseUnit}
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
      <h1 className="text-xl font-semibold">{t('stock.title')}</h1>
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
            className={`rounded-full border px-3 py-1 text-sm ${godownId === g.id ? 'border-brand-700 bg-brand-700 text-white' : 'border-stone-300 bg-white text-stone-700'}`}
          >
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
            <p className="text-sm text-stone-500">{t('stock.empty')}</p>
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
                    {!godownId && <th className={`${th} text-right`}>{t('common.total')}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {stock.data.map((row) => (
                    <tr key={row.item.id}>
                      <td className={`${td} font-medium`}>
                        {lang === 'hi' && row.item.nameHi ? row.item.nameHi : row.item.name}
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
                        <td className={`${tdNum} bg-stone-50`}>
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
