import { get } from '../../api/http';
import type { Godown, Item, Party, Unit } from '../../api/types';
import { useAsync } from '../../lib/useAsync';

export type Catalog = { items: Item[]; godowns: Godown[]; parties: Party[]; units: Unit[] };

/** Master data for edit forms, loaded through the existing catalog endpoints. */
export function useCatalog() {
  return useAsync<Catalog>(async (signal) => {
    const [items, godowns, parties, units] = await Promise.all([
      get<Item[]>('/items', signal),
      get<Godown[]>('/godowns', signal),
      get<Party[]>('/parties', signal),
      get<Unit[]>('/units', signal),
    ]);
    return {
      items: items.data,
      godowns: godowns.data.filter((g) => g.isActive),
      parties: parties.data,
      units: units.data,
    };
  }, []);
}
