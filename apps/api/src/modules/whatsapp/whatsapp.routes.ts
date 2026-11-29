import { idSchema } from '@boltabiz/shared';
import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { parseInput } from '../../lib/validation.js';
import { actorOf } from '../../middleware/auth.js';
import { recordWhatsapp, setWhatsappPreference, whatsappDraft } from './whatsapp.service.js';

/** WhatsApp reminder preparation (mounted at /udhaar/whatsapp). Never sends anything. */
export function whatsappRouter(db: Db): Router {
  const router = Router();

  router.get('/draft', async (req, res) => {
    res.json({ data: await whatsappDraft(db, actorOf(res).businessId, req.query) });
  });

  router.post('/record', async (req, res) => {
    res.status(201).json({ data: await recordWhatsapp(db, actorOf(res), req.body) });
  });

  router.patch('/parties/:id', async (req, res) => {
    const id = parseInput(idSchema, req.params.id);
    res.json({ data: await setWhatsappPreference(db, actorOf(res), id, req.body) });
  });

  return router;
}
