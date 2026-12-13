import { z } from 'zod';
import { isPermissionLevel, PERMISSION_LEVELS } from './mcp/levels.js';
import type { MailServerSettings, PermissionLevel } from './types.js';

export interface Config {
  publicUrl: URL;
  encryptionKey: Buffer;
  sessionSecret: string;
  allowedEmailDomains: string[];
  /** Exact addresses allowed to sign in; empty means any address that passes the other lists. */
  allowedEmails: string[];
  allowedImapHosts: string[];
  allowedSmtpHosts: string[];
  /** Text shown under the sign-in form in place of the generic provider help. */
  loginHelp: string | null;
  /** Language tag of loginHelp when it differs from the English of the pages, for screen readers. */
  loginHelpLang: string | null;
  allowPrivateHosts: boolean;
  /** Administrator-set server settings per email domain; they replace auto-discovery for those domains. */
  mailPresets: Record<string, MailServerSettings>;
  /** Exact OAuth redirect URIs a client may register; empty means any (open dynamic registration). */
  allowedRedirectUris: string[];
  /** Highest permission level any user may have; a higher stored choice is treated as this level. */
  maxPermissionLevel: PermissionLevel;
  /** Ceilings for single addresses, which take the place of maxPermissionLevel for them. Keys are lowercase. */
  maxPermissionLevels: Map<string, PermissionLevel>;
  defaultSendLimitPerHour: number;
  dataDir: string;
  port: number;
  isProduction: boolean;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const MAX_LOGIN_HELP = 500;

function loginHelp(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (text.length > MAX_LOGIN_HELP) throw new ConfigError(`LOGIN_HELP must be at most ${MAX_LOGIN_HELP} characters`);
  return text;
}

function languageTag(value: string | undefined): string | null {
  const tag = value?.trim();
  if (!tag) return null;
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag)) throw new ConfigError('LOGIN_HELP_LANG must be a language tag such as "fr" or "fr-CH"');
  return tag;
}

/** Sign-in is limited to listed addresses or domains: the instance is not a public service and its pages say so. */
export function isRestricted(config: Pick<Config, 'allowedEmails' | 'allowedEmailDomains'>): boolean {
  return config.allowedEmails.length > 0 || config.allowedEmailDomains.length > 0;
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const security = z.enum(['tls', 'starttls', 'none']);
const port = z.number().int().min(1).max(65535);
const presetsSchema = z.record(
  z.string().min(1),
  z
    .object({
      imapHost: z.string().min(1),
      imapPort: port,
      imapSecurity: security,
      smtpHost: z.string().min(1),
      smtpPort: port,
      smtpSecurity: security,
      autoSavesSent: z.boolean().default(false),
    })
    .strict(),
);

function mailPresets(value: string | undefined): Record<string, MailServerSettings> {
  if (!value?.trim()) return {};
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    throw new ConfigError('MAIL_PRESETS must be valid JSON');
  }
  const parsed = presetsSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ConfigError(`MAIL_PRESETS is invalid at ${issue.path.join('.') || '(root)'}: ${issue.message}`);
  }
  return Object.fromEntries(Object.entries(parsed.data).map(([domain, settings]) => [domain.trim().toLowerCase(), settings]));
}

