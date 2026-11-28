import { movementListQuerySchema, stockQuerySchema } from '@boltabiz/shared';
import { Router } from 'express';
import { z } from 'zod';
import { dec, sum } from '../../domain/decimal.js';
import {
  buildItemUnitFactors,
  fromBaseQuantity,
  isPackageUnit,
  wholePackages,
} from '../../domain/units.js';
import { decodeCursor, toPage } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { qty } from '../catalog/catalog.dto.js';

const movementCursor = z.object({ t: z.iso.datetime(), id: z.string() });

/** Read-only inventory views. Stock only changes through the posting service. */
export function inventoryRouter(db: Db): Router {
  const router = Router();

  /** Stock per product, split by godown, shown in base units and every configured unit. */
  router.get('/stock', async (req, res) => {
    const { businessId } = actorOf(res);
    const query = parseInput(stockQuerySchema, req.query);
    const balances = await db.stockBalance.findMany({
      where: {
        businessId,
        ...(query.godownId && { godownId: query.godownId }),
        ...(query.itemId && { itemId: query.itemId }),
      },
      include: {
        godown: { select: { id: true, code: true, name: true } },
        item: { include: { units: { include: { unit: true } }, baseUnit: true } },
      },
      orderBy: [{ item: { name: 'asc' } }, { godown: { code: 'asc' } }],
    });

    const byItem = new Map<string, typeof balances>();
    for (const b of balances) {
      if (!b.item.isActive && dec(b.quantity).isZero()) continue;
      byItem.set(b.itemId, [...(byItem.get(b.itemId) ?? []), b]);
    }

    const data = [...byItem.values()].map((rows) => {
      const item = rows[0]!.item;
      const factors = buildItemUnitFactors(item);
      // One entry per unit, at its default size (retired sizes and extra sizes are not stock
      // units). Bags are also given whole: 690 kg of 40 kg bori → 17 bori + 10 kg.
      const units = [...factors.factors.entries()]
        .filter(([unitId]) => unitId !== item.baseUnitId)
        .map(([unitId, size]) => ({
          unit: item.units.find((u) => u.unitId === unitId)!.unit,
          size,
        }))
        .sort((a, b) => a.size.cmp(b.size));
      const inUnits = (base: string) =>
        units.map(({ unit, size }) => ({
          unit: unit.code,
          quantity: qty(fromBaseQuantity(factors, base, unit.id)),
          packages: isPackageUnit(unit) ? wholePackages(base, size, item.baseUnit.code) : null,
        }));
      const total = qty(sum(rows.map((r) => dec(r.quantity))));
      return {
        item: { id: item.id, name: item.name, nameHi: item.nameHi, isActive: item.isActive },
        baseUnit: item.baseUnit.code,
        totalBase: total,
        totalInUnits: inUnits(total),
        godowns: rows.map((r) => ({
          godown: r.godown,
          quantityBase: qty(r.quantity),
          inUnits: inUnits(qty(r.quantity)),
          isNegative: dec(r.quantity).lt(0),
        })),
      };
    });
    res.json({ data });
  });

  /** Stock card: movements newest first, each linked to its transaction. */
  router.get('/movements', async (req, res) => {
    const { businessId } = actorOf(res);
    const query = parseInput(movementListQuerySchema, req.query);
    const cursor = query.cursor ? decodeCursor(movementCursor, query.cursor) : null;
    const rows = await db.stockMovement.findMany({
      where: {
        businessId,
        ...(query.itemId && { itemId: query.itemId }),
        ...(query.godownId && { godownId: query.godownId }),
        ...((query.from || query.to) && {
          occurredAt: {
            ...(query.from && { gte: query.from }),
            ...(query.to && { lte: query.to }),
          },
        }),
        ...(cursor && {
          OR: [
            { occurredAt: { lt: new Date(cursor.t) } },
            { occurredAt: new Date(cursor.t), id: { lt: cursor.id } },
          ],
        }),
      },
      include: {
        item: { select: { id: true, name: true, baseUnit: { select: { code: true } } } },
        godown: { select: { id: true, code: true, name: true } },
        transaction: {
          select: {
            id: true,
            voucherNo: true,
            type: true,
            status: true,
            party: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = toPage(rows, query.limit, (last) => ({
      t: last.occurredAt.toISOString(),
      id: last.id,
    }));
    res.json({
      data: page.data.map((m) => ({
        id: m.id,
        type: m.type,
        occurredAt: m.occurredAt.toISOString(),
        item: { id: m.item.id, name: m.item.name },
        baseUnit: m.item.baseUnit.code,
        godown: m.godown,
        quantityBase: qty(m.quantityBase),
        transaction: m.transaction,
      })),
      nextCursor: page.nextCursor,
    });
  });

  return router;
}
