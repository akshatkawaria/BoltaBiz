import { type transactionListQuerySchema } from '@boltabiz/shared';
import { z } from 'zod';
import type { Prisma, TransactionType } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import { decodeCursor, toPage } from '../../lib/http.js';
import type { Db } from '../../lib/prisma.js';
import {
  transactionDetailDto,
  transactionDetailInclude,
  transactionListDto,
  transactionListInclude,
} from './transactions.dto.js';

export async function getTransaction(db: Db, businessId: string, id: string) {
  const txn = await db.transaction.findUnique({
    where: { businessId_id: { businessId, id } },
    include: transactionDetailInclude,
  });
  if (!txn) throw new AppError('NOT_FOUND', 'Transaction not found');
  return transactionDetailDto(txn);
}

const voucherCursor = z.object({ v: z.number().int().positive() });

/** Newest first, by voucher number (monotonic per business). */
export async function listTransactions(
  db: Db,
  businessId: string,
  query: z.output<typeof transactionListQuerySchema>,
  types?: readonly TransactionType[],
) {
  if (query.type && types && !types.includes(query.type)) {
    return { data: [], nextCursor: null };
  }
  const where: Prisma.TransactionWhereInput = {
    businessId,
    ...(query.type ? { type: query.type } : types && { type: { in: [...types] } }),
    ...(query.status && { status: query.status }),
    ...(query.partyId && { partyId: query.partyId }),
    ...((query.from || query.to) && {
      occurredAt: { ...(query.from && { gte: query.from }), ...(query.to && { lte: query.to }) },
    }),
    ...((query.itemId || query.godownId) && {
      lines: {
        some: {
          ...(query.itemId && { itemId: query.itemId }),
          ...(query.godownId && {
            OR: [{ godownId: query.godownId }, { toGodownId: query.godownId }],
          }),
        },
      },
    }),
    ...(query.cursor && { voucherNo: { lt: decodeCursor(voucherCursor, query.cursor).v } }),
  };
  const rows = await db.transaction.findMany({
    where,
    include: transactionListInclude,
    orderBy: { voucherNo: 'desc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit, (last) => ({ v: last.voucherNo }));
  return { data: page.data.map(transactionListDto), nextCursor: page.nextCursor };
}
