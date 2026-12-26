import { describe, expect, it } from 'vitest';
import { promptEngineAssist } from '../../packages/application/src/prompt-engine-service';
import {
  PROMPT_ASSIST_DEFAULT_PREFERRED_SUPPLIER,
  PROMPT_ASSIST_JSON_SCHEMA,
  PROMPT_ASSIST_MAX_PROMPT_BYTES,
  PROMPT_ASSIST_MAX_SCHEMA_BYTES,
  PROMPT_ASSIST_SUPPLIER_POLICY,
  promptAssistOutputV1Schema,
  type PromptPackageV1,
} from '../../packages/contracts/src/prompt-package';
import type { SupplierCliPort } from '../../packages/contracts/src/supplier-cli';
import {
  assistTextUnsafe,
  buildAssistRequest,
  validateAssistOutput,
} from '../../packages/domain/src/prompt-assist';
import { sealPackage, validatePromptPackage } from '../../packages/domain/src/prompt-compiler';
import { compileFixture, PRIVATE_NOTE, SHARED_NOTE } from '../fixtures/m09c/materials';
import {
  loadReplayFixtures,
  ReplaySupplierCliPort,
  replayFixture,
} from '../fixtures/m09c/replay-port';

const base = (): PromptPackageV1 =>
  compileFixture().packages.find((p) => p.lineage.sceneOrder === 1 && p.lineage.shotOrder === 1)!;
const replay = (scenario: string) => new ReplaySupplierCliPort(replayFixture(scenario));
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

describe('assist request (acceptance 18, Q-C4)', () => {
  it('is deterministic, all in the prompt, with no files, context text or session', () => {
    const pkg = base();
    const a = buildAssistRequest(pkg);
    const b = buildAssistRequest(base());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.requestDigest).toBe(b.value.requestDigest);
    expect(a.value.request).toStrictEqual(b.value.request);
    expect(a.value.request.context).toEqual({});
    expect('sessionId' in a.value.request).toBe(false);
    expect(a.value.request.responseFormat).toBe('json');
    expect(a.value.promptBytes).toBe(bytes(a.value.request.prompt));
    expect(a.value.promptBytes).toBeLessThanOrEqual(PROMPT_ASSIST_MAX_PROMPT_BYTES);
    // The golden digest every replay fixture is keyed on.
    expect(a.value.requestDigest).toBe(replayFixture('valid-agy').requestDigest);
  });

  it('derives its schema from the zod schema and keeps it small', () => {
    const built = buildAssistRequest(base());
    if (!built.ok) throw new Error('unexpected');
    expect(built.value.request.jsonSchema).toBe(PROMPT_ASSIST_JSON_SCHEMA);
    expect(bytes(JSON.stringify(PROMPT_ASSIST_JSON_SCHEMA))).toBeLessThanOrEqual(
      PROMPT_ASSIST_MAX_SCHEMA_BYTES,
    );
    expect(PROMPT_ASSIST_JSON_SCHEMA).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['schemaVersion', 'positiveText', 'additionalAvoid', 'rationale'],
    });
  });

  it('carries no private note, asset id, sha256, key, catalog id, project id or path', () => {
    const pkg = base();
    const built = buildAssistRequest(pkg);
    if (!built.ok) throw new Error('unexpected');
    const prompt = built.value.request.prompt;
    expect(pkg.localOnly.privateReferenceNotes.length).toBeGreaterThan(0);
    for (const note of pkg.localOnly.privateReferenceNotes)
      expect(prompt).not.toContain(note.notes);
    expect(prompt).not.toContain(PRIVATE_NOTE);
    for (const b of pkg.referenceBindings) {
      expect(prompt).not.toContain(b.key);
      expect(prompt).not.toContain(b.catalogEntryId);
      expect(prompt).not.toContain(b.sha256);
    }
    expect(prompt).not.toContain('project_m09b');
    expect(prompt).not.toMatch(/[a-f0-9]{32}/u);
    expect(prompt).not.toMatch(/[A-Za-z]:\\|\/home\/|\/tmp\//u);
    // A metadata_only note is provider-bound already, so it may be in the facts.
    expect(prompt).toContain(SHARED_NOTE);
  });

  it('drops facts lowest priority first, then refuses when only base text would remain over budget', () => {
    const pkg = base();
    const full = buildAssistRequest(pkg);
    if (!full.ok) throw new Error('unexpected');
    const smaller = buildAssistRequest(pkg, full.value.promptBytes - 1);
    expect(smaller.ok).toBe(true);
    if (smaller.ok) expect(smaller.value.omittedSections[0]).toBe('continuity');
    expect(buildAssistRequest(pkg, 500)).toMatchObject({
      ok: false,
      refusal: 'ASSIST_INPUT_TOO_LARGE',
    });
  });
});

