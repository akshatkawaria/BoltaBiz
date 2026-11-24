import {
  addItemUnitSchema,
  createGodownSchema,
  createItemSchema,
  createPartySchema,
  createUnitSchema,
  updateGodownSchema,
  updateItemSchema,
  updatePartySchema,
} from '@boltabiz/shared';
import { normalizeAlias, normalizeAliases } from '../../domain/text.js';
import type { Godown, Item, Party, Unit } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import type { Db } from '../../lib/prisma.js';
import { isUniqueViolation } from '../../lib/prismaErrors.js';
import { parseInput } from '../../lib/validation.js';

// Master data for one business. Every function takes the businessId explicitly and
// never trusts IDs from input without checking they belong to that business.

function conflict(error: unknown, message: string): never {
  if (isUniqueViolation(error)) throw new AppError('CONFLICT', message);
  throw error;
}

export async function createUnit(db: Db, businessId: string, raw: unknown): Promise<Unit> {
  const input = parseInput(createUnitSchema, raw);
  try {
    return await db.unit.create({
      data: { businessId, ...input, aliases: normalizeAliases([input.name, ...input.aliases]) },
    });
  } catch (error) {
    conflict(error, `Unit "${input.code}" already exists`);
  }
}

/**
 * Creates an item with its product-specific unit conversions, and a zero stock balance in
 * every godown, so later stock updates never race to create the balance row.
 */
export async function createItem(db: Db, businessId: string, raw: unknown): Promise<Item> {
  const input = parseInput(createItemSchema, raw);
  const conversions = [
    { unitId: input.baseUnitId, factor: '1' },
    ...input.units.filter((u) => u.unitId !== input.baseUnitId),
  ];

  const unitIds = conversions.map((c) => c.unitId);
  const owned = await db.unit.count({ where: { businessId, id: { in: unitIds } } });
  if (owned !== unitIds.length) {
    throw new AppError('VALIDATION_ERROR', 'One or more units do not exist in this business');
  }

  try {
    return await db.$transaction(async (tx) => {
      const item = await tx.item.create({
        data: {
          businessId,
          name: input.name,
          nameHi: input.nameHi ?? null,
          category: input.category ?? null,
          baseUnitId: input.baseUnitId,
          aliases: normalizeAliases([input.name, input.nameHi ?? '', ...input.aliases]),
        },
      });
      await tx.itemUnit.createMany({
        data: conversions.map((c) => ({
          businessId,
          itemId: item.id,
          unitId: c.unitId,
          factor: c.factor,
        })),
      });
      const godowns = await tx.godown.findMany({ where: { businessId }, select: { id: true } });
      await tx.stockBalance.createMany({
        data: godowns.map((g) => ({ businessId, godownId: g.id, itemId: item.id })),
      });
      return item;
    });
  } catch (error) {
    conflict(error, `Item "${input.name}" already exists`);
  }
}

export async function createGodown(db: Db, businessId: string, raw: unknown): Promise<Godown> {
  const input = parseInput(createGodownSchema, raw);
  try {
    return await db.$transaction(async (tx) => {
      const godown = await tx.godown.create({
        data: { businessId, code: input.code, name: input.name, nameHi: input.nameHi ?? null },
      });
      const items = await tx.item.findMany({ where: { businessId }, select: { id: true } });
      await tx.stockBalance.createMany({
        data: items.map((i) => ({ businessId, godownId: godown.id, itemId: i.id })),
      });
      return godown;
    });
  } catch (error) {
    conflict(error, `Godown "${input.code}" already exists`);
  }
}

export async function createParty(db: Db, businessId: string, raw: unknown): Promise<Party> {
  const input = parseInput(createPartySchema, raw);
  try {
    return await db.party.create({
      data: {
        businessId,
        name: input.name,
        type: input.type,
        phone: input.phone ?? null,
        aliases: normalizeAliases([input.name, ...input.aliases]),
      },
    });
  } catch (error) {
    conflict(error, `Party "${input.name}" already exists`);
  }
}

// ───────────── Reads ─────────────

const itemInclude = { units: { include: { unit: true } } } as const;

function notFound(what: string): never {
  throw new AppError('NOT_FOUND', `${what} not found`);
}

export function listUnits(db: Db, businessId: string) {
  return db.unit.findMany({ where: { businessId }, orderBy: { code: 'asc' } });
}

export function listGodowns(db: Db, businessId: string) {
  return db.godown.findMany({ where: { businessId }, orderBy: { code: 'asc' } });
}

export async function getGodown(db: Db, businessId: string, id: string) {
  return (
    (await db.godown.findUnique({ where: { businessId_id: { businessId, id } } })) ??
    notFound('Godown')
  );
}

export function listItems(
  db: Db,
  businessId: string,
  opts: { q?: string; includeInactive?: boolean },
) {
  const q = opts.q ? normalizeAlias(opts.q) : undefined;
  return db.item.findMany({
    where: {
      businessId,
      ...(opts.includeInactive ? {} : { isActive: true }),
      ...(q && {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { nameHi: { contains: q } },
          { aliases: { has: q } },
        ],
      }),
    },
    include: itemInclude,
    orderBy: { name: 'asc' },
  });
}

export async function getItem(db: Db, businessId: string, id: string) {
  return (
    (await db.item.findUnique({
      where: { businessId_id: { businessId, id } },
      include: itemInclude,
    })) ?? notFound('Item')
  );
}

