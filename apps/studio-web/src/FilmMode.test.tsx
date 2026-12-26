import { useCallback, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilmMode } from './FilmMode';
import { useEditorCommands } from './editor-commands';
import { I18nProvider } from './i18n';
import { EditorUiScope } from './ui';
import {
  BrowserApplicationError,
  type StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorAssemblyPin,
  EditorLibraryView,
  EditorOperation,
  EditorCommandResult,
  EditorCreationResult,
  EditorRecord,
  StudioEditorPersistencePort,
  TimelineDocumentV1,
  FilmDocumentV1,
} from '../../../packages/contracts/src/studio-editor';
import { nextFilmStep } from './editor-guidance';

// Keep the Node fixture's application/worker program out of the browser TypeScript graph.
type Fixture = {
  h: {
    base: { schemaVersion: 1; expectedRevision: 0; actorKind: 'fixture' };
    content: { id: string; scriptId: string };
    store: Pick<StudioEditorPersistencePort, 'editorCreate' | 'editorRead'> & {
      editorLibrary: (id: string) => EditorLibraryView;
      getKocScript: (id: string) => { revision: number } | null;
    };
    app: {
      studioScriptImport: (input: unknown) => Promise<unknown>;
      studioEditorRead: (input: unknown) => Promise<EditorRecord | null>;
      studioEditorCommand: (input: unknown) => Promise<EditorCommandResult>;
      studioEditorRootCommand: (input: unknown) => Promise<EditorCommandResult>;
      studioEditorCreate: (input: unknown) => Promise<EditorCreationResult>;
      studioEditorLibrary: (input: unknown) => Promise<EditorLibraryView>;
    };
    root: (input: Record<string, unknown>) => EditorCommandResult;
  };
  scene: (name: string, frames?: string) => EditorAssemblyPin;
  pin: (name: string) => EditorAssemblyPin;
  activate: (pin: EditorAssemblyPin) => unknown;
  create: (id?: string) => NonNullable<EditorCommandResult['filmAssembly']>;
  command: (timelineId: string, ops: EditorOperation[]) => EditorCommandResult;
  doc: (timelineId: string) => FilmDocumentV1;
  invariant: (timelineId: string) => void;
  close: () => void;
};
let coreDocument: (count: number) => TimelineDocumentV1;
let setupOperations: (doc: TimelineDocumentV1) => EditorOperation[];
let emptyEditorDocument: () => TimelineDocumentV1;
let loadFixture: (options?: Record<string, unknown>, sceneCount?: number) => Promise<Fixture>;
beforeAll(() => {
  // esbuild's Node loader must see a matching native encoder/typed-array realm, not jsdom's
  // Uint8Array constructor. Only this fixture file installs the pair; product globals stay intact.
  const bufferPrototype = Object.getPrototypeOf(
    process.getBuiltinModule('node:buffer').Buffer.prototype,
  ) as { constructor: typeof Uint8Array };
  vi.stubGlobal('Uint8Array', bufferPrototype.constructor);
  vi.stubGlobal('TextEncoder', process.getBuiltinModule('node:util').TextEncoder);
  const nodeRequire = process.getBuiltinModule('node:module').createRequire(import.meta.url);
  const { require: load } = nodeRequire('tsx/cjs/api') as {
    require: (id: string, fromFile: string) => unknown;
  };
  ({ coreDocument, setupOperations } = load(
    '../../../tests/helpers/editor-commands.ts',
    import.meta.url,
  ) as { coreDocument: typeof coreDocument; setupOperations: typeof setupOperations });
  ({ emptyEditorDocument } = load('../../../tests/helpers/editor.ts', import.meta.url) as {
    emptyEditorDocument: typeof emptyEditorDocument;
  });
  ({ filmEditorFixture: loadFixture } = load(
    '../../../tests/helpers/film-editor.ts',
    import.meta.url,
  ) as { filmEditorFixture: typeof loadFixture });
});
afterAll(() => vi.unstubAllGlobals());
const fixtures: Fixture[] = [];
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
});
afterEach(() => {
  cleanup();
  for (const f of fixtures.splice(0)) f.close();
  vi.restoreAllMocks();
});
async function fixture(sceneCount = 1) {
  const f = await loadFixture({}, sceneCount);
  fixtures.push(f);
  return f;
}
async function secondScene(f: Fixture, sceneOrder = 2) {
  const create = (input: Record<string, unknown>) =>
    f.h.store.editorCreate({ ...f.h.base, ...input } as never, 'ui_fixture');
  create({
    kind: 'owner',
    id: 'scene_owner_2',
    commandId: 'owner_2',
    workspaceId: 'workspace',
    contentId: f.h.content.id,
    scope: 'scene',
    sceneOrder,
    shotId: null,
  });
  create({
    kind: 'assembly',
    id: 'a_scene_b',
    commandId: 'assembly_b',
    ownerId: 'scene_owner_2',
    expectedOwnerRevision: 1,
    title: 'scene_b',
  });
  create({
    kind: 'timeline',
    id: 'scene_b',
    commandId: 'timeline_b',
    assemblyId: 'a_scene_b',
    expectedAssemblyRevision: 1,
    document: emptyEditorDocument(),
  });
  const d = coreDocument(1);
  d.clips[0]!.durationFrames = '30';
  d.clips[0]!.sourceOutPTS = '30';
  f.command('scene_b', setupOperations(d));
  const pin = f.pin('scene_b');
  f.h.root({
    kind: 'setActiveAssembly',
    ownerId: 'scene_owner_2',
    expectedOwnerRevision: 1,
    assemblyId: pin.assemblyId,
    expectedAssemblyRevision: 1,
  });
  return pin;
}
async function twoScenes() {
  const f = await fixture(2),
    a = f.scene('scene_a');
  f.activate(a);
  const b = await secondScene(f);
  return { f, a, b };
}
function mount(f: Fixture) {
  const onOpenScene = vi.fn(),
    onExport = vi.fn();
  const call = async <T,>(work: () => Promise<T>) => {
    try {
      return await work();
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e)
        throw new BrowserApplicationError(
          String(e.code),
          false,
          e instanceof Error ? e.message : String(e.code),
        );
      throw e;
    }
  };
  const read = vi.fn((input: unknown) => call(() => f.h.app.studioEditorRead(input))),
    command = vi.fn((input: unknown) => call(() => f.h.app.studioEditorCommand(input))),
    root = vi.fn((input: unknown) => call(() => f.h.app.studioEditorRootCommand(input)));
  const client = {
    studioEditorRead: read,
    studioEditorCommand: command,
    studioEditorRootCommand: root,
    studioEditorCreate: (input: unknown) => call(() => f.h.app.studioEditorCreate(input)),
    studioManagedAssetUrl: (id: string) => `/synthetic/${id}`,
  } as unknown as StudioBrowserClient;
  function Harness() {
    const [library, setLibrary] = useState<EditorLibraryView>(() =>
      f.h.store.editorLibrary(f.h.content.id),
    );
    const reload = useCallback(async () => {
      const fresh = await f.h.app.studioEditorLibrary({ contentId: f.h.content.id });
      setLibrary(fresh);
      return fresh;
    }, []);
    const commands = useEditorCommands(client, f.h.content.id, async () => {
      await reload();
    });
    return (
      <I18nProvider locale="vi">
        <EditorUiScope>
          <FilmMode
            client={client}
            library={library}
            controller={{ commands, reload }}
            onOpenScene={onOpenScene}
            onExport={onExport}
          />
        </EditorUiScope>
      </I18nProvider>
    );
  }
  const result = render(<Harness />);
  return { ...result, read, command, root, onOpenScene, onExport };
}
const filmHead = (f: Fixture) => {
  const a = f.h.store.editorLibrary(f.h.content.id).filmAssemblies!.at(-1)!;
  return { ...a, document: f.doc(a.timelineId!) };
};
const selects = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.film-select'));
const waitFilmReady = () =>
  waitFor(() => expect(screen.queryByText('Đang lưu Phim…')).not.toBeInTheDocument());
