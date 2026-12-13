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

  it('stops the worker when the time allowed runs out, and the main thread stays free', async () => {
    const started = Date.now();
    await expect(extractPdfText(tinyPdf('slow'), { timeoutMs: 1, maxHeapMb: 128 })).rejects.toMatchObject({ reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
