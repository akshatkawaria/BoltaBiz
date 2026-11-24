import { idSchema, outstandingQuerySchema, paginationSchema } from '@boltabiz/shared';
import { Router } from 'express';
import { z } from 'zod';
import { dec, sum } from '../../domain/decimal.js';
import { decodeCursor, toPage } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { money, partyDto } from '../catalog/catalog.dto.js';
import { getParty } from '../catalog/catalog.service.js';

const entryCursor = z.object({ t: z.iso.datetime(), id: z.string() });

/** Party ledgers (udhaar) and outstanding balances. Read-only. */
export function ledgerRouter(db: Db): Router {
  const router = Router();

  /** Who owes us and whom we owe, largest first. */
  router.get('/ledger/outstanding', async (req, res) => {
    const { businessId } = actorOf(res);
    const { direction } = parseInput(outstandingQuerySchema, req.query);
    const parties = await db.party.findMany({
      where: {
        businessId,
        balance:
          direction === 'RECEIVABLE' ? { gt: 0 } : direction === 'PAYABLE' ? { lt: 0 } : { not: 0 },
      },
    });
    parties.sort((a, b) => dec(b.balance).abs().cmp(dec(a.balance).abs()));
    const balances = parties.map((p) => dec(p.balance));
    res.json({
      data: {
        totalReceivable: money(sum(balances.filter((b) => b.gt(0)))),
        totalPayable: money(sum(balances.filter((b) => b.lt(0))).abs()),
        parties: parties.map(partyDto),
      },
    });
  });

  /** A party's statement, newest first, with the running balance after each entry. */
  router.get('/parties/:id/ledger', async (req, res) => {
    const { businessId } = actorOf(res);
    const party = await getParty(db, businessId, parseInput(idSchema, req.params.id));
    const query = parseInput(paginationSchema, req.query);
    const cursor = query.cursor ? decodeCursor(entryCursor, query.cursor) : null;
    const rows = await db.ledgerEntry.findMany({
      where: {
        businessId,
        partyId: party.id,
        ...(cursor && {
          OR: [
            { createdAt: { lt: new Date(cursor.t) } },
            { createdAt: new Date(cursor.t), id: { lt: cursor.id } },
          ],
        }),
      },
      include: { transaction: { select: { id: true, voucherNo: true, type: true, status: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const page = toPage(rows, query.limit, (last) => ({
      t: last.createdAt.toISOString(),
      id: last.id,
    }));
    res.json({
      data: {
        party: partyDto(party),
        entries: page.data.map((e) => ({
          id: e.id,
          type: e.type,
          occurredAt: e.occurredAt.toISOString(),
          amount: money(e.amount),
          balanceAfter: money(e.balanceAfter),
          transaction: e.transaction,
        })),
      },
      nextCursor: page.nextCursor,
    });
  });

  return router;
}
