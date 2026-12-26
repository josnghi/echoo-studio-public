import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRuntime, type EchooRuntime } from '../../apps/control-plane/src/runtime';
import type { HumanPresenceChannel, HumanPresenceNotice } from '../../packages/contracts/src/index';
import type { SqliteStoreOptions } from '../../packages/persistence/src/index';

/**
 * A presence channel a test can read.
 *
 * It stands in for the operator console for the same reason the real one is a port at all: the code
 * must arrive somewhere the Studio cannot reach, and a test needs to be that somewhere. Reading a
 * code from here is the test playing the part of the person at the console — it is deliberately
 * *not* something any HTTP caller can do, which is what the channel-separation test asserts.
 */
export class RecordingPresenceChannel implements HumanPresenceChannel {
  public readonly label = 'test_out_of_band_channel';

  public readonly notices: HumanPresenceNotice[] = [];

  public publish(notice: HumanPresenceNotice): void {
    this.notices.push(notice);
  }

  public codeFor(proofId: string): string {
    const notice = this.notices.find((item) => item.proofId === proofId);
    if (!notice) throw new Error(`no presence notice was published for ${proofId}`);
    return notice.code;
  }
}

export type TemporaryRuntimeOptions = {
  stepDelayMilliseconds?: number;
  clock?: { now(): Date };
  leaseMilliseconds?: number;
  afterProgressForTesting?: (progress: number) => void | Promise<void>;
  presenceChannel?: HumanPresenceChannel;
  persistenceForTesting?: SqliteStoreOptions;
};

export function temporaryRuntime(options: TemporaryRuntimeOptions = {}): {
  root: string;
  databasePath: string;
  runtime: EchooRuntime;
  cleanup(): Promise<void>;
} {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m01-'));
  const stateRoot = path.join(root, 'state');
  const runtime = createRuntime({
    stateRoot,
    assetRoot: path.join(root, 'assets'),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.presenceChannel ? { presenceChannel: options.presenceChannel } : {}),
    ...(options.persistenceForTesting
      ? { persistenceForTesting: options.persistenceForTesting }
      : {}),
    adapter: {
      stepDelayMilliseconds: options.stepDelayMilliseconds ?? 1,
      ...(options.afterProgressForTesting
        ? { afterProgressForTesting: options.afterProgressForTesting }
        : {}),
    },
    worker: { leaseMilliseconds: options.leaseMilliseconds ?? 1000, pollMilliseconds: 5 },
  });
  return {
    root,
    databasePath: path.join(stateRoot, 'echoo-studio.sqlite'),
    runtime,
    cleanup: async () => {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export class FakeClock {
  public constructor(private current = new Date('2026-08-21T00:00:00.000Z')) {}

  public now(): Date {
    return new Date(this.current);
  }

  public advance(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }
}
