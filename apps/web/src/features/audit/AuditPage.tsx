import { Fragment, useState } from 'react';
import { api, get, post } from '../../api/http';
import type { AuditLine, AuditSummary, AuditView, Godown } from '../../api/types';
import { hrefFor, navigate, useRouteParam } from '../../app/routes';
import { useSession } from '../../app/session';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  IconChip,
  PageHeader,
  Spinner,
  TableWrap,
  td,
  tdNum,
  th,
} from '../../components/ui';
import { Icon } from '../../components/icons';
import { formatDateTime } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';
import { ManualCount, VoiceCount } from './AuditCountInputs';
import { formatAllUnits, openAudit, primaryUnit } from './auditApi';
import { InvestigatePanel } from './InvestigatePanel';

const STATUS_TONE = { DRAFT: 'amber', APPROVED: 'green', CANCELLED: 'stone' } as const;
const COUNT_TONE = { MATCH: 'green', SHORT: 'red', EXCESS: 'amber' } as const;

export function AuditPage() {
  const id = useRouteParam();
  return id ? <AuditDetail key={id} id={id} /> : <AuditList />;
}

function AuditList() {
  const { t, lang } = useI18n();
  const godowns = useAsync((signal) => get<Godown[]>('/godowns', signal).then((r) => r.data), []);
  const audits = useAsync(
    (signal) => get<AuditSummary[]>('/audits', signal).then((r) => r.data),
    [],
  );
  const [godownId, setGodownId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await openAudit(godownId);
      navigate('audit', id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('audit.title')} subtitle={t('audit.intro')} icon="clipboard" />
      <Card title={t('audit.start')} icon="warehouse">
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            aria-label={t('audit.chooseGodown')}
            value={godownId}
            onChange={(e) => setGodownId(e.target.value)}
            className="rounded-xl border border-stone-300 bg-white px-3 py-2 sm:min-w-64"
          >
            <option value="">{t('audit.chooseGodown')}</option>
            {godowns.data
              ?.filter((g) => g.isActive)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.code} · {g.name}
                </option>
              ))}
          </select>
          <Button onClick={() => void start()} disabled={!godownId || busy}>
            <Icon name="plus" size={16} />
            {t('audit.start')}
          </Button>
        </div>
        {error !== null && (
          <div className="mt-2">
            <ErrorBanner error={error} />
          </div>
        )}
      </Card>
      <Card title={t('audit.list')} icon="receipt" iconTone="blue">
        {audits.status === 'loading' && <Spinner label={t('common.loading')} />}
        {audits.status === 'error' && <ErrorBanner error={audits.error} onRetry={audits.reload} />}
        {audits.data?.length === 0 && <EmptyState icon="clipboard">{t('audit.none')}</EmptyState>}
        <ul className="-mx-2 flex flex-col">
          {audits.data?.map((a) => (
            <li key={a.id}>
              <a
                href={hrefFor('audit', a.id)}
                className="flex items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-stone-50"
              >
                <IconChip
                  name={
                    a.status === 'APPROVED'
                      ? 'checkCircle'
                      : a.status === 'CANCELLED'
                        ? 'x'
                        : 'clipboard'
                  }
                  tone={STATUS_TONE[a.status]}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-semibold text-stone-900">
                    {a.godown.code} · {a.godown.name}
                  </span>
                  <span className="block text-xs text-stone-500">
                    {formatDateTime(a.createdAt, lang)} · {a.createdBy.name} ·{' '}
                    {t('audit.countedSummary', { counted: a.counted, differences: a.differences })}
                  </span>
                </span>
                <Badge tone={STATUS_TONE[a.status]}>{t(`audit.status.${a.status}`)}</Badge>
              </a>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function AuditDetail({ id }: { id: string }) {
  const { t, lang } = useI18n();
  const { session } = useSession();
  const state = useAsync(
    (signal) => get<AuditView>(`/audits/${id}`, signal).then((r) => r.data),
    [id],
  );
  const [view, setView] = useState<AuditView | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [cancelReason, setCancelReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (state.status === 'error' && !state.data)
    return <ErrorBanner error={state.error} onRetry={state.reload} />;
  const audit = view ?? state.data;
  if (!audit) return <Spinner label={t('common.loading')} />;

  const isDraft = audit.status === 'DRAFT';
  const isOwner = session.role === 'OWNER';
  const differing = audit.lines.filter((l) => l.status !== 'MATCH');
  const reasonsComplete = differing.every((l) => (reasons[l.item.id] ?? '').trim().length >= 3);

  async function act(run: () => Promise<AuditView>) {
    setBusy(true);
    setError(null);
    try {
      setView(await run());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const approve = () =>
    act(
      async () =>
        (
          await post<AuditView>(`/audits/${id}/approve`, {
            reasons: differing.map((l) => ({
              itemId: l.item.id,
              reason: (reasons[l.item.id] ?? '').trim(),
            })),
          })
        ).data,
    );
  const cancel = () =>
    act(
      async () =>
        (await post<AuditView>(`/audits/${id}/cancel`, { reason: cancelReason.trim() })).data,
    );
  const remove = (line: AuditLine) =>
    act(async () => (await api<AuditView>('DELETE', `/audits/${id}/counts/${line.item.id}`)).data);

  return (
    <div className="flex flex-col gap-4">
      <a
        href={hrefFor('audit')}
        className="text-brand-700 hover:bg-brand-50 self-start rounded-lg px-2 py-1 text-sm font-semibold print:hidden"
      >
        ← {t('audit.back')}
      </a>

      <Card
        icon="clipboard"
        iconTone={STATUS_TONE[audit.status]}
        title={
          <span className="flex flex-wrap items-center gap-2">
            {isDraft ? t('audit.title') : t('audit.report')}
            <Badge tone={STATUS_TONE[audit.status]}>{t(`audit.status.${audit.status}`)}</Badge>
          </span>
        }
        actions={
          !isDraft && (
            <Button variant="secondary" onClick={() => window.print()} className="print:hidden">
              <Icon name="printer" size={16} />
              {t('audit.print')}
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-1 text-sm text-stone-700">
          <div>
            {t('audit.reportMeta', {
              godown: `${audit.godown.code} · ${audit.godown.name}`,
              created: formatDateTime(audit.createdAt, lang),
              by: audit.createdBy.name,
            })}
          </div>
          {audit.approvedAt && audit.approvedBy && (
            <div>
              {t('audit.approvedMeta', {
                date: formatDateTime(audit.approvedAt, lang),
                by: audit.approvedBy.name,
              })}
            </div>
          )}
          {audit.cancelledAt && audit.cancelledBy && (
            <div>
              {t('audit.cancelledMeta', {
                date: formatDateTime(audit.cancelledAt, lang),
                by: audit.cancelledBy.name,
                reason: audit.cancelReason ?? '',
              })}
            </div>
          )}
          <div className="mt-2 rounded-xl bg-stone-50 px-3 py-2 font-semibold text-stone-900">
            {t('audit.summary', audit.summary)}
          </div>
          {audit.status === 'APPROVED' &&
            (audit.adjustmentTransaction ? (
              <div className="text-brand-800 flex items-center gap-2 font-semibold">
                <Icon name="checkCircle" size={18} />
                {t('audit.adjustmentVoucher', { no: audit.adjustmentTransaction.voucherNo })}
              </div>
            ) : (
              <div className="text-brand-800 flex items-center gap-2">
                <Icon name="checkCircle" size={18} />
                {t('audit.noAdjustment')}
              </div>
            ))}
        </div>
      </Card>

      {isDraft && (
        <div className="grid gap-4 lg:grid-cols-2 print:hidden">
          <VoiceCount audit={audit} onAdded={setView} />
          <ManualCount audit={audit} onAdded={setView} />
        </div>
      )}

      <Card title={t('audit.lines')} icon="box">
        {audit.lines.length === 0 ? (
          <EmptyState icon="box">{t('audit.noLines')}</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full">
              <thead>
                <tr>
                  <th className={th}>{t('preview.item')}</th>
                  <th className={`${th} text-right`}>{t('audit.counted')}</th>
                  <th className={`${th} text-right`}>{t('audit.expected')}</th>
                  <th className={`${th} text-right`}>{t('audit.difference')}</th>
                  <th className={`${th} text-right`}>
                    {isDraft ? t('audit.current') : t('audit.before')}
                  </th>
                  <th className={`${th} text-right`}>{t('audit.after')}</th>
                  <th className={`${th} print:hidden`} />
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {audit.lines.map((l) => {
                  const moved = isDraft && l.currentBalance.base !== l.expectedAtCount.base;
                  const before = isDraft ? l.currentBalance : l.balanceBefore;
                  const after = isDraft ? l.projectedAfter : l.balanceAfter;
                  return (
                    <Fragment key={l.id}>
                      <tr
                        className={`align-top ${l.status === 'SHORT' ? 'bg-red-50/40' : l.status === 'EXCESS' ? 'bg-peach-50/50' : ''}`}
                      >
                        <td className={td}>
                          <div className="font-semibold text-stone-900">
                            {lang === 'hi' && l.item.nameHi ? l.item.nameHi : l.item.name}
                          </div>
                          <div className="flex flex-wrap gap-1 pt-1">
                            <Badge tone={COUNT_TONE[l.status]}>{t(`count.${l.status}`)}</Badge>
                            {l.source === 'VOICE' && (
                              <Badge tone="brand">{t('audit.byVoice')}</Badge>
                            )}
                          </div>
                          {l.voiceText && (
                            <div
                              className="max-w-56 truncate pt-1 text-xs text-stone-500"
                              title={l.voiceText}
                            >
                              “{l.voiceText}”
                            </div>
                          )}
                        </td>
                        <td className={tdNum}>
                          <div className="text-base font-bold text-stone-900">
                            {primaryUnit(l.counted, l.baseUnit)}
                          </div>
                          <div className="text-xs text-stone-500">{formatAllUnits(l.counted)}</div>
                        </td>
                        <td className={tdNum}>
                          <div>{primaryUnit(l.expectedAtCount, l.baseUnit)}</div>
                          <div className="text-xs text-stone-500">
                            {formatAllUnits(l.expectedAtCount)}
                          </div>
                        </td>
                        <td
                          className={`${tdNum} font-semibold ${l.status === 'SHORT' ? 'text-red-700' : l.status === 'EXCESS' ? 'text-peach-700' : 'text-brand-800'}`}
                        >
                          {formatAllUnits(l.variance, { signed: true })
                            .split(' · ')
                            .map((part) => (
                              <div key={part}>{part}</div>
                            ))}
                        </td>
                        <td className={tdNum}>{before ? primaryUnit(before, l.baseUnit) : '—'}</td>
                        <td className={`${tdNum} font-medium`}>
                          {after ? primaryUnit(after, l.baseUnit) : '—'}
                          {moved && (
                            <div className="max-w-48 whitespace-normal text-xs font-normal text-peach-700">
                              {t('audit.movedSinceCount')}
                            </div>
                          )}
                        </td>
                        <td className={`${td} print:hidden`}>
                          <div className="flex flex-col items-start gap-1">
                            <Button
                              variant="ghost"
                              onClick={() => setOpen(open === l.id ? null : l.id)}
                            >
                              <Icon name="search" size={16} />
                              {t('audit.investigate')}
                            </Button>
                            {isDraft && (
                              <Button
                                variant="ghost"
                                onClick={() => void remove(l)}
                                disabled={busy}
                              >
                                <Icon name="trash" size={16} />
                                {t('audit.remove')}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {(l.reason || (isDraft && isOwner && l.status !== 'MATCH')) && (
                        <tr>
                          <td colSpan={7} className="px-2 pb-3">
                            {isDraft ? (
                              <input
                                aria-label={`${t('audit.reason')}: ${l.item.name}`}
                                placeholder={`${t('audit.reason')} — ${t('audit.reasonPlaceholder')}`}
                                value={reasons[l.item.id] ?? ''}
                                onChange={(e) =>
                                  setReasons((r) => ({ ...r, [l.item.id]: e.target.value }))
                                }
                                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                              />
                            ) : (
                              <div className="text-sm text-stone-700">
                                <span className="font-medium">{t('audit.reason')}:</span> {l.reason}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                      {open === l.id && (
                        <tr className="print:hidden">
                          <td colSpan={7} className="px-2 pb-3">
                            <InvestigatePanel
                              itemId={l.item.id}
                              itemName={
                                lang === 'hi' && l.item.nameHi ? l.item.nameHi : l.item.name
                              }
                              godownId={audit.godown.id}
                              since={audit.previousAuditAt}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>

      {error !== null && <ErrorBanner error={error} />}

      {isDraft && (
        <Card className="print:hidden">
          {isOwner ? (
            <div className="flex flex-col gap-3">
              <p className="flex items-start gap-2.5 text-sm text-stone-600">
                <IconChip name="checkCircle" tone="green" size="sm" />
                <span className="pt-1">{t('audit.approveHint')}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => void approve()}
                  disabled={busy || audit.lines.length === 0 || !reasonsComplete}
                  className="min-h-11 px-5 text-base"
                >
                  <Icon name="check" size={18} />
                  {t('audit.approve')}
                </Button>
                {differing.length > 0 && (
                  <Badge tone={reasonsComplete ? 'green' : 'amber'}>
                    {differing.filter((l) => (reasons[l.item.id] ?? '').trim().length >= 3).length}{' '}
                    / {differing.length} {t('audit.reason')}
                  </Badge>
                )}
              </div>
              <div className="flex flex-col gap-2 border-t border-stone-100 pt-3 sm:flex-row">
                <input
                  aria-label={t('audit.cancelReason')}
                  placeholder={t('audit.cancelReason')}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="min-w-0 flex-1 rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                />
                <Button
                  variant="danger"
                  onClick={() => void cancel()}
                  disabled={busy || cancelReason.trim().length < 3}
                >
                  {t('audit.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <p className="flex items-center gap-2.5 text-sm text-stone-700">
              <IconChip name="lock" tone="stone" size="sm" />
              {t('audit.ownerOnly')}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
