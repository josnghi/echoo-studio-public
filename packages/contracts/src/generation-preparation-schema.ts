import { z } from 'zod';
import type { GenerationIntent } from './live-execution';
import type {
  PreparationRequest,
  PreparationGet,
  PreparationCancel,
  GenerationPreparationView,
  PreparedSnapshot,
  VerifiedReferenceReceipt,
  FrozenPreparationRequest,
  ReferenceUploadIntent,
} from './generation-preparation';
import { preparationRefusalCodes } from './generation-preparation';
export function createPreparationSchemas(
  idSchema: z.ZodString,
  clientRequestIdSchema: z.ZodString,
  existingGenerationIntentSchema: z.ZodType<GenerationIntent>,
): {
  generationPreparationRequestSchema: z.ZodType<PreparationRequest>;
  generationPreparationGetSchema: z.ZodType<PreparationGet>;
  generationPreparationCancelSchema: z.ZodType<PreparationCancel>;
  generationPreparationViewSchema: z.ZodType<GenerationPreparationView>;
  preparedSnapshotSchema: z.ZodType<PreparedSnapshot>;
  verifiedReferenceReceiptSchema: z.ZodType<VerifiedReferenceReceipt>;
  frozenPreparationRequestSchema: z.ZodType<FrozenPreparationRequest>;
  referenceUploadIntentSchema: z.ZodType<ReferenceUploadIntent>;
} {
  const revision = z.number().int().min(1);
  const digest = z.string().regex(/^[0-9a-f]{64}$/u);
  const instant = z.string().datetime({ precision: 3, offset: false });
  const opaque = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/u);
  const credits = z.number().int().min(0).max(100_000);
  const pair = z.object({ id: idSchema, digest }).strict();
  const targetSchema = z
    .object({
      projectId: idSchema,
      contentId: idSchema,
      scriptId: idSchema,
      sceneOrder: z.number().int().min(1),
      kind: z.literal('content_result'),
      shot: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('implicit') }).strict(),
        z
          .object({
            kind: z.literal('explicit'),
            shotId: idSchema,
            contentRevision: revision,
          })
          .strict(),
      ]),
      contentRevision: revision,
      scriptRevision: revision,
      profileRevision: revision,
      draftRevision: revision,
    })
    .strict();
  const generationPreparationRequestSchema = z
    .object({
      clientRequestId: clientRequestIdSchema,
      target: targetSchema,
      expectedIntentDigest: digest,
    })
    .strict();
  const generationPreparationGetSchema = z.object({ id: idSchema }).strict();
  const generationPreparationCancelSchema = z
    .object({
      id: idSchema,
      expectedRevision: revision,
    })
    .strict();
  const accountEvidenceSchema = z
    .object({
      kind: z.literal('attended_project_continuity'),
      policyVersion: z.literal(1),
      billingAccountVerified: z.literal(false),
    })
    .strict();
  const claimSchema = z
    .object({
      resourceId: z.string().min(1).max(200),
      owner: opaque,
      epoch: revision,
    })
    .strict();
  const managedSourceSchema = z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('local_managed_asset'),
        referenceId: idSchema,
        referenceRevision: revision,
        sha256: digest,
      })
      .strict(),
    z
      .object({
        kind: z.literal('managed_asset'),
        assetId: idSchema,
        sha256: digest,
      })
      .strict(),
  ]);
  const providerImageIdentitySchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('provider_uuid'), value: z.string().uuid() }).strict(),
    z.object({ kind: z.literal('canonical_hash'), value: digest }).strict(),
  ]);
  const verifiedReferenceReceiptSchema = z
    .object({
      version: z.literal(1),
      receiptId: idSchema,
      source: managedSourceSchema,
      mediaType: z.literal('image'),
      providerId: z.literal('google_flow'),
      providerProjectId: opaque,
      runtimeInstanceId: opaque,
      account: accountEvidenceSchema,
      identity: providerImageIdentitySchema,
      evidenceDigest: digest,
      provenance: z.enum(['po_authorized_single_upload_observed', 'reconciliation']),
      observedAt: instant,
    })
    .strict();
  const referenceProofSchema = z
    .object({
      ordinal: z.literal(0),
      receipt: verifiedReferenceReceiptSchema,
      mediaType: z.literal('image'),
      role: z.literal('reference'),
      pickerIdentity: providerImageIdentitySchema,
      gridIdentity: providerImageIdentitySchema,
      chipFingerprint: digest,
      // A fingerprint identifies a rendition, not bytes of the managed source.
      chipCorrelation: z
        .object({
          kind: z.literal('observed_selection_to_chip'),
          evidenceDigest: digest,
          extractorVersion: z.literal(1),
        })
        .strict(),
      providerTypedImage: z.literal(true),
      imageReady: z.literal(true),
      videoReady: z.literal(false),
    })
    .strict();
  const preparedSnapshotSchema = z
    .object({
      version: z.literal(1),
      preparationId: idSchema,
      runtimeInstanceId: opaque,
      target: targetSchema,
      draftStorage: z.enum(['scene_primary', 'shot']),
      sceneInputDigest: digest,
      profileId: idSchema,
      providerId: z.literal('google_flow'),
      providerProjectId: opaque,
      providerLinkRevision: revision,
      account: accountEvidenceSchema,
      intent: existingGenerationIntentSchema,
      intentDigest: digest,
      references: z.tuple([referenceProofSchema]),
      observed: z
        .object({
          mediaType: z.literal('video'),
          model: z.literal('Omni 1.2 Flash'),
          videoMode: z.literal('Ingredients'),
          aspectRatio: z.enum(['16:9', '9:16', '1:1']),
          resolution: z.enum(['360p', '720p', '1080p']),
          durationSeconds: z.number().int().min(3).max(15),
          batchCount: z.literal(1),
          referenceCount: z.literal(1),
          promptDigest: digest,
          settingsSignatureDigest: digest,
          orderedReferenceSignatureDigest: digest,
          firstReadAt: instant,
          secondReadAt: instant,
        })
        .strict(),
      quote: z
        .object({
          unit: z.literal('credits'),
          amount: credits,
          authorizedCeiling: credits,
          observedAt: instant,
        })
        .strict(),
      preparationStage: z
        .object({
          chrome: claimSchema,
          ownedTabNonce: opaque,
          projectIdFromOwnedUrl: opaque,
          tabClosedAt: instant,
          ownershipReleasedAt: instant,
        })
        .strict(),
      preparedAt: instant,
      expiresAt: instant,
    })
    .strict();

  const refusalSchema = z
    .object({
      code: z.enum(preparationRefusalCodes),
      observedDuration: z
        .string()
        .regex(/^\d+s$/u)
        .optional(),
    })
    .strict();
  const generationPreparationViewSchema = z
    .object({
      contractVersion: z.literal(1),
      id: idSchema,
      revision,
      state: z.enum([
        'queued',
        'running',
        'ready',
        'refused',
        'cancelled',
        'expired',
        'invalidated',
      ]),
      cancelRequested: z.boolean(),
      target: targetSchema,
      createdAt: instant,
      updatedAt: instant,
      expiresAt: instant.nullable(),
      eligibility: z.enum(['not_ready', 'eligible', 'expired', 'invalidated', 'bound']),
      refusal: refusalSchema.nullable(),
      // Safe review values, not the server-only account/ownership/reference evidence.
      review: z
        .object({
          binding: pair,
          intent: existingGenerationIntentSchema,
          providerProjectId: opaque,
          providerLinkRevision: revision,
          exactQuote: credits,
          authorizedCeiling: credits,
          preparedAt: instant,
          expiresAt: instant,
        })
        .strict()
        .nullable(),
    })
    .strict();
  const frozenPreparationRequestSchema = z
    .object({
      version: z.literal(1),
      request: generationPreparationRequestSchema,
      draftStorage: z.enum(['scene_primary', 'shot']),
      sceneInputDigest: digest,
      profileId: idSchema,
      providerId: z.literal('google_flow'),
      providerProjectId: opaque,
      providerLinkRevision: revision,
      runtimeInstanceId: opaque,
      intent: existingGenerationIntentSchema,
      intentDigest: digest,
      source: managedSourceSchema,
      receipt: verifiedReferenceReceiptSchema.nullable(),
    })
    .strict();
  const referenceUploadIntentSchema = z
    .object({
      version: z.literal(1),
      kind: z.literal('reference_upload'),
      projectId: idSchema,
      providerId: z.literal('google_flow'),
      providerProjectId: opaque,
      providerLinkRevision: revision,
      source: managedSourceSchema,
      runtimeInstanceId: opaque,
      attendedPolicyVersion: z.literal(1),
      approvalPermitId: idSchema,
    })
    .strict();
  return {
    generationPreparationRequestSchema,
    generationPreparationGetSchema,
    generationPreparationCancelSchema,
    generationPreparationViewSchema,
    preparedSnapshotSchema,
    verifiedReferenceReceiptSchema,
    frozenPreparationRequestSchema,
    referenceUploadIntentSchema,
  };
}
