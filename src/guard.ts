import { promises as dns } from 'node:dns';
import { isIPv4 } from 'node:net';
import ipaddr from 'ipaddr.js';
import type { Config } from './config.js';
import { serverSettingsOf, type User } from './db/users.js';
import { PRESETS } from './discovery/presets.js';
import type { MailServerSettings, SettingsSource } from './types.js';

export class GuardError extends Error {
  override name = 'GuardError';
}

export type LookupAll = (host: string) => Promise<{ address: string }[]>;

const defaultLookup: LookupAll = (host) => dns.lookup(host, { all: true });

/**
 * A set ALLOWED_EMAILS admits only those exact addresses. A domain allowlist alone lets every mailbox of the
 * domain create an account, which is too wide when the instance is meant for some of its users only.
 */
export function isAllowedEmail(config: Config, email: string): boolean {
  return config.allowedEmails.length === 0 || config.allowedEmails.includes(email.trim().toLowerCase());
}

/** Whether the address itself may sign in: the address list and the domain list, before any mail server is known. */
export function isAllowedSender(config: Config, email: string): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  const domains = config.allowedEmailDomains;
  return isAllowedEmail(config, email) && (domains.length === 0 || domains.includes(domain));
}

/**
 * Both allowlists must pass: a set ALLOWED_EMAIL_DOMAINS restricts who may sign in, and a set
 * ALLOWED_IMAP_HOSTS (other than "*") restricts which servers they may use. An empty list does not restrict.
 */
export function isAllowed(config: Config, email: string, imapHost: string): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  const host = imapHost.toLowerCase();
  const domains = config.allowedEmailDomains;
  const hosts = config.allowedImapHosts;
  const domainOk = domains.length === 0 || domains.includes(domain);
  const hostOk = hosts.length === 0 || hosts.includes('*') || hosts.includes(host);
  return domainOk && hostOk;
}

/**
 * The outgoing server receives the mailbox password on every send, and a signed-in user can change it in the
 * settings page. A set ALLOWED_SMTP_HOSTS limits it to the listed hosts; an empty list does not restrict.
 */
export function isAllowedSmtpHost(config: Config, smtpHost: string): boolean {
  return config.allowedSmtpHosts.length === 0 || config.allowedSmtpHosts.includes(smtpHost.trim().toLowerCase());
}

/** True when ALLOWED_IMAP_HOSTS names this host; the "*" wildcard does not count. */
export function isListedImapHost(config: Config, imapHost: string): boolean {
  return config.allowedImapHosts.includes(imapHost.toLowerCase());
}

/**
 * Whether an account's stored IMAP server may receive the account owner's password. Discovered settings come from
 * the domain itself. Hand-entered ones are trusted only for servers the administrator listed by name: otherwise
 * whoever signs in first with an address decides where its real owner's password is sent. Legacy accounts (created
 * before the source was recorded) are trusted here only when they match a built-in preset or a listed server.
 */
export function isTrustedServer(config: Config, email: string, imapHost: string, source: SettingsSource): boolean {
  if (source === 'discovered' || isListedImapHost(config, imapHost)) return true;
  if (source === 'manual') return false;
  const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
  return Object.hasOwn(PRESETS, domain) && PRESETS[domain].imapHost === imapHost.toLowerCase();
}

const IPV4_COMPATIBLE = ipaddr.parse('::');

export function isPublicAddress(addr: string): boolean {
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(addr);
  } catch {
    return false;
  }
  if (parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress()) {
    parsed = (parsed as ipaddr.IPv6).toIPv4Address();
  }
  // IPv4-compatible addresses (::a.b.c.d, deprecated by RFC 4291) are classified as unicast by ipaddr.js whatever
  // IPv4 address they embed, loopback and link-local included. Nothing legitimate is served there.
  if (parsed.kind() === 'ipv6' && parsed.match(IPV4_COMPATIBLE, 96)) return false;
  return parsed.range() === 'unicast';
}

/** One text for a name that does not resolve and for one that resolves to a private address: the difference would let a visitor map internal names. */
const unusableHost = (host: string) => `${host} cannot be used: it does not resolve to a public address.`;

/** Resolves a host, requires every address to be public, and returns the one to connect to (IPv4 preferred). */
async function vetPublicHost(host: string, lookup: LookupAll): Promise<string> {
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new GuardError(unusableHost(host));
  }
  if (addresses.length === 0 || addresses.some((a) => !isPublicAddress(a.address))) {
    throw new GuardError(unusableHost(host));
  }
  return (addresses.find((a) => isIPv4(a.address)) ?? addresses[0]).address;
}

/**
 * Addresses the guard vetted. Connections must use these instead of resolving the hostname again: a second DNS
 * answer could point somewhere private (DNS rebinding). Empty when private hosts are allowed and nothing was checked.
 */
export interface PinnedAddresses {
  imap?: string;
  smtp?: string;
}

export async function guardMailSettings(
  config: Config,
  email: string,
  settings: MailServerSettings,
  lookup: LookupAll = defaultLookup,
): Promise<PinnedAddresses> {
  if (!isAllowedEmail(config, email)) {
    throw new GuardError('This email address is not allowed on this instance. Ask the administrator.');
  }
  if (!isAllowed(config, email, settings.imapHost)) {
    throw new GuardError('This mail server is not allowed on this instance. Ask the administrator.');
  }
  if (!isAllowedSmtpHost(config, settings.smtpHost)) {
    throw new GuardError('This outgoing mail server is not allowed on this instance. Ask the administrator.');
  }
  if (config.allowPrivateHosts) return {};
  if (settings.imapSecurity === 'none' || settings.smtpSecurity === 'none') {
    throw new GuardError('Unencrypted mail connections are not allowed on this instance.');
  }
  const imap = await vetPublicHost(settings.imapHost, lookup);
  const smtp = settings.smtpHost === settings.imapHost ? imap : await vetPublicHost(settings.smtpHost, lookup);
  return { imap, smtp };
}

/** Checks a stored account before a new mail connection: its server must be trusted and pass guardMailSettings. */
export async function guardStoredUser(config: Config, user: User, lookup: LookupAll = defaultLookup): Promise<PinnedAddresses> {
  if (!isTrustedServer(config, user.email, user.imapHost, user.settingsSource)) {
    throw new GuardError("This account's mail server is not approved on this instance. Ask the user to sign in again.");
  }
  return guardMailSettings(config, user.email, serverSettingsOf(user), lookup);
}