describe('assist validation pipeline (acceptance 19)', () => {
  const run = (
    scenario: string,
    overrides: Partial<Parameters<typeof promptEngineAssist>[2]> = {},
  ) => {
    const port = replay(scenario);
    return promptEngineAssist(base(), [port], {
      enabled: true,
      mode: 'replay',
      preferredSupplier: port.supplierId,
      ...overrides,
    });
  };

  it.each([
    ['not-ready', 'ASSIST_SUPPLIER_NOT_READY', 'auth_required'],
    ['tiny-cap', 'ASSIST_INPUT_TOO_LARGE', undefined],
    ['failed', 'ASSIST_SUPPLIER_FAILED', 'supplier_failed'],
    ['timeout', 'ASSIST_SUPPLIER_FAILED', 'supplier_timeout'],
    ['auth-required', 'ASSIST_SUPPLIER_FAILED', 'supplier_auth_required'],
    ['identity-changed', 'ASSIST_SUPPLIER_FAILED', 'supplier_identity_changed'],
    ['rejects-auth-circuit', 'ASSIST_SUPPLIER_FAILED', 'supplier_auth_required'],
    ['result-mismatch', 'ASSIST_SUPPLIER_FAILED', 'result_mismatch'],
    ['missing-json', 'ASSIST_OUTPUT_MISSING', 'json'],
    ['schema-invalid', 'ASSIST_OUTPUT_SCHEMA_INVALID', undefined],
    ['oversized-text', 'ASSIST_OUTPUT_SCHEMA_INVALID', 'positiveText'],
    ['lock-removed', 'ASSIST_LOCK_VIOLATION', 'labels_missing:1'],
    ['over-budget', 'ASSIST_OUTPUT_BUDGET', undefined],
  ])('%s → %s', async (scenario, refusal, detail) => {
    const before = base();
    const outcome = await run(scenario);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toBe(refusal);
    if (detail !== undefined) expect(outcome.detail).toBe(detail);
    // The deterministic package is unaffected in every case.
    expect(base()).toStrictEqual(before);
  });

  it.each(['valid-agy', 'valid-codex', 'valid-claude'])(
    '%s → an assisted sibling',
    async (scenario) => {
      const parent = base();
      const fixture = replayFixture(scenario);
      const outcome = await run(scenario);
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      const sibling = outcome.value;
      expect(validatePromptPackage(sibling)).toStrictEqual(sibling);
      expect(sibling).toMatchObject({
        origin: 'assisted',
        parentPackageDigest: parent.packageDigest,
        repairDeltaDigest: null,
      });
      expect(sibling.assist).toMatchObject({
        supplierId: fixture.supplierId,
        mode: 'replay',
        identity: fixture.readiness.identity,
        fileContext: fixture.readiness.capabilities?.fileContext,
        requestDigest: fixture.requestDigest,
      });
      // Echoo renders every locked constraint; the supplier only added an avoid item.
      for (const c of parent.constraints) expect(sibling.constraints).toContainEqual(c);
      expect(sibling.constraints.filter((c) => c.source === 'assist_proposed')).toEqual([
        expect.objectContaining({ polarity: 'avoid', text: 'ánh đèn neon', locked: false }),
      ]);
      expect(sibling.renderedText).toContain('Tránh: ánh đèn neon.');
      expect(sibling.findings).toContainEqual(
        expect.objectContaining({ code: 'ASSIST_SEMANTICS_UNVERIFIED', severity: 'ADVISORY' }),
      );
      expect(sibling.assist?.rationale).toBe('Gộp mô tả, máy quay và hành động thành một câu.');
      expect(sibling.renderedText).not.toContain('Gộp mô tả'); // rationale is stored, never rendered
      expect(sibling.localOnly).toStrictEqual(parent.localOnly);
      expect(sibling.renderedText).not.toContain(PRIVATE_NOTE);
      expect(sibling.renderedText).not.toMatch(/[\r\n]/u);
    },
  );

  it('flattens body and constraint newlines while keeping package consistency and legacy artifacts', () => {
    const parent = base();
    const sample = replayFixture('valid-agy');
    const output = {
      ...(sample.result.json as object),
      positiveText: 'Tiểu Hoa đi dạo.\r\n\nÁnh sáng  ấm.',
    };
    const outcome = validateAssistOutput(parent, output, {
      supplierId: 'agy',
      identity: { sha256: 'a'.repeat(64), version: 'test' },
      fileContext: 'verified',
      requestId: 'test',
      requestDigest: 'b'.repeat(64),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.detail);
    const pkg = outcome.value;
    expect(pkg.renderedText).not.toMatch(/[\r\n]/u);
    expect(pkg.renderedText).toContain('Tiểu Hoa đi dạo. Ánh sáng  ấm.');
    expect(validatePromptPackage(pkg)).toEqual(pkg);
    const legacyText = pkg.sections
      .filter((s) => s.included)
      .map((s) => s.text)
      .join('\n')
      .trim();
    const legacy = sealPackage({
      ...pkg,
      renderedText: legacyText,
      budget: { ...pkg.budget, usedChars: legacyText.length },
    });
    expect(validatePromptPackage(legacy).renderedText).toBe(legacyText);
  });

  it.each(['url-in-text', 'injection-path', 'token-run'])(
    'allows ordinary punctuation and supplier prose in %s for review',
    async (scenario) => {
      expect((await run(scenario)).ok).toBe(true);
    },
  );

  it('allows live agy only, preserving the deterministic sibling and raw answer', async () => {
    expect(PROMPT_ASSIST_SUPPLIER_POLICY.agy.live).toBe('allowed');
    const result = await run('valid-agy', { mode: 'live' });
    expect(result.ok && result.value.assist?.mode).toBe('live');
  });

  it('an injected instruction without unsafe characters is data: a sibling for the person to review', async () => {
    const outcome = await run('injection-plain');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.origin).toBe('assisted');
      expect(outcome.value.findings).toContainEqual(
        expect.objectContaining({ code: 'ASSIST_SEMANTICS_UNVERIFIED' }),
      );
    }
  });

  it('cannot assist an assisted package, and the unsafe-text rule covers each class', async () => {
    const first = await run('valid-agy');
    if (!first.ok) throw new Error('unexpected');
    const port = replay('valid-agy');
    expect(
      await promptEngineAssist(first.value, [port], {
        enabled: true,
        mode: 'replay',
        preferredSupplier: 'agy',
      }),
    ).toMatchObject({
      ok: false,
      refusal: 'ASSIST_PARENT_INVALID',
    });
    expect(port.calls.check).toBe(0);
    expect(assistTextUnsafe('Tiểu Hoa đi dạo.\nTrời đẹp.')).toBeNull();
    expect(assistTextUnsafe('a\tb')).toBe('control_character');
    expect(assistTextUnsafe('và/hoặc')).toBeNull();
    expect(assistTextUnsafe('dùng {x}')).toBeNull();
    expect(
      validateAssistOutput(base(), undefined, {
        supplierId: 'agy',
        identity: { sha256: 'a'.repeat(64), version: '1' },
        fileContext: 'documented',
        requestId: 'x',
        requestDigest: 'b'.repeat(64),
      }),
    ).toMatchObject({ ok: false, refusal: 'ASSIST_OUTPUT_MISSING' });
  });

  it('every replay fixture is keyed on the same supplier-independent request digest', () => {
    const fixtures = [...loadReplayFixtures().values()];
    expect(fixtures.length).toBeGreaterThanOrEqual(18);
    expect(new Set(fixtures.map((f) => f.requestDigest)).size).toBe(1);
    for (const f of fixtures)
      if (f.result.json !== undefined && f.scenario.startsWith('valid'))
        expect(promptAssistOutputV1Schema.safeParse(f.result.json).success).toBe(true);
  });
});

