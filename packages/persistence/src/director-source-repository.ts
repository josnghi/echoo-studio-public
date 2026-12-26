import type { StudioEditorRepository } from './studio-editor';
import { MAX_SCRIPT_IMPORT_TEXT_BYTES } from '../../contracts/src/studio';
import { PersistenceConflictError } from '../../contracts/src/index';

type DatabaseSync = ConstructorParameters<typeof StudioEditorRepository>[0];
type SourceRow = {
  content_id: string;
  script_id: string;
  script_revision: number;
  strategy: 'replace' | 'append';
  scene_order_offset: number;
  source_digest: string;
  source_text: string;
  byte_length: number;
  created_at: string;
};

/** Uses only the store's connection and transaction; never opens a database. */
export class DirectorSourceRepository {
  public constructor(private readonly db: DatabaseSync) {}

  /** Called inside the verified import transaction, after its audit insert. */
  public insert(row: SourceRow): void {
    const bytes = Buffer.byteLength(row.source_text, 'utf8');
    if (
      !row.content_id ||
      row.content_id.length > 128 ||
      !row.script_id ||
      row.script_id.length > 128 ||
      !Number.isSafeInteger(row.script_revision) ||
      row.script_revision < 2 ||
      !['replace', 'append'].includes(row.strategy) ||
      !Number.isSafeInteger(row.scene_order_offset) ||
      row.scene_order_offset < 0 ||
      row.scene_order_offset > 100 ||
      (row.strategy === 'replace' && row.scene_order_offset !== 0) ||
      !/^[0-9a-f]{64}$/u.test(row.source_digest) ||
      bytes < 1 ||
      bytes > MAX_SCRIPT_IMPORT_TEXT_BYTES ||
      row.byte_length !== bytes ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(row.created_at) ||
      !Number.isFinite(Date.parse(row.created_at)) ||
      !this.db
        .prepare('SELECT 1 FROM studio_workspace_content_items WHERE id=? AND script_id=?')
        .get(row.content_id, row.script_id) ||
      this.db
        .prepare('SELECT 1 FROM studio_director_sources WHERE content_id=? AND script_revision=?')
        .get(row.content_id, row.script_revision)
    )
      throw new PersistenceConflictError(
        'STUDIO_SCRIPT_IMPORT_INVALID',
        'Invalid Director source batch',
      );
    this.db
      .prepare(
        `INSERT INTO studio_director_sources
      (content_id,script_id,script_revision,strategy,scene_order_offset,source_digest,source_text,byte_length,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.content_id,
        row.script_id,
        row.script_revision,
        row.strategy,
        row.scene_order_offset,
        row.source_digest,
        row.source_text,
        row.byte_length,
        row.created_at,
      );
  }

  /** The caller holds a single transaction across all three reads. Includes archived shots. */
  public read(contentId: string) {
    const sources = this.db
      .prepare('SELECT * FROM studio_director_sources WHERE content_id=? ORDER BY script_revision')
      .all(contentId) as SourceRow[];
    const audits = this.db
      .prepare(
        `SELECT operation,safe_payload_json FROM audit_events
      WHERE subject_id=? AND operation IN ('studio_script_import','studio_script_import_shot_specs')
      ORDER BY rowid`,
      )
      .all(contentId) as Array<{ operation: string; safe_payload_json: string }>;
    const shots = this.db
      .prepare(
        `SELECT shot_id,scene_order,shot_order,revision,archived_at
      FROM studio_shots WHERE content_id=? ORDER BY scene_order,shot_order,shot_id`,
      )
      .all(contentId) as Array<{
      shot_id: string;
      scene_order: number;
      shot_order: number | null;
      revision: number;
      archived_at: string | null;
    }>;
    return { sources, audits, shots };
  }
}