const waitRefs = async (container: HTMLElement, count: number) =>
  waitFor(() => {
    expect(container.querySelectorAll('.film-scene')).toHaveLength(count);
    expect(screen.queryByText('Đang lưu Phim…')).not.toBeInTheDocument();
  });

describe('M07 Film UI with the real repository (4-i)', () => {
  it('creates a Film from two active Scenes through the shared root command and shows pinned versions', async () => {
    const { f, a, b } = await twoScenes(),
      ui = mount(f);
    expect(
      screen.getByRole('button', { name: 'Tạo Phim từ các Cảnh đang dùng' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo Phim từ các Cảnh đang dùng' }));
    await waitRefs(ui.container, 2);
    expect(filmHead(f).document.refs.map((r) => r.pin)).toEqual([a, b]);
    expect(ui.root).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'createFilmFromScenes', actorKind: 'person' }),
    );
    expect(screen.queryByText('Sắp có — Đợt 2')).not.toBeInTheDocument();
    expect(
      screen.getByText('Nhạc/VO: nhập từ thư viện bên trái · chỉ nghe ở bản kết xuất'),
    ).toBeInTheDocument();
    f.invariant(filmHead(f).timelineId!);
  });
  it('reorders with the keyboard, inserts/removes explicitly and uses engine undo/redo', async () => {
    const { f } = await twoScenes();
    const film = f.create();
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    fireEvent.keyDown(selects(ui.container)[0]!, { key: 'ArrowRight', altKey: true });
    await waitFor(() =>
      expect(f.doc(film.timelineId).refs.map((r) => r.pin.timelineId)).toEqual([
        'scene_b',
        'scene_a',
      ]),
    );
    await waitFilmReady();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm Cảnh 1' }));
    await waitRefs(ui.container, 3);
    fireEvent.click(selects(ui.container).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ khỏi Phim' }));
    await waitRefs(ui.container, 2);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    await waitRefs(ui.container, 3);
    fireEvent.click(screen.getByRole('button', { name: 'Làm lại' }));
    await waitRefs(ui.container, 2);
    f.invariant(film.timelineId);
  });
  it('omits an unbuilt script Scene from this Film, closes its reserved time and supports undo', async () => {
    const f = await fixture(3);
    f.activate(f.scene('scene_a'));
    await secondScene(f, 3);
    const film = f.create();
    const before = structuredClone(f.doc(film.timelineId));
    const sceneHeads = f.h.store.editorLibrary(f.h.content.id).scenes.map((s) => s.assemblies);
    expect(before.refs.map((r) => r.startFrame)).toEqual(['0', '90']);
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    expect(ui.container.querySelector('[data-film-frame]')).toHaveTextContent('/ 120 khung');
    expect(ui.container.querySelectorAll('.film-gap')).toHaveLength(0);
    fireEvent.click(ui.container.querySelector('.film-placeholder .film-select')!);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ khỏi Phim' }));
    await waitFor(() => expect(ui.container.querySelectorAll('.film-placeholder')).toHaveLength(0));
    expect(f.doc(film.timelineId).refs.map((r) => r.startFrame)).toEqual(['0', '30']);
    await waitFor(() =>
      expect(ui.container.querySelector('[data-film-frame]')).toHaveTextContent('/ 60 khung'),
    );
    expect(ui.container.querySelectorAll('.film-gap')).toHaveLength(0);
    expect(f.doc(film.timelineId).markers.find((m) => m.sceneOrder === 2)?.archived).toBe(true);
    expect(f.h.store.editorLibrary(f.h.content.id).scenes.map((s) => s.assemblies)).toEqual(
      sceneHeads,
    );
    expect(f.h.store.editorLibrary(f.h.content.id).scenes.map((s) => s.sceneOrder)).toEqual([
      1, 2, 3,
    ]);
    expect(ui.command).toHaveBeenCalledWith(
      expect.objectContaining({ operations: [expect.objectContaining({ kind: 'archiveMarker' })] }),
    );
    await waitFilmReady();
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(f.doc(film.timelineId)).toEqual(before));
    await waitFor(() =>
      expect(ui.container.querySelector('[data-film-frame]')).toHaveTextContent('/ 120 khung'),
    );
    expect(ui.container.querySelectorAll('.film-placeholder')).toHaveLength(1);
    expect(ui.container.querySelectorAll('.film-gap')).toHaveLength(0);
    f.invariant(film.timelineId);
  });
  it('removes a real Scene and closes its time before the next Scene; undo restores both', async () => {
    const { f, b } = await twoScenes();
    const film = f.create();
    const before = structuredClone(f.doc(film.timelineId));
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    expect(ui.container.querySelector('[data-film-frame]')).toHaveTextContent('/ 60 khung');
    fireEvent.click(ui.container.querySelector('.film-scene .film-select')!);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ khỏi Phim' }));
    await waitRefs(ui.container, 1);
    expect(f.doc(film.timelineId).refs).toEqual([{ ...before.refs[1]!, pin: b, startFrame: '0' }]);
    expect(ui.container.querySelector('[data-film-frame]')).toHaveTextContent('/ 30 khung');
    expect(ui.container.querySelectorAll('.film-gap')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    await waitRefs(ui.container, 2);
    expect(f.doc(film.timelineId)).toEqual(before);
    expect(ui.container.querySelector('[data-film-frame]')).toHaveTextContent('/ 60 khung');
    expect(ui.container.querySelectorAll('.film-gap')).toHaveLength(0);
    f.invariant(film.timelineId);
  });
  it('confirms old/new pin, duration delta and affected audio before an atomic pin update; undo restores it', async () => {
    const { f, a } = await twoScenes();
    const film = f.create();
    const audio = coreDocument(3),
      track = audio.tracks[2]!,
      clip = { ...audio.clips[2]!, startFrame: '30', durationFrames: '30', sourceOutPTS: '48000' };
    f.command(film.timelineId, [
      { kind: 'addTrack', track },
      { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
    ]);
    const before = JSON.stringify(f.doc(film.timelineId));
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    f.command('scene_a', [
      {
        kind: 'trim',
        clipId: 'clip_0',
        edge: 'out',
        sourceInPTS: '0',
        sourceOutPTS: '60',
        rippleTrackIds: [],
      },
    ]);
    expect(JSON.stringify(f.doc(film.timelineId))).toBe(before);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Thêm thao tác' }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đọc lại Phim' }));
    await screen.findByText('Có bản Cảnh mới');
    fireEvent.click(selects(ui.container)[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Dùng bản Cảnh mới' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Dùng bản Cảnh mới' });
    expect(within(dialog).getByText('r2 → r3')).toBeInTheDocument();
    expect(within(dialog).getByText(/Δ thời lượng: 30 khung/u)).toBeInTheDocument();
    expect(within(dialog).getByText(/Clip đổi overlap: clip_2/u)).toBeInTheDocument();
    expect(JSON.stringify(f.doc(film.timelineId))).toBe(before);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận dùng bản Cảnh' }));
    await waitFor(() => expect(f.doc(film.timelineId).refs[0]!.pin.timelineRevision).toBe(3));
    expect(f.doc(film.timelineId).refs[1]!.startFrame).toBe('60');
    expect(f.doc(film.timelineId).clips).toEqual([clip]);
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'Dùng bản Cảnh mới' }),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(f.doc(film.timelineId).refs[0]!.pin).toEqual(a));
    expect(f.doc(film.timelineId).clips).toEqual([clip]);
    f.invariant(film.timelineId);
  });
  it('labels provisional time honestly, resizes with undo and replaces only after explicit Scene completion', async () => {
    const f = await fixture(),
      film = f.create(),
      ui = mount(f);
    await screen.findByText('Thời lượng tạm 2 s — chưa phải thời lượng Cảnh');
    fireEvent.click(selects(ui.container)[0]!);
    expect(screen.getByRole('button', { name: 'Thay bằng bản Cảnh' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Đổi thời lượng' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Thời lượng giữ chỗ (khung)' }), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thời lượng' }));
    await waitFor(() => expect(f.doc(film.timelineId).markers[0]!.endFrame).toBe('90'));
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'Đổi thời lượng giữ chỗ' }),
      ).not.toBeInTheDocument(),
    );
    await waitFilmReady();
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(f.doc(film.timelineId).markers[0]!.endFrame).toBe('60'));
    await waitFilmReady();
    const bytes = JSON.stringify(f.doc(film.timelineId));
    const ready = f.scene('ready');
    f.activate(ready);
    expect(JSON.stringify(f.doc(film.timelineId))).toBe(bytes);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Thêm thao tác' }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đọc lại Phim' }));
    await screen.findByText('Đã có bản Cảnh để thay giữ chỗ');
    fireEvent.click(selects(ui.container)[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Thay bằng bản Cảnh' }));
    await waitRefs(ui.container, 1);
    expect(f.doc(film.timelineId).refs[0]!.pin).toEqual(ready);
    f.invariant(film.timelineId);
  });
  it('discloses Film audio and Scene audio-only omissions without a second audio player', async () => {
    const { f } = await twoScenes();
    const audio = coreDocument(3),
      track = audio.tracks[2]!,
      clip = audio.clips[2]!;
    f.command('scene_a', [
      { kind: 'insert', clip, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] },
    ]);
    const film = f.create();
    f.command(film.timelineId, [
      { kind: 'addTrack', track },
      {
        kind: 'insert',
        clip: { ...clip, id: 'film_music' },
        mode: 'overwrite',
        rippleTrackIds: [],
        overwriteClipIds: [],
      },
    ]);
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    expect(screen.getByText('Không phát trong xem thử — nghe ở bản kết xuất')).toBeInTheDocument();
    expect(ui.container.querySelector('audio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Khác bản xuất/u }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Khác bản xuất' });
    expect(within(dialog).getByText(/Âm thanh Phim không phát: fixture/u)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Âm thanh Phim không phát: film_music/u)).toBeNull();
    expect(
      within(dialog).getByText(/âm thanh riêng của Cảnh không phát: clip_2/u),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/Bản trộn chưa sẵn sàng\. Bấm Phát/u)).toBeInTheDocument();
    f.invariant(film.timelineId);
  });
  it('names every Film using the Scene and links directly to the selected Film version', async () => {
    const { f } = await twoScenes();
    const one = f.create('first_film'),
      two = f.create('second_film');
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    fireEvent.click(selects(ui.container)[0]!);
    const first = screen.getByRole('link', { name: 'Phim “first_film” r1' }),
      second = screen.getByRole('link', { name: 'Phim “second_film” r1' });
    expect(second).toBeInTheDocument();
    fireEvent.click(first);
    fireEvent.click(screen.getByRole('tab', { name: 'Bản dựng' }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Bản Phim' })).toHaveValue(one.assemblyId),
    );
    expect(f.doc(one.timelineId).refs).toHaveLength(2);
    expect(f.doc(two.timelineId).refs).toHaveLength(2);
    expect(ui.root).not.toHaveBeenCalled();
  });
  it('version selection never activates it implicitly; activation is a separate existing CAS command', async () => {
    const { f } = await twoScenes();
    const one = f.create('first'),
      two = f.create('second');
    f.h.root({
      kind: 'setActiveAssembly',
      ownerId: one.ownerId,
      expectedOwnerRevision: 1,
      assemblyId: one.assemblyId,
      expectedAssemblyRevision: 1,
    });
    const ui = mount(f);
    await waitRefs(ui.container, 2);
    fireEvent.click(screen.getByRole('tab', { name: 'Bản dựng' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Bản Phim' }), {
      target: { value: two.assemblyId },
    });
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Bản Phim' })).toHaveValue(two.assemblyId),
    );
    expect(f.h.store.editorLibrary(f.h.content.id).filmOwner!.activeAssemblyId).toBe(
      one.assemblyId,
    );
    expect(ui.root).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Dùng bản Phim này' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dùng bản Phim này' }));
    await waitFor(() =>
      expect(f.h.store.editorLibrary(f.h.content.id).filmOwner!.activeAssemblyId).toBe(
        two.assemblyId,
      ),
    );
    expect(ui.root).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'setActiveAssembly', expectedOwnerRevision: 2 }),
    );
  });
  it('offers source fixes and never presents an unbuilt Scene as an insertable ref', async () => {
    const f = await fixture(),
      ui = mount(f);
    expect(screen.getByRole('button', { name: 'Thêm Cảnh 1' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mở Cảnh 1' }));
    expect(ui.onOpenScene).toHaveBeenCalledWith(1);
    expect(nextFilmStep(null).target).toBe('create');
  });
});