function positiveInt(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new ConfigError(`${name} must be a positive integer`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const nodeEnv = env.NODE_ENV ?? 'production';
  const isProduction = nodeEnv !== 'development' && nodeEnv !== 'test';

  if (!env.PUBLIC_URL) throw new ConfigError('PUBLIC_URL is required');
  let publicUrl: URL;
  try {
    publicUrl = new URL(env.PUBLIC_URL);
  } catch {
    throw new ConfigError('PUBLIC_URL must be a valid URL');
  }
  if (publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) {
    throw new ConfigError('PUBLIC_URL must not contain a path (use the origin, e.g. https://mail.example.com)');
  }
  if (isProduction && publicUrl.protocol !== 'https:') {
    throw new ConfigError('PUBLIC_URL must use https:// in production');
  }

  if (!env.ENCRYPTION_KEY) throw new ConfigError('ENCRYPTION_KEY is required (32 random bytes, base64)');
  // Buffer.from skips characters that are not base64, so a damaged key would still decode to some 32 bytes.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(env.ENCRYPTION_KEY.trim())) throw new ConfigError('ENCRYPTION_KEY must be standard base64');
  const encryptionKey = Buffer.from(env.ENCRYPTION_KEY.trim(), 'base64');
  if (encryptionKey.length !== 32) throw new ConfigError('ENCRYPTION_KEY must decode to exactly 32 bytes');

  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    throw new ConfigError('SESSION_SECRET is required (at least 32 characters)');
  }

  const allowedEmailDomains = list(env.ALLOWED_EMAIL_DOMAINS);
  const allowedImapHosts = list(env.ALLOWED_IMAP_HOSTS);
  if (allowedEmailDomains.length === 0 && allowedImapHosts.length === 0) {
    throw new ConfigError(
      'Set ALLOWED_EMAIL_DOMAINS or ALLOWED_IMAP_HOSTS (ALLOWED_IMAP_HOSTS=* allows any public mail server)',
    );
  }

  // Not lowercased like the other lists: URI paths are case-sensitive and are compared exactly.
  const allowedRedirectUris = (env.ALLOWED_REDIRECT_URIS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const uri of allowedRedirectUris) {
    if (!URL.canParse(uri)) throw new ConfigError(`ALLOWED_REDIRECT_URIS contains an invalid URL: ${uri}`);
  }

  const maxPermissionLevel = env.MAX_PERMISSION_LEVEL?.trim().toLowerCase() || 'full';
  if (!isPermissionLevel(maxPermissionLevel)) {
    throw new ConfigError(`MAX_PERMISSION_LEVEL must be one of: ${PERMISSION_LEVELS.join(', ')}`);
  }

  return {
    publicUrl,
    encryptionKey,
    sessionSecret: env.SESSION_SECRET,
    allowedEmailDomains,
    allowedEmails: list(env.ALLOWED_EMAILS),
    allowedImapHosts,
    allowedSmtpHosts: list(env.ALLOWED_SMTP_HOSTS),
    loginHelp: loginHelp(env.LOGIN_HELP),
    loginHelpLang: languageTag(env.LOGIN_HELP_LANG),
    allowPrivateHosts: env.ALLOW_PRIVATE_HOSTS === 'true',
    mailPresets: mailPresets(env.MAIL_PRESETS),
    allowedRedirectUris,
    maxPermissionLevel,
    maxPermissionLevels: permissionLevels(env.MAX_PERMISSION_LEVELS),
    defaultSendLimitPerHour: positiveInt('DEFAULT_SEND_LIMIT_PER_HOUR', env.DEFAULT_SEND_LIMIT_PER_HOUR, 20),
    dataDir: env.DATA_DIR || '/data',
    port: positiveInt('PORT', env.PORT, 3000),
    isProduction,
  };
}

/** Parses "alice@x.org:full,bob@x.org:read". */
function permissionLevels(value: string | undefined): Map<string, PermissionLevel> {
  const levels = new Map<string, PermissionLevel>();
  for (const entry of list(value)) {
    const at = entry.lastIndexOf(':');
    const email = entry.slice(0, at);
    const level = entry.slice(at + 1);
    if (at < 1 || !email.includes('@') || !isPermissionLevel(level)) {
      throw new ConfigError('MAX_PERMISSION_LEVELS must be a comma-separated list of address:level, with level read, draft or full');
    }
    levels.set(email, level);
  }
  return levels;
}

/**
 * The highest level this address may use: its own entry in MAX_PERMISSION_LEVELS, else MAX_PERMISSION_LEVEL.
 * It comes from the configuration only, so nothing a signed-in user can do raises it.
 */
export function maxLevelFor(config: Pick<Config, 'maxPermissionLevel' | 'maxPermissionLevels'>, email: string): PermissionLevel {
  return config.maxPermissionLevels.get(email.trim().toLowerCase()) ?? config.maxPermissionLevel;
}

export function mcpUrl(config: Config): URL {
  return new URL('/mcp', config.publicUrl);
}

export function signInUrl(config: Config): string {
  return new URL('/login', config.publicUrl).href;
}
