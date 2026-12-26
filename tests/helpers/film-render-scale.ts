import type { SQLInputValue } from 'node:sqlite';
import type { EditorAssemblyPin, FilmDocumentV1 } from '../../packages/contracts/src/studio-editor';
import { canonicalEditorJson, editorSha256 } from '../../packages/domain/src/editor-canonical';
import { filmRenderFixture } from './film-render';
export async function filmScaleFixture(count: number) {
  const f = await filmRenderFixture(),
    db = f.h.db;
  try {
    const copy = (
      table: string,
      where: string,
      values: SQLInputValue[],
      overrides: Record<string, SQLInputValue>,
    ) => {
      const rows = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...values) as Array<
        Record<string, SQLInputValue>
      >;
      if (!rows.length) throw Error(`Missing scale seed ${table}`);
      for (const row of rows) {
        const record = { ...row, ...overrides },
          columns = Object.keys(record);
        db.prepare(
          `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        ).run(...columns.map((c) => record[c]!));
      }
    };
    const pins: EditorAssemblyPin[] = [];
    // Clone valid immutable fixture snapshots with FK/039 triggers enabled. Each Scene pin is
    // distinct; media content is intentionally shared. All rendering below uses normal services.
    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < count; i++) {
        const assemblyId = `scale_a_${i}`,
          timelineId = `scale_t_${i}`;
        copy('studio_assemblies', 'id=?', ['film_render_scene_assembly'], {
          id: assemblyId,
          ordinal: i + 2,
          title: `Scale Scene ${i}`,
        });
        copy('studio_timelines', 'id=?', ['film_render_scene_timeline'], {
          id: timelineId,
          assembly_id: assemblyId,
          history_cursor_id: null,
        });
        copy(
          'studio_timeline_revisions',
          'timeline_id=? AND revision=2',
          ['film_render_scene_timeline'],
          { timeline_id: timelineId, assembly_id: assemblyId },
        );
        copy(
          'studio_timeline_revision_sources',
          'timeline_id=? AND timeline_revision=2',
          ['film_render_scene_timeline'],
          { timeline_id: timelineId },
        );
        pins.push({ assemblyId, assemblyRevision: 1, timelineId, timelineRevision: 2 });
      }
      const document = f.h.store.editorRead({ kind: 'film', id: f.film.timelineId })!.data
        .document as FilmDocumentV1;
      document.refs = pins.map((pin, i) => ({
        refId: `scale_ref_${i}`,
        pin,
        startFrame: String(i * 60),
      }));
      db.prepare('INSERT INTO studio_timeline_revisions VALUES (?,2,?,1,?,?,?)').run(
        f.film.timelineId,
        f.film.assemblyId,
        canonicalEditorJson(document),
        editorSha256(document),
        '2026-10-25T00:00:00.000Z',
      );
      const insert = db.prepare('INSERT INTO studio_film_revision_refs VALUES (?,2,?,?,?,?,?,?,?)');
      for (const [i, ref] of document.refs.entries())
        insert.run(
          f.film.timelineId,
          ref.refId,
          i,
          Number(ref.startFrame),
          ref.pin.assemblyId,
          1,
          ref.pin.timelineId,
          2,
        );
      db.prepare('UPDATE studio_timelines SET revision=2 WHERE id=?').run(f.film.timelineId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    return f;
  } catch (error) {
    f.h.close();
    throw error;
  }
}
