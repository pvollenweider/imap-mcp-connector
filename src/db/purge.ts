import type { Db } from './index.js';

const DAY = 24 * 60 * 60 * 1000;
const UNUSED_CLIENT_DAYS = 30;

export function purgeExpired(db: Db, now: number): void {
  db.transaction(() => {
    db.prepare('DELETE FROM oauth_pending WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM send_log WHERE sent_at < ?').run(now - DAY);
    db.prepare('DELETE FROM login_attempts WHERE attempted_at < ?').run(now - DAY);
    // Anyone allowed to reach /register can add a client. One that holds no token, code or pending request after a
    // month was never used or has lost every grant; it can register again.
    db.prepare(
      `DELETE FROM oauth_clients WHERE created_at < ?
         AND client_id NOT IN (SELECT client_id FROM oauth_tokens)
         AND client_id NOT IN (SELECT client_id FROM oauth_codes)
         AND client_id NOT IN (SELECT client_id FROM oauth_pending)`,
    ).run(now - UNUSED_CLIENT_DAYS * DAY);
  })();
}
