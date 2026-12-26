import { beforeAll, describe, expect, it } from 'vitest';
import type {
  EditorLibraryAssemblyView,
  EditorLibraryView,
} from '../../packages/contracts/src/studio-editor';
type SceneShot = EditorLibraryView['scenes'][number]['shots'][number];
type SceneBlock = EditorLibraryView['scenes'][number]['assemblies'][number]['blocks'][number];
const load = () => import('../../apps/studio-web/src/scene-model.js');
let shotStatus: Awaited<ReturnType<typeof load>>['shotStatus'];
beforeAll(async () => {
  ({ shotStatus } = await load());
});

const build = (id: string, ordinal = 1): EditorLibraryAssemblyView => ({
  assemblyId: id,
  title: id,
  ordinal,
  revision: 2,
  archived: false,
  createdBy: 'shot_cut',
  timelineId: `timeline_${id}`,
  timelineRevision: 3,
  historyCursorId: null,
  fps: { num: 24, den: 1 },
  durationFrames: '24',
  clips: [
    {
      clipId: 'clip',
      revision: 1,
      trackId: 'track',
      segmentId: 'segment',
      segmentRevision: 1,
      sourceInPTS: '0',
      sourceOutPTS: '24',
      startFrame: '0',
      durationFrames: '24',
    },
  ],
});
const shot = (builds: EditorLibraryAssemblyView[], active: string | null = null): SceneShot => ({
  key: 'shot',
  shotId: 'shot',
  shotOrder: 1,
  isPrimary: true,
  archived: false,
  targetSeconds: 1,
  owner: { ownerId: 'owner', revision: 4, activeAssemblyId: active },
  choice: null,
  takes: [],
  segments: [],
  assemblies: builds,
});
const block = (id = 'a'): SceneBlock => ({
  groupId: 'group',
  shotKey: 'shot',
  pinnedAssemblyArchived: false,
  pin: { assemblyId: id, assemblyRevision: 2, timelineId: `timeline_${id}`, timelineRevision: 3 },
  startFrame: '0',
  endFrame: '24',
  childExtentFrames: '24',
  localEditIds: [],
});
describe('M07 shared Shot handoff status', () => {
  it('has no build until a usable build exists', () => {
    expect(shotStatus(shot([]))).toMatchObject({ kind: 'no_build', label: 'Chưa chọn footage' });
  });
  it('does not complete a draft implicitly and chooses the latest usable ordinal', () => {
    const s = shot([build('new', 3), build('old'), { ...build('empty', 4), clips: [] }]);
    const before = structuredClone(s);
    expect(shotStatus(s)).toMatchObject({ kind: 'draft_not_active', draft: { assemblyId: 'new' } });
    expect(s).toEqual(before);
  });
  it('uses only the explicit active build even when a newer draft exists', () => {
    const s = shot([build('new', 5), build('a')], 'a');
    expect(shotStatus(s)).toMatchObject({
      kind: 'ready',
      active: { assembly: { assemblyId: 'a' } },
    });
  });
  it.each(['archived', 'clips', 'timelineId', 'timelineRevision'] as const)(
    'does not count an active build with invalid %s as ready',
    (field) => {
      const invalid = build('a');
      if (field === 'archived') invalid.archived = true;
      if (field === 'clips') invalid.clips = [];
      if (field === 'timelineId') invalid.timelineId = null;
      if (field === 'timelineRevision') invalid.timelineRevision = null;
      expect(shotStatus(shot([invalid], 'a')).kind).toBe('no_build');
      expect(shotStatus(shot([invalid, build('draft', 2)], 'a')).kind).toBe('draft_not_active');
    },
  );
  it('does not treat a dangling active id as completed', () => {
    expect(shotStatus(shot([build('a')], 'missing')).kind).toBe('draft_not_active');
  });
  it('identifies the exact build already pinned in the Scene', () => {
    expect(shotStatus(shot([build('a')], 'a'), [block()])).toMatchObject({ kind: 'in_scene' });
  });
  it.each(['assembly', 'timeline'] as const)(
    'detects a newer %s revision without moving the pin',
    (kind) => {
      const b = block();
      if (kind === 'assembly') b.pin.assemblyRevision = 1;
      else b.pin.timelineRevision = 1;
      const before = structuredClone(b);
      expect(shotStatus(shot([build('a')], 'a'), [b]).kind).toBe('newer_than_pin');
      expect(b).toEqual(before);
    },
  );
  it('detects a different promoted build, preserving every old pin', () => {
    const blocks = [block('a'), { ...block('b'), groupId: 'second' }];
    const before = structuredClone(blocks);
    expect(shotStatus(shot([build('a'), build('b', 2)], 'b'), blocks).kind).toBe('newer_than_pin');
    expect(blocks).toEqual(before);
  });
  it('ignores other shots and does not flag an unpromoted draft as a new Scene version', () => {
    const s = shot([build('a'), build('draft', 2)], 'a');
    expect(shotStatus(s, [{ ...block('other'), shotKey: 'other' }]).kind).toBe('ready');
    expect(shotStatus(s, [block()]).kind).toBe('in_scene');
  });
});
