import { Router } from 'express';
import type { Db } from '../../lib/prisma.js';
import { actorOf, requireRole } from '../../middleware/auth.js';
import { addMember, listMembers, resetMemberPassword } from './team.service.js';

/** Team management for the owner: who can sign in, with which role. */
export function teamRouter(db: Db): Router {
  const router = Router();
  router.use(requireRole('OWNER'));
  router.get('/', async (_req, res) => {
    res.json({ data: await listMembers(db, actorOf(res).businessId) });
  });
  router.post('/', async (req, res) => {
    res.status(201).json({ data: await addMember(db, actorOf(res), req.body) });
  });
  router.post('/:userId/password', async (req, res) => {
    await resetMemberPassword(db, actorOf(res), req.params.userId, req.body);
    res.status(204).end();
  });
  return router;
}
