import { z } from 'zod';

export const promptSourceSchema = z
  .object({
    kind: z.literal('ai_assist'),
    jobId: z.string().regex(/^assist_[a-f0-9]{32}$/u),
    packageDigest: z.string().length(64),
    edited: z.boolean().optional(),
    selectedAt: z.string().datetime(),
  })
  .strict();
export type PromptSource = z.infer<typeof promptSourceSchema>;
