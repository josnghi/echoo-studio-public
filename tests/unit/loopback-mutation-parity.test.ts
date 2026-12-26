import { describe, expect, it } from 'vitest';
import {
  editorOperationSchema,
  editorRootCommandSchema,
  editorRootRequestSchema,
} from '../../packages/contracts/src/studio-editor';
import { browserMutationOperations } from '../../packages/loopback-transport/src/contracts/browser';
import {
  liveInputSchemas,
  liveOperations,
  loopbackOperations,
  mutationOperations,
} from '../../packages/loopback-transport/src/contracts/index';

/**
 * Why this test exists — do not delete it as redundant.
 *
 * Two independent hand-written sets decide mutation handling:
 *
 * - `mutationOperations` (server) decides whether a browser request must present the exact Origin
 *   and the `X-Echoo-CSRF` header.
 * - `browserMutationOperations` (client) decides whether the browser actually sends that header.
 *
 * Nothing else links them. If an operation is added to the browser set but forgotten in the server
 * set, the server silently stops enforcing Origin and CSRF for it — the request still succeeds, so
 * every existing test stays green while the control quietly disappears. That failure direction is
 * the dangerous one, and it is invisible without this assertion.
 *
 * The reverse omission is merely noisy: the server demands a header the client never sends, and the
 * operation fails loudly. Both are caught here.
 */
