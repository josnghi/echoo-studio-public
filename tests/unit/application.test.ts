import { describe, expect, it, vi } from 'vitest';
import { ApplicationError, EchooApplication } from '../../packages/application/src/index';
import type { ApplicationPersistencePort } from '../../packages/contracts/src/index';
import { kocFixture } from '../../packages/testkit/src/index';

function persistencePort(): ApplicationPersistencePort {
  return {
    configureLiveExposurePolicy: vi.fn(),
    getStudioGenerationDraft: vi.fn(() => null),
    saveStudioGenerationDraft: vi.fn(),
    migrationVersions: vi.fn(() => [1]),
    createProject: vi.fn(() => ({
      id: 'project_port',
      contractVersion: 1 as const,
      name: 'Port fixture',
      createdAt: '2026-08-21T00:00:00.000Z',
      updatedAt: '2026-08-21T00:00:00.000Z',
    })),
    listProjects: vi.fn(() => []),
    getProject: vi.fn(() => null),
    createStudioProject: vi.fn(() => {
      throw new Error('not used');
    }),
    createStudioWorkspace: vi.fn(() => {
      throw new Error('not used');
    }),
    listStudioProjects: vi.fn(() => []),
    getStudioProject: vi.fn(() => null),
    listStudioCharacters: vi.fn(() => []),
    getStudioCharacter: vi.fn(() => null),
    createStudioCharacter: vi.fn(() => {
      throw new Error('not used');
    }),
    addStudioCharacterLook: vi.fn(() => {
      throw new Error('not used');
    }),
    importStudioScript: vi.fn(() => {
      throw new Error('not used');
    }),
    importStudioPlan: vi.fn(() => {
      throw new Error('not used');
    }),
    chooseStudioSceneFrame: vi.fn(() => {
      throw new Error('not used');
    }),
    resolveStudioSceneReferenceRequirement: vi.fn(() => {
      throw new Error('not used');
    }),
    removeStudioProjectLibraryItem: vi.fn(() => {
      throw new Error('not used');
    }),
    removeStudioCharacterLookAsset: vi.fn(() => {
      throw new Error('not used');
    }),
    createStudioContent: vi.fn(() => {
      throw new Error('not used');
    }),
    createStudioWorkspaceContent: vi.fn(() => {
      throw new Error('not used');
    }),
    setStudioSceneCharacters: vi.fn(() => {
      throw new Error('not used');
    }),
    listStudioContents: vi.fn(() => []),
    getStudioContent: vi.fn(() => null),
    linkStudioContentGeneration: vi.fn(() => {
      throw new Error('not used');
    }),
    listStudioContentGenerationLinks: vi.fn(() => []),
    listAllStudioContentGenerationLinks: vi.fn(() => []),
    listStudioGenerationTargets: vi.fn(() => []),
    countJobs: vi.fn(() => 0),
    listLiveAuthorizationReleases: vi.fn(() => []),
    getStudioGenerationTargetKind: vi.fn(() => null),
    listStudioShots: vi.fn(() => []),
    resolveShotOwner: vi.fn(() => ({ kind: 'implicit' as const })),
    resolvedShot: vi.fn(() => null),
    resolvedShotOfJob: vi.fn(() => null),
    saveStudioShot: vi.fn(),
    reorderStudioShots: vi.fn(),
    removeStudioShot: vi.fn(),
    restoreStudioShot: vi.fn(),
    saveStudioImplicitShot: vi.fn(),
    setProjectProviderLink: vi.fn(() => {
      throw new Error('not used');
    }),
    getProjectProviderLink: vi.fn(() => null),
    createExternalManagedAsset: vi.fn(() => {
      throw new Error('not used');
    }),
    getExternalManagedAssetStorage: vi.fn(() => null),
    getExternalManagedAssetStorageByAssetId: vi.fn(() => null),
    getAssetStorage: vi.fn(() => null),
    listExternalManagedAssets: vi.fn(() => []),
    renameStudioProjectLibraryItem: vi.fn(),
    autoNameStudioProjectLibrary: vi.fn(),
    listStudioProjectLibrary: vi.fn(() => []),
    linkStudioProjectLibraryAsset: vi.fn(() => {
      throw new Error('not used');
    }),
    enqueue: vi.fn(() => ({
      outcome: 'created' as const,
      ids: {
        jobId: 'job_port',
        runId: 'run_port',
        nodeRunId: 'node_port',
        actionAttemptId: 'action_port',
      },
    })),
    createApprovalRequest: vi.fn(() => {
      throw new Error('not used');
    }),
    getApprovalRequest: vi.fn(() => null),
    listApprovalRequests: vi.fn(() => []),
    listApprovalDecisions: vi.fn(() => []),
    decideApprovalRequest: vi.fn(() => ({ ok: false as const, reason: 'APPROVAL_NOT_FOUND' })),
    expireOverdueApprovals: vi.fn(() => 0),
    getPresencePolicy: vi.fn(() => ({
      contractVersion: 1 as const,
      presenceRequired: true,
      sessionTtlSeconds: 8 * 60 * 60,
      revision: 0,
      updatedAt: null,
    })),
    setPresencePolicy: vi.fn(() => {
      throw new Error('the fake store never writes the presence policy');
    }),
    getCurrentPresenceSession: vi.fn(() => null),
    getPresenceSessionState: vi.fn(() => null),
    openPresenceSession: vi.fn(() => {
      throw new Error('the fake store never opens a presence session');
    }),
    endPresenceSession: vi.fn(() => false),
    getApprovalPresenceAuthorization: vi.fn(() => null),
    getJobPresenceAuthorization: vi.fn(() => null),
    createHumanPresenceProof: vi.fn(() => {
      throw new Error('not used by this fixture');
    }),
    getHumanPresenceProof: vi.fn(() => null),
    getConsumedApprovalPresenceProof: vi.fn(() => null),
    getLiveJobAuthorization: vi.fn(() => null),
    getLiveProviderProjectBinding: vi.fn(() => null),
    captureStudioGeneratedAsset: vi.fn(),
    listUsableProviderResults: vi.fn(() => []),
    getLiveGenerationReservation: vi.fn(() => null),
    releaseLiveAuthorization: vi.fn(() => {
      throw new Error('the fake store never releases an authorization');
    }),
    liveAuthorizationReleaseEvidence: vi.fn(() => ({
      jobId: 'job_fake',
      providerExecutionCount: 0,
      providerResultCount: 0,
      managedAssetCount: 0,
      persistedQuoteCount: 0,
      submitLifecycleCount: 0,
      uncertainSignalCount: 0,
    })),
    hasPromotedLocator: vi.fn(() => false),
    listProviderAssetInventory: vi.fn(() => []),
    listUncertainRequests: vi.fn(() => []),
    getLedgerRequest: vi.fn(() => null),
    listLedgerReconciliations: vi.fn(() => []),
    reconcileUncertainRequest: vi.fn(() => ({
      ok: false as const,
      reason: 'RECONCILIATION_NOT_FOUND',
    })),
    createPreflightReport: vi.fn(() => {
      throw new Error('not used');
    }),
    getPreflightReport: vi.fn(() => null),
    getLatestPreflightReport: vi.fn(() => null),
    listPreflightReports: vi.fn(() => []),
    requestCancellation: vi.fn(() => null),
    getJob: vi.fn(() => null),
    listJobs: vi.fn(() => []),
    listJobEvents: vi.fn(() => []),
    getRun: vi.fn(() => null),
    listRuns: vi.fn(() => []),
    getAsset: vi.fn(() => null),
    listAssets: vi.fn(() => []),
    createKocProfile: vi.fn(() => {
      throw new Error('not used by this fixture');
    }),
    listKocProfiles: vi.fn(() => []),
    getKocProfile: vi.fn(() => null),
    updateKocProfile: vi.fn(() => null),
    createKocScript: vi.fn(() => {
      throw new Error('not used by this fixture');
    }),
    listKocScripts: vi.fn(() => []),
    getKocScript: vi.fn(() => null),
    updateKocScript: vi.fn(() => null),
    createKocReference: vi.fn(() => {
      throw new Error('not used by this fixture');
    }),
    listKocReferences: vi.fn(() => []),
    getKocReference: vi.fn(() => null),
    updateKocReference: vi.fn(() => null),
    deleteKocReference: vi.fn(() => false),
    setKocReferenceArchived: vi.fn(() => null),
    getJobScriptBinding: vi.fn(() => null),
    listScriptBindings: vi.fn(() => []),
    listProviderCandidates: vi.fn(() => []),
    listProviderExecutions: vi.fn(() => []),
    hasAmbiguousLiveExternalOutcome: vi.fn(() => false),
    liveExposureCeilingPreview: vi.fn(() => null),
    liveExposureCeilingWarning: vi.fn(() => null),
    getGenerationIntent: vi.fn(() => null),
    recordAudit: vi.fn(),
  };
}

