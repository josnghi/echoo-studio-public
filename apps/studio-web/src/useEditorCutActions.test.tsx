import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useEditorCutActions } from './useEditorCutActions';
import { I18nProvider } from './i18n';
import type { SceneShot } from './scene-model';
import type { EditorEnvelope } from './editor-commands';
import type { StudioContentView } from '../../../packages/loopback-transport/src/contracts/studio';

it('Scene completion CAS targets the row owner even while a different Shot is open in Footage', async () => {
  const shot = {
    owner: { ownerId: 'row_owner', revision: 7, activeAssemblyId: null },
  } as SceneShot;
  const cut = { assemblyId: 'row_build', revision: 4 } as SceneShot['assemblies'][number];
  const runOnce = vi.fn(async (_key: string, build: () => EditorEnvelope) => build());
  const f = renderHook(
    () =>
      useEditorCutActions({
        current: null,
        content: {} as StudioContentView,
        runOnce,
        setNotice: vi.fn(),
        handle: vi.fn(),
        setExpandedCut: vi.fn(),
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nProvider locale="vi">{children}</I18nProvider>
      ),
    },
  );
  await act(async () => {
    await f.result.current.setActive(cut, shot);
  });
  expect(runOnce).toHaveBeenCalledOnce();
  expect(await runOnce.mock.results[0]!.value).toMatchObject({
    route: 'root',
    input: {
      kind: 'setActiveAssembly',
      ownerId: 'row_owner',
      expectedOwnerRevision: 7,
      assemblyId: 'row_build',
      expectedAssemblyRevision: 4,
    },
  });
  expect(shot.owner!.activeAssemblyId).toBeNull();
});
