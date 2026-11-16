import { parentPort, workerData } from 'node:worker_threads';
import { runBacktest } from './run.js';

try {
  const result = runBacktest({
    rootDir: workerData.rootDir,
    options: workerData.options,
    onProgress: (progress) => parentPort.postMessage({ type: 'progress', ...progress }),
  });
  parentPort.postMessage({ type: 'result', result });
} catch (error) {
  parentPort.postMessage({ type: 'error', error: error.message, stack: error.stack });
}
