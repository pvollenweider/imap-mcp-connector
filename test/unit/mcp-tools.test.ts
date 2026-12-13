import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { setPermissionLevel } from '../../src/db/users.js';
import { MailPool } from '../../src/mail/pool.js';
import { defaultSmtpFactory } from '../../src/mail/smtp.js';
import { allows, effectiveLevel } from '../../src/mcp/levels.js';
import { registerTools } from '../../src/mcp/tools.js';
import { TEST_KEY, testConfig } from '../helpers/config.js';
import { createTestUser, testDb } from '../helpers/db.js';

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
