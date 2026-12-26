import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  SupplierCliError,
  type SupplierCliErrorCode,
  type SupplierCliPort,
  type SupplierCliReadiness,
  type SupplierCliRequest,
  type SupplierCliResult,
} from '../../../packages/contracts/src/supplier-cli';
import { assistRequestDigest } from '../../../packages/domain/src/prompt-assist';

/*
 * WS-M09C test-only supplier port. It serves `check()` from a recorded readiness and `run()` from the
 * recorded result whose `requestDigest` equals the incoming request's; anything else throws
 * `REPLAY_MISS`. No process, network or CLI is involved, and a miss can never fall through to a live
 * call. Slice 1 fixtures are hand-written (no live run has been authorized).
 */

export type ReplayFixture = {
  fixtureVersion: 1;
  scenario: string;
  supplierId: string;
  readiness: SupplierCliReadiness;
  requestDigest: string;
  /** A pre-spawn refusal the port rejects with instead of resolving a result. */
  rejects?: SupplierCliErrorCode;
  /** Echo the request's correlation id (default), or return the recorded one unchanged. */
  echoRequestId?: boolean;
  result: SupplierCliResult;
};

const DIRECTORY = path.join(process.cwd(), 'tests/fixtures/m09c/supplier-replay');

export function loadReplayFixtures(): Map<string, ReplayFixture> {
  const out = new Map<string, ReplayFixture>();
  for (const name of readdirSync(DIRECTORY)
    .filter((n) => n.endsWith('.json'))
    .sort()) {
    const fixture = JSON.parse(readFileSync(path.join(DIRECTORY, name), 'utf8')) as ReplayFixture;
    out.set(fixture.scenario, fixture);
  }
  return out;
}

export function replayFixture(scenario: string): ReplayFixture {
  const fixture = loadReplayFixtures().get(scenario);
  if (!fixture) throw new Error(`REPLAY_FIXTURE_UNKNOWN: ${scenario}`);
  return fixture;
}

export class ReplaySupplierCliPort implements SupplierCliPort {
  public readonly supplierId: string;
  public readonly calls: { check: number; run: SupplierCliRequest[] } = { check: 0, run: [] };
  public constructor(private readonly fixture: ReplayFixture) {
    this.supplierId = fixture.supplierId;
  }
  public check(): Promise<SupplierCliReadiness> {
    this.calls.check++;
    return Promise.resolve(structuredClone(this.fixture.readiness));
  }
  /** Replay has no auth circuit to close. */
  public resetAuthState(): void {
    return undefined;
  }
  public run(request: SupplierCliRequest): Promise<SupplierCliResult> {
    this.calls.run.push(request);
    if (assistRequestDigest(request) !== this.fixture.requestDigest)
      return Promise.reject(new Error(`REPLAY_MISS: ${this.fixture.scenario}`));
    if (this.fixture.rejects) return Promise.reject(new SupplierCliError(this.fixture.rejects));
    const result = structuredClone(this.fixture.result);
    return Promise.resolve(
      this.fixture.echoRequestId === false ? result : { ...result, requestId: request.requestId },
    );
  }
}
