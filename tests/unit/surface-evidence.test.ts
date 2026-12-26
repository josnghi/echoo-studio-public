import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  captureSettingsEvidence,
  descriptorProbeAgreesWithElements,
  isAllowedSettingsControl,
  matchesExactSurfaceControlDescriptor,
  matchesSettingsControlDescriptor,
  sanitizeCapturedString,
  sanitizeEvidenceUrl,
  SurfaceEvidenceStore,
  SURFACE_EVIDENCE_MAX_ELEMENTS,
  SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
  SURFACE_EVIDENCE_MAX_POLL_TIMINGS,
  SURFACE_EVIDENCE_SETTLE_INTERVAL_MILLISECONDS,
  SURFACE_EVIDENCE_SETTLE_MAX_POLLS,
  SURFACE_EVIDENCE_SETTLE_OUTER_TIMEOUT_MILLISECONDS,
  SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS,
  type RawInteractiveElementObservation,
  type SurfaceEvidenceContext,
  type SurfaceEvidenceProbe,
  type SurfaceEvidenceRecorder,
  type SurfaceSettingsSkipReason,
} from '../../apps/browser-worker/src/surface-evidence';
import { FakeClock } from '../helpers/runtime';

const EMAIL = 'owner@example.com';
const TOKEN = 'token=sk_live_1234567890abcdefghijkl';
const PRIVATE_URL = 'https://provider.invalid/projects/project_873459817234?account=99182734';
const LONG_TEXT =
  'This deliberately long accessible name contains ordinary free-form page prose that must never be preserved merely because it is attached to an interactive control and exceeds the deterministic evidence field limit by a wide margin.';
const IMMEDIATE_POLL_SCHEDULER = { wait: async () => undefined };

