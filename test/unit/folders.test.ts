import type { ImapFlow } from 'imapflow';
import { describe, expect, it } from 'vitest';
import { junkLikeFolders, trashLikeFolders } from '../../src/mail/ops/folders.js';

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
    expect((await trashLikeFolders(clientWith([folder('INBOX', '/'), folder('Papierkörbchen', '/')]))).size).toBe(0);
  });

  it('recognises French and German Trash names without flags, whatever the Unicode form', async () => {
    const client = clientWith([
      folder('INBOX', '/'),
      folder('Messages effac\u0065\u0301s', '/'),
      folder('Messages effaces', '/'),
      folder('Messages envoyés', '/'),
      folder('Papierkorb', '/'),
    ]);
    expect([...(await trashLikeFolders(client))].sort()).toEqual(['Messages effaces', 'Messages effac\u0065\u0301s', 'Papierkorb']);
  });
});

describe('junkLikeFolders', () => {
  it('finds Junk by flag or by name at any depth, with the folders below, and nothing else', async () => {
    const client = clientWith([
      folder('INBOX', '/'),
      folder('Courrier indésirable', '/', '\\Junk'),
      folder('INBOX/Spam', '/'),
      folder('INBOX/Spam/2024', '/'),
      folder('Trash', '/', '\\Trash'),
      folder('Spamalot', '/'),
    ]);
    expect([...(await junkLikeFolders(client))].sort()).toEqual(['Courrier indésirable', 'INBOX/Spam', 'INBOX/Spam/2024']);
  });

  it('recognises a French Junk name without flags', async () => {
    const client = clientWith([folder('INBOX', '/'), folder('Pourriel', '/'), folder('Werbung/2024', '/')]);
    expect([...(await junkLikeFolders(client))].sort()).toEqual(['Pourriel']);
  });
});
