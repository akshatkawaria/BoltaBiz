import { useState } from 'react';
import { post } from '../../api/http';
import type { NewPackageSize } from '../../api/types';
import { useSession } from '../../app/session';
import { Icon } from '../../components/icons';
import { Button, ErrorBanner } from '../../components/ui';
import { useI18n } from '../../lib/i18n/useI18n';

/**
 * After posting: offers to keep a package weight that was only answered for this command
 * ("1 bori Chawal = 50 kg") as the product's size. Nothing changes unless the owner says so.
 */
export function SaveSizes({ sizes }: { sizes: NewPackageSize[] }) {
  const { session } = useSession();
  if (sizes.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {sizes.map((s) => (
        <SaveSize
          key={`${s.item.id}:${s.unit.id}:${s.factor}`}
          size={s}
          isOwner={session.role === 'OWNER'}
        />
      ))}
    </div>
  );
}

function SaveSize({ size, isOwner }: { size: NewPackageSize; isOwner: boolean }) {
  const { t, lang } = useI18n();
  const [state, setState] = useState<'ask' | 'saving' | 'saved' | 'skipped'>('ask');
  const [error, setError] = useState<unknown>(null);
  const vars = {
    item: (lang === 'hi' ? size.item.nameHi : null) ?? size.item.name,
    unit: size.unit.code,
    size: size.factor,
    base: size.baseUnit,
  };
  const save = async () => {
    setState('saving');
    setError(null);
    try {
      await post(`/items/${size.item.id}/units`, { unitId: size.unit.id, factor: size.factor });
      setState('saved');
    } catch (e) {
      setError(e);
      setState('ask');
    }
  };
  if (state === 'skipped') return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-stone-200 bg-white p-3 text-sm">
      {state === 'saved' ? (
        <p role="status" className="text-brand-800 flex items-center gap-2 font-semibold">
          <Icon name="check" size={16} />
          {t('sizes.saved', vars)}
        </p>
      ) : (
        <>
          <p className="text-stone-800">{t('sizes.offer', vars)}</p>
          {isOwner ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" disabled={state === 'saving'} onClick={() => void save()}>
                <Icon name="check" size={16} />
                {state === 'saving' ? t('common.loading') : t('sizes.save')}
              </Button>
              <Button variant="ghost" onClick={() => setState('skipped')}>
                {t('sizes.skip')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-stone-500">{t('sizes.ownerOnly')}</p>
          )}
          {error !== null && <ErrorBanner error={error} />}
        </>
      )}
    </div>
  );
}