export function listParties(
  db: Db,
  businessId: string,
  opts: { q?: string; type?: Party['type'] },
) {
  const q = opts.q ? normalizeAlias(opts.q) : undefined;
  return db.party.findMany({
    where: {
      businessId,
      // A party that is BOTH appears in customer and supplier lists.
      ...(opts.type && opts.type !== 'BOTH' && { type: { in: [opts.type, 'BOTH'] } }),
      ...(opts.type === 'BOTH' && { type: 'BOTH' }),
      ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { aliases: { has: q } }] }),
    },
    orderBy: { name: 'asc' },
  });
}

export async function getParty(db: Db, businessId: string, id: string) {
  return (
    (await db.party.findUnique({ where: { businessId_id: { businessId, id } } })) ??
    notFound('Party')
  );
}

// ───────────── Updates ─────────────
// Updates touch descriptive fields only. Nothing here changes stock, money or conversions
// that posted history depends on.

export async function updateGodown(db: Db, businessId: string, id: string, raw: unknown) {
  const input = parseInput(updateGodownSchema, raw);
  await getGodown(db, businessId, id);
  try {
    return await db.godown.update({ where: { businessId_id: { businessId, id } }, data: input });
  } catch (error) {
    conflict(error, 'A godown with this name or code already exists');
  }
}

export async function updateItem(db: Db, businessId: string, id: string, raw: unknown) {
  const input = parseInput(updateItemSchema, raw);
  const existing = await getItem(db, businessId, id);
  const { aliases, ...rest } = input;
  try {
    return await db.item.update({
      where: { businessId_id: { businessId, id } },
      data: {
        ...rest,
        ...(aliases && {
          aliases: normalizeAliases([
            rest.name ?? existing.name,
            rest.nameHi ?? existing.nameHi ?? '',
            ...aliases,
          ]),
        }),
      },
      include: itemInclude,
    });
  } catch (error) {
    conflict(error, `Item "${input.name}" already exists`);
  }
}

/**
 * Adds a product-specific unit conversion. Existing conversions cannot be changed or removed:
 * posted lines store both the entered quantity and its base equivalent, but future entries
 * must keep meaning the same thing.
 */
export async function addItemUnit(db: Db, businessId: string, itemId: string, raw: unknown) {
  const input = parseInput(addItemUnitSchema, raw);
  await getItem(db, businessId, itemId);
  const unit = await db.unit.findUnique({
    where: { businessId_id: { businessId, id: input.unitId } },
  });
  if (!unit) throw new AppError('VALIDATION_ERROR', 'Unit does not exist in this business');
  try {
    await db.itemUnit.create({
      data: { businessId, itemId, unitId: input.unitId, factor: input.factor },
    });
  } catch (error) {
    conflict(error, `"${unit.code}" is already configured for this item`);
  }
  return getItem(db, businessId, itemId);
}

export async function updateParty(db: Db, businessId: string, id: string, raw: unknown) {
  const input = parseInput(updatePartySchema, raw);
  const existing = await getParty(db, businessId, id);
  const { aliases, ...rest } = input;
  try {
    return await db.party.update({
      where: { businessId_id: { businessId, id } },
      data: {
        ...rest,
        ...(aliases && { aliases: normalizeAliases([rest.name ?? existing.name, ...aliases]) }),
      },
    });
  } catch (error) {
    conflict(error, `Party "${input.name}" already exists`);
  }
}

// ───────────── Deletes (only when never used) ─────────────

function inUse(what: string, alternative: string): never {
  throw new AppError(
    'CONFLICT',
    `${what} has transaction history and cannot be deleted. ${alternative}`,
  );
}

export async function deleteGodown(db: Db, businessId: string, id: string): Promise<void> {
  await getGodown(db, businessId, id);
  await db.$transaction(async (tx) => {
    const used =
      (await tx.stockMovement.count({ where: { businessId, godownId: id } })) +
      (await tx.transactionLine.count({
        where: { businessId, OR: [{ godownId: id }, { toGodownId: id }] },
      }));
    if (used > 0) inUse('This godown', 'Mark it inactive instead.');
    await tx.stockBalance.deleteMany({ where: { businessId, godownId: id } });
    await tx.godown.delete({ where: { businessId_id: { businessId, id } } });
  });
}

export async function deleteItem(db: Db, businessId: string, id: string): Promise<void> {
  await getItem(db, businessId, id);
  await db.$transaction(async (tx) => {
    const used =
      (await tx.stockMovement.count({ where: { businessId, itemId: id } })) +
      (await tx.transactionLine.count({ where: { businessId, itemId: id } }));
    if (used > 0) inUse('This item', 'Mark it inactive instead.');
    await tx.stockBalance.deleteMany({ where: { businessId, itemId: id } });
    await tx.itemUnit.deleteMany({ where: { businessId, itemId: id } });
    await tx.item.delete({ where: { businessId_id: { businessId, id } } });
  });
}

export async function deleteParty(db: Db, businessId: string, id: string): Promise<void> {
  await getParty(db, businessId, id);
  await db.$transaction(async (tx) => {
    const used =
      (await tx.transaction.count({ where: { businessId, partyId: id } })) +
      (await tx.ledgerEntry.count({ where: { businessId, partyId: id } }));
    if (used > 0) inUse('This party', 'Keep it for the ledger history.');
    await tx.party.delete({ where: { businessId_id: { businessId, id } } });
  });
}
