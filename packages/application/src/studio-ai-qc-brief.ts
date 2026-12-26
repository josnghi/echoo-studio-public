import type { AiQcPreset } from '../../contracts/src/studio-ai-qc';

/** PO-approved compact extraction, 2026-11-15. Source SKILL.md files in the Skills folder:
 * 05_Prompt_Engine_And_12Gate_Visual_QC/visual-qc/SKILL.md
 * SHA256 c99aba4de85f6de78b698397a3b24bbaabf19aaa816e4b19c5babc5eaa708284
 * 08_Local_AI_Video_MinimaxH3_And_Master_QC/echoo-7gate-video-and-temporal-qc/SKILL.md
 * SHA256 561ff39ef192f69bef54da805310a9f8b06b827ddc4cfc64d02774c5f1c7678d
 * 02_Commercial_FnB_Mixology_And_Product_Video/commercial-product-video-qc/SKILL.md
 * SHA256 5150b980b0ba6fac8260acfadb49f309fab9fe286d6e462249b430d24396747f
 * 04_Viral_KOC_And_Virtual_Influencer/koc-frame-qc/SKILL.md
 * SHA256 64df0a268c39ca2d98fa8ea5226ef9c171965ac84aa73561fb10ddc76abf3da4
 * These are advisory sparse-frame gates, not a claim of full playback/audio/master QC.
 */
const common = `# Echoo advisory visual QC
Inspect every supplied individual image. Use shot.json for saved prompt, model, duration,
fixed facts, references (labels only), model prompt limit and available Pass 0 numbers.
Categories: identity, anatomy_hands, physics_motion, camera, lighting_colour, text_artifact,
prompt_adherence, product_fidelity, performance_emotion, continuity.
Check anatomy/contact/occlusion; rigid geometry and object count; physically supported objects;
subject/prop scale and permanence; coherent lighting/colour and framing; readable text and
artifacts; visible action/prompt agreement. Do not infer compliance from technical metrics.
Inspect text independently without being told what defect to expect. Report concrete readable
glyph/word deformation or nonsensical lettering; distinguish actual text from unreadable detail.
clear = unmistakable visible defect; possible = plausible issue needing human inspection;
insufficient_evidence = images cannot establish the claim. Tiny/distant/blurred/occluded details
are never clear. Describe softness as softness, not anatomy. Hair occlusion, garment design,
normal blur and deliberate cuts are not defects. Reference labels cannot establish visual
identity/product fidelity: those criteria stay insufficient_evidence without reference pixels.
Motion, performance/emotion and continuity require clear multi-frame evidence; otherwise mark
insufficient_evidence. No audio/lip-sync/full-speed/master-timeline claims from sparse stills.
Return ONLY the provided JSON schema, all criteria, up to 6 findings. Each finding requires
certainty, severity, concrete observed evidence, whyItMatters, suggestedFix, exact frameFile,
timecode and relatedFrames where needed. Explanations in Vietnamese. Verdict/score use clear
only: start 10; minor -1, major -2, critical -4; floor 0. No clear = Dat/10; clear = Can sua;
critical = Loai (use schema's Vietnamese spellings). Possible never lowers verdict/score.
revisedPrompt is the complete saved prompt revised ONLY for clear findings, preserving fixed
facts, dialogue, duration/references and model limits; no clear = exact savedPrompt. Optional
suspicions belong only in suggestedFix. Never apply/approve, regenerate or edit any media.
`;
const gates: Record<AiQcPreset, string> = {
  film: `Film gates (7-gate G1-G8 and visual G01-G42, limited to supplied evidence):
G1 technical facts from Pass 0; G2 world geometry/geography; G3 character/anatomy/costume;
G4 physical contact, gravity, trajectories, causality and scale; G5 sharpness/ghosts/morphing;
G6 camera/action axis, prop/wardrobe state, cut raccord and colour; G7 viewer readability;
G8 master/audio coverage is unavailable here. Inspect projectile/weapon polarity and state,
mass/depletion and action lifecycle only when depicted. Preserve set landmarks, placed props,
hand-side and object counts. Distinguish timing/edit issues from structural geometry; sparse
frames cannot prove freezes, acting quality, audio hygiene or complete causal playback.
`,
  product: `Product gates A-D: A brand/label/shape fidelity (reference match unavailable);
B physical causality/contact/gravity, visible pour source, vessel support, plausible heat,
vapour/carbonation; C product geometry/quantity, cap/tool/ingredient state, mass conservation,
depletion, deposition and hand laterality; D visual hierarchy, framing, legible text and
visible storyboard/prompt agreement. Check cross-cut product/prop state only with supporting
frames; do not invent ingredient ratios, temperature, recipe requirements or missing beats.
`,
  koc: `KOC gates: hands/anatomy; gravity and hand/prop contact; prop count/shape/scale and
placement; identity/costume (reference match unavailable); visible skin/expression/eyeline;
motion and action causality; setting/sunlight; boundary ghosting, colour jumps and prop
permanence. Look for deformed hands, impossible support, cloned food, hovering utensils,
teleporting props and set changes only when plainly shown. Do not assume a canonical age,
hairstyle or relic shape from the skill's examples, or demand camera gaze/acting from stills.
`,
};

export function aiQcBrief(preset: AiQcPreset): string {
  return common + gates[preset];
}
