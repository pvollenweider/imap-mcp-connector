import type session from 'express-session';
import { describe, expect, it } from 'vitest';
import { expiresAt } from '../../src/auth/session.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = Date.UTC(2026, 0, 1);
const sess = (data: Partial<session.SessionData>, cookieExpires = now + 7 * DAY) =>
  ({ cookie: { expires: new Date(cookieExpires) }, ...data }) as session.SessionData;

describe('expiresAt', () => {
  it('keeps the session of a visitor who has not signed in for one hour only', () => {
    expect(expiresAt(sess({ csrfToken: 't' }), now)).toBe(now + HOUR);
  });

  it('renews a signed-in session to the expiry of its cookie', () => {
    expect(expiresAt(sess({ userId: 1, signedInAt: now - DAY }), now)).toBe(now + 7 * DAY);
  });

  it('never extends a signed-in session beyond 30 days after sign-in', () => {
    expect(expiresAt(sess({ userId: 1, signedInAt: now - 28 * DAY }), now)).toBe(now + 2 * DAY);
    expect(expiresAt(sess({ userId: 1, signedInAt: now - 31 * DAY }), now)).toBeLessThan(now);
  });
});
