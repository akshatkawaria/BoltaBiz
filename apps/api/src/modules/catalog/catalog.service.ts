import {
  createGodownSchema,
  createItemSchema,
  createPartySchema,
  createUnitSchema,
} from '@boltabiz/shared';
import { normalizeAliases } from '../../domain/text.js';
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