describe('application persistence port', () => {
  it('constructs EchooApplication against the contract without a concrete store import', async () => {
    const port = persistencePort();
    const application = new EchooApplication(port);
    expect(await application.systemStatus({ correlationId: 'corr_port' })).toMatchObject({
      status: 'ready',
      databaseMigrations: [1],
    });
    expect(port.recordAudit).toHaveBeenCalledWith('corr_port', 'system_status', null);
  });

  it('uses a typed stable error when the workflow project is absent', async () => {
    const application = new EchooApplication(persistencePort());
    try {
      await application.fakeJobsEnqueue(kocFixture('project_missing'));
      throw new Error('Expected a typed project error');
    } catch (error) {
      expect(error).toBeInstanceOf(ApplicationError);
      expect(error as ApplicationError).toMatchObject({
        code: 'PROJECT_NOT_FOUND',
        category: 'not_found',
        retryable: false,
      });
    }
  });

  it('audits a Studio result read with timing and stable result/job identifiers', async () => {
    const port = persistencePort();
    vi.mocked(port.getStudioContent).mockReturnValue({
      id: 'content_1',
      scriptId: 'script_1',
    } as never);
    vi.mocked(port.getKocScript).mockReturnValue({
      scenes: [{ order: 2, description: 'Cảnh hai' }],
    } as never);
    vi.mocked(port.listStudioContentGenerationLinks).mockReturnValue([
      { sceneOrder: 2, jobId: 'job_1' },
    ] as never);
    vi.mocked(port.getJob).mockReturnValue({
      id: 'job_1',
      projectId: 'project_1',
      executionClass: 'live_google_flow',
      state: 'succeeded',
      progress: 100,
      error: null,
      updatedAt: '2026-09-17T00:00:00.000Z',
    } as never);
    vi.mocked(port.listProviderCandidates).mockReturnValue([
      {
        candidateOrdinal: 1,
        providerResultId: 'result_1',
        disposition: 'completed',
        evidence: {},
      },
    ] as never);
    vi.mocked(port.listUsableProviderResults).mockReturnValue([
      { id: 'result_1', assetId: 'asset_1' },
    ] as never);
    vi.mocked(port.getAsset).mockReturnValue({ mimeType: 'image/jpeg' } as never);
    vi.mocked(port.getGenerationIntent).mockReturnValue({ settings: { batchCount: 1 } } as never);
    const application = new EchooApplication(port);

    expect(
      await application.studioContentResults('content_1', { correlationId: 'corr_results' }),
    ).toMatchObject([
      { sceneOrder: 2, generations: [{ jobId: 'job_1', candidates: [{ resultId: 'result_1' }] }] },
    ]);
    expect(port.recordAudit).toHaveBeenCalledWith(
      'corr_results',
      'studio_content_results',
      'content_1',
      expect.objectContaining({
        contentId: 'content_1',
        requestedAt: expect.any(String),
        completedAt: expect.any(String),
        resultCount: 1,
        resultIds: ['result_1'],
        jobIds: ['job_1'],
      }),
    );
  });

  it('names Job Center projects from the project row when Studio metadata is absent', async () => {
    const port = persistencePort();
    const withoutMetadata = {
      id: 'project_without_studio_metadata',
      contractVersion: 1,
      name: 'M05 Paid Acceptance 2026-09-04',
      createdAt: '2026-09-04T00:00:00.000Z',
      updatedAt: '2026-09-04T00:00:00.000Z',
    } as const;
    const blankStudioName = {
      contractVersion: 1 as const,
      projectId: 'project_blank_studio_name',
      projectName: '',
      targetFormat: null,
      channel: null,
      character: null,
      contentCount: 0,
      completedContentCount: 0,
      updatedAt: '2026-09-05T00:00:00.000Z',
      providerLink: null,
    };
    vi.mocked(port.listProjects).mockReturnValue([
      withoutMetadata,
      {
        id: blankStudioName.projectId,
        contractVersion: 1,
        name: 'Base project name',
        createdAt: blankStudioName.updatedAt,
        updatedAt: blankStudioName.updatedAt,
      },
    ]);
    vi.mocked(port.listStudioProjects).mockReturnValue([blankStudioName]);
    const application = new EchooApplication(port);

    expect((await application.studioJobCenter()).projects).toEqual([
      {
        projectId: 'project_without_studio_metadata',
        projectName: 'M05 Paid Acceptance 2026-09-04',
      },
      {
        projectId: 'project_blank_studio_name',
        projectName: 'Base project name',
      },
    ]);
    // The existing Studio-project read keeps its narrower contract and its stored blank name.
    expect(await application.studioProjectsList()).toEqual([blankStudioName]);
  });

  /**
   * M06-1j2 §1.3. A run describes what its own immutable intent carried, and nothing else: not the
   * current draft, not a capability default. A field the intent does not carry is absent.
   */
  it('describes each generation from its own intent and creation time', async () => {
    const port = persistencePort();
    vi.mocked(port.getStudioContent).mockReturnValue({
      id: 'content_1',
      scriptId: 'script_1',
    } as never);
    vi.mocked(port.getKocScript).mockReturnValue({
      scenes: [{ order: 1, description: 'Cảnh một' }],
    } as never);
    vi.mocked(port.listStudioContentGenerationLinks).mockReturnValue([
      { sceneOrder: 1, jobId: 'job_video' },
      { sceneOrder: 1, jobId: 'job_image' },
      { sceneOrder: 1, jobId: 'job_fake' },
    ] as never);
    vi.mocked(port.getJob).mockImplementation(
      (jobId: string) =>
        ({
          id: jobId,
          projectId: 'project_1',
          executionClass: 'live_google_flow',
          state: 'succeeded',
          progress: 100,
          error: null,
          createdAt: `2026-09-17T15:4${jobId.length % 10}:00.000Z`,
          updatedAt: '2026-09-17T16:00:00.000Z',
        }) as never,
    );
    vi.mocked(port.listProviderCandidates).mockReturnValue([]);
    vi.mocked(port.listUsableProviderResults).mockReturnValue([]);
    vi.mocked(port.getGenerationIntent).mockImplementation((jobId: string) =>
      jobId === 'job_video'
        ? ({
            settings: {
              mediaType: 'video',
              model: 'Omni 1.2 Flash',
              aspectRatio: '9:16',
              resolution: '720p',
              duration: '10s',
              batchCount: 2,
            },
          } as never)
        : jobId === 'job_image'
          ? ({
              settings: {
                mediaType: 'image',
                model: 'Nano Banana Pro',
                aspectRatio: '16:9',
                batchCount: 4,
              },
            } as never)
          : null,
    );
    const [scene] = await new EchooApplication(port).studioContentResults('content_1');
    expect(scene!.generations.map((item) => [item.jobId, item.createdAt, item.execution])).toEqual([
      [
        'job_video',
        '2026-09-17T15:49:00.000Z',
        {
          mediaType: 'video',
          model: 'Omni 1.2 Flash',
          aspectRatio: '9:16',
          resolution: '720p',
          duration: '10s',
          batchCount: 2,
        },
      ],
      [
        'job_image',
        '2026-09-17T15:49:00.000Z',
        { mediaType: 'image', model: 'Nano Banana Pro', aspectRatio: '16:9', batchCount: 4 },
      ],
      ['job_fake', '2026-09-17T15:48:00.000Z', null],
    ]);
    // Absent, not blank: an image run has no resolution or duration to show.
    expect(Object.keys(scene!.generations[1]!.execution!)).not.toContain('duration');
  });

  it('promotes an existing project image into a reference without reading or copying its bytes', async () => {
    const port = persistencePort();
    vi.mocked(port.getKocProfile).mockReturnValue({
      id: 'profile_port',
      contractVersion: 1,
      projectId: 'project_port',
      profileName: 'Profile',
      platform: 'TikTok',
      language: 'vi',
      aspectRatio: '9:16',
      speakingVoice: '',
      targetAudience: '',
      channelTopics: [],
      tone: '',
      callToAction: '',
      brandRules: [],
      prohibitedClaims: [],
      revision: 1,
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
    });
    vi.mocked(port.getAsset).mockReturnValue({
      id: 'asset_image',
      contractVersion: 1,
      projectId: 'project_port',
      sha256: 'a'.repeat(64),
      mimeType: 'image/png',
      sizeBytes: 12,
      origin: 'live_provider',
      jobId: 'job_image',
      runId: 'run_image',
      nodeRunId: 'node_image',
      actionAttemptId: 'attempt_image',
      createdAt: '2026-09-07T00:00:00.000Z',
      resourceUri: 'echoo://assets/asset_image',
      metadata: {},
    });
    vi.mocked(port.createKocReference).mockReturnValue({
      id: 'koc_reference_promoted',
      contractVersion: 1,
      projectId: 'project_port',
      profileId: 'profile_port',
      label: 'Hero frame',
      kind: 'product',
      assetSha256: 'a'.repeat(64),
      mimeType: 'image/png',
      sizeBytes: 12,
      orchestratorVisibility: 'private',
      notes: '',
      revision: 1,
      archived: false,
      createdAt: '2026-09-07T00:00:00.000Z',
      updatedAt: '2026-09-07T00:00:00.000Z',
    });

    const application = new EchooApplication(port);
    const promoted = await application.kocReferencesCreate({
      projectId: 'project_port',
      profileId: 'profile_port',
      assetId: 'asset_image',
      label: 'Hero frame',
      kind: 'product',
      notes: '',
      orchestratorVisibility: 'private',
    });

    expect(promoted.id).toBe('koc_reference_promoted');
    expect(port.createKocReference).toHaveBeenCalledWith(
      'project_port',
      expect.objectContaining({ profileId: 'profile_port', label: 'Hero frame' }),
      { sha256: 'a'.repeat(64), mimeType: 'image/png', sizeBytes: 12 },
      expect.stringMatching(/^corr_/u),
    );
  });
});
