import { z } from 'zod';
export * from './library-name';

export const studioLibraryLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[/\\:*?"<>|]/u.test(value), 'Invalid library name');
export const studioProjectLibraryRenameSchema = z
  .object({
    projectId: z.string().min(1),
    assetId: z.string().min(1),
    label: studioLibraryLabelSchema,
  })
  .strict();
export const studioProjectLibraryAutoNameSchema = z
  .object({
    projectId: z.string().min(1),
    confirm: z.boolean(),
  })
  .strict();
export type StudioLibraryRenameResult = { projectId: string; assetId: string; label: string };
export type StudioLibraryAutoNameResult = { count: number };
