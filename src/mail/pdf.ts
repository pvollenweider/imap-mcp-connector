import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

// Resolved here and handed to the worker, whose evaluated source has no location of its own to resolve from.
const UNPDF_URL = pathToFileURL(createRequire(import.meta.url).resolve('unpdf')).href;

/**
 * Text extraction from a PDF that a stranger sent by mail. The parser runs in a worker thread: a hostile file can keep
 * it busy or fill its heap, and neither a timer nor a try/catch in the main thread can stop synchronous parsing there.
 * The worker has its own heap limit and is terminated when it takes too long, so the server keeps answering.
 */
export interface PdfLimits {
  timeoutMs: number;
  maxHeapMb: number;
  /** How much the memory of the whole process may grow during one extraction. */
  maxGrowthMb: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = { timeoutMs: 10_000, maxHeapMb: 128, maxGrowthMb: 160 };

// Plain JavaScript on purpose: the same string runs from the TypeScript sources under test and from dist/.
// Only dynamic imports, so it is valid whether Node evaluates it as CommonJS or as an ES module.
const WORKER_SOURCE = `
(async () => {
  const { parentPort, workerData } = await import('node:worker_threads');
  try {
    const { extractText, getDocumentProxy } = await import(workerData.unpdfUrl);
    const pdf = await getDocumentProxy(workerData.bytes, { isEvalSupported: false });
    try {
      const { text } = await extractText(pdf, { mergePages: true });
      parentPort.postMessage({ text });
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch {
    parentPort.postMessage({ failed: true });
  }
})();
`;

export class PdfExtractionError extends Error {
  override name = 'PdfExtractionError';
  constructor(readonly reason: 'unreadable' | 'timeout' | 'memory' | 'crashed') {
    super(`PDF extraction failed: ${reason}`);
  }
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * One extraction at a time: the heap limit of a worker does not cover the binary buffers a PDF expands into, so
 * several hostile files parsed at once could add up to the memory limit of the whole process.
 */
export function extractPdfText(buf: Buffer, limits: PdfLimits = DEFAULT_PDF_LIMITS): Promise<string> {
  const run = queue.then(() => extractInWorker(buf, limits));
  queue = run.catch(() => undefined);
  return run;
}

function extractInWorker(buf: Buffer, limits: PdfLimits): Promise<string> {
  return new Promise((resolve, reject) => {
    const bytes = new Uint8Array(buf);
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { bytes, unpdfUrl: UNPDF_URL },
      resourceLimits: { maxOldGenerationSizeMb: limits.maxHeapMb },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new PdfExtractionError('timeout'))), limits.timeoutMs);
    // The heap limit does not count the binary buffers a PDF expands into. Extractions run one at a time, so the
    // growth of the process during this one is its own; past the allowance the worker is stopped.
    const baseline = process.memoryUsage.rss();
    const watchdog = setInterval(() => {
      if (process.memoryUsage.rss() - baseline > limits.maxGrowthMb * 1024 * 1024) finish(() => reject(new PdfExtractionError('memory')));
    }, 25);
    worker.once('message', (msg: { text?: string; failed?: boolean }) =>
      finish(() => (typeof msg.text === 'string' ? resolve(msg.text) : reject(new PdfExtractionError('unreadable')))),
    );
    // Reached when the worker runs out of heap or dies without answering.
    worker.once('error', () => finish(() => reject(new PdfExtractionError('crashed'))));
    worker.once('exit', () => finish(() => reject(new PdfExtractionError('crashed'))));
  });
}
