import { useState, type FormEvent, type ReactNode } from 'react';
import { api, get, post } from '../../api/http';
import type { Godown, Party, Unit } from '../../api/types';
import { useSession } from '../../app/session';
import { Icon } from '../../components/icons';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  pillClass,
  Spinner,
} from '../../components/ui';
import { formatMoney } from '../../lib/format';
import { useI18n } from '../../lib/i18n/useI18n';
import { useAsync } from '../../lib/useAsync';

type PartyRow = Party & { aliases: string[] };
type ItemRow = {
  id: string;
  name: string;
  nameHi: string | null;
  aliases: string[];
  isActive: boolean;
  baseUnitId: string;
  units: { unitId: string; code: string; factor: string; isBase: boolean }[];
  /** Active packaging sizes; a unit may have several (30 and 50 kg bori), one the default. */
  sizes: {
    id: string;
    unitId: string;
    code: string;
    factor: string;
    isBase: boolean;
    isDefault: boolean;
  }[];
};

const input =
  'w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors hover:border-stone-400';
const aliasList = (text: string) =>
  text
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  // The hint stays outside the <label>, so it is not read as part of the field's name.
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-stone-600">
        {label}
        {children}
      </label>
      {hint && <span className="text-[11px] text-stone-400">{hint}</span>}
    </div>
  );
}

type Tab = 'parties' | 'products' | 'godowns' | 'team';

/**
 * Master data: parties (anyone at the counter may add one), products and godowns (owner).
 * Voice entries match against these names and their spoken aliases.
 */
export function SetupPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('parties');
  const tabs: { id: Tab; icon: 'user' | 'box' | 'warehouse' | 'lock' }[] = [
    { id: 'parties', icon: 'user' },
    { id: 'products', icon: 'box' },
    { id: 'godowns', icon: 'warehouse' },
    { id: 'team', icon: 'lock' },
  ];
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('setup.title')} subtitle={t('setup.subtitle')} icon="sliders" />
      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => setTab(x.id)}
            className={pillClass(tab === x.id)}
          >
            <Icon name={x.icon} size={16} />
            {t(`setup.tab.${x.id}`)}
          </button>
        ))}
      </div>
      {tab === 'parties' && <Parties />}
      {tab === 'products' && <Products />}
      {tab === 'godowns' && <Godowns />}
      {tab === 'team' && <Team />}
    </div>
  );
}

// ───────────── Parties ─────────────

