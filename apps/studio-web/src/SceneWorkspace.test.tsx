// @vitest-environment node
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { useState } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  EditorCreate,
  EditorCommand,
  EditorRootCommand,
  EditorLibraryView,
  EditorRecord,
  EditorRead,
  EditorCreationResult,
  EditorCommandResult,
} from '../../../packages/contracts/src/studio-editor';
import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio';
import { EditorError } from '../../../packages/contracts/src/studio-editor';
import {
  BrowserApplicationError,
  type StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { useEditorCommands } from './editor-commands';
import { useSceneWorkspace } from './useSceneWorkspace';
import type { EditorStageController } from './useEditorStage';
import { useSceneEditing } from './useSceneEditing';
import { sceneDialogDefaults } from './scene-model';
const close: Array<() => void> = [];
// Node-only fixture loading keeps the worker/Playwright program out of the web TypeScript graph.
type Fixture = {
  content: StudioContentView;
  close: () => void;
  store: {
    editorLibrary: (id: string) => EditorLibraryView;
    editorRead: (input: EditorRead) => EditorRecord | null;
    editorCreate: (input: EditorCreate, correlation: string) => EditorCreationResult;
    editorCommand: (input: EditorCommand, correlation: string) => EditorCommandResult;
    editorRootCommand: (input: EditorRootCommand, correlation: string) => EditorCommandResult;
  };
};
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => { window: Window };
};
afterEach(() => {
  close
    .splice(0)
    .reverse()
    .forEach((f) => f());
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
async function harness(finished = false) {
  const { commandFixture } = await vi.importActual<{ commandFixture: () => Promise<Fixture> }>(
    '../../../tests/helpers/editor-commands',
  );
  const { sceneFixture } = await vi.importActual<{ sceneFixture: () => Promise<{ h: Fixture }> }>(
    '../../../tests/helpers/scene-editor',
  );
  const dom = new JSDOM('', { url: 'http://localhost' });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('sessionStorage', dom.window.sessionStorage);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('crypto', webcrypto);
  const h = finished ? (await sceneFixture()).h : await commandFixture();
  close.push(() => h.close());
  let lose = '',
    refuse = '',
    hold: (() => void) | null = null;
  let blockedTimeline: string | null = null,
    blockSelection = false;
  const readWaiters: Array<() => void> = [],
    selectionWaiters: Array<() => void> = [];
  const sent: Array<{ commandId: string; kind?: string }> = [];
  const answer = async (input: { commandId: string; kind?: string }, run: () => unknown) => {
    sent.push(input);
    if (refuse) {
      const code = refuse;
      refuse = '';
      throw new BrowserApplicationError(code, true, code);
    }
    let result: unknown;
    try {
      result = run();
    } catch (error) {
      if (error instanceof EditorError)
        throw new BrowserApplicationError(error.code, true, error.code);
      throw error;
    }
    if ((input.kind ?? 'content') === lose) {
      lose = '';
      throw new Error('Synthetic response lost after commit');
    }
    if (hold)
      await new Promise<void>((resolve) => {
        hold = resolve;
      });
    return result;
  };
  const client = {
    studioEditorRead: async (input: Parameters<typeof h.store.editorRead>[0]) => {
      if (input.kind === 'timeline' && input.id === blockedTimeline)
        await new Promise<void>((resolve) => readWaiters.push(resolve));
      return h.store.editorRead(input);
    },
    studioEditorCreate: async (input: EditorCreate) =>
      answer(input, () => h.store.editorCreate(input, 'ui')),
    studioEditorCommand: async (input: EditorCommand) =>
      answer(input, () => h.store.editorCommand(input, 'ui')),
    studioEditorRootCommand: async (input: EditorRootCommand) =>
      answer(input, () => h.store.editorRootCommand(input, 'ui')),
  } as unknown as StudioBrowserClient;
  const mount = () =>
    renderHook(() => {
      const [library, setLibrary] = useState(() => h.store.editorLibrary(h.content.id));
      const reload = async () => {
        const value = h.store.editorLibrary(h.content.id);
        setLibrary(value);
        return value;
      };
      const commands = useEditorCommands(client, h.content.id, async () => {
        await reload();
      });
      const c = { library, reload, commands } as unknown as EditorStageController;
      const [selected, select] = useState<string | null>(null);
      const w = useSceneWorkspace(c, client, h.content, library.scenes[0]!);
      const e = useSceneEditing(
        c,
        client,
        w,
        library.scenes[0]!,
        (id) => {
          if (blockSelection) selectionWaiters.push(() => select(id));
          else select(id);
        },
        selected,
      );
      return { w, e, commands, library, selected, select };
    });
  const hook = mount();
  close.push(() => hook.unmount());
  return {
    h,
    hook,
    sent,
    mount,
    lose: (kind: string) => {
      lose = kind;
    },
    refuse: (code: string) => {
      refuse = code;
    },
    hold: () => {
      hold = () => undefined;
    },
    release: () => {
      hold?.();
      hold = null;
    },
    holdReads: (id: string) => {
      blockedTimeline = id;
    },
    releaseReads: () => {
      blockedTimeline = null;
      readWaiters.splice(0).forEach((release) => release());
    },
    holdSelection: () => {
      blockSelection = true;
    },
    releaseSelection: () => {
      blockSelection = false;
      selectionWaiters.splice(0).forEach((release) => release());
    },
  };
}
it('Scene saved waits for the receipt, reread head and committed replacement selection by start/pin', async () => {
  const { hook, hold, release, holdReads, releaseReads, holdSelection, releaseSelection, sent } =
    await harness(true);
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  await waitFor(() => expect(hook.result.current.w.head).not.toBeNull());
  const before = hook.result.current.w.head!,
    block = hook.result.current.w.state.active!.blocks[0]!;
  act(() => hook.result.current.select(block.groupId));
  hold();
  holdReads(before.id);
  holdSelection();
  const count = sent.length;
  act(() => hook.result.current.e.replace(block.groupId, block.pin, 'Đã đổi bản dựng'));
  await waitFor(() => expect(sent.length).toBe(count + 1));
  expect(hook.result.current.commands.state.kind).toBe('saving');
  expect(hook.result.current.e.saveState.kind).toBe('saving');
  expect(hook.result.current.selected).toBe(block.groupId);
  act(() => release());
  await waitFor(() => expect(hook.result.current.commands.state.kind).toBe('saved'));
  await waitFor(() => expect(hook.result.current.w.head).toBeNull());
  expect(hook.result.current.e.saveState.kind).toBe('saving');
  act(() => releaseReads());
  await waitFor(() => expect(hook.result.current.w.head?.revision).toBe(before.revision + 1));
  const replacement = hook.result.current.w.state.active!.blocks.find(
    (b) =>
      b.startFrame === block.startFrame && b.pin.timelineRevision === block.pin.timelineRevision,
  )!;
  expect(replacement.groupId).not.toBe(block.groupId);
  expect(hook.result.current.selected).toBe(block.groupId);
  expect(hook.result.current.e.saveState.kind).toBe('saving');
  act(() => releaseSelection());
  await waitFor(() => expect(hook.result.current.e.saveState.kind).toBe('saved'));
  expect(hook.result.current.selected).toBe(replacement.groupId);
  expect(
    hook.result.current.e.ctx?.document.compositionGroups.some((g) => g.id === replacement.groupId),
  ).toBe(true);
  expect(hook.result.current.e.pending).toBe(false);
});
it('double-click initialization creates one candidate and requires explicit content; the toast waits for activation', async () => {
  const { h, hook } = await harness();
  await act(async () => {
    await Promise.all([hook.result.current.w.initialize(), hook.result.current.w.initialize()]);
  });
  expect(hook.result.current.w.state.kind).toBe('empty');
  expect(hook.result.current.w.dialog).toBe(true);
  expect(hook.result.current.w.toast).toBe('');
  expect(hook.result.current.library.scenes[0]!.assemblies).toHaveLength(1);
  const choice = sceneDialogDefaults(hook.result.current.library.scenes[0]!, {
    num: 30,
    den: 1,
  })[0]!;
  await act(async () => {
    await hook.result.current.w.fill([{ ...choice, kind: 'placeholder', confirmed: true }]);
  });
  expect(hook.result.current.w.state.kind).toBe('done');
  expect(hook.result.current.w.toast).toBe('Đã tạo Cảnh 1');
  expect(h.store.editorLibrary(h.content.id).scenes[0]!.assemblies[0]!.reservations).toHaveLength(
    1,
  );
});

it('two tabs racing every initialization step and the content CAS produce one filled candidate', async () => {
  const { hook, mount, h } = await harness();
  const second = mount();
  close.push(() => second.unmount());
  await act(async () => {
    await Promise.all([hook.result.current.w.initialize(), second.result.current.w.initialize()]);
  });
  expect(hook.result.current.w.state.kind).toBe('empty');
  expect(second.result.current.w.state.kind).toBe('empty');
  const choices = sceneDialogDefaults(hook.result.current.library.scenes[0]!, {
    num: 30,
    den: 1,
  }).map((c) => ({ ...c, kind: 'placeholder' as const, confirmed: true }));
  await act(async () => {
    await Promise.all([hook.result.current.w.fill(choices), second.result.current.w.fill(choices)]);
  });
  const scene = h.store.editorLibrary(h.content.id).scenes[0]!;
  expect(scene.assemblies).toHaveLength(1);
  expect(scene.assemblies[0]!.reservations).toHaveLength(1);
  expect(scene.owner!.activeAssemblyId).toBe(scene.assemblies[0]!.assemblyId);
});

it('a lost content receipt replays once; content is never chosen again or silently resubmitted', async () => {
  const { hook, lose, sent } = await harness();
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  const choices = sceneDialogDefaults(hook.result.current.library.scenes[0]!, {
    num: 30,
    den: 1,
  }).map((c) => ({ ...c, kind: 'placeholder' as const, confirmed: true }));
  lose('content');
  await act(async () => {
    await hook.result.current.w.fill(choices);
  });
  expect(hook.result.current.w.state.kind).toBe('filled');
  expect(hook.result.current.w.toast).toBe('');
  const id = sent.at(-1)!.commandId;
  await act(async () => {
    await hook.result.current.commands.retry();
  });
  expect(sent.at(-1)!.commandId).toBe(id);
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  expect(hook.result.current.w.state.kind).toBe('done');
  expect(sent.filter((s) => s.kind === undefined).map((s) => s.commandId)).toEqual([id, id]);
});
for (const kind of ['owner', 'assembly', 'timeline', 'setActiveAssembly'])
  it(`response loss after ${kind}: same pending id replays and derives the next durable state`, async () => {
    const { hook, sent, lose } = await harness(kind === 'setActiveAssembly');
    lose(kind);
    await act(async () => {
      await hook.result.current.w.initialize();
    });
    expect(hook.result.current.commands.state.kind).toBe('offline');
    const id = sent.at(-1)!.commandId;
    expect(hook.result.current.w.toast).toBe('');
    await act(async () => {
      await hook.result.current.commands.retry();
    });
    expect(sent.at(-1)!.commandId).toBe(id);
    await act(async () => {
      await hook.result.current.w.initialize();
    });
    expect(['empty', 'done']).toContain(hook.result.current.w.state.kind);
    expect(hook.result.current.library.scenes[0]!.assemblies).toHaveLength(1);
  });

it('reads historical segment snapshots and safe source bindings after a segment revision changes', async () => {
  const { h, hook } = await harness(true);
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  await waitFor(() =>
    expect(hook.result.current.w.ranges['segment_video:1']?.assetId).toBe('asset_video'),
  );
  const pinned = hook.result.current.w.ranges['segment_video:1'];
  h.store.editorRootCommand(
    {
      schemaVersion: 1,
      actorKind: 'fixture',
      commandId: 'new_segment_head',
      kind: 'reviseSegment',
      segmentId: 'segment_video',
      expectedSegmentRevision: 1,
      sourceId: 'source_video',
      sha256: 'a'.repeat(64),
      probeProfileDigest: 'a'.repeat(64),
      inPTS: '30',
      outPTS: '240',
      timebase: { num: 1, den: 30 },
      streams: [0],
    },
    'ui',
  );
  await act(async () => {
    await hook.result.current.w.reread();
  });
  await waitFor(() => expect(hook.result.current.w.ranges['segment_video:1']).toEqual(pinned));
  expect(hook.result.current.w.ranges['segment_video:2']).toBeUndefined();
});

it('a leftover non-active candidate is never initialized or activated once a scene is done', async () => {
  const { h, hook, sent } = await harness(true);
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  const owner = hook.result.current.library.scenes[0]!.owner!,
    active = owner.activeAssemblyId;
  h.store.editorCreate(
    {
      schemaVersion: 1,
      actorKind: 'fixture',
      expectedRevision: 0,
      commandId: 'leftover',
      id: 'leftover',
      kind: 'assembly',
      ownerId: owner.ownerId,
      expectedOwnerRevision: owner.revision,
      title: 'Bản dựng chưa hoàn tất',
    },
    'ui',
  );
  await act(async () => {
    await hook.result.current.w.reread();
  });
  const count = sent.length;
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  expect(sent).toHaveLength(count);
  expect(hook.result.current.w.state.kind).toBe('done');
  expect(hook.result.current.w.state.active!.assemblyId).toBe(active);
  expect(hook.result.current.w.state.candidate).toMatchObject({
    assemblyId: 'leftover',
    timelineId: null,
    isActive: false,
  });
});
it('uses the real engine for one-node edits, refusal selection retention and retry; update selection follows the new group', async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const { h, hook, refuse } = await harness(true);
  await act(async () => {
    await hook.result.current.w.initialize();
  });
  await waitFor(() => expect(hook.result.current.w.head).not.toBeNull());
  const block = hook.result.current.w.state.active!.blocks[0]!;
  refuse('EDITOR_REVISION_CONFLICT');
  await act(async () => {
    hook.result.current.e.reorder(block.groupId, 2);
  });
  await waitFor(() => expect(hook.result.current.w.failure?.code).toBe('EDITOR_REVISION_CONFLICT'));
  await waitFor(() => expect(hook.result.current.w.head).not.toBeNull());
  act(() => hook.result.current.e.retry());
  await waitFor(() => expect(hook.result.current.w.toast).toBe('Đã chuyển Shot 1'));
  await waitFor(() => expect(hook.result.current.w.head).not.toBeNull());
  const before = h.store.editorRead({ kind: 'timeline', id: 'timeline' })!;
  h.store.editorCommand(
    {
      schemaVersion: 1,
      actorKind: 'fixture',
      commandId: 'shot_change',
      timelineId: 'timeline',
      expectedTimelineRevision: before.revision,
      expectedHistoryCursorId: before.data.history_cursor_id as string | null,
      operations: [
        {
          kind: 'trim',
          clipId: 's0_c0',
          edge: 'out',
          sourceInPTS: '0',
          sourceOutPTS: '120',
          rippleTrackIds: [],
        },
      ],
    },
    'ui',
  );
  await act(async () => {
    await hook.result.current.w.reread();
  });
  await waitFor(() => expect(hook.result.current.w.head).not.toBeNull());
  act(() => hook.result.current.e.update(block.groupId));
  await waitFor(() => expect(hook.result.current.w.toast).toContain('Đã cập nhật'));
  expect(hook.result.current.selected).not.toBe(block.groupId);
  expect(
    hook.result.current.w.state.active!.blocks.find(
      (b) => b.groupId === hook.result.current.selected,
    )?.pin.timelineRevision,
  ).toBe(before.revision + 1);
});
