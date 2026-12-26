import { describe, expect, it } from 'vitest';
import { compositionTranslation } from '../../packages/domain/src/editor-composition';

type Items = Parameters<typeof compositionTranslation>[1];
const baseline: Items = {
  clips: [
    {
      id: 'v',
      revision: 1,
      startFrame: '10',
      sourceInPTS: '0',
      sourceOutPTS: '90',
      durationFrames: '90',
      segmentId: 'segment',
      segmentRevision: 1,
      trackId: 'video',
      linkedGroupId: 'av',
      gainDb: 0,
      muted: false,
      fades: { in: null, out: null },
      opacityFades: { in: null, out: null },
      fit: { mode: 'contain' },
      enabled: true,
      locked: false,
      archived: false,
    },
    { id: 'a', revision: 1, startFrame: '10', trackId: 'audio', linkedGroupId: 'av' },
  ],
  markers: [
    {
      id: 'm',
      revision: 1,
      frame: '100',
      endFrame: '120',
      label: 'own',
      reservesTime: true,
      archived: false,
    },
  ],
  tracks: [
    { id: 'video', revision: 1, order: 0, gainDb: 0, muted: false, enabled: true, locked: false },
  ],
  groups: [{ id: 'g', offsetFrames: '10', childAssemblyRevision: 1, childTimelineRevision: 1 }],
  links: [{ id: 'av', clipIds: ['v', 'a'] }],
};
const translated = (delta: bigint): Items => {
  const d = structuredClone(baseline);
  for (const c of d.clips!) {
    c.startFrame = String(BigInt(String(c.startFrame)) + delta);
    c.revision = 5;
  }
  for (const m of d.markers!) {
    m.frame = String(BigInt(String(m.frame)) + delta);
    m.endFrame = String(BigInt(String(m.endFrame)) + delta);
    m.revision = 5;
  }
  d.tracks![0]!.revision = 5;
  d.groups![0]!.offsetFrames = String(10n + delta);
  return d;
};
describe('ENGINE-A R4 exact F1 comparison', () => {
  it.each([0n, 12n, -10n])(
    'accepts revision-only clip/marker/track bookkeeping after delta %s',
    (delta) => {
      expect(compositionTranslation(baseline, translated(delta), 'g')).toEqual({
        offset: String(10n + delta),
        conflicts: [],
      });
    },
  );
  const edits: Array<[string, string, unknown]> = [
    ['clips', 'sourceInPTS', '1'],
    ['clips', 'sourceOutPTS', '89'],
    ['clips', 'durationFrames', '89'],
    ['clips', 'segmentId', 'other'],
    ['clips', 'segmentRevision', 2],
    ['clips', 'trackId', 'other'],
    ['clips', 'linkedGroupId', null],
    ['clips', 'gainDb', -3],
    ['clips', 'muted', true],
    ['clips', 'fades', { in: { length: '1' }, out: null }],
    ['clips', 'opacityFades', { in: null, out: { length: '1' } }],
    ['clips', 'fit', { mode: 'crop' }],
    ['clips', 'enabled', false],
    ['clips', 'locked', true],
    ['clips', 'archived', true],
    ['clips', 'startFrame', '11'],
    ['markers', 'label', 'edited'],
    ['markers', 'reservesTime', false],
    ['markers', 'endFrame', '119'],
    ['tracks', 'gainDb', -3],
    ['tracks', 'order', 1],
    ['groups', 'childAssemblyRevision', 2],
    ['groups', 'childTimelineRevision', 2],
    ['links', 'clipIds', ['v']],
  ];
  it.each(edits)('still conflicts for %s.%s', (kind, field, value) => {
    const current = translated(0n),
      item = current[kind]![0]!;
    item[field] = value;
    const conflicts = compositionTranslation(baseline, current, 'g').conflicts;
    if (field === 'startFrame') expect(conflicts).toContain('a');
    else expect(conflicts).toContain(item.id);
  });
  it('membership remains exact', () => {
    const current = translated(0n);
    current.clips!.pop();
    expect(compositionTranslation(baseline, current, 'g').conflicts).toEqual(['a']);
  });
});
