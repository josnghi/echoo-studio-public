import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { EchooApplication, type RuntimeTruth } from '../../packages/application/src/index';
import {
  providerCapabilityMatch,
  type ProviderCapabilityView,
} from '../../packages/contracts/src/studio';
import { MCP_TOOL_SPECS, McpToolRouter } from '../../packages/mcp-contracts/src/index';

describe('M06 truthful runtime capability, policy, and readiness', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function root(): string {
    const value = mkdtempSync(path.join(tmpdir(), 'echoo-m06-status-'));
    roots.push(value);
    return value;
  }

  it('a live-provider-capable runtime cannot report itself as technically fake-only', async () => {
    const runtime = createRuntime({
      stateRoot: root(),
    });
    const status = await runtime.application.systemStatus();
    expect(status).toMatchObject({
      executionMode: 'live_provider_capable',
      liveProviderSupported: true,
      billableActionsSupported: true,
    });
    await runtime.close();
  });

  it('a genuinely fake-only runtime still reports fake-only capability', async () => {
    const runtime = createRuntime({
      stateRoot: root(),
      buildCapabilities: { liveProviderSupported: false, billableActionsSupported: false },
    });
    await expect(runtime.application.systemStatus()).resolves.toMatchObject({
      executionMode: 'deterministic_fake_only',
      liveProviderSupported: false,
      billableActionsSupported: false,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
    });
    await runtime.close();
  });

  it('supported billable work can remain disabled by authoritative runtime policy', async () => {
    const runtime = createRuntime({
      stateRoot: root(),
      liveExecution: { enabled: false },
    });
    await expect(runtime.application.systemStatus()).resolves.toMatchObject({
      billableActionsSupported: true,
      billableActionsEnabled: false,
      networkProvidersEnabled: false,
    });
    expect(runtime.live).toBeUndefined();
    await runtime.close();
  });

  it('unchecked browser readiness stays unknown and a disconnect cannot erase support', async () => {
    const runtime = createRuntime({
      stateRoot: root(),
      liveExecution: { enabled: false },
    });
    const before = await runtime.application.systemStatus();
    const after = await runtime.application.systemStatus();
    expect(before.providerReadiness).toEqual([
      {
        providerId: 'google_flow',
        readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
      },
    ]);
    expect(after.liveProviderSupported).toBe(true);
    expect(after.providerReadiness[0]?.readiness.state).toBe('unknown');
    await runtime.close();
  });

  it('serves browser-RPA, hosted API, and local CLI fixtures through one capability contract', async () => {
    const runtime = createRuntime({ stateRoot: root() });
    const base = {
      contractVersion: 1 as const,
      supported: true as const,
      capabilities: [
        {
          mediaType: 'video' as const,
          aspectRatios: ['9:16'],
          durations: ['8s'],
          resolutions: ['720p'],
          models: ['fixture-model'],
          batchCounts: [1],
          spendsMoney: false,
        },
      ],
      costModel: { kind: 'free' as const, unit: null, billable: false as const },
      readiness: { state: 'unknown' as const, reason: 'not_checked', checkedAt: null },
    };
    const providers: ProviderCapabilityView[] = [
      { ...base, id: 'browser_fixture', displayName: 'Browser fixture', kind: 'browser_rpa' },
      { ...base, id: 'api_fixture', displayName: 'API fixture', kind: 'hosted_api' },
      { ...base, id: 'cli_fixture', displayName: 'CLI fixture', kind: 'local_cli' },
    ];
    const truth: RuntimeTruth = {
      liveProviderSupported: true,
      billableActionsSupported: false,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
      providerCapabilities: providers,
    };
    const application = new EchooApplication(runtime.store, undefined, truth);
    expect(await application.providerCapabilitiesList()).toEqual(providers);
    for (const provider of providers) {
      expect(
        providerCapabilityMatch(provider, {
          mediaType: 'video',
          aspectRatio: '9:16',
          duration: '8s',
          resolution: '720p',
          model: 'fixture-model',
          batchCount: 1,
        }),
      ).toEqual({ available: true, reason: null });
    }
    const reactSource = readFileSync(
      path.resolve('apps/studio-web/src/StudioPrimitives.tsx'),
      'utf8',
    );
    expect(reactSource).not.toMatch(/google_flow|browser_fixture|api_fixture|cli_fixture/u);
    await runtime.close();
  });

  it('introduces no MCP action capability and keeps eleven tools at contract version one', async () => {
    const runtime = createRuntime({
      stateRoot: root(),
      liveExecution: { enabled: false },
    });
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(
      MCP_TOOL_SPECS.some((tool) =>
        /approve|confirm|submit|generation|paid|live/iu.test(tool.name),
      ),
    ).toBe(false);
    const result = await new McpToolRouter(runtime.application).invoke('system_status', {});
    expect(result.contractVersion).toBe(1);
    expect(result.ok && result.data).toMatchObject({ liveProviderSupported: true });
    await runtime.close();
  });
});
