import { observeFilmWork, type FilmWorkMark } from '../../packages/application/src/film-work';
import { resetImmutableEditorRevisions } from '../../packages/persistence/src/editor-revision-cache';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi } from 'vitest';
import { filmScaleFixture } from '../helpers/film-render-scale';
import * as canonical from '../../packages/domain/src/editor-canonical';
import {
  timelineDocumentV1Schema,
  filmDocumentV1Schema,
  editorProbeSchema,
  type FilmDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { renderTimelineSnapshotSchema } from '../../packages/contracts/src/editor-render';
import { StudioEditorRepository } from '../../packages/persistence/src/studio-editor';
import { evaluateRenderProfile } from '../../packages/domain/src/render-profile';
import { LOCAL_RENDER_COMPILER_VERSION } from '../../packages/domain/src/local-render-compiler';
import { compileFilmRender } from '../../packages/domain/src/film-render-compiler';
const count = Number(process.env.ECHOO_FILM_STRUCTURAL_REFS ?? 300);
describe('M07 completion cold phase profile', () => {
  it(`${count} distinct pins record non-exclusive nested phases without a scale verdict`, async () => {
    const f = await filmScaleFixture(count),
      initialPhases: Record<string, { ms: number; calls: number }> = {};
    let phases = initialPhases;
    const measure = <T>(name: string, fn: () => T): T => {
      const start = performance.now();
      try {
        return fn();
      } finally {
        const p = (phases[name] ??= { ms: 0, calls: 0 });
        p.ms += performance.now() - start;
        p.calls++;
      }
    };
    try {
      const pin = f.pin(),
        document = f.h.store.editorRead({ kind: 'timeline', id: pin.timelineId })!.data
          .document as FilmDocumentV1,
        profile = evaluateRenderProfile(document.output, 'auto').preset!;
      await f.tools.checkReadOnly('D:\\configured-tools');
      const identity = await f.tools.verify('D:\\configured-tools');
      const toolchain = {
        compilerVersion: LOCAL_RENDER_COMPILER_VERSION,
        ffmpegVersion: identity.ffmpeg.version,
        ffprobeVersion: identity.ffprobe.version,
        binaryDigests: { ffmpeg: identity.ffmpeg.sha256, ffprobe: identity.ffprobe.sha256 },
        buildConfiguration: [
          `configuration_${canonical.editorSha256(identity.buildConfiguration)}`,
        ],
        encoderImplementation: 'libx264',
        platformProfile: 'windows_x64_software',
      };
      const sql = DatabaseSync.prototype.prepare;
      vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
        this: DatabaseSync,
        query,
      ) {
        return measure(
          /^\s*(INSERT|UPDATE|DELETE)/iu.test(query) ? 'persistence_prepare' : 'sql_prepare',
          () => {
            const statement = sql.call(this, query);
            return new Proxy(statement, {
              get(target, key) {
                const value: unknown = Reflect.get(target, key, target);
                if (typeof value !== 'function') return value;
                return (...args: unknown[]) =>
                  measure(key === 'run' ? 'persistence_write' : 'sql_read', () =>
                    Reflect.apply(value as (...args: unknown[]) => unknown, target, args),
                  );
              },
            });
          },
        );
      });
      const parse = JSON.parse;
      vi.spyOn(JSON, 'parse').mockImplementation((...args) =>
        measure('json_parse', () => Reflect.apply(parse, JSON, args) as unknown),
      );
      for (const schema of [
        timelineDocumentV1Schema,
        filmDocumentV1Schema,
        editorProbeSchema,
        renderTimelineSnapshotSchema,
      ])
        for (const method of ['parse', 'safeParse'] as const) {
          const original = schema[method];
          vi.spyOn(schema, method).mockImplementation(((...args: unknown[]) =>
            measure(
              'schema_validation',
              () => Reflect.apply(original, schema, args) as unknown,
            )) as never);
        }
      const hash = canonical.editorSha256;
      vi.spyOn(canonical, 'editorSha256').mockImplementation((value) =>
        measure('canonical_sha256', () => hash(value)),
      );
      const json = canonical.canonicalEditorJson;
      vi.spyOn(canonical, 'canonicalEditorJson').mockImplementation((value) =>
        measure('canonical_json', () => json(value)),
      );
      const build = f.editor.buildRenderSpec.bind(f.editor);
      vi.spyOn(f.editor, 'buildRenderSpec').mockImplementation((...args) =>
        measure('scene_spec_build', () => build(...args)),
      );
      let depth = 0;
      const read = StudioEditorRepository.prototype.read;
      vi.spyOn(StudioEditorRepository.prototype, 'read').mockImplementation(function (
        this: StudioEditorRepository,
        ...args
      ) {
        const isFilm = args[0].id === pin.timelineId;
        depth++;
        try {
          return measure(
            isFilm && depth === 1
              ? 'film_read_resolve'
              : args[0].kind === 'timeline'
                ? 'child_or_scene_loading'
                : 'repository_read',
            () => read.apply(this, args),
          );
        } finally {
          depth--;
        }
      });
      resetImmutableEditorRevisions();
      (f.port as unknown as { statements: Map<string, unknown> }).statements.clear();
      const coldMarks: FilmWorkMark[] = [],
        warmMarks: FilmWorkMark[] = [];
      const start = performance.now(),
        built = await observeFilmWork(
          (mark) => coldMarks.push(mark),
          () =>
            f.editor.buildFilmRenderSpec(
              pin,
              toolchain,
              profile,
              canonical.editorSha256({ profile: 'm07_structural_qc', version: 1 }),
            ),
        ),
        plan = measure('film_compile', () =>
          compileFilmRender(
            built.spec,
            Object.fromEntries(built.spec.parts.map((p, i) => [p.digest, i])),
            {},
          ),
        ),
        wallMs = performance.now() - start;
      const coldPhases = structuredClone(phases);
      phases = {};
      const warmStart = performance.now(),
        warmBuilt = await observeFilmWork(
          (mark) => warmMarks.push(mark),
          () =>
            f.editor.buildFilmRenderSpec(
              pin,
              toolchain,
              profile,
              canonical.editorSha256({ profile: 'm07_structural_qc', version: 1 }),
            ),
        ),
        warmWallMs = performance.now() - warmStart;
      expect(warmBuilt.digest).toBe(built.digest);
      const warmPhases = structuredClone(phases);
      phases = {};
      measure('persistence_total', () =>
        f.port.prepareRender(
          built.spec,
          new TextDecoder().decode(built.canonicalBytes),
          built.digest,
          built.partSpecs,
          built.preparedPartBytes,
          built.canonicalIdentity,
        ),
      );
      expect(plan.inputCount).toBe(2);
      expect(built.spec.parts).toHaveLength(count * 2);
      const grouped = (marks: FilmWorkMark[]) => {
        const open = new Map<number, FilmWorkMark>(),
          totals: Record<string, { ms: number; calls: number }> = {};
        for (const mark of marks) {
          if (mark.kind === 'enter') open.set(mark.id, mark);
          if (mark.kind === 'exit') {
            const start = open.get(mark.id);
            if (start) {
              const name = mark.label.replace(/\[\d+\]$/u, '[]'),
                total = (totals[name] ??= { ms: 0, calls: 0 });
              total.ms += mark.at - start.at;
              total.calls++;
              open.delete(mark.id);
            }
          }
        }
        return totals;
      };
      await writeFile(
        path.resolve(
          `tmp/wave2-completion-profile-${process.env.ECHOO_FILM_PROFILE_STAGE ?? 'before'}-${count}.json`,
        ),
        JSON.stringify(
          {
            refs: count,
            wallMs,
            warmWallMs,
            identityStats: built.identityStats,
            warmIdentityStats: warmBuilt.identityStats,
            coldPhases,
            warmPhases,
            coldLabelled: grouped(coldMarks),
            warmLabelled: grouped(warmMarks),
            persistencePhases: phases,
            nestedPhases: true,
            cold: true,
          },
          null,
          2,
        ),
      );
    } finally {
      vi.restoreAllMocks();
      f.h.close();
    }
  }, 120000);
});
