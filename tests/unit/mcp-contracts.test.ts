import { describe, expect, it, vi } from 'vitest';
import { ApplicationError, type ControlPlaneServices } from '../../packages/application/src/index';
import { ControlPlaneTransportError } from '../../packages/loopback-transport/src/contracts/index';
import { MCP_TOOL_SPECS, McpToolRouter } from '../../packages/mcp-contracts/src/index';

function services(): ControlPlaneServices {
  return {
    studioGenerationDraftGet: vi.fn(async () => null),
    studioGenerationDraftSave: vi.fn(),
    studioUiEvidence: vi.fn(async () => ({ recorded: true as const })),
    studioJobCenter: vi.fn(async () => ({
      contractVersion: 1 as const,
      projects: [],
      contents: [],
      sceneLabels: [],
      entries: [],
      truncated: false,
      totalJobCount: 0,
    })),
    studioJobRetryPlan: vi.fn(async () => null),
    systemStatus: vi.fn(async () => ({
      contractVersion: 1 as const,
      status: 'ready' as const,
      milestone: 'M02b' as const,
      executionMode: 'deterministic_fake_only' as const,
      liveProviderSupported: false,
      billableActionsSupported: false,
      networkProvidersEnabled: false as const,
      billableActionsEnabled: false as const,
      providerReadiness: [],
      approvalToolsExposed: false as const,
      databaseMigrations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
    })),
    providerCapabilitiesList: vi.fn(async () => []),
    studioGenerationPreflight: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioProjectsGet: vi.fn(async () => null),
    studioProjectsList: vi.fn(async () => []),
    studioProjectsCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioWorkspacesCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioCharactersList: vi.fn(async () => []),
    studioCharactersGet: vi.fn(async () => null),
    studioCharactersCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioCharacterLooksAdd: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioContentsCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioWorkspaceContentsCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioSceneCharactersSet: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioContentsList: vi.fn(async () => []),
    studioContentsGet: vi.fn(async () => null),
    studioScriptImport: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioPlanImport: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioSceneFrameChoose: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioShotSave: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioShotReorder: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioShotRemove: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioShotRestore: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioImplicitShotSave: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioSceneReferenceRequirementResolve: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioProjectLibraryRemove: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioCharacterLookRemove: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioContentResults: vi.fn(async () => []),
    studioContentGenerationLink: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioReferenceImage: vi.fn(async () => null),
    studioProjectResults: vi.fn(async () => []),
    studioProjectProviderLinkSet: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    externalManagedAssetsImport: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    externalManagedAssetsList: vi.fn(async () => []),
    studioProjectLibraryRename: vi.fn(),
    studioProjectLibraryAutoName: vi.fn(),
    studioProjectLibraryList: vi.fn(async () => []),
    studioProjectLibraryUpload: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    studioProjectLibraryLink: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    projectsList: vi.fn(async () => []),
    projectsGet: vi.fn(async () => null),
    projectsCreate: vi.fn(async () => ({
      id: 'project_test',
      contractVersion: 1 as const,
      name: 'Test',
      createdAt: '2026-08-21T00:00:00.000Z',
      updatedAt: '2026-08-21T00:00:00.000Z',
    })),
    workflowsValidate: vi.fn(async () => ({ valid: false as const, errors: [] })),
    fakeJobsEnqueue: vi.fn(async () => {
      throw new Error('not used');
    }),
    fakeJobsCancel: vi.fn(async () => null),
    jobsGetStatus: vi.fn(async () => null),
    jobsList: vi.fn(async () => []),
    jobEvents: vi.fn(async () => []),
    runsGetStatus: vi.fn(async () => null),
    runsList: vi.fn(async () => []),
    assetsList: vi.fn(async () => []),
    kocProfilesCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    kocProfilesList: vi.fn(async () => []),
    kocProfilesGet: vi.fn(async () => null),
    kocProfilesUpdate: vi.fn(async () => null),
    kocScriptsCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    kocScriptsList: vi.fn(async () => []),
    kocScriptsGet: vi.fn(async () => null),
    kocScriptsUpdate: vi.fn(async () => null),
    kocScriptsBuildWorkflow: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    kocScriptsEnqueue: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    kocScriptsJobBinding: vi.fn(async () => null),
    kocScriptsBindings: vi.fn(async () => []),
    kocReferencesCreate: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    kocReferencesList: vi.fn(async () => []),
    kocReferencesGet: vi.fn(async () => null),
    kocReferencesUpdate: vi.fn(async () => null),
    kocReferencesDelete: vi.fn(async () => false),
    kocReferencesArchive: vi.fn(async () => null),
    assetsGet: vi.fn(async () => null),
    preflightRun: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
    preflightLatest: vi.fn(async () => null),
    preflightList: vi.fn(async () => []),
    approvalsPrepare: vi.fn(async () => {
      throw new Error('not exposed through MCP');
    }),
  };
}