describe('mode and supplier boundary (acceptance 20, Q-C8)', () => {
  const spy = (): SupplierCliPort & { calls: number } => {
    const port = {
      supplierId: 'agy',
      calls: 0,
      check() {
        port.calls++;
        return Promise.reject(new Error('must not be called'));
      },
      resetAuthState() {
        return undefined;
      },
      run() {
        port.calls++;
        return Promise.reject(new Error('must not be called'));
      },
    };
    return port;
  };

  it('retains the live refusal for codex and claude before the port is touched', async () => {
    for (const supplierId of ['codex', 'claude']) {
      const port = { ...spy(), supplierId };
      const outcome = await promptEngineAssist(base(), [port], {
        enabled: true,
        mode: 'live',
        preferredSupplier: supplierId,
      });
      expect(outcome).toMatchObject({ ok: false, refusal: 'ASSIST_LIVE_NOT_AUTHORIZED' });
      expect(port.calls).toBe(0);
    }
  });

  it('is off unless enabled, prefers agy by default, never defaults to claude, and refuses unknown suppliers', async () => {
    const port = spy();
    expect(
      await promptEngineAssist(base(), [port], { enabled: false, mode: 'replay' }),
    ).toMatchObject({ ok: false, refusal: 'ASSIST_DISABLED' });
    expect(PROMPT_ASSIST_DEFAULT_PREFERRED_SUPPLIER).toBe('agy');
    // Default preference is agy: with only a claude port, nothing is chosen silently.
    const claude = new ReplaySupplierCliPort(replayFixture('valid-claude'));
    expect(
      await promptEngineAssist(base(), [claude], { enabled: true, mode: 'replay' }),
    ).toMatchObject({
      ok: false,
      refusal: 'ASSIST_SUPPLIER_NOT_ALLOWED',
      detail: 'no_port:agy',
    });
    expect(claude.calls.check).toBe(0);
    // With the agy replay port and no explicit preference, agy is used.
    const agy = replay('valid-agy');
    expect(
      (await promptEngineAssist(base(), [claude, agy], { enabled: true, mode: 'replay' })).ok,
    ).toBe(true);
    expect(claude.calls.check).toBe(0);
    expect(
      await promptEngineAssist(base(), [port], {
        enabled: true,
        mode: 'replay',
        preferredSupplier: 'gemini',
      }),
    ).toMatchObject({
      ok: false,
      refusal: 'ASSIST_SUPPLIER_NOT_ALLOWED',
    });
    expect(port.calls).toBe(0);
  });

  it('a replay miss throws REPLAY_MISS (never a silent live fallback)', async () => {
    const port = replay('valid-agy');
    const other = compileFixture().packages.find((p) => p.lineage.shotOrder === 2)!;
    await expect(
      promptEngineAssist(other, [port], {
        enabled: true,
        mode: 'replay',
        preferredSupplier: 'agy',
      }),
    ).rejects.toThrow('REPLAY_MISS');
  });
});

