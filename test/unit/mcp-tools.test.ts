import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { setPermissionLevel } from '../../src/db/users.js';
import { MailPool } from '../../src/mail/pool.js';
import { defaultSmtpFactory } from '../../src/mail/smtp.js';
import { allows, effectiveLevel } from '../../src/mcp/levels.js';
import { describeError, registerTools } from '../../src/mcp/tools.js';
import { TEST_KEY, testConfig } from '../helpers/config.js';
import { testApp } from '../helpers/app.js';
import { createTestUser, testDb } from '../helpers/db.js';
import { issueAccessToken } from '../helpers/oauth.js';

type Handler = (args: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }>;

describe('allows', () => {
  it('orders read < draft < full', () => {
    expect(allows('read', 'read')).toBe(true);
    expect(allows('read', 'draft')).toBe(false);
    expect(allows('draft', 'read')).toBe(true);
    expect(allows('draft', 'full')).toBe(false);
    expect(allows('full', 'draft')).toBe(true);
    expect(allows('full', 'full')).toBe(true);
  });
});

describe('effectiveLevel', () => {
  it('limits the chosen level to the ceiling', () => {
    expect(effectiveLevel('full', 'draft')).toBe('draft');
    expect(effectiveLevel('full', 'read')).toBe('read');
    expect(effectiveLevel('read', 'draft')).toBe('read');
    expect(effectiveLevel('draft', 'full')).toBe('draft');
  });
});

describe('describeError', () => {
  it('gives the name, code and place of an error, never its message', () => {
    const described = describeError(Object.assign(new Error('550 <bob@x.org> rejected'), { code: 'EWHATEVER' }));
    expect(described).toMatchObject({ errorName: 'Error', errorCode: 'EWHATEVER' });
    expect(described.thrownAt).toMatch(/^at /);
    expect(JSON.stringify(described)).not.toContain('bob@x.org');
  });
});

describe('registerTools', () => {
  it('applies MAX_PERMISSION_LEVEL inside each handler, whatever level is stored or registered', async () => {
    const db = testDb();
    const user = createTestUser(db, { permissionLevel: 'full' });
    const handlers = new Map<string, Handler>();
    const fake = { registerTool: (name: string, _config: unknown, cb: Handler) => handlers.set(name, cb) } as unknown as McpServer;
    const pool = new MailPool({ db, key: TEST_KEY, signInUrl: 'http://localhost:3000/login' });
    const config = testConfig({ MAX_PERMISSION_LEVEL: 'draft' });
    // Registered at 'full' on purpose: the handler itself must still refuse.
    registerTools(fake, { db, config, pool, smtpFactory: defaultSmtpFactory, userId: user.id }, 'full');
    const result = await handlers.get('send_email')!({ to: ['bob@x.org'], subject: 's', body: 'x' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^PERMISSION_DENIED: .*current level is "draft".*administrator/);
    expect(result.content[0].text).not.toContain('/settings');
  });

  it('applies the ceiling of the account, not the one of the instance, inside each handler', async () => {
    const db = testDb();
    const config = testConfig({ MAX_PERMISSION_LEVEL: 'full', MAX_PERMISSION_LEVELS: 'alice@x.org:read' });
    const pool = new MailPool({ db, key: TEST_KEY, signInUrl: 'http://localhost:3000/login' });
    const user = createTestUser(db, { email: 'alice@x.org', permissionLevel: 'full' });
    const handlers = new Map<string, Handler>();
    const fake = { registerTool: (name: string, _config: unknown, cb: Handler) => handlers.set(name, cb) } as unknown as McpServer;
    registerTools(fake, { db, config, pool, smtpFactory: defaultSmtpFactory, userId: user.id }, 'full');
    const result = await handlers.get('create_draft')!({ to: ['bob@x.org'], subject: 's', body: 'x' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^PERMISSION_DENIED: .*current level is "read".*administrator/);
  });

  it('re-checks the permission level inside each handler', async () => {
    const db = testDb();
    const user = createTestUser(db, { permissionLevel: 'draft' });
    const handlers = new Map<string, Handler>();
    const fake = { registerTool: (name: string, _config: unknown, cb: Handler) => handlers.set(name, cb) } as unknown as McpServer;
    const pool = new MailPool({ db, key: TEST_KEY, signInUrl: 'http://localhost:3000/login' });
    registerTools(fake, { db, config: testConfig(), pool, smtpFactory: defaultSmtpFactory, userId: user.id }, 'draft');
    expect([...handlers.keys()].sort()).toEqual(
      ['create_draft', 'get_attachment', 'get_message', 'get_thread', 'list_folders', 'move_messages', 'search_messages', 'set_flags'],
    );

    setPermissionLevel(db, user.id, 'read');
    const result = await handlers.get('create_draft')!({ to: [], subject: 's', body: 'x' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^PERMISSION_DENIED: .*http:\/\/localhost:3000\/settings/);
  });
});

describe('POST /mcp', () => {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

  it('refuses a valid token whose account address is not in ALLOWED_EMAILS', async () => {
    const { app, deps } = testApp({}, { ALLOWED_EMAILS: 'someone-else@x.org' });
    const user = createTestUser(deps.db);
    const token = await issueAccessToken(deps.provider, user.id);
    const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream').send(call);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('access_denied');
  });

  it('refuses a batch of more than 20 requests', async () => {
    const { app, deps } = testApp();
    const token = await issueAccessToken(deps.provider, createTestUser(deps.db).id);
    const batch = Array.from({ length: 21 }, (_, i) => ({ ...call, id: i }));
    const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream').send(batch);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/at most 20/);
  });

  it('serves the same token when the address is listed', async () => {
    const { app, deps } = testApp();
    const user = createTestUser(deps.db);
    const token = await issueAccessToken(deps.provider, user.id);
    const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream').send(call);
    expect(res.status).toBe(200);
  });
});