function Parties() {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const list = useAsync(
    (signal) =>
      get<PartyRow[]>(`/parties${q ? `?q=${encodeURIComponent(q)}` : ''}`, signal).then(
        (r) => r.data,
      ),
    [q],
  );
  const [editing, setEditing] = useState<PartyRow | null>(null);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card title={t('setup.parties')} icon="user">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('setup.search')}
          aria-label={t('setup.search')}
          className={`${input} mb-3`}
        />
        {list.status === 'loading' && <Spinner label={t('common.loading')} />}
        {list.status === 'error' && <ErrorBanner error={list.error} onRetry={list.reload} />}
        {list.data?.length === 0 && <EmptyState icon="user">{t('setup.none')}</EmptyState>}
        <ul className="-mx-2 flex flex-col">
          {list.data?.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => setEditing(p)}
                aria-pressed={editing?.id === p.id}
                className={`flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-stone-50 ${editing?.id === p.id ? 'bg-stone-50' : ''}`}
              >
                <Avatar
                  name={p.name}
                  tone={p.type === 'SUPPLIER' ? 'blue' : p.type === 'BOTH' ? 'peach' : 'green'}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-stone-900">{p.name}</span>
                  <span className="block truncate text-xs text-stone-500">
                    {[p.phone, ...p.aliases.filter((a) => a !== p.name.toLowerCase())]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </span>
                </span>
                <span className="text-right">
                  <Badge
                    tone={p.type === 'SUPPLIER' ? 'blue' : p.type === 'BOTH' ? 'peach' : 'green'}
                  >
                    {t(`plan.type.${p.type}`)}
                  </Badge>
                  {p.balance !== '0.00' && (
                    <span className="mt-0.5 block text-xs tabular-nums text-stone-500">
                      {formatMoney(p.balance.replace('-', ''))} ·{' '}
                      {t(`balance.${p.balanceDirection}`)}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <PartyForm
        key={editing?.id ?? 'new'}
        party={editing}
        onDone={() => {
          setEditing(null);
          list.reload();
        }}
      />
    </div>
  );
}

function PartyForm({ party, onDone }: { party: PartyRow | null; onDone: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(party?.name ?? '');
  const [type, setType] = useState<PartyRow['type']>(party?.type ?? 'CUSTOMER');
  const [phone, setPhone] = useState(party?.phone ?? '');
  const [aliases, setAliases] = useState(
    party ? party.aliases.filter((a) => a !== party.name.toLowerCase()).join(', ') : '',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        type,
        phone: phone.trim() || null,
        aliases: aliasList(aliases),
      };
      if (party) await api('PATCH', `/parties/${party.id}`, { body });
      else await post('/parties', { ...body, phone: body.phone ?? undefined });
      setSaved(true);
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title={party ? t('setup.editParty') : t('setup.addParty')}
      icon={party ? 'pencil' : 'plus'}
      iconTone="peach"
    >
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3">
        <Field label={t('setup.name')}>
          <input
            className={input}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
          />
        </Field>
        <Field label={t('setup.role')}>
          <select
            className={input}
            value={type}
            onChange={(e) => setType(e.target.value as PartyRow['type'])}
          >
            {(['CUSTOMER', 'SUPPLIER', 'BOTH'] as const).map((x) => (
              <option key={x} value={x}>
                {t(`plan.type.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('setup.phone')}>
          <input
            className={input}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            placeholder="98765 43210"
          />
        </Field>
        <Field label={t('setup.aliases')} hint={t('setup.aliasesHint')}>
          <input
            className={input}
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
            placeholder="sharma ji, शर्मा जी"
          />
        </Field>
        {error !== null && <ErrorBanner error={error} />}
        {saved && !error && (
          <p className="text-brand-800 text-sm font-semibold">{t('setup.saved')}</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy || name.trim().length === 0}>
            <Icon name="check" size={16} />
            {t('setup.save')}
          </Button>
          {party && (
            <Button variant="ghost" onClick={onDone} disabled={busy}>
              {t('common.cancel')}
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}

// ───────────── Products ─────────────

function Products() {
  const { t, lang } = useI18n();
  const { session } = useSession();
  const isOwner = session.role === 'OWNER';
  const data = useAsync(async (signal) => {
    const [items, units] = await Promise.all([
      get<ItemRow[]>('/items?includeInactive=true', signal),
      get<Unit[]>('/units', signal),
    ]);
    return { items: items.data, units: units.data };
  }, []);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card title={t('setup.products')} icon="box">
        {data.status === 'loading' && <Spinner label={t('common.loading')} />}
        {data.status === 'error' && <ErrorBanner error={data.error} onRetry={data.reload} />}
        <ul className="divide-y divide-stone-100">
          {data.data?.items.map((it) => (
            <li key={it.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-stone-900">
                  {lang === 'hi' && it.nameHi ? it.nameHi : it.name}
                </span>
                {lang === 'hi' && it.nameHi && (
                  <span className="text-xs text-stone-500">{it.name}</span>
                )}
                {!it.isActive && <Badge tone="stone">{t('setup.inactive')}</Badge>}
              </div>
              <PackageSizes item={it} isOwner={isOwner} onChanged={data.reload} />
              {it.aliases.length > 0 && (
                <div className="mt-1 text-xs text-stone-500">{it.aliases.join(' · ')}</div>
              )}
              {isOwner && data.data && (
                <AddUnit item={it} units={data.data.units} onAdded={data.reload} />
              )}
            </li>
          ))}
        </ul>
      </Card>
      {isOwner ? (
        data.data && <ProductForm units={data.data.units} onDone={data.reload} />
      ) : (
        <Card>
          <p className="flex items-center gap-2 text-sm text-stone-600">
            <Icon name="lock" size={16} />
            {t('setup.ownerOnly')}
          </p>
        </Card>
      )}
    </div>
  );
}

/**
 * A product's package sizes ("1 bori = 50 kg"). With several sizes of one unit, the default is
 * marked; the owner can make another the default or retire one (old entries keep their size).
 */
function PackageSizes({
  item,
  isOwner,
  onChanged,
}: {
  item: ItemRow;
  isOwner: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<unknown>(null);
  const base = item.units.find((x) => x.isBase)?.code ?? '';
  const sizes = item.sizes.filter((u) => !u.isBase);
  const several = (unitId: string) => sizes.filter((u) => u.unitId === unitId).length > 1;
  const change = (id: string, body: object) => {
    setError(null);
    api('PATCH', `/items/${item.id}/units/${id}`, { body }).then(onChanged).catch(setError);
  };
  return (
    <>
      <ul className="mt-1 flex flex-wrap gap-1.5" aria-label={t('setup.sizes')}>
        {sizes.map((u) => (
          <li
            key={u.id}
            className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-700"
          >
            1 {u.code} = {u.factor} {base}
            {several(u.unitId) && u.isDefault && (
              <span className="rounded-full bg-white px-1.5 text-[10px] text-sky-800">
                {t('setup.defaultSize')}
              </span>
            )}
            {isOwner && several(u.unitId) && !u.isDefault && (
              <button
                type="button"
                onClick={() => change(u.id, { isDefault: true })}
                className="rounded-full px-1 text-[10px] underline"
              >
                {t('setup.makeDefault')}
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                onClick={() => change(u.id, { isActive: false })}
                aria-label={t('setup.retireSize', { unit: u.code, size: u.factor, base })}
                title={t('setup.retireSize', { unit: u.code, size: u.factor, base })}
                className="rounded-full p-0.5 text-sky-500 hover:bg-white hover:text-red-700"
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {error !== null && <ErrorBanner error={error} />}
    </>
  );
}

function AddUnit({ item, units, onAdded }: { item: ItemRow; units: Unit[]; onAdded: () => void }) {
  const { t } = useI18n();
  // Any unit but the base one: a bori may get a second size (30 kg beside 50 kg).
  const missing = units.filter((u) => u.id !== item.baseUnitId);
  const [makeDefault, setMakeDefault] = useState(false);
  const [open, setOpen] = useState(false);
  const [unitId, setUnitId] = useState(missing[0]?.id ?? '');
  const [factor, setFactor] = useState('');
  const [error, setError] = useState<unknown>(null);
  if (missing.length === 0) return null;
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-brand-700 mt-1 text-xs font-semibold hover:underline"
      >
        + {t('setup.addUnit')}
      </button>
    );
  const base = item.units.find((x) => x.isBase)?.code ?? '';
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        post(`/items/${item.id}/units`, {
          unitId,
          factor: factor.trim(),
          ...(makeDefault && { makeDefault: true }),
        })
          .then(() => {
            setOpen(false);
            onAdded();
          })
          .catch(setError);
      }}
    >
      <Field label={t('preview.unit')}>
        <select className={input} value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          {missing.map((u) => (
            <option key={u.id} value={u.id}>
              {u.code}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('setup.factor', { base })}>
        <input
          className={`${input} w-28`}
          inputMode="decimal"
          value={factor}
          onChange={(e) => setFactor(e.target.value)}
          required
        />
      </Field>
      {item.units.some((x) => x.unitId === unitId) && (
        <label className="flex items-center gap-1.5 text-xs text-stone-600">
          <input
            type="checkbox"
            checked={makeDefault}
            onChange={(e) => setMakeDefault(e.target.checked)}
          />
          {t('setup.makeDefault')}
        </label>
      )}
      <Button type="submit" variant="secondary" disabled={!factor.trim()}>
        {t('setup.save')}
      </Button>
      {error !== null && (
        <div className="w-full">
          <ErrorBanner error={error} />
        </div>
      )}
    </form>
  );
}

function ProductForm({ units, onDone }: { units: Unit[]; onDone: () => void }) {
  const { t } = useI18n();
  const kg = units.find((u) => u.code === 'kg') ?? units[0];
  const bag = units.find((u) => u.code === 'bori') ?? units.find((u) => u.id !== kg?.id);
  const [name, setName] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [baseUnitId, setBaseUnitId] = useState(kg?.id ?? '');
  const [bagUnitId, setBagUnitId] = useState(bag?.id ?? '');
  const [bagFactor, setBagFactor] = useState('');
  const [aliases, setAliases] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const quintal = units.find((u) => u.code === 'quintal');

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const conversions = [
        ...(bagUnitId && bagFactor.trim() && bagUnitId !== baseUnitId
          ? [{ unitId: bagUnitId, factor: bagFactor.trim() }]
          : []),
        // A quintal is 100 kg for every product.
        ...(quintal && baseUnitId === kg?.id && bagUnitId !== quintal.id
          ? [{ unitId: quintal.id, factor: '100' }]
          : []),
      ];
      await post('/items', {
        name: name.trim(),
        ...(nameHi.trim() && { nameHi: nameHi.trim() }),
        baseUnitId,
        aliases: aliasList(aliases),
        units: conversions,
      });
      setName('');
      setNameHi('');
      setBagFactor('');
      setAliases('');
      setSaved(true);
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t('setup.addProduct')} icon="plus" iconTone="peach">
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('setup.name')}>
            <input
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              placeholder="Rajma"
            />
          </Field>
          <Field label={t('setup.nameHi')}>
            <input
              className={input}
              value={nameHi}
              onChange={(e) => setNameHi(e.target.value)}
              placeholder="राजमा"
            />
          </Field>
        </div>
        <Field label={t('setup.baseUnit')}>
          <select
            className={input}
            value={baseUnitId}
            onChange={(e) => setBaseUnitId(e.target.value)}
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.code}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('setup.bagUnit')}>
            <select
              className={input}
              value={bagUnitId}
              onChange={(e) => setBagUnitId(e.target.value)}
            >
              {units
                .filter((u) => u.id !== baseUnitId)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code}
                  </option>
                ))}
            </select>
          </Field>
          <Field
            label={t('setup.factor', { base: units.find((u) => u.id === baseUnitId)?.code ?? '' })}
          >
            <input
              className={input}
              value={bagFactor}
              onChange={(e) => setBagFactor(e.target.value)}
              inputMode="decimal"
              placeholder="40"
            />
          </Field>
        </div>
        <Field label={t('setup.aliases')} hint={t('setup.aliasesHint')}>
          <input
            className={input}
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
            placeholder="rajmah, red kidney beans"
          />
        </Field>
        {error !== null && <ErrorBanner error={error} />}
        {saved && !error && (
          <p className="text-brand-800 text-sm font-semibold">{t('setup.saved')}</p>
        )}
        <div>
          <Button type="submit" disabled={busy || !name.trim() || !baseUnitId}>
            <Icon name="check" size={16} />
            {t('setup.save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ───────────── Godowns ─────────────

function Godowns() {
  const { t } = useI18n();
  const { session } = useSession();
  const isOwner = session.role === 'OWNER';
  const list = useAsync((signal) => get<Godown[]>('/godowns', signal).then((r) => r.data), []);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/godowns', { code: code.trim(), name: name.trim() });
      setCode('');
      setName('');
      list.reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  async function toggle(g: Godown) {
    setError(null);
    try {
      await api('PATCH', `/godowns/${g.id}`, { body: { isActive: !g.isActive } });
      list.reload();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card title={t('setup.godowns')} icon="warehouse">
        {list.status === 'loading' && <Spinner label={t('common.loading')} />}
        {list.status === 'error' && <ErrorBanner error={list.error} onRetry={list.reload} />}
        <ul className="divide-y divide-stone-100">
          {list.data?.map((g) => (
            <li key={g.id} className="flex items-center gap-3 py-3">
              <span className="bg-brand-50 text-brand-800 grid h-10 w-10 place-items-center rounded-xl text-sm font-bold">
                {g.code}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-stone-900">{g.name}</span>
                {!g.isActive && <Badge tone="stone">{t('setup.inactive')}</Badge>}
              </span>
              {isOwner && (
                <Button variant="ghost" onClick={() => void toggle(g)}>
                  {g.isActive ? t('setup.deactivate') : t('setup.activate')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {error !== null && <ErrorBanner error={error} />}
      </Card>
      {isOwner ? (
        <Card title={t('setup.addGodown')} icon="plus" iconTone="peach">
          <form onSubmit={(e) => void add(e)} className="flex flex-col gap-3">
            <Field label={t('setup.code')} hint={t('setup.codeHint')}>
              <input
                className={input}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                required
                maxLength={10}
                placeholder="G3"
              />
            </Field>
            <Field label={t('setup.name')}>
              <input
                className={input}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                placeholder="Naya Bazaar Godown"
              />
            </Field>
            <div>
              <Button type="submit" disabled={busy || !code.trim() || !name.trim()}>
                <Icon name="check" size={16} />
                {t('setup.save')}
              </Button>
            </div>
          </form>
        </Card>
      ) : (
        <Card>
          <p className="flex items-center gap-2 text-sm text-stone-600">
            <Icon name="lock" size={16} />
            {t('setup.ownerOnly')}
          </p>
        </Card>
      )}
    </div>
  );
}

// ───────────── Team and passwords ─────────────

type Member = {
  userId: string;
  name: string;
  phone: string;
  role: 'OWNER' | 'STAFF';
  hasPassword: boolean;
};

function Team() {
  const { t } = useI18n();
  const { session } = useSession();
  const isOwner = session.role === 'OWNER';
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      {isOwner ? (
        <Members />
      ) : (
        <Card>
          <p className="flex items-center gap-2 text-sm text-stone-600">
            <Icon name="lock" size={16} />
            {t('setup.ownerOnly')}
          </p>
        </Card>
      )}
      <MyPassword />
    </div>
  );
}

function Members() {
  const { t } = useI18n();
  const list = useAsync((signal) => get<Member[]>('/team', signal).then((r) => r.data), []);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [resetFor, setResetFor] = useState<Member | null>(null);
  const [resetTo, setResetTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function act(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await run();
      setNotice(done);
      list.reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t('setup.team')} icon="user">
      {list.status === 'loading' && <Spinner label={t('common.loading')} />}
      {list.status === 'error' && <ErrorBanner error={list.error} onRetry={list.reload} />}
      <ul className="-mx-2 mb-4 flex flex-col">
        {list.data?.map((m) => (
          <li key={m.userId} className="flex flex-wrap items-center gap-3 rounded-xl px-2 py-2.5">
            <Avatar name={m.name} tone={m.role === 'OWNER' ? 'green' : 'blue'} />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-stone-900">{m.name}</span>
              <span className="block text-xs text-stone-500">
                {m.phone}
                {!m.hasPassword && ` · ${t('setup.noPassword')}`}
              </span>
            </span>
            <Badge tone={m.role === 'OWNER' ? 'green' : 'blue'}>{t(`role.${m.role}`)}</Badge>
            {m.role === 'STAFF' && (
              <Button variant="ghost" onClick={() => setResetFor(m)}>
                {t('setup.resetPassword')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {resetFor && (
        <form
          className="mb-4 flex flex-wrap items-end gap-2 rounded-xl bg-stone-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              () => post(`/team/${resetFor.userId}/password`, { password: resetTo }),
              t('setup.passwordSet'),
            ).then(() => {
              setResetFor(null);
              setResetTo('');
            });
          }}
        >
          <Field
            label={t('setup.newPasswordFor', { name: resetFor.name })}
            hint={t('setup.passwordRule')}
          >
            <input
              className={input}
              type="password"
              autoComplete="new-password"
              value={resetTo}
              onChange={(e) => setResetTo(e.target.value)}
            />
          </Field>
          <Button type="submit" disabled={busy || resetTo.length < 8}>
            {t('setup.save')}
          </Button>
          <Button variant="ghost" onClick={() => setResetFor(null)}>
            {t('common.cancel')}
          </Button>
        </form>
      )}
      <form
        className="flex flex-col gap-3 border-t border-stone-100 pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void act(
            () =>
              post('/team', { name: name.trim(), phone: phone.trim(), role: 'STAFF', password }),
            t('setup.memberAdded'),
          ).then(() => {
            setName('');
            setPhone('');
            setPassword('');
          });
        }}
      >
        <h3 className="text-sm font-semibold text-stone-700">{t('setup.addStaff')}</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t('setup.name')}>
            <input className={input} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('setup.phone')}>
            <input
              className={input}
              inputMode="numeric"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>
          <Field label={t('auth.password')} hint={t('setup.passwordRule')}>
            <input
              className={input}
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>
        {error !== null && <ErrorBanner error={error} />}
        {notice && !error && <p className="text-brand-800 text-sm font-semibold">{notice}</p>}
        <div>
          <Button
            type="submit"
            disabled={busy || !name.trim() || phone.trim().length !== 10 || password.length < 8}
          >
            <Icon name="plus" size={16} />
            {t('setup.addStaff')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function MyPassword() {
  const { t } = useI18n();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  return (
    <Card title={t('setup.myPassword')} icon="lock" iconTone="peach">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          setDone(false);
          post('/auth/password', { currentPassword: current || undefined, newPassword: next })
            .then(() => {
              setDone(true);
              setCurrent('');
              setNext('');
            })
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        <Field label={t('setup.currentPassword')} hint={t('setup.currentPasswordHint')}>
          <input
            className={input}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field label={t('setup.newPassword')} hint={t('setup.passwordRule')}>
          <input
            className={input}
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </Field>
        {error !== null && <ErrorBanner error={error} />}
        {done && !error && (
          <p className="text-brand-800 text-sm font-semibold">{t('setup.passwordSet')}</p>
        )}
        <div>
          <Button type="submit" disabled={busy || next.length < 8}>
            <Icon name="check" size={16} />
            {t('setup.save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
