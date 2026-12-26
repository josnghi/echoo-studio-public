import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from '../helpers/runtime';
import type {
  ReferenceUploadIntent,
  VerifiedReferenceReceipt,
} from '../../packages/contracts/src/generation-preparation';

const disposals: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposals.reverse()) dispose();
  disposals.length = 0;
});

function harness() {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-b1-receipt-'));
  const clock = new FakeClock();
  const store = new SqliteStore(path.join(root, 'synthetic.sqlite'), clock);
  disposals.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = store.createProject('Synthetic receipt project', 'corr_receipts');
  const repository = store.generationPreparations();
  const sha256 = createHash('sha256').update('synthetic managed image bytes').digest('hex');
  const intent: ReferenceUploadIntent = {
    version: 1,
    kind: 'reference_upload',
    projectId: project.id,
    providerId: 'google_flow',
    providerProjectId: 'synthetic-project',
    providerLinkRevision: 1,
    source: { kind: 'managed_asset', assetId: 'asset_synthetic', sha256 },
    runtimeInstanceId: 'runtime_test',
    attendedPolicyVersion: 1,
    approvalPermitId: 'prep_synthetic_click',
  };
  const receipt = (receiptId: string): VerifiedReferenceReceipt => ({
    version: 1,
    receiptId,
    source: intent.source,
    mediaType: 'image',
    providerId: 'google_flow',
    providerProjectId: intent.providerProjectId,
    runtimeInstanceId: intent.runtimeInstanceId,
    account: {
      kind: 'attended_project_continuity',
      policyVersion: 1,
      billingAccountVerified: false,
    },
    identity: { kind: 'canonical_hash', value: 'b'.repeat(64) },
    evidenceDigest: 'a'.repeat(64),
    provenance: 'po_authorized_single_upload_observed',
    observedAt: clock.now().toISOString(),
  });
  const token = () => store.acquireChromeOwnership('chrome_synthetic', 'owner_prepare', 30_000)!;
  return { clock, store, project, repository, intent, receipt, token, sha256 };
}

describe('Production mode upload receipts (045, temporary databases)', () => {
  it('records the upload intent as running before the effect, then one usable receipt', () => {
    const h = harness();
    const upload = h.repository.beginUpload('upload_prep_one', h.intent, h.token());
    expect(upload).toMatchObject({ state: 'running', recordKind: 'reference_upload' });
    expect(upload.startedAt).not.toBeNull();
    const ready = h.repository.publishReceipt(upload.id, upload.revision, h.receipt(upload.id));
    expect(ready.state).toBe('ready');
    expect(h.repository.findUpload(h.project.id, 'synthetic-project', h.sha256)?.id).toBe(
      upload.id,
    );
    // One usable receipt per bytes and Flow project.
    expect(() => h.repository.createUpload('upload_prep_two', h.intent)).toThrow(
      'REFERENCE_UPLOAD_ALREADY_RECORDED',
    );
  });

  it('an unobserved upload is uncertain and never blocks a later explicit upload', () => {
    const h = harness();
    const first = h.repository.beginUpload('upload_prep_lost', h.intent, h.token());
    expect(h.repository.markUploadUncertain(first.id, first.revision).state).toBe('uncertain');
    expect(h.repository.findUpload(h.project.id, 'synthetic-project', h.sha256)).toBeNull();
    h.clock.advance(30_001);
    const second = h.repository.beginUpload('upload_prep_again', h.intent, h.token());
    expect(second.state).toBe('running');
  });

  it('a receipt whose image is missing is invalidated and frees the bytes for a new upload', () => {
    const h = harness();
    const upload = h.repository.beginUpload('upload_prep_gone', h.intent, h.token());
    h.repository.publishReceipt(upload.id, upload.revision, h.receipt(upload.id));
    h.repository.invalidateReceipt(upload.id);
    expect(h.repository.require(upload.id).state).toBe('invalidated');
    expect(h.repository.findUpload(h.project.id, 'synthetic-project', h.sha256)).toBeNull();
    h.clock.advance(30_001);
    expect(h.repository.beginUpload('upload_prep_new', h.intent, h.token()).state).toBe('running');
  });

  it('a dead runtime upload behind an expired fence becomes uncertain; ready receipts survive', () => {
    const h = harness();
    const done = h.repository.beginUpload('upload_prep_done', h.intent, h.token());
    h.repository.publishReceipt(done.id, done.revision, h.receipt(done.id));
    h.repository.invalidateReceipt(done.id);
    h.clock.advance(30_001);
    const running = h.repository.beginUpload('upload_prep_crash', h.intent, h.token());
    h.clock.advance(30_001);
    h.repository.recoverRuntime('runtime_after_restart');
    expect(h.repository.require(running.id).state).toBe('uncertain');
    h.clock.advance(1);
    const next = h.repository.beginUpload('upload_prep_after', h.intent, h.token());
    const ready = h.repository.publishReceipt(next.id, next.revision, h.receipt(next.id));
    h.repository.recoverRuntime('runtime_third');
    expect(h.repository.require(ready.id).state).toBe('ready');
  });

  it('upgrades a 044 temporary database once, keeps its project and adds exactly one table', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-b1-upgrade-')),
      source = path.join(root, 'migrations');
    mkdirSync(source);
    for (const file of readdirSync('packages/persistence/migrations').filter((p) =>
      /^0(?:0[1-9]|[1-3][0-9]|4[0-4])_.*\.sql$/u.test(p),
    ))
      copyFileSync(path.join('packages/persistence/migrations', file), path.join(source, file));
    const dbPath = path.join(root, 'synthetic.sqlite'),
      clock = new FakeClock();
    let store = new SqliteStore(dbPath, clock, { migrationsDirectory: source });
    const project = store.createProject('Pre-045 synthetic', 'corr_upgrade');
    expect(store.migrationVersions().at(-1)).toBe(44);
    store.close();
    const inspect = new DatabaseSync(dbPath);
    const before = new Set(
      inspect
        .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
        .all()
        .map((x) => String(x.name)),
    );
    inspect.close();
    for (const file of ['045_generation_preparations.sql', '046_chrome_headless_setting.sql'])
      copyFileSync(path.join('packages/persistence/migrations', file), path.join(source, file));
    store = new SqliteStore(dbPath, clock, { migrationsDirectory: source });
    expect(store.getProject(project.id)?.name).toBe(project.name);
    expect(store.migrationVersions().at(-1)).toBe(46);
    store.close();
    store = new SqliteStore(dbPath, clock, { migrationsDirectory: source });
    expect(store.migrationVersions()).toHaveLength(46);
    store.close();
    const upgraded = new DatabaseSync(dbPath);
    try {
      const added = upgraded
        .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
        .all()
        .map((x) => String(x.name))
        .filter((x) => !before.has(x));
      expect(added).toEqual(['generation_preparations']);
      expect(upgraded.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      upgraded.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
