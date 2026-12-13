import type { ImapFlow, ListResponse } from 'imapflow';
import { MailError } from '../errors.js';

export type FolderRole = 'inbox' | 'drafts' | 'sent' | 'trash' | 'archive' | 'junk' | 'all';
export const FOLDER_ROLES: FolderRole[] = ['inbox', 'drafts', 'sent', 'trash', 'archive', 'junk', 'all'];

export interface FolderInfo {
  path: string;
  name: string;
  role: FolderRole | null;
  total: number;
  unread: number;
}

const SPECIAL_USE: Record<string, FolderRole> = {
  '\\Inbox': 'inbox',
  '\\Drafts': 'drafts',
  '\\Sent': 'sent',
  '\\Trash': 'trash',
  '\\Archive': 'archive',
  '\\Junk': 'junk',
  '\\All': 'all',
};

const NAME_FALLBACK: Record<FolderRole, string[]> = {
  inbox: ['inbox'],
  drafts: ['drafts', 'draft'],
  sent: ['sent', 'sent items', 'sent mail', 'sent messages'],
  trash: ['trash', 'deleted items', 'deleted messages', 'bin'],
  archive: ['archive', 'archives', 'all mail'],
  junk: ['junk', 'spam', 'junk e-mail'],
  all: ['all mail'],
};

/**
 * Localized names (French, German) that only widen the permission checks below. resolveRole keeps the English list:
 * a guess there picks a destination, while a guess here only refuses a move.
 */
const LOCALIZED_TRASH = ['corbeille', 'messages effacés', 'messages effaces', 'éléments supprimés', 'papierkorb', 'gelöschte elemente', 'gelöschte objekte'];
const LOCALIZED_JUNK = ['courrier indésirable', 'indésirables', 'pourriel', 'pourriels', 'junk-e-mail', 'werbung'];

function roleOf(folder: ListResponse): FolderRole | null {
  if (folder.specialUse && SPECIAL_USE[folder.specialUse]) return SPECIAL_USE[folder.specialUse];
  if (folder.path.toUpperCase() === 'INBOX') return 'inbox';
  return null;
}

export async function listFolders(client: ImapFlow): Promise<FolderInfo[]> {
  const folders = await client.list({ statusQuery: { messages: true, unseen: true } });
  return folders
    .filter((f) => !f.flags.has('\\Noselect'))
    .map((f) => ({
      path: f.path,
      name: f.name,
      role: roleOf(f),
      total: f.status?.messages ?? 0,
      unread: f.status?.unseen ?? 0,
    }));
}

export async function resolveRole(client: ImapFlow, role: FolderRole): Promise<string> {
  const folders = (await client.list()).filter((f) => !f.flags.has('\\Noselect'));
  // 1. Special-use reported by the server.
  const bySpecialUse = folders.find((f) => roleOf(f) === role && f.specialUseSource !== 'name');
  if (bySpecialUse) return bySpecialUse.path;
  // 2. Common English top-level names.
  const names = NAME_FALLBACK[role];
  const byName = folders.find((f) => names.includes(f.path.toLowerCase()));
  if (byName) return byName.path;
  // 3. imapflow's guess from localized names ("Gesendet"), trusted only for top-level folders:
  //    it also guesses nested folders such as "Projects/Sent", which are ordinary folders.
  const isTopLevel = (f: ListResponse) => !f.delimiter || !f.path.includes(f.delimiter);
  const byGuessedName = folders.find((f) => roleOf(f) === role && f.specialUseSource === 'name' && isTopLevel(f));
  if (byGuessedName) return byGuessedName.path;
  throw new MailError('NOT_FOUND', `This mailbox has no ${role} folder.`);
}

/** The folders that carry a role flag or one of its common names as last path segment, and the folders below them. */
async function foldersLike(client: ImapFlow, flag: string, names: string[]): Promise<Set<string>> {
  const folders = await client.list();
  const leaf = (f: ListResponse) => (f.delimiter ? f.path.split(f.delimiter).pop()! : f.path).normalize('NFC').toLowerCase();
  const roots = folders.filter((f) => f.specialUse === flag || names.includes(leaf(f)));
  const below = (f: ListResponse) => roots.some((r) => r.delimiter && f.path.startsWith(r.path + r.delimiter));
  return new Set(folders.filter((f) => roots.includes(f) || below(f)).map((f) => f.path));
}

/**
 * Every folder a move into which amounts to a deletion: any folder the server or imapflow marks as Trash, any folder
 * whose last path segment is a common Trash name at any depth ("INBOX.Trash"), and the folders below those.
 * Wider than resolveRole on purpose: this set backs a permission check, so a false match only refuses a move.
 */
export function trashLikeFolders(client: ImapFlow): Promise<Set<string>> {
  return foldersLike(client, '\\Trash', [...NAME_FALLBACK.trash, ...LOCALIZED_TRASH]);
}

/** The same for Junk: providers empty it on their own after a while, and a move there also trains the spam filter. */
export function junkLikeFolders(client: ImapFlow): Promise<Set<string>> {
  return foldersLike(client, '\\Junk', [...NAME_FALLBACK.junk, ...LOCALIZED_JUNK]);
}

/** Accepts a folder path from list_folders, or a role name like "trash". Exact paths win over roles. */
export async function resolveFolder(client: ImapFlow, nameOrRole: string): Promise<string> {
  const lower = nameOrRole.toLowerCase();
  const folders = (await client.list()).filter((f) => !f.flags.has('\\Noselect'));
  const exact = folders.find((f) => f.path === nameOrRole);
  if (exact) return exact.path;
  if ((FOLDER_ROLES as string[]).includes(lower)) return resolveRole(client, lower as FolderRole);
  const match = folders.find((f) => f.path.toLowerCase() === lower);
  if (!match) throw new MailError('NOT_FOUND', `Folder "${nameOrRole}" does not exist. Use list_folders to see folder paths.`);
  return match.path;
}
