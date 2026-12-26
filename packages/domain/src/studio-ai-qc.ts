import {
  aiQcResultSchema,
  AI_QC_DEFAULT_FRAME_COUNT,
  type AiQcResult,
  type AiQcFrame,
  type AiQcTakeFacts,
  type AiQcTemporalWindow,
} from '../../contracts/src/studio-ai-qc';

/** The QC-only parser accepts one whole JSON fence; the supplier/product parser stays strict. */
export function parseAiQcResult(
  text: string,
  frames: readonly AiQcFrame[],
  facts: Pick<AiQcTakeFacts, 'savedPrompt' | 'maxPromptChars'>,
): AiQcResult {
  const fence = /^```json\s*\r?\n([\s\S]*?)\r?\n```$/u.exec(text.trim());
  const result = aiQcResultSchema.parse(JSON.parse(fence?.[1] ?? text));
  const names = new Map(frames.map((f) => [f.file, f]));
  const ids = new Set<string>();
  for (const finding of result.findings) {
    if (ids.has(finding.id)) throw new Error('AI_QC_DUPLICATE_FINDING');
    ids.add(finding.id);
    const frame = names.get(finding.frameFile);
    if (frame?.timecode !== finding.timecode || finding.relatedFrames.some((f) => !names.has(f)))
      throw new Error('AI_QC_FRAME_REFERENCE_INVALID');
    if (
      finding.certainty === 'clear' &&
      (['identity', 'product_fidelity'].includes(finding.criterion) ||
        (['physics_motion', 'performance_emotion', 'continuity'].includes(finding.criterion) &&
          new Set([finding.frameFile, ...finding.relatedFrames]).size < 2))
    )
      throw new Error('AI_QC_INSUFFICIENT_EVIDENCE');
  }
  for (const [key, criterion] of Object.entries(result.criteria)) {
    if (criterion.frameFiles.some((f) => !names.has(f)))
      throw new Error('AI_QC_FRAME_REFERENCE_INVALID');
    const clear = result.findings.filter((f) => f.criterion === key && f.certainty === 'clear');
    if (criterion.status === 'defect' && !clear.length) criterion.status = 'insufficient_evidence';
    // No reference pixels are supplied. A label cannot establish visual identity/fidelity.
    if (key === 'identity' || key === 'product_fidelity')
      criterion.status = 'insufficient_evidence';
    if (
      ['physics_motion', 'performance_emotion', 'continuity'].includes(key) &&
      !clear.some((f) => new Set([f.frameFile, ...f.relatedFrames]).size >= 2)
    )
      criterion.status = 'insufficient_evidence';
  }
  const clear = result.findings.filter((f) => f.certainty === 'clear');
  result.score = Math.max(
    0,
    10 - clear.reduce((sum, f) => sum + { minor: 1, major: 2, critical: 4 }[f.severity], 0),
  );
  result.verdict = clear.some((f) => f.severity === 'critical')
    ? 'Loại'
    : clear.length
      ? 'Cần sửa'
      : 'Đạt';
  if (!clear.length) result.revisedPrompt = facts.savedPrompt;
  if (result.revisedPrompt.length > facts.maxPromptChars) throw new Error('AI_QC_REPAIR_TOO_LONG');
  return result;
}

/** Optional suspected issues enter the draft only when the person explicitly selects them. */
export function aiQcRepairDraft(result: AiQcResult, selected: readonly string[]): string {
  const requested = result.findings.filter(
    (f) => f.certainty === 'possible' && selected.includes(f.id),
  );
  return [
    result.revisedPrompt,
    ...requested.map((f) => `User-requested correction: ${f.suggestedFix}`),
  ]
    .filter(Boolean)
    .join('\n');
}

export function aiQcFrameTimes(
  duration: number,
  fps: number,
  count = AI_QC_DEFAULT_FRAME_COUNT,
): number[] {
  if (!(duration > 0) || !(fps > 0) || !Number.isInteger(count) || count < 4 || count > 10)
    throw new Error('AI_QC_MEDIA_INVALID');
  const last = Math.max(0, duration - 1 / fps);
  return Array.from({ length: count }, (_, i) => Number(((last * i) / (count - 1)).toFixed(6)));
}
export function aiQcTimecode(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export function aiQcPrompt(
  frames: readonly AiQcFrame[],
  facts: Pick<AiQcTakeFacts, 'maxPromptChars'>,
  fullSkills = false,
  windows?: readonly AiQcTemporalWindow[],
): string {
  return [
    'You provide advisory visual QC for an existing video take in Echoo Studio. Return JSON only using the provided schema. Do not generate media, apply changes, or run any post-production workflow.',
    `Read @context/shot.json, ${fullSkills ? 'the staged QC skills and model reference' : '@context/qc-brief.md'} and every individual image below. Judge visible pixels, never infer a defect from metadata or a skill checklist. Each finding must reference the exact filename and timecode supplied. Up to 6 findings, numbered finding1..finding6.`,
    'Certainty clear requires an unmistakable visible defect. Tiny, distant, occluded or blurry details are insufficient_evidence or possible, NEVER clear. Describe softness as softness, not malformed anatomy. Garment design, hair occlusion, distant objects and normal motion blur are not defects. Do not invent fingers, missing straps, warped text or identity errors.',
    'Reference labels are metadata; reference pixels are NOT supplied. Identity and product_fidelity must be insufficient_evidence. product_fidelity is applicable only for the product preset. Performance/emotion, physics/motion and continuity must be insufficient_evidence unless multiple frames clearly establish the claim; cite relatedFrames if they do.',
    'Verdict and score are driven ONLY by clear findings: no clear findings = Đạt (no established defect, not automatic approval) and 10; each minor deducts 1, major 2, critical 4; critical gives Loại, otherwise clear findings give Cần sửa. Possible findings never lower score or verdict.',
    `Write revisedPrompt as a complete revised saved prompt addressing ONLY clear findings. Preserve fixed shot facts, supplied dialogue, references, model limits and duration. No clear findings = copy savedPrompt exactly. Maximum ${String(facts.maxPromptChars)} characters. suggestedFix for possible findings is optional advice for the person to select, never include it in revisedPrompt.`,
    'Use Vietnamese for explanations, the saved prompt language for the revised prompt. Do not add dialogue or guess reference appearance.',
    ...(windows
      ? [
          'The windows in shot.json group one labelled grid and two boundary images each. Read the grid left to right, top to bottom, and examine both boundary images. Ignore blank grid cells. Compare overlapping windows as one sequence.',
          'Focus on changes to doors or moving props, hand-object contact, and objects changing position or shape between frames. Describe what changes and cite the relevant grid and boundary images. The timecode for a grid finding must match the supplied grid anchor; use the labels in the cells to describe when it happens.',
          'For every window you completed reviewing, list its grid filename in criteria.continuity.frameFiles, including windows without a finding. Omit any grid and its boundary files if you could not inspect that window. This list records coverage, even when the overall continuity criterion is insufficient to establish a defect.',
        ]
      : []),
    ...frames.map((f) => `@context/${f.file} — ${f.timecode}`),
  ].join('\n');
}
