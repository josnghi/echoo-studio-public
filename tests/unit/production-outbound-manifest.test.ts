import path from 'node:path';
import { productionPromptHooks } from '../../apps/control-plane/src/production/planning';
import type { PromptReferenceImage } from '../../packages/contracts/src/studio-prompt-assist';
import { expect, it, vi } from 'vitest';
import {
  dispatchProductionOutbound,
  outboundAllowed,
} from '../../packages/adapters/src/supplier-cli/outbound-manifest';
import type { OutboundDispatchManifest } from '../../packages/contracts/src/production-run';

type Step = OutboundDispatchManifest['step'];
type Category = OutboundDispatchManifest['categories'][number];
const runtimeRoot = path.resolve('production-outbound-fixture', 'runtime');
const skillsRoot = path.resolve('production-outbound-fixture', 'skills');

function plan(step: Step, category: Category, count: number) {
  return {
    manifest: { step, categories: [category], counts: { [category]: count } },
    contextDirectory: path.join(runtimeRoot, 'job-1'),
    runtimeRoot,
    skillsRoot,
    skills: [],
    ledgers: [],
    references: [],
  };
}

it('stages only references with a source owned by the production content', () => {
  const images: PromptReferenceImage[] = [
    {
      key: 'own',
      role: 'reference',
      label: 'Own',
      source: { kind: 'reference', id: 'own', sha256: 'a'.repeat(64) },
    },
    {
      key: 'foreign',
      role: 'reference',
      label: 'Foreign',
      source: { kind: 'managed', id: 'foreign', sha256: 'b'.repeat(64) },
    },
    { key: 'missing', role: 'reference', label: 'Unknown' },
  ];
  const hooks = productionPromptHooks(runtimeRoot, (source) => source.id === 'own', vi.fn());
  expect(hooks.selectImages?.(images)).toEqual([images[0]]);
});

const steps: Array<{ step: Step; allowed: Category; refused: Category }> = [
  { step: 'brief', allowed: 'brief_text', refused: 'prompts' },
  { step: 'prompts', allowed: 'shot_facts', refused: 'brief_text' },
  { step: 'quick_qc', allowed: 'take_frames', refused: 'shot_facts' },
  { step: 'deep_qc', allowed: 'take_frames', refused: 'reference_images' },
  { step: 'repair', allowed: 'qc_findings', refused: 'brief_text' },
  { step: 'ai_cut', allowed: 'take_frames', refused: 'qc_findings' },
];

it.each(steps)(
  'refuses $refused before $step stages or dispatches',
  async ({ step, allowed, refused }) => {
    const stage = vi.fn();
    const record = vi.fn();
    const dispatch = vi.fn();
    await expect(
      dispatchProductionOutbound(plan(step, refused, 1), stage, record, dispatch),
    ).rejects.toMatchObject({ code: 'PRODUCTION_OUTBOUND_POLICY_REFUSED' });
    expect(stage).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      outboundAllowed({
        ...plan(step, allowed, 1).manifest,
        bytes: 0,
        supplier: 'agy',
        policyVersion: 1,
        contextRoot: 'job-1',
      }),
    ).toBe(true);
  },
);

it.each([
  { step: 'quick_qc', max: 10 },
  { step: 'deep_qc', max: 6 },
] as const)(
  'refuses $step over $max and records the measured bytes at the limit',
  async ({ step, max }) => {
    const close = vi.fn(async () => {});
    const stage = vi.fn(async () => ({
      context: 'fixture',
      bytes: 127,
      counts: { take_frames: max },
      references: [],
      close,
    }));
    const record = vi.fn();
    const dispatch = vi.fn(async (context: string) => {
      expect(record).toHaveBeenCalledWith({
        ...plan(step, 'take_frames', max).manifest,
        bytes: 127,
        supplier: 'agy',
        policyVersion: 1,
        contextRoot: 'job-1',
      });
      return context;
    });
    await expect(
      dispatchProductionOutbound(plan(step, 'take_frames', max + 1), stage, record, dispatch),
    ).rejects.toMatchObject({ code: 'PRODUCTION_OUTBOUND_POLICY_REFUSED' });
    expect(stage).not.toHaveBeenCalled();
    await expect(
      dispatchProductionOutbound(plan(step, 'take_frames', max), stage, record, dispatch),
    ).resolves.toBe('fixture');
    expect(close).toHaveBeenCalledOnce();
  },
);

it('refuses reference format, size, ownership and source paths outside the approved roots before staging', async () => {
  const referencePlan = plan('brief', 'reference_images', 1);
  const reference = { contentOwned: true, mimeType: 'image/jpeg', longSidePixels: 1024 };
  const stage = vi.fn();
  const record = vi.fn();
  const dispatch = vi.fn();
  for (const invalid of [
    { ...referencePlan, references: [{ ...reference, mimeType: 'image/png' }] },
    { ...referencePlan, references: [{ ...reference, longSidePixels: 1025 }] },
    { ...referencePlan, references: [{ ...reference, contentOwned: false }] },
    { ...plan('brief', 'skills', 1), skills: [path.join(runtimeRoot, 'unrelated.md')] },
    { ...plan('prompts', 'ledgers', 1), ledgers: [path.join(runtimeRoot, 'unrelated.md')] },
    { ...plan('quick_qc', 'take_frames', 1), contextDirectory: skillsRoot },
  ]) {
    await expect(
      dispatchProductionOutbound(invalid, stage, record, dispatch),
    ).rejects.toMatchObject({ code: 'PRODUCTION_OUTBOUND_POLICY_REFUSED' });
  }
  expect(stage).not.toHaveBeenCalled();
});

it('closes the staged context and refuses dispatch if the measured count differs from the plan', async () => {
  const close = vi.fn(async () => {});
  const record = vi.fn();
  const dispatch = vi.fn();
  await expect(
    dispatchProductionOutbound(
      plan('quick_qc', 'take_frames', 10),
      async () => ({
        context: 'fixture',
        bytes: 120,
        counts: { take_frames: 11 },
        references: [],
        close,
      }),
      record,
      dispatch,
    ),
  ).rejects.toMatchObject({ code: 'PRODUCTION_OUTBOUND_POLICY_REFUSED' });
  expect(record).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