describe('redacted surface evidence', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function root(): string {
    const created = mkdtempSync(path.join(tmpdir(), 'echoo-surface-evidence-unit-'));
    roots.push(created);
    return created;
  }

  it('classifies every captured string as untrusted, including accessible names', () => {
    expect(sanitizeCapturedString(EMAIL)).toBe('[redacted:email]');
    expect(sanitizeCapturedString(TOKEN)).toBe('[redacted:token]');
    expect(sanitizeCapturedString('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature')).toBe(
      '[redacted:token]',
    );
    expect(sanitizeCapturedString(PRIVATE_URL)).toBe('[redacted:url]');
    expect(sanitizeCapturedString(LONG_TEXT)).toBe('[redacted:long_text]');
    // Positive control: filtering is classification, not deletion of every accessible name.
    expect(sanitizeCapturedString('Create video')).toBe('Create video');
  });

  it('preserves the exact observed UI labels that are not secret-shaped', () => {
    expect(sanitizeCapturedString('drive_folder_uploadView uploaded media')).toBe(
      'drive_folder_uploadView uploaded media',
    );
    expect(sanitizeCapturedString('add_2New project')).toBe('add_2New project');
    expect(sanitizeCapturedString('help_outlinedFlow Help CenterFlow Help Center')).toBe(
      'help_outlinedFlow Help CenterFlow Help Center',
    );
    expect(sanitizeCapturedString('deleteDelete project')).toBe('deleteDelete project');
    expect(sanitizeCapturedString('editEdit project')).toBe('editEdit project');
    expect(sanitizeCapturedString('What do you want to create?')).toBe(
      'What do you want to create?',
    );
    expect(sanitizeCapturedString('Generating will use 24 credits')).toBe(
      'Generating will use 24 credits',
    );
    expect(sanitizeCapturedString('photo_cameraFrames to Video')).toBe(
      'photo_cameraFrames to Video',
    );
  });

  it('keeps every specified secret shape behind its specific redaction marker', () => {
    expect(
      sanitizeCapturedString(
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
      ),
    ).toBe('[redacted:token]');
    expect(sanitizeCapturedString('0123456789abcdef0123456789abcdef')).toBe('[redacted:token]');
    const paddedBase64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklm=';
    expect(paddedBase64).toHaveLength(40);
    expect(sanitizeCapturedString(paddedBase64)).toBe('[redacted:token]');
    expect(sanitizeCapturedString('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef')).toBe('[redacted:token]');
    expect(sanitizeCapturedString('Bearer sk-abc123def456ghi789jkl012')).toBe('[redacted:token]');
    expect(sanitizeCapturedString('owner@example.com')).toBe('[redacted:email]');
    expect(sanitizeCapturedString('https://provider.example/projects/12345')).toBe(
      '[redacted:url]',
    );
    expect(sanitizeCapturedString('550e8400-e29b-41d4-a716-446655440000')).toBe(
      '[redacted:identifier]',
    );
  });

  it('requires two digits before a bare long word run becomes opaque', () => {
    const lettersOnly = 'material_symbol_label_name';
    const withTwoDigits = 'material_symbol_label_12me';
    expect(lettersOnly).toHaveLength(withTwoDigits.length);
    expect(sanitizeCapturedString(lettersOnly)).toBe(lettersOnly);
    expect(sanitizeCapturedString(withTwoDigits)).toBe('[redacted:token]');
  });

  it('pins the deterministic poll bound, outer safety stop, interval, and timing cap', () => {
    expect(SURFACE_EVIDENCE_MAX_OUTPUT_BYTES).toBe(64 * 1024);
    expect(SURFACE_EVIDENCE_SETTLE_INTERVAL_MILLISECONDS).toBe(250);
    expect(SURFACE_EVIDENCE_SETTLE_MAX_POLLS).toBe(6);
    expect(SURFACE_EVIDENCE_SETTLE_REQUIRED_CONSECUTIVE_POLLS).toBe(3);
    expect(SURFACE_EVIDENCE_SETTLE_OUTER_TIMEOUT_MILLISECONDS).toBe(60_000);
    expect(SURFACE_EVIDENCE_MAX_POLL_TIMINGS).toBe(4);
  });

  it('drops query and fragment and replaces identifier-shaped path segments', () => {
    const raw =
      'https://labs.example.test/tools/flow/projects/550e8400-e29b-41d4-a716-446655440000?account=owner@example.com#history';
    const sanitized = sanitizeEvidenceUrl(raw);
    expect(sanitized).toEqual({
      origin: 'https://labs.example.test',
      path: '/tools/flow/projects/:id',
    });
    expect(JSON.stringify(sanitized)).not.toContain('550e8400-e29b-41d4-a716-446655440000');
    expect(JSON.stringify(sanitized)).not.toContain('owner@example.com');
    expect(JSON.stringify(sanitized)).not.toContain('history');
    // Positive control: stable semantic segments survive, so the sanitizer did not collapse every
    // page to `/` and make the diagnostic useless.
    expect(sanitized.path).toContain('/tools/flow/projects/');
  });

  it('persists only the allowlisted observation schema and redacted values', async () => {
    const stateRoot = root();
    const lines: string[] = [];
    const rawElements: RawInteractiveElementObservation[] = [
      {
        role: 'textbox',
        accessibleName: EMAIL,
        placeholder: TOKEN,
        stableAttributes: {
          type: 'email',
          role: 'tenant-private-control',
          id: 'private-email',
          class: 'account-control',
          'data-token': TOKEN,
        },
        ancestorSignature: [
          {
            role: 'main',
            stableAttributes: {
              role: 'main',
              id: 'project_873459817234',
              class: 'private-project',
              'data-session': 'live-session-value',
            },
          },
        ],
        interactionType: 'fill',
      },
      {
        role: 'button',
        accessibleName: TOKEN,
        placeholder: '',
        stableAttributes: { type: 'button' },
        ancestorSignature: [],
        interactionType: 'click',
      },
      {
        role: 'link',
        accessibleName: PRIVATE_URL,
        placeholder: '',
        stableAttributes: {},
        ancestorSignature: [],
        interactionType: 'click',
      },
      {
        role: 'button',
        accessibleName: LONG_TEXT,
        placeholder: '',
        stableAttributes: { type: 'button' },
        ancestorSignature: [],
        interactionType: 'click',
      },
    ];
    const probe = probeFor(rawElements, PRIVATE_URL);
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock: { now: () => new Date('2026-08-27T03:04:05.006Z') },
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: (line) => lines.push(line),
    });

    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probe,
    );
    expect(file).toBeDefined();
    expect(lines).toEqual([file]);
    const serialized = readFileSync(file!, 'utf8');
    const persisted = JSON.parse(serialized) as Record<string, unknown>;

    // Mutation control for filtering: the detector sees every forbidden literal in the raw input.
    const rawSerialized = JSON.stringify({ rawElements, url: PRIVATE_URL });
    for (const literal of [EMAIL, TOKEN, PRIVATE_URL, LONG_TEXT]) {
      expect(rawSerialized, `raw control must contain ${literal}`).toContain(literal);
      expect(serialized, `persisted evidence must remove ${literal}`).not.toContain(literal);
    }
    expect(serialized).toContain('[redacted:email]');
    expect(serialized).toContain('[redacted:token]');
    expect(serialized).toContain('[redacted:url]');
    expect(serialized).toContain('[redacted:long_text]');
    expect(persisted.schemaVersion).toBe(3);
    expect((persisted.elements as Array<Record<string, unknown>>)[0]?.placeholder).toBe(
      '[redacted:token]',
    );
    for (const forbidden of [
      'private-email',
      'account-control',
      'data-token',
      'project_873459817234',
      'private-project',
      'data-session',
      'live-session-value',
      'tenant-private-control',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // Mutation control for judgement/suggestions: exact allowlists make any added field fail here.
    expect(Object.keys(persisted).sort()).toEqual([
      'capturedAt',
      'elements',
      'provider',
      'schemaVersion',
      'summary',
      'surface',
    ]);
    const summary = persisted.summary as Record<string, unknown>;
    expect(summary).not.toHaveProperty('truncated');
    expect(Object.keys(summary).sort()).toEqual([
      'ancestorSignaturesDroppedForByteCap',
      'byteCap',
      'byteCapElementsDropped',
      'descriptorProbe',
      'elementCap',
      'elementCapDroppedCount',
      'elementCount',
      'ladderOutcome',
      'roleCounts',
      'settle',
      'shadowDepthBoundReached',
      'shadowRootsTraversed',
      'url',
    ]);
    expect(summary.descriptorProbe).toEqual({
      ordering: 'after_elements_snapshot',
      atomicWithElements: false,
      descriptors: [],
    });
    expect(summary.shadowRootsTraversed).toBe(0);
    expect(summary.shadowDepthBoundReached).toBe(false);
    for (const element of persisted.elements as Array<Record<string, unknown>>) {
      expect(Object.keys(element).sort()).toEqual([
        'accessibleName',
        'ancestorSignature',
        'interactionType',
        'placeholder',
        'role',
        'stableAttributes',
      ]);
    }
    expect(serialized).not.toMatch(/locator|selector|suggest|rank|confidence|promotion|judg/iu);
  });

  it('derives counts from the exact final emitted element array', async () => {
    const stateRoot = root();
    const elements = [rawElement('button', 'Open'), rawElement('textbox', 'Prompt')];
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock: { now: () => new Date('2026-08-27T03:04:05.006Z') },
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probeFor(elements, 'https://provider.test/compose'),
    );
    const persisted = readEvidence(file!);
    const recomputed = tallyEmittedRoles(persisted.elements);
    expect(persisted.summary.roleCounts).toEqual(recomputed);
    expect(persisted.summary.elementCount).toBe(persisted.elements.length);
  });

  it('persists descriptor probe counts and flags without names, selectors, or content fields', async () => {
    const stateRoot = root();
    const baseProbe = probeFor(
      [rawElement('button', 'Observed control')],
      'https://provider.test/compose',
    );
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        ...baseProbe,
        probeDescriptors: async () => {
          const prompt = { candidateCount: 0, resolved: false };
          const settings = { candidateCount: 1, resolved: true };
          return [
            {
              descriptor: 'prompt_control',
              ...prompt,
              agreesWithElements: (elements) =>
                descriptorProbeAgreesWithElements(
                  prompt,
                  elements,
                  (element) => element.role === 'textbox',
                ),
            },
            {
              descriptor: 'settings_control',
              ...settings,
              agreesWithElements: (elements) =>
                descriptorProbeAgreesWithElements(
                  settings,
                  elements,
                  (element) => element.role === 'button',
                ),
            },
          ];
        },
      },
    );
    const descriptorProbe = readEvidence(file!).summary.descriptorProbe;
    expect(descriptorProbe).toEqual({
      ordering: 'after_elements_snapshot',
      atomicWithElements: false,
      descriptors: [
        {
          descriptor: 'prompt_control',
          candidateCount: 0,
          resolved: false,
          agreesWithElements: true,
        },
        {
          descriptor: 'settings_control',
          candidateCount: 1,
          resolved: true,
          agreesWithElements: true,
          agreementLostToByteCapTrimming: false,
        },
      ],
    });
    const keys = JSON.stringify(descriptorProbe);
    expect(keys).not.toMatch(/(?:accessibleName|selector|content)/u);
  });

  it('reports a real descriptor/elements contradiction instead of hardcoding agreement', async () => {
    const stateRoot = root();
    const baseProbe = probeFor(
      [rawElement('button', 'Unrelated control')],
      'https://provider.test/compose',
    );
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        ...baseProbe,
        probeDescriptors: async () => {
          const productionProbe = { candidateCount: 1, resolved: true };
          return [
            {
              descriptor: 'prompt_control',
              ...productionProbe,
              agreesWithElements: (elements) =>
                descriptorProbeAgreesWithElements(
                  productionProbe,
                  elements,
                  (element) =>
                    element.role === 'textbox' &&
                    element.stableAttributes['aria-multiline'] === 'true',
                ),
            },
          ];
        },
      },
    );
    expect(readEvidence(file!).summary.descriptorProbe.descriptors).toEqual([
      {
        descriptor: 'prompt_control',
        candidateCount: 1,
        resolved: true,
        agreesWithElements: false,
        agreementLostToByteCapTrimming: false,
      },
    ]);
  });

  it('attributes lost agreement only when byte trimming removes the resolved observation', async () => {
    const stateRoot = root();
    const prompt = rawElement('textbox', '', { 'aria-multiline': 'true' });
    const source = [
      ...Array.from({ length: SURFACE_EVIDENCE_MAX_ELEMENTS - 1 }, () => byteHeavyElement()),
      prompt,
    ];
    const productionProbe = { candidateCount: 1, resolved: true };
    const baseProbe = probeFor(source, 'https://provider.test/compose');
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        ...baseProbe,
        probeDescriptors: async () => [
          {
            descriptor: 'prompt_control',
            ...productionProbe,
            agreesWithElements: (elements) =>
              descriptorProbeAgreesWithElements(
                productionProbe,
                elements,
                (element) =>
                  element.role === 'textbox' &&
                  element.stableAttributes['aria-multiline'] === 'true',
              ),
          },
        ],
      },
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary.byteCapElementsDropped).toBeGreaterThan(0);
    expect(persisted.summary.descriptorProbe.descriptors).toEqual([
      {
        descriptor: 'prompt_control',
        candidateCount: 1,
        resolved: true,
        agreesWithElements: false,
        agreementLostToByteCapTrimming: true,
      },
    ]);
  });

  it('does not infer causal loss from unrelated byte trimming when disagreement already existed', async () => {
    const stateRoot = root();
    const source = Array.from({ length: SURFACE_EVIDENCE_MAX_ELEMENTS }, () => byteHeavyElement());
    const productionProbe = { candidateCount: 1, resolved: true };
    const baseProbe = probeFor(source, 'https://provider.test/compose');
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        ...baseProbe,
        probeDescriptors: async () => [
          {
            descriptor: 'prompt_control',
            ...productionProbe,
            agreesWithElements: (elements) =>
              descriptorProbeAgreesWithElements(
                productionProbe,
                elements,
                (element) => element.role === 'textbox',
              ),
          },
        ],
      },
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary.byteCapElementsDropped).toBeGreaterThan(0);
    expect(persisted.summary.descriptorProbe.descriptors[0]).toMatchObject({
      resolved: true,
      agreesWithElements: false,
      agreementLostToByteCapTrimming: false,
    });
  });

  it('does not classify an unresolved descriptor as a trimming-caused contradiction', async () => {
    const stateRoot = root();
    const source = Array.from({ length: SURFACE_EVIDENCE_MAX_ELEMENTS }, () => byteHeavyElement());
    const productionProbe = { candidateCount: 6, resolved: false };
    const baseProbe = probeFor(source, 'https://provider.test/compose');
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        ...baseProbe,
        probeDescriptors: async () => [
          {
            descriptor: 'settings_control',
            ...productionProbe,
            agreesWithElements: (elements) =>
              descriptorProbeAgreesWithElements(
                productionProbe,
                elements,
                (element) => element.role === 'button',
              ),
          },
        ],
      },
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary.byteCapElementsDropped).toBeGreaterThan(0);
    expect(persisted.summary.descriptorProbe.descriptors[0]).not.toHaveProperty(
      'agreementLostToByteCapTrimming',
    );
  });

  it('reports neither cap when every complete observation fits', async () => {
    const stateRoot = root();
    const elements = [rawElement('button', 'One'), rawElement('link', 'Two')];
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probeFor(elements, 'https://provider.test/compose'),
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary).toMatchObject({
      elementCap: SURFACE_EVIDENCE_MAX_ELEMENTS,
      elementCapDroppedCount: 0,
      byteCap: SURFACE_EVIDENCE_MAX_OUTPUT_BYTES,
      byteCapElementsDropped: 0,
      ancestorSignaturesDroppedForByteCap: false,
    });
    expect(persisted.elements.map((element) => element.accessibleName)).toEqual(['One', 'Two']);
  });

  it('reports element-cap loss independently when byte fitting removes nothing', async () => {
    const stateRoot = root();
    expect(SURFACE_EVIDENCE_MAX_ELEMENTS).toBe(128);
    const elements = Array.from({ length: 130 }, (_, index) =>
      rawElement(index % 2 === 0 ? 'button' : 'link', `Control ${String(index)}`),
    );
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probeFor(elements, 'https://provider.test/compose'),
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary).toMatchObject({ elementCap: 128, elementCapDroppedCount: 2 });
    expect(persisted.summary.byteCapElementsDropped).toBe(0);
    expect(persisted.summary.ancestorSignaturesDroppedForByteCap).toBe(false);
    expect(persisted.elements).toHaveLength(128);
    expect(persisted.summary.elementCount).toBe(persisted.elements.length);
    expect(persisted.summary.roleCounts).toEqual(tallyEmittedRoles(persisted.elements));
  });

  it('omits ancestor signatures before removing any complete observation', async () => {
    const stateRoot = root();
    const elements = Array.from({ length: SURFACE_EVIDENCE_MAX_ELEMENTS }, (_, index) =>
      ancestorHeavyElement(index),
    );
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock: { now: () => new Date('2026-08-27T03:04:05.006Z') },
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });

    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probeFor(elements, 'https://provider.test/compose'),
    );
    expect(file).toBeDefined();
    const persisted = readEvidence(file!);
    expect(persisted.elements).toHaveLength(SURFACE_EVIDENCE_MAX_ELEMENTS);
    expect(persisted.summary.elementCapDroppedCount).toBe(0);
    expect(persisted.summary.ancestorSignaturesDroppedForByteCap).toBe(true);
    expect(persisted.summary.byteCapElementsDropped).toBe(0);
    for (const emitted of persisted.elements) {
      expect(emitted).not.toHaveProperty('ancestorSignature');
    }
    expect(persisted.summary.elementCount).toBe(persisted.elements.length);
    expect(persisted.summary.roleCounts).toEqual(tallyEmittedRoles(persisted.elements));
    expect(statSync(file!).size).toBeLessThanOrEqual(SURFACE_EVIDENCE_MAX_OUTPUT_BYTES);
  });

  it('reports byte-cap element loss independently and keeps the final file within the hard cap', async () => {
    const stateRoot = root();
    const elements = Array.from({ length: SURFACE_EVIDENCE_MAX_ELEMENTS }, () =>
      byteHeavyElement(),
    );
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probeFor(elements, 'https://provider.test/compose'),
    );
    expect(file).toBeDefined();
    const persisted = readEvidence(file!);
    expect(persisted.summary.elementCapDroppedCount).toBe(0);
    expect(persisted.summary.ancestorSignaturesDroppedForByteCap).toBe(true);
    expect(persisted.summary.byteCapElementsDropped).toBeGreaterThan(0);
    expect(persisted.elements.length).toBe(
      SURFACE_EVIDENCE_MAX_ELEMENTS - persisted.summary.byteCapElementsDropped,
    );
    expect(statSync(file!).size).toBeLessThanOrEqual(SURFACE_EVIDENCE_MAX_OUTPUT_BYTES);
  });

  it('reports element-cap and byte-cap loss independently when both occur', async () => {
    const stateRoot = root();
    const sourceCount = SURFACE_EVIDENCE_MAX_ELEMENTS + 9;
    const elements = Array.from({ length: sourceCount }, () => byteHeavyElement());
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probeFor(elements, 'https://provider.test/compose'),
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary.elementCapDroppedCount).toBe(9);
    expect(persisted.summary.byteCapElementsDropped).toBeGreaterThan(0);
    expect(statSync(file!).size).toBeLessThanOrEqual(SURFACE_EVIDENCE_MAX_OUTPUT_BYTES);
  });

  it('requires three consecutive matching polls before reporting a stable surface', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    let polls = 0;
    const probe: SurfaceEvidenceProbe = {
      pageUrl: () => 'https://provider.test/compose',
      observe: async () => {
        polls += 1;
        return snapshot([rawElement('button', 'Stable settings')]);
      },
    };
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      probe,
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary.settle).toMatchObject({
      outcome: 'stable',
      endedBy: 'stable',
      polls: 3,
      requiredConsecutivePolls: 3,
    });
    expect(polls).toBe(3);
  });

  it('does not settle when two matching observations are followed by a changed name', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    const names = ['Hydrating', 'Hydrating', 'Composer ready', 'Composer ready', 'Composer ready'];
    let index = 0;
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        pageUrl: () => 'https://provider.test/compose',
        observe: async () =>
          snapshot([rawElement('button', names[Math.min(index++, names.length - 1)]!)]),
      },
    );
    expect(readEvidence(file!).summary.settle).toMatchObject({
      outcome: 'stable',
      endedBy: 'stable',
      polls: 5,
      requiredConsecutivePolls: 3,
    });
  });

  it('resets consecutive stability when only a sanitized stable attribute changes', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    const expanded = ['false', 'true', 'true', 'true'];
    let index = 0;
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        pageUrl: () => 'https://provider.test/compose',
        observe: async () =>
          snapshot([
            rawElement('button', 'Composer settings', {
              'aria-expanded': expanded[Math.min(index++, expanded.length - 1)]!,
            }),
          ]),
      },
    );
    expect(readEvidence(file!).summary.settle).toMatchObject({
      outcome: 'stable',
      endedBy: 'stable',
      polls: 4,
      requiredConsecutivePolls: 3,
    });
  });

  it('resets consecutive stability when only the sanitized placeholder changes', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    const placeholders = ['Hydrating prompt', 'Ready prompt', 'Ready prompt', 'Ready prompt'];
    let index = 0;
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        pageUrl: () => 'https://provider.test/compose',
        observe: async () =>
          snapshot([
            rawElement('textbox', '', {}, placeholders[Math.min(index++, placeholders.length - 1)]),
          ]),
      },
    );
    expect(readEvidence(file!).summary.settle).toMatchObject({
      outcome: 'stable',
      endedBy: 'stable',
      polls: 4,
      requiredConsecutivePolls: 3,
    });
  });

  it('records elapsed observation cost for each stable poll', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: {
        wait: async (milliseconds) => {
          clock.advance(milliseconds);
        },
      },
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'unresolved' },
      {
        pageUrl: () => 'https://provider.test/compose',
        observe: async () => {
          clock.advance(1_500);
          return snapshot([rawElement('button', 'Stable settings')]);
        },
      },
    );
    expect(readEvidence(file!).summary.settle).toEqual({
      outcome: 'stable',
      endedBy: 'stable',
      polls: 3,
      requiredConsecutivePolls: 3,
      elapsedMilliseconds: 5_000,
      pollElapsedMilliseconds: [1_500, 1_500, 1_500],
      pollTimingsTruncated: false,
    });
  });

  it('records poll_limit when a changing surface exhausts the deterministic poll bound', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    let polls = 0;
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: {
        wait: async (milliseconds) => {
          clock.advance(milliseconds);
        },
      },
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'surface_changed' },
      {
        pageUrl: () => 'https://provider.test/compose',
        observe: async () => snapshot([rawElement('button', `Changing ${String(++polls)}`)]),
      },
    );
    const persisted = readEvidence(file!);
    expect(persisted.summary.settle).toMatchObject({
      outcome: 'timeout',
      endedBy: 'poll_limit',
      polls: SURFACE_EVIDENCE_SETTLE_MAX_POLLS,
      requiredConsecutivePolls: 3,
      elapsedMilliseconds:
        (SURFACE_EVIDENCE_SETTLE_MAX_POLLS - 1) * SURFACE_EVIDENCE_SETTLE_INTERVAL_MILLISECONDS,
      pollTimingsTruncated: true,
    });
    expect(persisted.summary.settle.pollElapsedMilliseconds).toHaveLength(
      SURFACE_EVIDENCE_MAX_POLL_TIMINGS,
    );
    expect(persisted.summary.settle.pollElapsedMilliseconds).toEqual(
      Array.from({ length: SURFACE_EVIDENCE_MAX_POLL_TIMINGS }, () => 0),
    );
    expect(persisted.elements).toHaveLength(1);
  });

  it('records outer_wall_clock even when the poll crossing the hard stop looks stable', async () => {
    const stateRoot = root();
    const clock = new FakeClock();
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock,
      pollScheduler: {
        wait: async (milliseconds) => {
          clock.advance(milliseconds);
        },
      },
      writeLine: () => undefined,
    });
    const file = await store.record(
      { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'surface_changed' },
      {
        pageUrl: () => 'https://provider.test/compose',
        observe: async () => {
          clock.advance(30_000);
          return snapshot([rawElement('button', 'Same observation')]);
        },
      },
    );
    expect(readEvidence(file!).summary.settle).toMatchObject({
      outcome: 'timeout',
      endedBy: 'outer_wall_clock',
      polls: 2,
      requiredConsecutivePolls: 3,
      elapsedMilliseconds: 60_250,
    });
  });

  it('accepts only the configured settings name and refuses consequential names', () => {
    expect(
      isAllowedSettingsControl(
        { role: 'button', accessibleName: 'Open composer settings', stableAttributes: {} },
        { role: 'button', accessibleName: 'Open composer settings' },
      ),
    ).toBe(true);
    expect(
      isAllowedSettingsControl(
        { role: 'button', accessibleName: 'Generate video', stableAttributes: {} },
        { role: 'button', accessibleName: 'Generate video' },
      ),
    ).toBe(false);
    expect(
      isAllowedSettingsControl(
        { role: 'button', accessibleName: 'Open nearby control', stableAttributes: {} },
        { role: 'button', accessibleName: 'Open composer settings' },
      ),
    ).toBe(false);
  });

  it('requires the settings name pattern as part of authoritative identity', () => {
    const descriptor = {
      role: 'button' as const,
      accessibleNamePattern: /crop_[a-z0-9_]{1,32}x[1-9][0-9]{0,2}$/u,
      requiredStableAttributes: { 'aria-haspopup': 'menu', type: 'button' },
      requiredPresentAttributes: ['aria-expanded'],
    };
    expect(
      matchesSettingsControlDescriptor(
        {
          role: 'button',
          accessibleName: 'Video · 720p · 8scrop_16_9x2',
          stableAttributes: {
            'aria-expanded': 'false',
            'aria-haspopup': 'menu',
            type: 'button',
          },
        },
        descriptor,
      ),
    ).toBe(true);
    expect(
      matchesSettingsControlDescriptor(
        {
          role: 'button',
          accessibleName: 'Video · 720p · 8scrop_16_9x2',
          stableAttributes: {
            'aria-expanded': 'false',
            'aria-haspopup': 'dialog',
            type: 'button',
          },
        },
        descriptor,
      ),
    ).toBe(false);
    expect(
      matchesSettingsControlDescriptor(
        {
          role: 'button',
          accessibleName: 'Open settings',
          stableAttributes: {
            'aria-expanded': 'true',
            'aria-haspopup': 'menu',
            type: 'button',
          },
        },
        descriptor,
      ),
    ).toBe(false);
  });

  it('refuses ambiguous pattern matches instead of selecting the first candidate', async () => {
    let clicks = 0;
    const control = (name: string) => ({
      role: 'button',
      accessibleName: name,
      stableAttributes: { 'aria-haspopup': 'menu', type: 'button' },
      click: async () => {
        clicks += 1;
      },
    });
    const result = await captureSettingsEvidence({
      enabled: true,
      descriptor: {
        role: 'button',
        accessibleNamePattern: /crop_[a-z0-9_]{1,32}x[1-9][0-9]{0,2}$/u,
        requiredStableAttributes: { 'aria-haspopup': 'menu', type: 'button' },
        requiredPresentAttributes: ['aria-expanded'],
      },
      context: { provider: 'google.flow', ladderOutcome: 'unresolved' },
      recorder: recordingRecorder(),
      port: {
        probe: probeFor([], 'https://provider.test/compose'),
        locate: async () => ({
          controls: [control('Video crop_16_9x1'), control('Image crop_16_9x2')].map(
            (candidate) => ({
              ...candidate,
              stableAttributes: {
                ...candidate.stableAttributes,
                'aria-expanded': 'false',
              },
            }),
          ),
          truncated: false,
        }),
        pressEscape: async () => undefined,
      },
    });
    expect(result).toMatchObject({ outcome: 'skipped', reason: 'control_not_found' });
    expect(clicks).toBe(0);
  });

  it('applies the consequential-name guard to the resolved name on the pattern path', async () => {
    let clicks = 0;
    const result = await captureSettingsEvidence({
      enabled: true,
      descriptor: {
        role: 'button',
        accessibleNamePattern: /crop_[a-z0-9_]{1,32}x[1-9][0-9]{0,2}$/u,
        requiredStableAttributes: { 'aria-haspopup': 'menu', type: 'button' },
        requiredPresentAttributes: ['aria-expanded'],
      },
      context: { provider: 'google.flow', ladderOutcome: 'unresolved' },
      recorder: recordingRecorder(),
      port: {
        probe: probeFor([], 'https://provider.test/compose'),
        locate: async () => ({
          controls: [
            {
              role: 'button',
              accessibleName: 'Generate crop_16_9x2',
              stableAttributes: {
                'aria-expanded': 'true',
                'aria-haspopup': 'menu',
                type: 'button',
              },
              click: async () => {
                clicks += 1;
              },
            },
          ],
          truncated: false,
        }),
        pressEscape: async () => undefined,
      },
    });
    expect(result).toMatchObject({ outcome: 'skipped', reason: 'control_refused' });
    expect(clicks).toBe(0);
  });

  it('issues zero clicks and writes nothing when settings capture is disabled', async () => {
    let locates = 0;
    let clicks = 0;
    let records = 0;
    const recorder = recordingRecorder(
      () => {
        records += 1;
      },
      () => {
        records += 1;
      },
    );
    const result = await captureSettingsEvidence({
      enabled: false,
      descriptor: { role: 'button', accessibleName: 'Open composer settings' },
      context: { provider: 'echoo.fixture', ladderOutcome: 'unresolved' },
      recorder,
      port: {
        probe: probeFor([], 'https://provider.test/compose'),
        locate: async () => {
          locates += 1;
          return {
            controls: [
              {
                role: 'button',
                accessibleName: 'Open composer settings',
                stableAttributes: {},
                click: async () => {
                  clicks += 1;
                },
              },
            ],
            truncated: false,
          };
        },
        pressEscape: async () => undefined,
      },
    });
    expect(result).toEqual({ outcome: 'disabled' });
    expect({ locates, clicks, records }).toEqual({ locates: 0, clicks: 0, records: 0 });
  });

  it('clicks the one fixture settings control, reuses evidence recording, and presses Escape', async () => {
    let clicks = 0;
    let escapes = 0;
    let recordedSurface = '';
    const recorder = recordingRecorder((context) => {
      recordedSurface = context.surface;
    });
    const result = await captureSettingsEvidence({
      enabled: true,
      descriptor: { role: 'button', accessibleName: 'Open composer settings' },
      context: { provider: 'echoo.fixture', ladderOutcome: 'unresolved' },
      recorder,
      port: {
        probe: probeFor([rawElement('button', '9:16')], 'https://provider.test/compose'),
        locate: async () => ({
          controls: [
            {
              role: 'button',
              accessibleName: 'Open composer settings',
              stableAttributes: {},
              click: async () => {
                clicks += 1;
              },
            },
          ],
          truncated: false,
        }),
        pressEscape: async () => {
          escapes += 1;
        },
      },
    });
    expect(result).toEqual({ outcome: 'captured', filePath: 'evidence.json' });
    expect(recordedSurface).toBe('compose_settings');
    expect({ clicks, escapes }).toEqual({ clicks: 1, escapes: 1 });
  });

  it('records a skip without locating or clicking when no live settings name is configured', async () => {
    let locates = 0;
    let skipReason = '';
    const recorder = recordingRecorder(
      () => undefined,
      (_context, _url, reason) => {
        skipReason = reason;
      },
    );
    const result = await captureSettingsEvidence({
      enabled: true,
      context: { provider: 'google.flow', ladderOutcome: 'surface_changed' },
      recorder,
      port: {
        probe: probeFor([], 'https://labs.google/fx/tools/flow/project/opaque'),
        locate: async () => {
          locates += 1;
          return { controls: [], truncated: false };
        },
        pressEscape: async () => undefined,
      },
    });
    expect(result).toEqual({
      outcome: 'skipped',
      reason: 'control_not_configured',
      filePath: 'skip.json',
    });
    expect(skipReason).toBe('control_not_configured');
    expect(locates).toBe(0);
  });

  it('records control_not_found and never clicks a nearby control', async () => {
    let escapes = 0;
    let skipReason = '';
    const result = await captureSettingsEvidence({
      enabled: true,
      descriptor: { role: 'button', accessibleName: 'Open composer settings' },
      context: { provider: 'echoo.fixture', ladderOutcome: 'unresolved' },
      recorder: recordingRecorder(
        () => undefined,
        (_context, _url, reason) => {
          skipReason = reason;
        },
      ),
      port: {
        probe: probeFor([], 'https://provider.test/compose'),
        locate: async () => ({ controls: [], truncated: false }),
        pressEscape: async () => {
          escapes += 1;
        },
      },
    });
    expect(result).toMatchObject({ outcome: 'skipped', reason: 'control_not_found' });
    expect(skipReason).toBe('control_not_found');
    expect(escapes).toBe(0);
  });

  it('persists a sanitized settings skip when the live binding is absent', async () => {
    const stateRoot = root();
    const store = new SurfaceEvidenceStore(stateRoot, {
      clock: { now: () => new Date('2026-08-27T03:04:05.006Z') },
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.recordSettingsSkip(
      {
        provider: 'google.flow',
        surface: 'compose_settings',
        ladderOutcome: 'surface_changed',
      },
      'https://labs.google/fx/tools/flow/project/550e8400-e29b-41d4-a716-446655440000?owner=owner@example.com',
      'control_not_configured',
    );
    const persisted = JSON.parse(readFileSync(file!, 'utf8')) as Record<string, unknown>;
    expect(persisted).toMatchObject({
      schemaVersion: 3,
      provider: 'google.flow',
      surface: 'compose_settings',
      summary: {
        url: { origin: 'https://labs.google', path: '/fx/tools/flow/project/:id' },
        ladderOutcome: 'surface_changed',
        settingsCapture: { outcome: 'skipped', reason: 'control_not_configured' },
      },
    });
    expect(JSON.stringify(persisted)).not.toContain('owner@example.com');
    expect(JSON.stringify(persisted)).not.toContain('550e8400-e29b-41d4-a716-446655440000');
  });

  it('labels composer-arm skip evidence as schema version 3', async () => {
    const stateRoot = root();
    const store = new SurfaceEvidenceStore(stateRoot, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => undefined,
    });
    const file = await store.recordComposerArmSkip(
      { provider: 'google.flow', surface: 'compose_armed', ladderOutcome: 'surface_changed' },
      'https://labs.google/fx/tools/flow/project/opaque',
      'prompt_not_found',
    );
    expect(JSON.parse(readFileSync(file!, 'utf8'))).toMatchObject({
      schemaVersion: 3,
      summary: { composerArm: { outcome: 'skipped', reason: 'prompt_not_found' } },
    });
  });

  it('does not let diagnostic persistence failure alter execution truth', async () => {
    const stateRoot = root();
    const blocker = path.join(stateRoot, 'not-a-directory');
    writeFileSync(blocker, 'block directory creation', 'utf8');
    let failureCode = '';
    const store = new SurfaceEvidenceStore(blocker, {
      pollScheduler: IMMEDIATE_POLL_SCHEDULER,
      writeLine: () => {
        throw new Error('no path can be printed when no file was written');
      },
      writeFailure: (code) => {
        failureCode = code;
        throw new Error('a diagnostic reporter must not escape either');
      },
    });

    await expect(
      store.record(
        { provider: 'echoo.fixture', surface: 'compose', ladderOutcome: 'surface_changed' },
        probeFor([], 'https://provider.test/compose'),
      ),
    ).resolves.toBeUndefined();
    expect(failureCode).toBe('SURFACE_EVIDENCE_WRITE_FAILED');
  });
});

