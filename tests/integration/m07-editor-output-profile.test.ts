import { afterEach, describe, expect, it } from 'vitest';
import {
  EditorError,
  type EditorOperation,
  type TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  type CommandFixture,
} from '../helpers/editor-commands';
import { multitrackEditorDocument } from '../helpers/editor';
import { simulateEditorCommands } from '../../packages/domain/src/editor-commands';
import { convertEditorTicks } from '../../packages/domain/src/editor';

type Profile = Extract<EditorOperation, { kind: 'setOutputProfile' }>;
/** Explicit test fixture plan, independently enumerating every frame field in the rich document. */
function richPlan(d: TimelineDocumentV1): NonNullable<Profile['conversionPlan']> {
  return [
    ...d.clips.flatMap((c) => [
      {
        kind: 'clip' as const,
        id: c.id,
        field: 'startFrame' as const,
        from: c.startFrame,
        to: String(BigInt(c.startFrame) * 2n),
      },
      {
        kind: 'clip' as const,
        id: c.id,
        field: 'durationFrames' as const,
        from: c.durationFrames,
        to: String(BigInt(c.durationFrames) * 2n),
      },
    ]),
    ...d.markers.flatMap((m) => [
      {
        kind: 'marker' as const,
        id: m.id,
        field: 'frame' as const,
        from: m.frame,
        to: String(BigInt(m.frame) * 2n),
      },
      {
        kind: 'marker' as const,
        id: m.id,
        field: 'endFrame' as const,
        from: m.endFrame!,
        to: String(BigInt(m.endFrame!) * 2n),
      },
    ]),
    ...d.transitions
      .filter((t) => t.kind === 'video')
      .flatMap((t) =>
        (['durationFrames', 'fromHandleFrames', 'toHandleFrames'] as const).map((field) => ({
          kind: 'transition' as const,
          id: t.id,
          field,
          from: t[field],
          to: String(BigInt(t[field]) * 2n),
        })),
      ),
    ...d.compositionGroups.map((g) => ({
      kind: 'compositionGroup' as const,
      id: g.id,
      field: 'offsetFrames' as const,
      from: g.offsetFrames,
      to: String(BigInt(g.offsetFrames) * 2n),
    })),
  ];
}
describe('setOutputProfile on the existing atomic command path', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    cleanup.splice(0).forEach((close) => close());
  });
  async function fixture() {
    const h = await commandFixture();
    cleanup.push(h.close);
    h.command(setupOperations(coreDocument(2)));
    return h;
  }
  const doc = (h: CommandFixture) => h.head().data.document as TimelineDocumentV1;
  const profile = (d: TimelineDocumentV1, fps = d.output.fps): Profile => ({
    kind: 'setOutputProfile',
    output: { ...d.output, fps, fitPolicy: 'contain' },
  });
  function noWrite(h: CommandFixture, op: Profile, ids: string[]) {
    const before = h.snapshot();
    try {
      h.command([op]);
      throw new Error('Expected refusal');
    } catch (e) {
      expect(e).toBeInstanceOf(EditorError);
      expect((e as EditorError).code).toBe('EDITOR_PROFILE_CONFLICT');
      expect((e as EditorError).affectedIds).toEqual(expect.arrayContaining(ids));
    }
    expect(h.snapshot()).toEqual(before);
  }
  it('commits size/fit only without a plan, replays the receipt, refuses changed command payload and supports undo', async () => {
    const h = await fixture(),
      before = doc(h),
      op = profile(before);
    op.output.width = 720;
    op.output.height = 1280;
    op.output.fitPolicy = 'crop';
    const input = h.envelope([op], 'profile');
    const result = await h.app.studioEditorCommand(input);
    expect(result.kind).toBe('edit');
    expect(result.revision).toBe(3);
    expect(doc(h)).toEqual({ ...before, output: op.output });
    expect(await h.app.studioEditorCommand(input)).toEqual(result);
    const snapshot = h.snapshot();
    await expect(
      h.app.studioEditorCommand({
        ...input,
        operations: [{ ...op, output: { ...op.output, width: 1080 } }],
      }),
    ).rejects.toMatchObject({ code: 'EDITOR_COMMAND_ID_REUSED' });
    expect(h.snapshot()).toEqual(snapshot);
    h.command([{ kind: 'undo' }]);
    expect(doc(h)).toEqual(before);
  });
  it('commits a complete exact FPS plan, preserves source/sample/MS fields, and refuses missing, extra, duplicate, stale and inexact mappings with ids', async () => {
    const h = await fixture(),
      before = doc(h),
      op = profile(before, { num: 60, den: 1 });
    op.conversionPlan = richPlan(before);
    noWrite(h, { ...op, conversionPlan: op.conversionPlan.slice(1) }, ['clip_0']);
    const missingPlan = structuredClone(op);
    delete missingPlan.conversionPlan;
    noWrite(h, missingPlan, ['clip_0', 'clip_1']);
    noWrite(h, { ...op, conversionPlan: [...op.conversionPlan, op.conversionPlan[0]!] }, [
      'clip_0',
    ]);
    const inexact = structuredClone(op);
    inexact.conversionPlan![1]!.to = '179';
    noWrite(h, inexact, ['clip_0']);
    const stale = structuredClone(op);
    stale.conversionPlan![0]!.from = '1';
    noWrite(h, stale, ['clip_0']);
    const unknown = structuredClone(op);
    unknown.conversionPlan!.push({ ...op.conversionPlan[0]!, id: 'unknown' });
    noWrite(h, unknown, ['unknown']);
    h.command([op]);
    expect(doc(h).clips).toEqual(
      before.clips.map((c) => ({
        ...c,
        revision: c.revision + 1,
        startFrame: String(BigInt(c.startFrame) * 2n),
        durationFrames: String(BigInt(c.durationFrames) * 2n),
      })),
    );
    expect(doc(h).output).toEqual(op.output);
    h.command([{ kind: 'undo' }]);
    expect(doc(h)).toEqual(before);
    const fractional = profile(before, { num: 30000, den: 1001 });
    fractional.conversionPlan = richPlan(before);
    noWrite(h, fractional, ['clip_0', 'clip_1']);
  });
  it('maps all rich frame fields, including fades, markers, transition handles and composition offset; sample fades/audio crossfade/ducking milliseconds remain exact', () => {
    const d = multitrackEditorDocument(8);
    d.tracks[0]!.opacityFades.in = { length: '3', unit: 'frames', curve: 'linear' };
    d.clips[2]!.fades.out = { length: '4', unit: 'frames', curve: 'linear' };
    // Different fade units on one clip are supported by the document, with their native units.
    const op = profile(d, { num: 60, den: 1 });
    op.conversionPlan = [
      ...richPlan(d),
      { kind: 'track', id: 'track_0', field: 'opacityFades.in', from: '3', to: '6' },
      { kind: 'clip', id: 'clip_2', field: 'fades.out', from: '4', to: '8' },
    ];
    const simulate = (p: Profile) =>
      simulateEditorCommands(
        d,
        [p],
        (c) => ({ num: 1, den: c.lanes.includes('video') ? 30 : 48000 }),
        () => 'unused',
      ).document;
    const after = simulate(op);
    expect(after.tracks[0]!.opacityFades.in!.length).toBe('6');
    expect(after.clips[2]!.fades).toEqual({
      in: d.clips[2]!.fades.in,
      out: { length: '8', unit: 'frames', curve: 'linear' },
    });
    expect(after.markers).toEqual(
      d.markers.map((m) => ({ ...m, revision: 2, frame: '0', endFrame: '180' })),
    );
    expect(after.transitions).toEqual([
      { ...d.transitions[0], durationFrames: '12', fromHandleFrames: '12', toHandleFrames: '12' },
      d.transitions[1],
    ]);
    expect(after.ducking).toEqual(d.ducking);
    expect(after.compositionGroups).toEqual(d.compositionGroups);
    for (const p of op.conversionPlan) {
      const changed = { ...op, conversionPlan: op.conversionPlan.filter((v) => v !== p) };
      expect(() => simulate(changed)).toThrowError(
        new EditorError('EDITOR_PROFILE_CONFLICT', [p.id]),
      );
      expect(convertEditorTicks(p.from, { num: 1, den: 30 }, { num: 1, den: 60 })).toBe(p.to);
    }
  });
});