describe('MCP contracts and routing', () => {
  it('annotates the exact read/write surface correctly', () => {
    const readNames = new Set([
      'system_status',
      'projects_list',
      'projects_get',
      'jobs_get_status',
      'runs_get_status',
      'assets_list',
      'assets_get',
    ]);
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    for (const spec of MCP_TOOL_SPECS) {
      expect(spec.annotations.readOnlyHint).toBe(readNames.has(spec.name));
      expect(spec.annotations.openWorldHint).toBe(false);
    }
    expect(MCP_TOOL_SPECS.some((spec) => /approve|confirm|submit|paid/iu.test(spec.name))).toBe(
      false,
    );
  });

  it('validates untrusted input and routes only through application services', async () => {
    const application = services();
    const router = new McpToolRouter(application);
    const invalid = await router.invoke(
      'projects_create',
      { name: '', unexpected: 'value' },
      'corr_test',
    );
    expect(invalid).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(application.projectsCreate).not.toHaveBeenCalled();
    const valid = await router.invoke('projects_create', { name: 'My project' }, 'corr_test');
    expect(valid.ok).toBe(true);
    // The origin the adapter stamps on every call it makes (M04A, D-088). It is what it *is*,
    // never something a tool input could name, and it is recorded provenance rather than a gate —
    // the gate is the live route this router has no way to reach.
    expect(application.projectsCreate).toHaveBeenCalledWith('My project', {
      correlationId: 'corr_test',
      origin: 'mcp',
    });
  });

  it('does not expose approval or paid submission through system metadata', async () => {
    const router = new McpToolRouter(services());
    expect(await router.invoke('system_status', {}, 'corr_test')).toMatchObject({
      ok: true,
      data: {
        billableActionsEnabled: false,
        approvalToolsExposed: false,
        networkProvidersEnabled: false,
      },
    });
    expect(await router.invoke('generation_approve', {}, 'corr_test')).toMatchObject({
      ok: false,
      error: { code: 'TOOL_NOT_FOUND' },
    });
  });

  it('maps typed application errors without parsing or exposing raw details', async () => {
    const application = services();
    application.projectsCreate = vi.fn(async () => {
      throw new ApplicationError(
        'PROJECT_NOT_FOUND',
        'The workflow project was not found',
        'not_found',
        false,
      );
    });
    const result = await new McpToolRouter(application).invoke(
      'projects_create',
      { name: 'Safe input' },
      'corr_typed_error',
    );
    expect(result).toEqual({
      ok: false,
      contractVersion: 1,
      correlationId: 'corr_typed_error',
      error: {
        code: 'PROJECT_NOT_FOUND',
        message: 'The workflow project was not found',
        retryable: false,
      },
    });
    expect(JSON.stringify(result)).not.toContain('details');
  });

  it('maps recognized loopback transport errors without collapsing or leaking details', async () => {
    const application = services();
    application.systemStatus = vi.fn(async () => {
      throw new ControlPlaneTransportError(
        'CONTROL_PLANE_TIMEOUT',
        'The local control plane request timed out',
        true,
      );
    });
    const result = await new McpToolRouter(application).invoke(
      'system_status',
      {},
      'corr_transport_error',
    );
    expect(result).toEqual({
      ok: false,
      contractVersion: 1,
      correlationId: 'corr_transport_error',
      error: {
        code: 'CONTROL_PLANE_TIMEOUT',
        message: 'The local control plane request timed out',
        retryable: true,
      },
    });
  });

  it('maps unexpected errors to a fixed safe envelope', async () => {
    const application = services();
    application.projectsCreate = vi.fn(async () => {
      throw new Error('C:\\private\\prompt.txt secret-prompt-payload');
    });
    const result = await new McpToolRouter(application).invoke(
      'projects_create',
      { name: 'Safe input' },
      'corr_unexpected_error',
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_REJECTED', retryable: false },
    });
    expect(JSON.stringify(result)).not.toMatch(/private|secret-prompt-payload/iu);
  });
});
