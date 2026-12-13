import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, mcpUrl, signInUrl, maxLevelFor } from '../../src/config.js';
import { TEST_KEY, testEnv } from '../helpers/config.js';

describe('loadConfig', () => {
  it('loads a valid environment with defaults', () => {
    const c = loadConfig(testEnv());
    expect(c.publicUrl.href).toBe('http://localhost:3000/');
    expect(c.encryptionKey.equals(TEST_KEY)).toBe(true);
    expect(c.allowedImapHosts).toEqual(['*']);
    expect(c.allowedEmailDomains).toEqual([]);
    expect(c.allowedEmails).toEqual([]);
    expect(c.allowPrivateHosts).toBe(false);
    expect(c.defaultSendLimitPerHour).toBe(20);
    expect(c.maxPermissionLevel).toBe('full');
    expect(c.dataDir).toBe('/data');
    expect(c.port).toBe(3000);
    expect(c.isProduction).toBe(false);
  });

  it('parses comma lists, lowercases and trims them', () => {
    const c = loadConfig(testEnv({ ALLOWED_IMAP_HOSTS: undefined, ALLOWED_EMAIL_DOMAINS: ' Example.com, b.org ,' }));
    expect(c.allowedEmailDomains).toEqual(['example.com', 'b.org']);
  });

  it('rejects an ENCRYPTION_KEY that is not clean base64, even if it would decode to 32 bytes', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    expect(() => loadConfig(testEnv({ ENCRYPTION_KEY: `${key.slice(0, 10)} !${key.slice(10)}` }))).toThrow(/base64/);
    expect(() => loadConfig(testEnv({ ENCRYPTION_KEY: key.replace(/\+|\//g, '-') + '*' }))).toThrow(/base64/);
    expect(loadConfig(testEnv({ ENCRYPTION_KEY: ` ${key}\n` })).encryptionKey).toHaveLength(32);
  });

  it('reads per-address ceilings, which replace the instance ceiling for those addresses only', () => {
    const config = loadConfig(testEnv({ MAX_PERMISSION_LEVEL: 'draft', MAX_PERMISSION_LEVELS: ' Alice@X.org:full , bob@x.org:read ' }));
    expect(maxLevelFor(config, 'alice@x.org')).toBe('full');
    expect(maxLevelFor(config, ' ALICE@x.org ')).toBe('full');
    expect(maxLevelFor(config, 'bob@x.org')).toBe('read');
    expect(maxLevelFor(config, 'carol@x.org')).toBe('draft');
  });

  it.each(['alice@x.org', 'alice@x.org:admin', ':full', 'alice:full', 'alice@x.org=full'])(
    'rejects a malformed MAX_PERMISSION_LEVELS entry: %s',
    (value) => {
      expect(() => loadConfig(testEnv({ MAX_PERMISSION_LEVELS: value }))).toThrow(/MAX_PERMISSION_LEVELS/);
    },
  );

  it('reads MAX_PERMISSION_LEVEL and rejects unknown levels', () => {
    expect(loadConfig(testEnv({ MAX_PERMISSION_LEVEL: ' Draft ' })).maxPermissionLevel).toBe('draft');
    expect(() => loadConfig(testEnv({ MAX_PERMISSION_LEVEL: 'admin' }))).toThrow(/MAX_PERMISSION_LEVEL/);
  });

  it('reads ALLOWED_REDIRECT_URIS without changing case and rejects invalid URLs', () => {
    expect(loadConfig(testEnv()).allowedRedirectUris).toEqual([]);
    const c = loadConfig(testEnv({ ALLOWED_REDIRECT_URIS: ' https://App.example/Callback , https://b.example/cb,' }));
    expect(c.allowedRedirectUris).toEqual(['https://App.example/Callback', 'https://b.example/cb']);
    expect(() => loadConfig(testEnv({ ALLOWED_REDIRECT_URIS: 'not a url' }))).toThrow(/ALLOWED_REDIRECT_URIS/);
  });

  it('reads MAIL_PRESETS, lowercases domains and defaults autoSavesSent', () => {
    expect(loadConfig(testEnv()).mailPresets).toEqual({});
    const preset = { imapHost: 'mail.x.net', imapPort: 993, imapSecurity: 'tls', smtpHost: 'mail.x.net', smtpPort: 587, smtpSecurity: 'starttls' };
    const c = loadConfig(testEnv({ MAIL_PRESETS: JSON.stringify({ 'Example.COM': preset }) }));
    expect(c.mailPresets).toEqual({ 'example.com': { ...preset, autoSavesSent: false } });
  });

  it('rejects malformed MAIL_PRESETS', () => {
    const preset = { imapHost: 'mail.x.net', imapPort: 993, imapSecurity: 'tls', smtpHost: 'mail.x.net', smtpPort: 587, smtpSecurity: 'starttls' };
    expect(() => loadConfig(testEnv({ MAIL_PRESETS: '{oops' }))).toThrow(/valid JSON/);
    expect(() => loadConfig(testEnv({ MAIL_PRESETS: JSON.stringify({ 'x.org': { ...preset, imapPort: 70000 } }) }))).toThrow(/x\.org\.imapPort/);
    expect(() => loadConfig(testEnv({ MAIL_PRESETS: JSON.stringify({ 'x.org': { ...preset, smtpSecurity: 'ssl' } }) }))).toThrow(/MAIL_PRESETS/);
    expect(() => loadConfig(testEnv({ MAIL_PRESETS: JSON.stringify({ 'x.org': { ...preset, imapHsot: 'typo' } }) }))).toThrow(/MAIL_PRESETS/);
  });

  it('requires PUBLIC_URL', () => {
    expect(() => loadConfig(testEnv({ PUBLIC_URL: undefined }))).toThrow(ConfigError);
  });

  it('rejects http PUBLIC_URL in production but allows it in development', () => {
    expect(() => loadConfig(testEnv({ NODE_ENV: 'production' }))).toThrow(/https/);
    expect(loadConfig(testEnv({ NODE_ENV: 'development' })).isProduction).toBe(false);
    expect(loadConfig(testEnv({ NODE_ENV: 'production', PUBLIC_URL: 'https://mail.example.com' })).isProduction).toBe(true);
  });

  it('rejects a PUBLIC_URL with a path', () => {
    expect(() => loadConfig(testEnv({ PUBLIC_URL: 'http://localhost:3000/mail' }))).toThrow(/path/);
  });

  it('rejects an encryption key that is not 32 bytes', () => {
    expect(() => loadConfig(testEnv({ ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') }))).toThrow(/32 bytes/);
    expect(() => loadConfig(testEnv({ ENCRYPTION_KEY: undefined }))).toThrow(ConfigError);
  });

  it('requires a session secret of at least 32 chars', () => {
    expect(() => loadConfig(testEnv({ SESSION_SECRET: 'short' }))).toThrow(/SESSION_SECRET/);
  });

  it('requires an allowlist', () => {
    expect(() => loadConfig(testEnv({ ALLOWED_IMAP_HOSTS: undefined }))).toThrow(/ALLOWED_/);
  });

  it('parses ALLOW_PRIVATE_HOSTS, limits and port', () => {
    const c = loadConfig(testEnv({ ALLOW_PRIVATE_HOSTS: 'true', DEFAULT_SEND_LIMIT_PER_HOUR: '5', PORT: '8080', DATA_DIR: './data' }));
    expect(c.allowPrivateHosts).toBe(true);
    expect(c.defaultSendLimitPerHour).toBe(5);
    expect(c.port).toBe(8080);
    expect(c.dataDir).toBe('./data');
    expect(() => loadConfig(testEnv({ DEFAULT_SEND_LIMIT_PER_HOUR: '0' }))).toThrow(/positive integer/);
  });

  it('builds the MCP and sign-in URLs', () => {
    const c = loadConfig(testEnv({ NODE_ENV: 'production', PUBLIC_URL: 'https://mail.example.com/' }));
    expect(mcpUrl(c).href).toBe('https://mail.example.com/mcp');
    expect(signInUrl(c)).toBe('https://mail.example.com/login');
  });
});