function probeFor(
  elements: RawInteractiveElementObservation[],
  pageUrl: string,
): SurfaceEvidenceProbe {
  return {
    pageUrl: () => pageUrl,
    observe: async (limit) => snapshot(elements.slice(0, limit), 0, false, elements.length),
  };
}

function snapshot(
  elements: RawInteractiveElementObservation[],
  shadowRootsTraversed = 0,
  shadowDepthBoundReached = false,
  totalInteractiveElements = elements.length,
) {
  return { elements, totalInteractiveElements, shadowRootsTraversed, shadowDepthBoundReached };
}

function rawElement(
  role: string,
  accessibleName: string,
  stableAttributes: Record<string, string> = {},
  placeholder = '',
): RawInteractiveElementObservation {
  return {
    role,
    accessibleName,
    placeholder,
    stableAttributes,
    ancestorSignature: [],
    interactionType: role === 'textbox' ? 'fill' : 'click',
  };
}

function ancestorHeavyElement(index: number): RawInteractiveElementObservation {
  return {
    role: 'button',
    accessibleName: `Control ${String(index)} ${'A'.repeat(96)}`,
    placeholder: 'B'.repeat(112),
    stableAttributes: {
      'aria-disabled': 'false',
      'aria-expanded': 'true',
      'aria-haspopup': 'dialog',
      'aria-required': 'false',
      role: 'button',
      type: 'submit',
    },
    ancestorSignature: Array.from({ length: 3 }, () => ({
      role: 'region',
      stableAttributes: {
        'aria-modal': 'false',
        'aria-orientation': 'horizontal',
        role: 'region',
      },
    })),
    interactionType: 'click',
  };
}

