import { z } from 'zod';

const riskSchema = z
  .object({
    kind: z.enum(['door', 'pour', 'eat', 'hand_prop', 'text', 'other']),
    span: z
      .object({ start_sec: z.number().nonnegative(), end_sec: z.number().positive() })
      .strict()
      .refine(({ start_sec, end_sec }) => start_sec < end_sec)
      .optional(),
  })
  .strict();
export const productionQcRisks = z.array(riskSchema).max(6);
export type ProductionQcRisks = z.infer<typeof productionQcRisks>;

export function briefQcRisks(script: unknown) {
  const parsed = z
    .object({
      scenes: z.array(
        z.object({
          order: z.int().positive(),
          shots: z.array(
            z.object({
              order: z.int().positive(),
              duration_sec: z.int().positive(),
              qc_risks: productionQcRisks.optional(),
            }),
          ),
        }),
      ),
    })
    .parse(script);
  return parsed.scenes.flatMap((scene) =>
    scene.shots.flatMap((shot) => {
      if (!shot.qc_risks) return [];
      if (shot.qc_risks.some(({ span }) => span && span.end_sec > shot.duration_sec))
        throw new RangeError('QC risk span exceeds Shot duration');
      return [{ sceneOrder: scene.order, shotOrder: shot.order, risks: shot.qc_risks }];
    }),
  );
}

export function productionQcSpan(
  risks: ProductionQcRisks | undefined,
  generationNotes: string,
  duration: number,
) {
  const full = { startSeconds: 0, endSeconds: duration };
  if (risks) {
    const spans = risks.flatMap(({ span }) => (span ? [span] : []));
    const timed = spans.length > 0 && spans.length === risks.length;
    return {
      riskTagged: risks.length > 0,
      span: timed
        ? {
            startSeconds: Math.min(...spans.map(({ start_sec }) => start_sec)),
            endSeconds: Math.max(...spans.map(({ end_sec }) => end_sec)),
          }
        : full,
    };
  }
  const legacy = /\[qc-risk(?:\s+(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?))?\]/iu.exec(generationNotes);
  const startSeconds = Number(legacy?.[1]);
  const endSeconds = Number(legacy?.[2]);
  return {
    riskTagged: legacy !== null,
    span:
      startSeconds >= 0 && endSeconds > startSeconds && endSeconds <= duration
        ? { startSeconds, endSeconds }
        : full,
  };
}
