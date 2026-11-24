import type { StockCountLine } from '../../api/types';
import { Badge, Card, TableWrap, td, tdNum, th } from '../../components/ui';
import { formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';

/** Physical count vs records. Read-only: nothing is posted from here. */
export function StockCountCard({ lines }: { lines: StockCountLine[] }) {
  const { t } = useI18n();
  return (
    <Card title={t('count.title')}>
      <TableWrap>
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>{t('preview.godown')}</th>
              <th className={th}>{t('preview.item')}</th>
              <th className={`${th} text-right`}>{t('count.counted')}</th>
              <th className={`${th} text-right`}>{t('count.recorded')}</th>
              <th className={`${th} text-right`}>{t('count.variance')}</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {lines.map((l) => (
              <tr key={`${l.godown.id}-${l.item.id}`}>
                <td className={td}>{l.godown.code}</td>
                <td className={td}>{l.item.name}</td>
                <td className={tdNum}>
                  {formatQty(l.counted)} {l.unit}
                </td>
                <td className={tdNum}>
                  {formatQty(l.recordedInUnit)} {l.unit}
                </td>
                <td className={`${tdNum} font-semibold`}>
                  {formatQty(l.varianceInUnit)} {l.unit}
                  <div className="text-xs font-normal text-stone-500">
                    {formatQty(l.varianceBase)} {l.baseUnit}
                  </div>
                </td>
                <td className={td}>
                  <Badge
                    tone={l.status === 'MATCH' ? 'green' : l.status === 'SHORT' ? 'red' : 'amber'}
                  >
                    {t(`count.${l.status}`)}
                  </Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <p className="mt-3 text-xs text-stone-500">{t('count.note')}</p>
    </Card>
  );
}