function byteHeavyElement(): RawInteractiveElementObservation {
  return {
    role: 'button',
    accessibleName: '界'.repeat(128),
    placeholder: '面'.repeat(128),
    stableAttributes: {
      'aria-checked': 'mixed',
      'aria-disabled': 'false',
      'aria-expanded': 'true',
      'aria-haspopup': 'dialog',
      'aria-multiline': 'false',
      'aria-required': 'true',
      role: 'button',
      type: 'submit',
    },
    ancestorSignature: [],
    interactionType: 'click',
  };
}

type PersistedEvidence = {
  schemaVersion: number;
  summary: {
    roleCounts: Record<string, number>;
    elementCount: number;
    elementCap: number;
    elementCapDroppedCount: number;
    byteCap: number;
    byteCapElementsDropped: number;
    ancestorSignaturesDroppedForByteCap: boolean;
    shadowRootsTraversed: number;
    shadowDepthBoundReached: boolean;
    descriptorProbe: {
      ordering: 'after_elements_snapshot';
      atomicWithElements: false;
      descriptors: Array<{
        descriptor: 'prompt_control' | 'settings_control';
        candidateCount: number;
        resolved: boolean;
        agreesWithElements: boolean;
        agreementLostToByteCapTrimming?: boolean;
      }>;
    };
    settle: {
      outcome: 'stable' | 'timeout';
      endedBy: 'stable' | 'poll_limit' | 'outer_wall_clock';
      polls: number;
      requiredConsecutivePolls: number;
      elapsedMilliseconds: number;
      pollElapsedMilliseconds: number[];
      pollTimingsTruncated: boolean;
    };
  };
  elements: Array<{
    role: string;
    accessibleName: string;
    placeholder: string;
    ancestorSignature?: Array<{ role: string; stableAttributes: Record<string, string> }>;
  }>;
};

