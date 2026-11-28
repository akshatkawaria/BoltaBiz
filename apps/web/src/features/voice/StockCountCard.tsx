import type { StockCountLine } from '../../api/types';
import { Icon } from '../../components/icons';
import { Badge, Card, TableWrap, td, tdNum, th } from '../../components/ui';
import { formatInUnit, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';

/** Physical count vs records. Read-only: nothing is posted from here. */
export function StockCountCard({ lines }: { lines: StockCountLine[] }) {
  const { t } = useI18n();
  return (
    <Card title={t('count.title')} icon="clipboard" iconTone="peach">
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
                <td className={`${td} font-semibold text-stone-900`}>{l.item.name}</td>
                <td className={tdNum}>{formatInUnit(l.counted, l.unit, l.packages?.counted)}</td>
                <td className={tdNum}>
                  {formatInUnit(l.recordedInUnit, l.unit, l.packages?.recorded)}
                </td>
                <td
                  className={`${tdNum} font-semibold ${l.status === 'SHORT' ? 'text-red-700' : l.status === 'EXCESS' ? 'text-peach-700' : 'text-brand-800'}`}
                >
                  {formatInUnit(l.varianceInUnit, l.unit, l.packages?.variance)}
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
      <p className="mt-3 flex items-start gap-2 text-xs text-stone-500">
        <Icon name="info" size={14} className="mt-0.5 shrink-0" />
        {t('count.note')}
      </p>
    </Card>
  );
}
