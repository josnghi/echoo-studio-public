import { describe, expect, it } from 'vitest';
import { liveExecutionFromEnvironment } from '../../apps/control-plane/src/live-config';

describe('M06 one-switch live configuration', () => {
  it('derives the complete live slice from one switch', () => {
    expect(liveExecutionFromEnvironment({ ECHOO_LIVE_ENABLED: '1' })).toEqual({
      enabled: true,
      chromeDebugPort: 9222,
      captureSettingsEvidence: false,
      armComposerEvidence: false,
      composeUrl: 'https://labs.google/fx/tools/flow',
    });
  });

  it('stays disabled without the switch and refuses an invalid explicit port', () => {
    expect(liveExecutionFromEnvironment({})).toBeUndefined();
    expect(() =>
      liveExecutionFromEnvironment({ ECHOO_LIVE_ENABLED: '1', ECHOO_CHROME_DEBUG_PORT: 'none' }),
    ).toThrow(/valid port/u);
  });
});
