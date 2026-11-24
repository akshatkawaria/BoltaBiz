import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { actorOf } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { interpretVoiceCommand, type VoiceDeps } from './voice.service.js';

export function voiceRouter(db: Db, deps: VoiceDeps, perMinute: number): Router {
  const router = Router();
  router.post(
    '/interpret',
    // AI calls cost money and quota: limit per signed-in user.
    rateLimit({ windowMs: 60_000, max: perMinute, key: (_req, res) => actorOf(res).userId }),
    async (req, res) => {
      res.json({ data: await interpretVoiceCommand(db, actorOf(res), deps, req.body) });
    },
  );
  return router;
}
