import type { BalanceAnswer, StockAnswer, VoiceAnswer } from '../../api/types';
import { Avatar, Badge, Card, EmptyState, TableWrap, td, tdNum, th } from '../../components/ui';
import { formatInUnit, formatMoney, formatQty } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { ProfitBlock } from './PlanPreview';

/** Answers to spoken questions, read from stored records (profit, udhaar balance, stock). */
export function AnswerCard({ answer }: { answer: VoiceAnswer }) {
  const { t } = useI18n();
  if (answer.kind === 'PROFIT_TODAY') {
    const report = answer.report;
    return (
      <Card
        title={
          report.period && 'from' in report.period
            ? t('plan.profitRange', { from: report.period.from, to: report.period.to })
            : t('plan.profitToday', { day: report.period?.day ?? '' })
        }
        icon="rupee"
      >
        {report.lines.length === 0 ? (
          <EmptyState icon="rupee">{t('plan.noSales')}</EmptyState>
        ) : (
          <ProfitBlock figures={report} revenue={report.revenue} purchases={report.purchases} />
        )}
      </Card>
    );
  }
  if (answer.kind === 'BALANCE') return <BalanceCard answer={answer} />;
  return <StockCard answer={answer} />;
}

function BalanceCard({ answer }: { answer: BalanceAnswer }) {
  const { t } = useI18n();
  const title = answer.party
    ? t('answer.balanceOf', { party: answer.party })
    : t('answer.balanceAll');
  return (
    <Card title={title} icon="wallet">
      {answer.party === null && (
        <dl className="mb-4 grid grid-cols-2 gap-3">
          <div className="bg-brand-50 rounded-xl p-3">
            <dt className="text-xs text-stone-500">{t('udhaar.receivable')}</dt>
            <dd className="text-brand-800 text-xl font-bold tabular-nums">
              {formatMoney(answer.totalReceivable ?? '0')}
            </dd>
          </div>
          <div className="rounded-xl bg-red-50 p-3">
            <dt className="text-xs text-stone-500">{t('udhaar.payable')}</dt>
            <dd className="text-xl font-bold text-red-700 tabular-nums">
              {formatMoney(answer.totalPayable ?? '0')}
            </dd>
          </div>
        </dl>
      )}
      {answer.match === 'ambiguous' && (
        <p className="mb-2 text-sm text-stone-600">{t('answer.severalParties')}</p>
      )}
      {answer.match === 'none' && (
        <p className="mb-2 text-sm text-stone-600">
          {t('answer.noParty', { party: answer.party ?? '' })}
        </p>
      )}
      {answer.rows.length === 0 ? (
        <EmptyState icon="wallet">{t('udhaar.empty')}</EmptyState>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {answer.rows.map((p) => (
            <li key={p.id} className="flex items-center gap-3 rounded-xl px-2 py-2.5">
              <Avatar name={p.name} tone={p.direction === 'PAYABLE' ? 'red' : 'green'} />
              <span className="min-w-0 flex-1 truncate font-semibold text-stone-900">{p.name}</span>
              <span className="text-right tabular-nums">
                <span
                  className={`block font-bold ${p.direction === 'PAYABLE' ? 'text-red-700' : 'text-brand-800'}`}
                >
                  {formatMoney(p.balance)}
                </span>
                <Badge
                  tone={
                    p.direction === 'PAYABLE'
                      ? 'red'
                      : p.direction === 'SETTLED'
                        ? 'stone'
                        : 'green'
                  }
                >
                  {t(`balance.${p.direction}`)}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function StockCard({ answer }: { answer: StockAnswer }) {
  const { t, lang } = useI18n();
  const name = (i: { name: string; nameHi: string | null }) =>
    lang === 'hi' && i.nameHi ? i.nameHi : i.name;
  return (
    <Card title={t('answer.stock')} icon="box">
      {(answer.notFound.item || answer.notFound.godown) && (
        <p className="mb-2 text-sm text-stone-600">
          {t('answer.stockNotFound', {
            what: [answer.notFound.item && answer.item, answer.notFound.godown && answer.godown]
              .filter(Boolean)
              .join(', '),
          })}
        </p>
      )}
      {answer.rows.length === 0 ? (
        <EmptyState icon="box">{t('stock.empty')}</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full">
            <thead>
              <tr>
                <th className={th}>{t('preview.item')}</th>
                <th className={th}>{t('preview.godown')}</th>
                <th className={`${th} text-right`}>{t('preview.quantity')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {answer.rows.map((r) => (
                <tr key={`${r.godown.id}-${r.item.id}`}>
                  <td className={`${td} font-semibold text-stone-900`}>{name(r.item)}</td>
                  <td className={td}>{r.godown.code}</td>
                  <td className={tdNum}>
                    {r.inUnit !== null && (
                      <div className="font-bold">
                        {formatInUnit(r.inUnit, r.unit ?? '', r.packages)}
                      </div>
                    )}
                    <div className={r.inUnit !== null ? 'text-xs text-stone-500' : 'font-bold'}>
                      {formatQty(r.quantityBase)} {r.baseUnit}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </Card>
  );
}
