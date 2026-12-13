import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { Router } from 'express';
import type { AppDeps } from '../app.js';
import { mcpUrl, maxLevelFor } from '../config.js';
import { findUserById } from '../db/users.js';
import { isAllowedEmail } from '../guard.js';
import { effectiveLevel } from './levels.js';
import { buildMcpServer } from './server.js';

/** The largest legitimate call is a 100,000 character body, at most four bytes per character plus its envelope. */
const MAX_BODY = '512kb';
/** Each call of a batch is queued on the user's mail connection; a client has no use for more at once. */
const MAX_BATCH = 20;

export function mcpRouter(deps: AppDeps): Router {
  const router = Router();
  const auth = requireBearerAuth({
    verifier: deps.provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl(deps.config)),
  });

  router.post('/mcp', auth, express.json({ limit: MAX_BODY }), async (req, res) => {
    if (Array.isArray(req.body) && req.body.length > MAX_BATCH) {
      res.status(400).json({ jsonrpc: '2.0', error: { code: -32600, message: `A batch may hold at most ${MAX_BATCH} requests` }, id: null });
      return;
    }
    const userId = Number(req.auth?.extra?.userId);
    const user = findUserById(deps.db, userId);
    if (!user) {
      res.status(401).json({ error: 'invalid_token', error_description: 'Account no longer exists' });
      return;
    }
    // The mail guard only runs when a new mail connection opens, and a cached one can stay open while it is in
    // use. Checking here makes removing an address from ALLOWED_EMAILS take effect on the very next request.
    if (!isAllowedEmail(deps.config, user.email)) {
      res.status(403).json({ error: 'access_denied', error_description: 'This email address is not allowed on this instance' });
      return;
    }
    const server = buildMcpServer(
      { db: deps.db, config: deps.config, pool: deps.pool, smtpFactory: deps.smtpFactory, mailGuard: deps.mailGuard, userId },
      effectiveLevel(user.permissionLevel, maxLevelFor(deps.config, user.email)),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  router.all('/mcp', auth, (_req, res) => {
    res.status(405).set('Allow', 'POST').json({ error: 'Method not allowed' });
  });

  return router;
}
