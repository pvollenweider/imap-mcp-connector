import { describe, expect, it } from 'vitest';
import { extractPdfText } from '../../src/mail/pdf.js';
import { tinyPdf } from '../helpers/pdf.js';

describe('extractPdfText', () => {
  it('extracts the text of a PDF in a worker thread', async () => {
    expect(await extractPdfText(tinyPdf('Quarterly numbers'))).toContain('Quarterly numbers');
  });

  it('rejects a file that is not a readable PDF', async () => {
    await expect(extractPdfText(Buffer.from('%PDF-1.4 garbage'))).rejects.toMatchObject({ reason: 'unreadable' });
  });

  it('stops the worker when the process grows beyond the memory allowed', async () => {
    // An allowance below zero is exceeded at the first check, whatever the file does.
    await expect(extractPdfText(tinyPdf('big'), { timeoutMs: 10_000, maxHeapMb: 128, maxGrowthMb: -100_000 })).rejects.toMatchObject({ reason: 'memory' });
  });

  it('runs one extraction at a time and serves them in order', async () => {
    const results = await Promise.all(['one', 'two', 'three'].map((t) => extractPdfText(tinyPdf(t))));
    expect(results.map((r) => r.trim())).toEqual(['one', 'two', 'three']);
  });

  it('stops the worker when the time allowed runs out, and the main thread stays free', async () => {
    const started = Date.now();
    await expect(extractPdfText(tinyPdf('slow'), { timeoutMs: 1, maxHeapMb: 128, maxGrowthMb: 160 })).rejects.toMatchObject({ reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
