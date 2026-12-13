import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import session from 'express-session';
import type { LoginDeps } from './auth/login.js';
import type { SqliteOAuthProvider } from './auth/oauth-provider.js';
import { SqliteSessionStore } from './auth/session.js';
import { isRestricted, mcpUrl, type Config } from './config.js';
import type { Db } from './db/index.js';
import type { User } from './db/users.js';
import type { PinnedAddresses } from './guard.js';
import { log } from './log.js';
import type { MailPool } from './mail/pool.js';
import type { SmtpFactory } from './mail/smtp.js';
import { mcpRouter } from './mcp/http.js';
import { consentRouter } from './web/consent.js';
import { webRouter } from './web/routes.js';

export interface AppDeps {
  config: Config;
  db: Db;
  pool: MailPool;
  provider: SqliteOAuthProvider;
  smtpFactory: SmtpFactory;
  discover: LoginDeps['discover'];
  verifyImap: LoginDeps['verifyImap'];
  guard: LoginDeps['guard'];
  /** Re-checks a stored user's mail settings before SMTP connections (IMAP is guarded by the pool). */
  mailGuard?: (user: User) => Promise<PinnedAddresses | void>;
}

const VIEWS_DIR = fileURLToPath(new URL('../views', import.meta.url));

const requestId: RequestHandler = (_req, res, next) => {
  res.locals.requestId = randomUUID();
  res.setHeader('X-Request-Id', res.locals.requestId);
  next();
};

const noFraming: RequestHandler = (_req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  next();
};

function clientErrorStatus(err: unknown): number | undefined {
  const e = err as { status?: unknown; statusCode?: unknown } | null;
  for (const value of [e?.status, e?.statusCode]) {
    if (typeof value === 'number' && value >= 400 && value <= 499) return value;
  }
  return undefined;
}

// Express recognises error handlers by their four-argument arity, so `_next` must stay.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  log('error', 'request failed', {
    requestId: res.locals.requestId,
    path: req.path,
    error: err instanceof Error ? err.message : String(err),
  });
  if (res.headersSent) return;
  const status = clientErrorStatus(err);
  if (status) {
    res.status(status).render('error', { title: 'Request rejected', message: 'The request could not be processed.' });
    return;
  }
  res.status(500).render('error', { title: 'Something went wrong', message: `Request id: ${res.locals.requestId}` });
};

/**
 * Express matches routes without regard to case, so /MCP reaches the /mcp handler. A reverse proxy that restricts
 * /mcp by path compares case-sensitively and would let /MCP through. Every route here is lowercase, so any other
 * spelling is answered as not found before routing. A router-level setting would not cover the OAuth routes,
 * which the MCP SDK mounts on its own router.
 */
const lowercasePathsOnly: express.RequestHandler = (req, res, next) => {
  if (req.path === req.path.toLowerCase()) return next();
  res.status(404).render('error', { title: 'Not found', message: 'This page does not exist.' });
};

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', VIEWS_DIR);
  // Read by the sign-in page: a restricted instance presents itself as private and shows the administrator's help text.
  app.locals.restricted = isRestricted(deps.config);
  app.locals.loginHelp = deps.config.loginHelp;
  app.locals.loginHelpLang = deps.config.loginHelpLang;

  app.use(requestId);
  app.use(noFraming);
  app.use(lowercasePathsOnly);
  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    mcpAuthRouter({
      provider: deps.provider,
      issuerUrl: new URL(deps.config.publicUrl.origin),
      resourceServerUrl: mcpUrl(deps.config),
      resourceName: 'IMAP Connector',
    }),
  );

  app.use(mcpRouter(deps));

  app.use(
    session({
      store: new SqliteSessionStore(deps.db),
      secret: deps.config.sessionSecret,
      name: 'imc.sid',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, secure: deps.config.isProduction, sameSite: 'lax', maxAge: 7 * 24 * 60 * 60 * 1000 },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(webRouter(deps));
  app.use(consentRouter(deps));
  app.use((_req, res) => {
    res.status(404).render('error', { title: 'Not found', message: 'This page does not exist.' });
  });
  app.use(errorHandler);
  return app;
}
