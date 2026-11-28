import { idSchema, itemListQuerySchema, partyListQuerySchema } from '@boltabiz/shared';
import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf, requireRole } from '../../middleware/auth.js';
import { godownDto, itemDto, partyDto, unitDto } from './catalog.dto.js';
import * as catalog from './catalog.service.js';

const ownerOnly = requireRole('OWNER');
const idParam = (raw: unknown) => parseInput(idSchema, raw);

/** Units, godowns, products (with unit conversions) and parties. All business-scoped. */
export function catalogRouter(db: Db): Router {
  const router = Router();
  const biz = (res: Parameters<typeof actorOf>[0]) => actorOf(res).businessId;

  // Units
  router.get('/units', async (_req, res) => {
    res.json({ data: (await catalog.listUnits(db, biz(res))).map(unitDto) });
  });
  router.post('/units', ownerOnly, async (req, res) => {
    res.status(201).json({ data: unitDto(await catalog.createUnit(db, biz(res), req.body)) });
  });

  // Godowns
  router.get('/godowns', async (_req, res) => {
    res.json({ data: (await catalog.listGodowns(db, biz(res))).map(godownDto) });
  });
  router.get('/godowns/:id', async (req, res) => {
    res.json({ data: godownDto(await catalog.getGodown(db, biz(res), idParam(req.params.id))) });
  });
  router.post('/godowns', ownerOnly, async (req, res) => {
    res.status(201).json({ data: godownDto(await catalog.createGodown(db, biz(res), req.body)) });
  });
  router.patch('/godowns/:id', ownerOnly, async (req, res) => {
    const godown = await catalog.updateGodown(db, biz(res), idParam(req.params.id), req.body);
    res.json({ data: godownDto(godown) });
  });
  router.delete('/godowns/:id', ownerOnly, async (req, res) => {
    await catalog.deleteGodown(db, biz(res), idParam(req.params.id));
    res.status(204).end();
  });

  // Products and their product-specific unit conversions
  router.get('/items', async (req, res) => {
    const query = parseInput(itemListQuerySchema, req.query);
    res.json({ data: (await catalog.listItems(db, biz(res), query)).map(itemDto) });
  });
  router.get('/items/:id', async (req, res) => {
    res.json({ data: itemDto(await catalog.getItem(db, biz(res), idParam(req.params.id))) });
  });
  router.post('/items', ownerOnly, async (req, res) => {
    const created = await catalog.createItem(db, biz(res), req.body);
    res.status(201).json({ data: itemDto(await catalog.getItem(db, biz(res), created.id)) });
  });
  router.patch('/items/:id', ownerOnly, async (req, res) => {
    res.json({
      data: itemDto(await catalog.updateItem(db, biz(res), idParam(req.params.id), req.body)),
    });
  });
  router.post('/items/:id/units', ownerOnly, async (req, res) => {
    const item = await catalog.addItemUnit(db, biz(res), idParam(req.params.id), req.body);
    res.status(201).json({ data: itemDto(item) });
  });
  router.patch('/items/:id/units/:sizeId', ownerOnly, async (req, res) => {
    const item = await catalog.updateItemUnit(
      db,
      biz(res),
      idParam(req.params.id),
      idParam(req.params.sizeId),
      req.body,
    );
    res.json({ data: itemDto(item) });
  });
  router.delete('/items/:id', ownerOnly, async (req, res) => {
    await catalog.deleteItem(db, biz(res), idParam(req.params.id));
    res.status(204).end();
  });

  // Customers and suppliers (staff may add parties at the counter)
  router.get('/parties', async (req, res) => {
    const query = parseInput(partyListQuerySchema, req.query);
    res.json({ data: (await catalog.listParties(db, biz(res), query)).map(partyDto) });
  });
  router.get('/parties/:id', async (req, res) => {
    res.json({ data: partyDto(await catalog.getParty(db, biz(res), idParam(req.params.id))) });
  });
  router.post('/parties', async (req, res) => {
    res.status(201).json({ data: partyDto(await catalog.createParty(db, biz(res), req.body)) });
  });
  router.patch('/parties/:id', async (req, res) => {
    res.json({
      data: partyDto(await catalog.updateParty(db, biz(res), idParam(req.params.id), req.body)),
    });
  });
  router.delete('/parties/:id', ownerOnly, async (req, res) => {
    await catalog.deleteParty(db, biz(res), idParam(req.params.id));
    res.status(204).end();
  });

  return router;
}
