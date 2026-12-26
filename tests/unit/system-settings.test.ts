import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectFolderPicker } from '../../apps/control-plane/src/project-folder-picker';
import { liveLaunchStaggerFor } from '../../apps/control-plane/src/runtime';
import {
  safeProjectFolderName,
  SystemSettingsError,
  SystemSettingsService,
} from '../../apps/control-plane/src/system-settings';
import type { ResolvedEchooRoots } from '../../packages/loopback-transport/src/bootstrap/index';
import { temporaryRuntime } from '../helpers/runtime';

describe('system settings service', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  function holder() {
    const runtime = temporaryRuntime();
    cleanups.push(runtime.cleanup);
    const stateRoot = path.dirname(runtime.databasePath);
    const roots: ResolvedEchooRoots = {
      repositoryRoot: runtime.root,
      repositoryIdentity: 'test',
      stateRoot,
      stateRootSource: 'injected',
      runtimeRoot: `${stateRoot}.runtime`,
      legacyRoot: `${stateRoot}.legacy`,
    };
    const picker = new ProjectFolderPicker(async () => ({ exitCode: 0, stdout: '' }));
    return {
      ...runtime,
      service: new SystemSettingsService(runtime.runtime.store, roots, picker),
    };
  }

  it('composes presence as read-only and requires a complete, typed replacement', () => {
    const h = holder();
    expect(h.service.read()).toMatchObject({
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: null,
      revision: 1,
      presence: { required: true, revision: 1 },
    });
    for (const invalid of [
      { providerLibraryReconEnabled: true, expectedRevision: 1 },
      {
        providerLibraryReconEnabled: 1,
        defaultMediaOutputParent: null,
        expectedRevision: 1,
      },
    ]) {
      expect(() => h.service.set(invalid)).toThrowError(
        expect.objectContaining({ name: SystemSettingsError.name, code: 'INVALID_INPUT' }),
      );
    }
    expect(h.service.read()).toMatchObject({ revision: 1, presence: { revision: 1 } });
  });

  it('validates concurrency and aggregate credit ranges before saving', () => {
    const h = holder();
    const complete = {
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: null,
      expectedRevision: 1,
    };
    for (const limits of [
      { maxConcurrentJobs: 0 },
      { maxConcurrentJobs: 5 },
      { maxConcurrentJobs: 1.5 },
      { maxInFlightCredits: -1 },
      { maxInFlightCredits: 400001 },
      { maxInFlightCredits: 0.5 },
    ]) {
      expect(() => h.service.set({ ...complete, ...limits })).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
    expect(h.service.read().revision).toBe(1);
    expect(
      h.service.set({ ...complete, maxConcurrentJobs: 4, maxInFlightCredits: 400000 }),
    ).toMatchObject({ maxConcurrentJobs: 4, maxInFlightCredits: 400000, revision: 2 });
  });

  it('validates the launch delay range at the service boundary, as a complete revisioned write', () => {
    const h = holder();
    const complete = {
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 2,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: null,
      expectedRevision: 1,
    };
    expect(h.service.read().liveLaunchStaggerMs).toBe(500);
    for (const liveLaunchStaggerMs of [-1, 10001, 0.5, 250.5, '500', null, undefined]) {
      expect(() => h.service.set({ ...complete, liveLaunchStaggerMs })).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
    const withoutStagger: Record<string, unknown> = { ...complete };
    delete withoutStagger.liveLaunchStaggerMs;
    expect(() => h.service.set(withoutStagger)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(h.service.read().revision).toBe(1);
    expect(h.service.set({ ...complete, liveLaunchStaggerMs: 0 })).toMatchObject({
      liveLaunchStaggerMs: 0,
      maxConcurrentJobs: 2,
      revision: 2,
    });
    expect(
      h.service.set({ ...complete, liveLaunchStaggerMs: 10000, expectedRevision: 2 }),
    ).toMatchObject({ liveLaunchStaggerMs: 10000, maxConcurrentJobs: 2, revision: 3 });
  });

  it('gives the launch gate a reader that sees each saved stagger without a restart', () => {
    const h = holder();
    const reader = liveLaunchStaggerFor(() => h.runtime.store);
    expect(reader()).toBe(500);
    h.service.set({
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 1200,
      defaultMediaOutputParent: null,
      expectedRevision: 1,
    });
    expect(reader()).toBe(1200);
  });

  it('suggests a safe folder without saving or creating it', async () => {
    const h = holder();
    const project = await h.runtime.application.projectsCreate('KOC AI');
    h.service.set({
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      expectedRevision: 1,
    });
    expect(h.service.suggestProjectFolder(project.id)).toBe('D:\\Media\\KOC AI');
    expect(h.runtime.store.getStudioProjectStorage(project.id)?.mediaOutputFolder).toBeNull();

    const uniqueParent = path.join(h.root, `output-${project.id}`).replaceAll('/', '\\');
    h.service.set({
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: uniqueParent,
      expectedRevision: 2,
    });
    const suggestion = `${uniqueParent}\\KOC AI`;
    expect(existsSync(suggestion)).toBe(false);
    expect(h.service.suggestProjectFolder(project.id)).toBe(suggestion);
    expect(existsSync(suggestion)).toBe(false);

    h.runtime.store.setStudioProjectStorage({
      projectId: project.id,
      mediaOutputFolder: 'D:\\Saved',
      autoExportGeneratedMedia: true,
      expectedRevision: 1,
    });
    expect(h.service.suggestProjectFolder(project.id)).toBeNull();
  });
});

describe('safeProjectFolderName', () => {
  it.each([
    ['KOC AI', 'KOC AI'],
    ['Tết: Vui?', 'Tết Vui'],
    ['CON', 'CON-project'],
    ['...', 'Project'],
  ])('maps %s to %s', (input, expected) => {
    expect(safeProjectFolderName(input)).toBe(expected);
  });

  it('caps long names at 80 characters without a trailing dot or space', () => {
    const safe = safeProjectFolderName(`${'a'.repeat(199)}.`);
    expect(safe).toHaveLength(80);
    expect(safe).not.toMatch(/[. ]$/u);
  });
});
