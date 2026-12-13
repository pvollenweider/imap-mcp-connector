import { describe, expect, it } from 'vitest';
import { threadSearchIds } from '../../src/mail/ops/thread.js';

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
