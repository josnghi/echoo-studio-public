import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { EchooApplication } from '../../packages/application/src';
import { ManagedAssetStore } from '../../packages/asset-store/src';
import {
  canonicalGenerationIntent,
  type GenerationIntent,
  type GenerationSettings,
} from '../../packages/contracts/src';
import { SqliteStore } from '../../packages/persistence/src';
import { kocFixture } from '../../packages/testkit/src';
import { migrationOwners, migrationOwnershipViolations } from '../helpers/migration-ownership';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const canonicalDirectory = path.resolve('packages/persistence/migrations');

describe('044 durable generation video mode', () => {
  it('upgrades043 once, preserves every old intent field/digest, rejects invalid/image modes and survives reopen', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-omni044-'));
    const oldDirectory = path.join(root, 'migrations-043');
    mkdirSync(oldDirectory);
    for (const name of readdirSync(canonicalDirectory).filter(
      (n) => /^\d{3}_.+\.sql$/u.test(n) && Number(n.slice(0, 3)) <= 43,
    ))
      copyFileSync(path.join(canonicalDirectory, name), path.join(oldDirectory, name));
    const file = path.join(root, 'fixture.sqlite');
    const old = new SqliteStore(file, undefined, { migrationsDirectory: oldDirectory });
    let oldOpen = true;
    const app = new EchooApplication(old, new ManagedAssetStore(path.join(root, 'assets')));
    let db: DatabaseSync | undefined;
    let upgraded: SqliteStore | undefined;
    try {
      expect(old.migrationVersions().at(-1)).toBe(43);
      const jobs: string[] = [];
      for (let n = 0; n < 5; n++) {
        const project = await app.projectsCreate(`Parent${String(n)}`);
        jobs.push(
          (
            await app.fakeJobsEnqueue({
              ...kocFixture(project.id),
              workflowId: `workflow_parent_${String(n)}`,
            })
          ).id,
        );
      }
      const settings: GenerationSettings[] = [
        {
          mediaType: 'video',
          model: 'Omni 1.1 Flash',
          aspectRatio: '9:16',
          resolution: '720p',
          duration: '8s',
          batchCount: 1,
        },
        { mediaType: 'image', model: 'Nano Banana Pro', aspectRatio: '9:16', batchCount: 1 },
      ];
      const intents: GenerationIntent[] = settings.map((value) => ({
        prompt: 'historical',
        settings: value,
        references: [],
        outputDelivery: 'provider_original',
        authorizedCreditBudget: 0,
      }));
      // The old shape is explicit and has no mode; comparing only two calls to the new serializer would be vacuous.
      const oldTexts = intents.map((intent) =>
        JSON.stringify({
          prompt: 'historical',
          settings: intent.settings,
          references: [],
          outputDelivery: 'provider_original',
          authorizedCreditBudget: 0,
        }),
      );
      const hashes = oldTexts.map(sha);
      db = new DatabaseSync(file);
      for (const [i, intent] of intents.entries()) {
        const video = intent.settings.mediaType === 'video' ? intent.settings : null;
        db.prepare(
          `INSERT INTO generation_intents (job_id,contract_version,intent_digest,prompt,media_type,model,aspect_ratio,resolution,duration,batch_count,references_json,output_delivery,authorized_credit_budget,created_at)
          VALUES (?,1,?,?,?,?,?,?,?,?,?,'provider_original',0,'2026-11-07T00:00:00.000Z')`,
        ).run(
          jobs[i]!,
          hashes[i]!,
          intent.prompt,
          intent.settings.mediaType,
          intent.settings.model,
          intent.settings.aspectRatio,
          video?.resolution ?? null,
          video?.duration ?? null,
          1,
          '[]',
        );
      }
      const before = db.prepare('SELECT * FROM generation_intents ORDER BY job_id').all();
      const oldLedger = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
      db.close();
      db = undefined;
      old.close();
      oldOpen = false;
      upgraded = new SqliteStore(file);
      // The head advanced to 045 (WS-B1-GEN E2); 044 is still applied exactly once, in order.
      expect(upgraded.migrationVersions()).toEqual(Array.from({ length: 49 }, (_, i) => i + 1));
      db = new DatabaseSync(file);
      expect(db.prepare('SELECT * FROM generation_intents ORDER BY job_id').all()).toEqual(
        before.map((row) => ({ ...row, video_mode: null })),
      );
      expect(
        db.prepare('SELECT * FROM schema_migrations WHERE version <=43 ORDER BY version').all(),
      ).toEqual(oldLedger);
      for (let i = 0; i < intents.length; i++) {
        const stored = upgraded.getGenerationIntent(jobs[i]!)!;
        expect(stored.intentDigest).toBe(hashes[i]);
        expect(stored.settings).not.toHaveProperty('videoMode');
        expect(canonicalGenerationIntent(stored)).toBe(oldTexts[i]);
        expect(sha(canonicalGenerationIntent(stored))).toBe(hashes[i]);
      }
      const insert = (job: string, media: 'image' | 'video', mode: string | null) =>
        db!
          .prepare(
            `INSERT INTO generation_intents
        (job_id,contract_version,intent_digest,prompt,media_type,model,aspect_ratio,resolution,duration,batch_count,references_json,output_delivery,authorized_credit_budget,created_at,video_mode)
        VALUES (?,1,?,'constraint',?,'Omni 1.2 Flash','9:16',?,?,1,'[]','provider_original',0,'2026-11-07T00:00:00.000Z',?)`,
          )
          .run(
            job,
            'a'.repeat(64),
            media,
            media === 'video' ? '720p' : null,
            media === 'video' ? '8s' : null,
            mode,
          );
      expect(() => insert(jobs[2]!, 'video', 'Unknown')).toThrow(/CHECK constraint failed/u);
      expect(() => insert(jobs[2]!, 'video', 'Frames')).not.toThrow();
      for (const mode of ['Frames', 'Ingredients'])
        expect(() => insert(jobs[3]!, 'image', mode)).toThrow(/CHECK constraint failed/u);
      expect(() => insert(jobs[3]!, 'image', null)).not.toThrow();
      expect(() => insert(jobs[4]!, 'video', 'Ingredients')).not.toThrow();
      const ledger = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
      db.close();
      db = undefined;
      upgraded.close();
      upgraded = undefined;
      const reopened = new SqliteStore(file);
      try {
        expect(reopened.migrationVersions().filter((version) => version === 44)).toEqual([44]);
        expect(reopened.migrationVersions().at(-1)).toBe(49);
      } finally {
        reopened.close();
      }
      db = new DatabaseSync(file);
      expect(db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()).toEqual(ledger);
    } finally {
      db?.close();
      upgraded?.close();
      if (oldOpen) old.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('registers exactly044 to this workstream and refuses unregistered045', () => {
    expect(migrationOwners['044_generation_video_mode.sql']).toBe('WS-OMNI-1.2');
    expect(migrationOwnershipViolations(['044_generation_video_mode.sql'], [])).toEqual([]);
    expect(migrationOwnershipViolations(['045_unregistered.sql'], [])).toEqual([
      '045_unregistered.sql',
    ]);
    expect(
      migrationOwnershipViolations(['044_generation_video_mode.sql'], ['WS-OMNI-1.2']),
    ).toEqual(['044_generation_video_mode.sql']);
  });
});
