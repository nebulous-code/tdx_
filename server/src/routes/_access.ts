// Shared route guard: resolve access and reply 404 (invisible) / 403 (read-only)
// when the action isn't permitted. Returns true if it replied (caller should stop).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type Action, type ResourceType, accessLevel, denyStatus } from '../authz.js';
import { IgnoredPathError } from '../ignore-rules.js';
import { HiddenNoteError } from '../services/notes.js';

export async function denyAccess(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  type: ResourceType,
  id: string,
  action: Action,
): Promise<boolean> {
  const status = denyStatus(await accessLevel(app.db, request.user!, type, id), action);
  if (status) {
    reply.code(status).send({ error: status === 404 ? 'not found' : 'forbidden' });
    return true;
  }
  return false;
}

// A change the owner's ignore rules stand in the way of (docs/IGNORE_RULES.md): replies 409 with
// the reason and returns true, or returns false for any other error, for the caller to rethrow.
export function refusedByRules(reply: FastifyReply, err: unknown): boolean {
  if (!(err instanceof IgnoredPathError) && !(err instanceof HiddenNoteError)) return false;
  reply.code(409).send({ error: err.message });
  return true;
}

export const ifMatchOf = (request: FastifyRequest): string | undefined => {
  const h = request.headers['if-match'];
  return typeof h === 'string' ? h : undefined;
};
