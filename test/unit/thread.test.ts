import { describe, expect, it } from 'vitest';
import { threadSearchIds, withinBudget } from '../../src/mail/ops/thread.js';

describe('threadSearchIds', () => {
  it('collects the ids of References, In-Reply-To and Message-ID without duplicates', () => {
    expect(threadSearchIds('References: <a@x> <b@x>', '<b@x>', '<c@x>')).toEqual(['<a@x>', '<b@x>', '<c@x>']);
  });

  it.each(['@', '.', 'x.org', '<', '<a b>', ''])('drops an In-Reply-To that is not a complete id: %j', (inReplyTo) => {
    expect(threadSearchIds('', inReplyTo, '<own@x>')).toEqual(['<own@x>']);
  });

  it('drops a Message-ID that is not a complete id', () => {
    expect(threadSearchIds('', undefined, '@')).toEqual([]);
  });

  it('keeps the root and the newest ids of a long thread', () => {
    const refs = Array.from({ length: 40 }, (_, i) => `<r${i}@x>`).join(' ');
    const ids = threadSearchIds(refs, undefined, '<own@x>');
    expect(ids).toHaveLength(20);
    expect(ids[0]).toBe('<r0@x>');
    expect(ids.at(-1)).toBe('<own@x>');
  });
});

describe('withinBudget', () => {
  const message = (id: number, size: number) => ({ id, body: 'x'.repeat(size) });

  it('returns everything when the conversation fits', () => {
    const all = [message(1, 10), message(2, 10)];
    expect(withinBudget(all, all[0], 1000)).toEqual(all);
  });

  it('drops the oldest messages first and keeps the order', () => {
    const all = [message(1, 400), message(2, 400), message(3, 400)];
    expect(withinBudget(all, undefined, 900).map((m) => m.id)).toEqual([2, 3]);
  });

  it('always keeps the requested message, even the oldest one', () => {
    const all = [message(1, 400), message(2, 400), message(3, 400)];
    expect(withinBudget(all, all[0], 900).map((m) => m.id)).toEqual([1, 3]);
  });
});