function readEvidence(filePath: string): PersistedEvidence {
  return JSON.parse(readFileSync(filePath, 'utf8')) as PersistedEvidence;
}

function tallyEmittedRoles(elements: PersistedEvidence['elements']): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const element of elements) counts[element.role] = (counts[element.role] ?? 0) + 1;
  return counts;
}

function recordingRecorder(
  onRecord: (context: SurfaceEvidenceContext) => void = () => undefined,
  onSkip: (
    context: SurfaceEvidenceContext,
    pageUrl: string,
    reason: SurfaceSettingsSkipReason,
  ) => void = () => undefined,
): SurfaceEvidenceRecorder {
  return {
    record: async (context) => {
      onRecord(context);
      return 'evidence.json';
    },
    recordSettingsSkip: async (context, pageUrl, reason) => {
      onSkip(context, pageUrl, reason);
      return 'skip.json';
    },
    recordComposerArmSkip: async () => 'arm-skip.json',
  };
}

describe('the composer class binding survives provider state classes', () => {
  const descriptor = {
    role: 'textbox',
    requiredStableAttributes: { class: 'prosemirror', contenteditable: 'true' },
  } as const;
  const control = (className: string) => ({
    role: 'textbox',
    accessibleName: '',
    placeholder: '',
    stableAttributes: { class: className, contenteditable: 'true' },
  });

  /**
   * MACHINE-OBSERVED, 2026-09-04. The live composer carries `class="ProseMirror"` until it has
   * focus and `class="ProseMirror ProseMirror-focused"` afterwards. A whole-attribute comparison
   * therefore resolved it before anything was typed and stopped resolving it immediately after, at
   * the read-back that exists to prove the prompt arrived. The class attribute is a token set.
   */
  it('admits the focused composer, which is the state it is in when the prompt is read back', () => {
    expect(matchesExactSurfaceControlDescriptor(control('ProseMirror'), descriptor)).toBe(true);
    expect(
      matchesExactSurfaceControlDescriptor(control('ProseMirror ProseMirror-focused'), descriptor),
    ).toBe(true);
  });

  it('still refuses a control that never carries the exact token', () => {
    // The state class alone is a different token and does not satisfy the binding.
    expect(matchesExactSurfaceControlDescriptor(control('ProseMirror-focused'), descriptor)).toBe(
      false,
    );
    // A substring is not a token either, so token matching is not a relaxed substring match.
    expect(matchesExactSurfaceControlDescriptor(control('NotProseMirrorAtAll'), descriptor)).toBe(
      false,
    );
    // And a bare contenteditable remains the negative control it always was.
    expect(
      matchesExactSurfaceControlDescriptor(
        {
          role: 'textbox',
          accessibleName: '',
          placeholder: '',
          stableAttributes: { contenteditable: 'true' },
        },
        descriptor,
      ),
    ).toBe(false);
  });

  it('keeps non-class attributes compared as whole values', () => {
    expect(
      matchesExactSurfaceControlDescriptor(
        {
          role: 'textbox',
          accessibleName: '',
          placeholder: '',
          stableAttributes: { class: 'ProseMirror', contenteditable: 'true false' },
        },
        descriptor,
      ),
    ).toBe(false);
  });
});
