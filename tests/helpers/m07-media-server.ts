/** Isolated server for the M07 scale evidence. Never imported by production. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EchooApplication,
  HumanDecisionApplication,
  type ManagedAssetFilePort,
} from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { startLoopbackServer } from '../../packages/loopback-transport/src/server/index';

export type MediaServerStats = {
  pid: number;
  opened: number;
  closed: number;
  streams: number;
  destroyed: number;
  activeStreams: number;
  maxChunkBytes: number;
  maxReadableBytes: number;
  wholeFileReads: number;
  digestReads: number;
  baselineRss: number;
  baselineHeap: number;
  peakRss: number;
  peakHeap: number;
  rssIncrease: number;
  heapIncrease: number;
  digestPeakRss: number;
  digestPeakHeap: number;
};

async function main() {
  const [root, dbFile, assetFile] = process.argv.slice(2) as [string, string, string];
  const comparisonChunk = process.argv[5];
  if (comparisonChunk !== undefined && comparisonChunk !== '65536')
    throw new Error('Unsupported measurement-only stream chunk size');
  const stats: MediaServerStats = {
    pid: process.pid,
    opened: 0,
    closed: 0,
    streams: 0,
    destroyed: 0,
    activeStreams: 0,
    maxChunkBytes: 0,
    maxReadableBytes: 0,
    wholeFileReads: 0,
    digestReads: 0,
    baselineRss: 0,
    baselineHeap: 0,
    peakRss: 0,
    peakHeap: 0,
    rssIncrease: 0,
    heapIncrease: 0,
    digestPeakRss: 0,
    digestPeakHeap: 0,
  };
  let measuring = false;
  const sample = () => {
    if (!measuring) return;
    const memory = process.memoryUsage();
    stats.peakRss = Math.max(stats.peakRss, memory.rss);
    stats.peakHeap = Math.max(stats.peakHeap, memory.heapUsed);
    stats.rssIncrease = Math.max(0, stats.peakRss - stats.baselineRss);
    stats.heapIncrease = Math.max(0, stats.peakHeap - stats.baselineHeap);
  };
  // Observe the real FileHandle streams, including the cold digest pass. Reject a media readFile
  // even if a future implementation bypasses the application port's whole-file-read tripwire.
  const originalOpen = fs.open;
  const originalReadFile = fs.readFile;
  fs.readFile = ((...args: Parameters<typeof fs.readFile>) => {
    if (typeof args[0] === 'string' && args[0] === assetFile) {
      stats.wholeFileReads++;
      throw new Error('Whole-file media reads are forbidden by this test');
    }
    return originalReadFile(...args);
  }) as typeof fs.readFile;
  fs.open = async (file, flags, mode) => {
    const handle = await originalOpen(file, flags, mode);
    if (String(file) === assetFile) {
      const originalStream = handle.createReadStream.bind(handle);
      handle.createReadStream = (options) => {
        // Private benchmark override, never a product setting or a caller-controlled route.
        const stream = originalStream(
          comparisonChunk === '65536' ? { ...options, highWaterMark: 64 * 1024 } : options,
        );
        stream.on('data', (chunk) => {
          if (!Buffer.isBuffer(chunk)) throw new Error('Media stream unexpectedly decoded text');
          stats.maxChunkBytes = Math.max(stats.maxChunkBytes, chunk.length);
          stats.maxReadableBytes = Math.max(stats.maxReadableBytes, stream.readableLength);
          if (measuring) {
            stats.peakRss = Math.max(stats.peakRss, process.memoryUsage.rss());
            stats.rssIncrease = Math.max(0, stats.peakRss - stats.baselineRss);
          }
        });
        return stream;
      };
    }
    return handle;
  };
  const store = new SqliteStore(dbFile, undefined, {
    migrationsDirectory: path.resolve('packages/persistence/migrations'),
  });
  const assets = new ManagedAssetStore(path.join(root, 'assets'));
  assets.readManagedAssetBytes = async () => {
    stats.wholeFileReads++;
    throw new Error('Whole-file media port must not be used');
  };
  let notifyIdle: () => void = () => undefined;
  const isIdle = () => stats.opened === stats.closed && stats.activeStreams === 0;
  const waitIdle = () =>
    isIdle()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          notifyIdle = () => {
            if (isIdle()) resolve();
          };
        });
  const instrumented: ManagedAssetFilePort = {
    managedAssetPath: (p) => assets.managedAssetPath(p),
    openManagedAsset: async (p) => {
      const handle = await assets.openManagedAsset(p);
      stats.opened++;
      sample();
      return {
        ...handle,
        sha256: async () => {
          stats.digestReads++;
          const digest = await handle.sha256();
          sample();
          stats.digestPeakRss = stats.peakRss;
          stats.digestPeakHeap = stats.peakHeap;
          return digest;
        },
        stream: (start, end) => {
          const stream = handle.stream(start, end);
          stats.streams++;
          stats.activeStreams++;
          stream.once('close', () => {
            stats.destroyed += Number(stream.destroyed);
            stats.activeStreams--;
            sample();
            notifyIdle();
          });
          return stream;
        },
        close: async () => {
          await handle.close();
          stats.closed++;
          sample();
          notifyIdle();
        },
      };
    },
  };
  const app = new EchooApplication(store, assets, undefined, instrumented);
  const server = await startLoopbackServer({
    stateRoot: path.join(root, 'server'),
    webRoot: root,
    port: 0,
    initialize: () => ({
      services: app,
      decisions: new HumanDecisionApplication(store),
      close: async () => store.close(),
    }),
  });
  // Sampling timer measures transient peaks; stream callbacks also sample each actual disk chunk.
  // Requests and IPC completion barriers drive the test; there are no wall-clock sleeps.
  const timer = setInterval(sample, 5);
  timer.unref();
  process.on('message', (input: { id: number; command: 'begin' | 'snapshot' | 'stop' }) => {
    void (async () => {
      await waitIdle();
      if (input.command === 'begin') {
        const memory = process.memoryUsage();
        stats.baselineRss = stats.peakRss = memory.rss;
        stats.baselineHeap = stats.peakHeap = memory.heapUsed;
        measuring = true;
      }
      sample();
      if (input.command === 'stop') {
        clearInterval(timer);
        await server.close();
        process.send?.({ id: input.id, stats }, () => process.disconnect());
      } else process.send?.({ id: input.id, stats });
    })().catch((error: unknown) => {
      process.send?.({ id: input.id, error: String(error) });
      process.exitCode = 1;
    });
  });
  process.send?.({ port: server.port, pid: process.pid });
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
