import {
  EditorError,
  type EditorOperation,
  type TimelineDocumentV1,
} from '../../contracts/src/studio-editor';
import { convertEditorTicks } from './editor';

/** All frame-valued fields, including archived elements and composition placements. Sample and
 * millisecond values retain their own timebase. No ducking field currently has a frame unit. */
export function setEditorOutputProfile(
  d: TimelineDocumentV1,
  op: Extract<EditorOperation, { kind: 'setOutputProfile' }>,
): void {
  const old = d.output.fps,
    next = op.output.fps;
  const changed = BigInt(old.num) * BigInt(next.den) !== BigInt(next.num) * BigInt(old.den);
  if (op.output.sampleRate !== d.output.sampleRate)
    throw new EditorError('EDITOR_PROFILE_CONFLICT', ['sampleRate']);
  const fields: Array<{
    kind: string;
    id: string;
    field: string;
    from: string;
    set: (v: string) => void;
  }> = [];
  const add = (kind: string, id: string, field: string, from: string, set: (v: string) => void) =>
    fields.push({ kind, id, field, from, set });
  for (const [kind, items] of [
    ['clip', d.clips],
    ['track', d.tracks],
  ] as const)
    for (const item of items) {
      if ('startFrame' in item) {
        add(kind, item.id, 'startFrame', item.startFrame, (v) => {
          item.startFrame = v;
        });
        add(kind, item.id, 'durationFrames', item.durationFrames, (v) => {
          item.durationFrames = v;
        });
      }
      for (const name of ['fades', 'opacityFades'] as const)
        for (const edge of ['in', 'out'] as const) {
          const f = item[name][edge];
          if (f?.unit === 'frames')
            add(kind, item.id, `${name}.${edge}`, f.length, (v) => {
              f.length = v;
            });
        }
    }
  for (const m of d.markers) {
    add('marker', m.id, 'frame', m.frame, (v) => {
      m.frame = v;
    });
    if (m.endFrame !== null)
      add('marker', m.id, 'endFrame', m.endFrame, (v) => {
        m.endFrame = v;
      });
  }
  for (const t of d.transitions)
    if (t.kind === 'video')
      for (const key of ['durationFrames', 'fromHandleFrames', 'toHandleFrames'] as const)
        add('transition', t.id, key, t[key], (v) => {
          t[key] = v;
        });
  for (const g of d.compositionGroups)
    add('compositionGroup', g.id, 'offsetFrames', g.offsetFrames, (v) => {
      g.offsetFrames = v;
    });
  const key = (v: { kind: string; id: string; field: string }) => `${v.kind}:${v.id}:${v.field}`;
  const plan = op.conversionPlan ?? [];
  const errors = new Set<string>();
  const mapped = new Map<string, string>();
  if (changed) {
    if (!op.conversionPlan) fields.forEach((f) => errors.add(f.id));
    for (const p of plan) {
      const f = fields.find((f) => key(f) === key(p));
      if (!f || mapped.has(key(p)) || f.from !== p.from) {
        errors.add(p.id);
        continue;
      }
      try {
        const exact = convertEditorTicks(
          f.from,
          { num: old.den, den: old.num },
          { num: next.den, den: next.num },
        );
        if (exact !== p.to) errors.add(p.id);
        else mapped.set(key(p), exact);
      } catch {
        errors.add(p.id);
      }
    }
    for (const f of fields) if (!mapped.has(key(f))) errors.add(f.id);
    if (!op.conversionPlan && !fields.length) errors.add('conversionPlan');
  } else if (plan.length) plan.forEach((p) => errors.add(p.id));
  if (errors.size) throw new EditorError('EDITOR_PROFILE_CONFLICT', [...errors].sort());
  if (changed) {
    for (const f of fields) {
      const value = mapped.get(key(f));
      if (value === undefined) throw new EditorError('EDITOR_PROFILE_CONFLICT', [f.id]);
      f.set(value);
    }
    for (const item of [...d.clips, ...d.tracks, ...d.markers]) item.revision++;
  }
  d.output = structuredClone(op.output);
}