describe('loopback mutation set parity', () => {
  const sorted = (operations: Iterable<string>): string[] => [...operations].sort();

  it('keeps the server and browser mutation sets identical', () => {
    expect(sorted(browserMutationOperations)).toEqual(sorted(mutationOperations));
  });
  it('routes proposal reviews and active-assembly changes through the guarded root mutation only', () => {
    expect(mutationOperations.has('studioEditorRootCommand')).toBe(true);
    expect(browserMutationOperations.has('studioEditorRootCommand')).toBe(true);
    const kinds = editorRootCommandSchema.options.flatMap((schema) => {
      const kind = schema.shape.kind;
      return 'options' in kind ? kind.options : [kind.value];
    });
    for (const kind of [
      'applyProposal',
      'modifyProposal',
      'rejectProposal',
      'setActiveAssembly',
      'duplicateAssembly',
    ])
      expect(kinds).toContain(kind);
    expect(kinds).not.toContain('createProposal');
    expect(editorRootRequestSchema.safeParse({ kind: 'createProposal' }).success).toBe(false);
  });
  it('routes composition and drafts through the existing guarded edit and root mutations', () => {
    for (const operation of ['studioEditorCommand', 'studioEditorRootCommand'] as const) {
      expect(mutationOperations.has(operation)).toBe(true);
      expect(browserMutationOperations.has(operation)).toBe(true);
    }
    const edits = editorOperationSchema.options.map((s) => s.shape.kind.value);
    expect(edits).toContain('insertAssemblyRevision');
    expect(edits).toContain('updateFromShot');
    expect(edits).toContain('setOutputProfile');
    expect(loopbackOperations).not.toContain('buildRenderSpec');
    expect(loopbackOperations).not.toContain('validateWorkflowManifest');
    const roots = editorRootCommandSchema.options.flatMap((s) =>
      'options' in s.shape.kind ? s.shape.kind.options : [s.shape.kind.value],
    );
    expect(roots).toContain('createDraftFromShotOrder');
    expect(roots).toContain('promoteDraft');
    expect(roots).not.toContain('createProposal');
  });

  it('lists only real operations in both sets', () => {
    const known = new Set<string>(loopbackOperations);
    for (const operation of [...mutationOperations, ...browserMutationOperations]) {
      expect(known.has(operation), `${operation} is not a declared loopback operation`).toBe(true);
    }
  });

  it('classifies every write operation as a mutation', () => {
    // Read operations must stay out; write operations must stay in. Spelled out so adding an
    // operation without classifying it fails here rather than at a security boundary.
    const expectedMutations = [
      'approvalsPrepare',
      'externalManagedAssetsImport',
      'fakeJobsCancel',
      'fakeJobsEnqueue',
      'kocProfilesCreate',
      'kocProfilesUpdate',
      'kocReferencesArchive',
      'kocReferencesCreate',
      'kocReferencesDelete',
      'kocReferencesUpdate',
      'kocScriptsBuildWorkflow',
      'kocScriptsCreate',
      'kocScriptsEnqueue',
      'kocScriptsUpdate',
      'preflightRun',
      'projectsCreate',
      'studioCharacterLookRemove',
      'studioCharacterLooksAdd',
      'studioCharactersCreate',
      'studioContentGenerationLink',
      'studioContentsCreate',
      'studioEditorCommand',
      'studioEditorCreate',
      'studioEditorRootCommand',
      'studioGenerationDraftSave',
      'studioGenerationPreparationCancel',
      'studioGenerationPreparationGet',
      'studioGenerationPreparationRequest',
      'studioImplicitShotSave',
      'studioPlanImport',
      'studioProjectLibraryAutoName',
      'studioProjectLibraryLink',
      'studioProjectLibraryRemove',
      'studioProjectLibraryRename',
      'studioProjectLibraryUpload',
      'studioProjectProviderLinkSet',
      'studioProjectsCreate',
      'studioSceneCharactersSet',
      'studioSceneFrameChoose',
      'studioSceneReferenceRequirementResolve',
      'studioScriptImport',
      'studioSegmentIntelligenceEvaluate',
      'studioShotRemove',
      'studioShotReorder',
      'studioShotRestore',
      'studioShotSave',
      'studioTechnicalQcStart',
      'studioUiEvidence',
      'studioWorkspaceContentsCreate',
      'studioWorkspacesCreate',
      'workflowsValidate',
    ];
    expect(sorted(mutationOperations)).toEqual(expectedMutations);

    const reads = loopbackOperations.filter((operation) => !mutationOperations.has(operation));
    expect(sorted(reads)).toEqual([
      'assetsGet',
      'assetsList',
      'externalManagedAssetsList',
      'jobEvents',
      'jobsGetStatus',
      'jobsList',
      'kocProfilesGet',
      'kocProfilesList',
      'kocReferencesGet',
      'kocReferencesList',
      'kocScriptsBindings',
      'kocScriptsGet',
      'kocScriptsJobBinding',
      'kocScriptsList',
      'preflightLatest',
      'preflightList',
      'projectsGet',
      'projectsList',
      'providerCapabilitiesList',
      'runsGetStatus',
      'runsList',
      'studioCharactersGet',
      'studioCharactersList',
      'studioContentResults',
      'studioContentsGet',
      'studioContentsList',
      'studioDirectorPreview',
      'studioDirectorShotProposal',
      'studioEditorLibrary',
      'studioEditorRead',
      'studioGenerationDraftGet',
      'studioGenerationPreflight',
      'studioJobCenter',
      'studioJobRetryPlan',
      'studioProjectLibraryList',
      'studioProjectResults',
      'studioProjectsGet',
      'studioProjectsList',
      'studioSegmentIntelligenceRead',
      'studioTechnicalQcRead',
      'systemStatus',
    ]);
  });

  /**
   * The live route has no read/write split by design: every live operation is gated on the exact
   * Origin, the CSRF header, and the browser session, with the bearer principal refused before the
   * body is read. So there is no second hand-written set to keep in parity — but there *is* a way to
   * add an operation and forget to give it a schema or a result type, which would leave it declared
   * and unroutable. This enumerates the set explicitly so adding one is a deliberate edit here.
   */
  it('declares every live operation with an input schema and a result type', () => {
    expect(sorted(liveOperations)).toEqual([
      'liveAuthorizationRelease',
      'liveJobAuthorization',
      'liveJobsEnqueue',
      'liveResultRecover',
      'liveSliceStatus',
    ]);
    expect(sorted(Object.keys(liveInputSchemas))).toEqual(sorted(liveOperations));
    // Live operations are never members of the ordinary loopback surface, so none of them can be
    // reached by a caller that only satisfies the ordinary route's gate.
    const ordinary = new Set<string>(loopbackOperations);
    for (const operation of liveOperations) {
      expect(
        ordinary.has(operation),
        `${operation} must not be an ordinary loopback operation`,
      ).toBe(false);
    }
  });

  /**
   * Negative control: the parity assertion must actually fail when the sets diverge, otherwise it
   * proves nothing. This simulates the dangerous omission on copies rather than the real sets.
   */
  it('detects a divergence rather than passing vacuously', () => {
    const serverSet = new Set(mutationOperations);
    const browserSet = new Set(browserMutationOperations);
    browserSet.add('kocProfilesGet');
    expect(sorted(browserSet)).not.toEqual(sorted(serverSet));

    const forgottenOnServer = new Set(mutationOperations);
    forgottenOnServer.delete('kocProfilesCreate');
    expect(sorted(forgottenOnServer)).not.toEqual(sorted(browserMutationOperations));
  });
});