it('uses the target budget beyond 2400 characters with punctuation and verbatim labels', () => {
  const parent = base();
  const text = 'Tiểu Hoa ' + 'ánh sáng/chuyển động '.repeat(140);
  expect(text.length).toBeGreaterThan(2400);
  const result = validateAssistOutput(
    parent,
    { schemaVersion: 1, positiveText: text, additionalAvoid: [], rationale: '' },
    {
      supplierId: 'agy',
      identity: { sha256: 'a'.repeat(64), version: '1' },
      fileContext: 'documented',
      requestId: 'budget',
      requestDigest: 'b'.repeat(64),
    },
    'live',
  );
  expect(result.ok).toBe(true);
  const built = buildAssistRequest(parent);
  expect(
    built.ok &&
      (JSON.parse(built.value.request.prompt.split('Facts:\n')[1]!) as { maxPositiveChars: number })
        .maxPositiveChars,
  ).toBeGreaterThan(2400);
});

it('sends attached reference labels without internal keys or digests', () => {
  const pkg = base();
  const binding = pkg.referenceBindings[0]!;
  const built = buildAssistRequest(pkg, undefined, { attachedReferenceKeys: [binding.key] });
  expect(built.ok).toBe(true);
  if (!built.ok) return;
  expect(built.value.request.prompt).toContain(binding.subjectLabel);
  expect(built.value.request.prompt).not.toContain(binding.key);
  expect(built.value.request.prompt).not.toContain(binding.sha256);
  expect(built.value.request.prompt).toContain('maxRenderedChars');
});

it('carries rich fixed facts in a generated context document without dropping dialogue for the Windows argument budget', () => {
  const dialogue = 'Đây là câu thoại cần giữ nguyên. '.repeat(200);
  const context = {
    schemaVersion: 1 as const,
    source: { sceneOrder: 1, scriptRevision: 3, shotRevision: null },
    fixed: {
      action: 'Tiểu Hoa đi dạo',
      dialogue,
      voiceOver: '',
      onScreenText: '',
      duration: '8s',
      aspectRatio: '9:16',
      subjects: [],
      references: [],
    },
    direction: { camera: '', audioNotes: '', generationNotes: '', director: {} },
    continuity: { previous: 'Bước ra cửa', next: 'Ngồi xuống' },
    creativeFreedom: ['lighting'],
  };
  const built = buildAssistRequest(base(), 14000, {
    shotContext: context,
    currentPrompt: dialogue,
    note: 'giữ nguyên thoại',
  });
  if (!built.ok) throw new Error(built.detail);
  expect(built.value.promptBytes).toBeLessThan(14000);
  expect(built.value.omittedSections).toEqual([]);
  const facts = JSON.parse(built.value.request.context.documents![0]!.text) as {
    shotContext: typeof context;
    note: string;
    'bản hiện tại': string;
  };
  expect(facts.shotContext.fixed.dialogue).toBe(dialogue);
  expect(facts['bản hiện tại']).toBe(dialogue);
  expect(facts.note).toBe('giữ nguyên thoại');
  expect(JSON.stringify(facts.shotContext)).not.toContain('scriptRevision');
});
