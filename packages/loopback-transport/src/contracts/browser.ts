import { z } from 'zod';
import type { LoopbackOperation } from './index';
export type { TechnicalQcView, TechnicalQcRunView } from './index';
export type { SegmentIntelligenceView } from './index';

export const browserMutationOperations = new Set<LoopbackOperation>([
  'studioGenerationPreparationRequest',
  'studioGenerationPreparationGet',
  'studioGenerationPreparationCancel',
  'studioSegmentIntelligenceEvaluate',
  'studioTechnicalQcStart',
  'studioEditorCreate',
  'studioEditorCommand',
  'studioEditorRootCommand',
  'studioGenerationDraftSave',
  'studioUiEvidence',
  'projectsCreate',
  'studioProjectsCreate',
  'studioWorkspacesCreate',
  'studioCharactersCreate',
  'studioCharacterLooksAdd',
  'studioCharacterLookRemove',
  'studioContentsCreate',
  'studioWorkspaceContentsCreate',
  'studioSceneCharactersSet',
  'studioScriptImport',
  'studioPlanImport',
  'studioContentGenerationLink',
  'studioSceneFrameChoose',
  'studioShotSave',
  'studioShotReorder',
  'studioShotRemove',
  'studioShotRestore',
  'studioImplicitShotSave',
  'studioSceneReferenceRequirementResolve',
  'studioProjectLibraryRemove',
  'studioProjectLibraryRename',
  'studioProjectLibraryAutoName',
  'studioProjectLibraryUpload',
  'studioProjectLibraryLink',
  'studioProjectProviderLinkSet',
  'externalManagedAssetsImport',
  'workflowsValidate',
  'fakeJobsEnqueue',
  'fakeJobsCancel',
  'kocProfilesCreate',
  'kocProfilesUpdate',
  'kocScriptsCreate',
  'kocScriptsUpdate',
  'kocScriptsBuildWorkflow',
  'kocScriptsEnqueue',
  'kocReferencesCreate',
  'kocReferencesUpdate',
  'kocReferencesDelete',
  'kocReferencesArchive',
  'preflightRun',
  'approvalsPrepare',
]);

export const browserUiSessionSchema = z
  .object({
    contractVersion: z.literal(1),
    csrfToken: z.string().min(32).max(128),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .strict();

const browserSuccessSchema = z
  .object({
    contractVersion: z.literal(1),
    requestId: z.string().min(1).max(128),
    ok: z.literal(true),
    data: z.unknown(),
  })
  .strict();
const browserFailureSchema = z
  .object({
    contractVersion: z.literal(1),
    requestId: z.string().min(1).max(128),
    ok: z.literal(false),
    error: z
      .object({
        code: z.string().min(1).max(128),
        message: z.string().min(1).max(512),
        retryable: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const browserLoopbackResponseSchema = z.discriminatedUnion('ok', [
  browserSuccessSchema,
  browserFailureSchema,
]);
