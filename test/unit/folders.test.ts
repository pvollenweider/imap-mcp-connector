import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { trashLikeFolders } from '../../src/mail/ops/folders.js';

const folder = (path: string, delimiter: string, specialUse?: string) => ({
  path,
  name: path.split(delimiter).pop()!,
  delimiter,
  flags: new Set<string>(),
  specialUse,
});
const clientWith = (folders: ReturnType<typeof folder>[]) => ({ list: async () => folders }) as unknown as ImapFlow;

describe('trashLikeFolders', () => {
  it('finds a Trash under a namespace prefix on a server without special-use flags', async () => {
    const client = clientWith([folder('INBOX', '.'), folder('INBOX.Sent', '.'), folder('INBOX.Trash', '.')]);
    expect([...(await trashLikeFolders(client))]).toEqual(['INBOX.Trash']);
  });

  it('includes every folder flagged or named as Trash, and the folders below them', async () => {
    const client = clientWith([
      folder('INBOX', '/'),
      folder('Corbeille', '/', '\\Trash'),
      folder('Corbeille/2024', '/'),
      folder('Deleted Items', '/'),
      folder('Projects/bin', '/'),
      folder('Trashcan', '/'),
      folder('Archive', '/', '\\Archive'),
    ]);
    expect([...(await trashLikeFolders(client))].sort()).toEqual(['Corbeille', 'Corbeille/2024', 'Deleted Items', 'Projects/bin']);
  });

  it('is empty when nothing looks like a Trash folder', async () => {
    expect((await trashLikeFolders(clientWith([folder('INBOX', '/'), folder('Papierkorb', '/')]))).size).toBe(0);
  });
});
