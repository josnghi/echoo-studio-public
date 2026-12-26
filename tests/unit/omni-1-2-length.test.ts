import { describe, expect, it } from 'vitest';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import type { GoogleFlowSmokeConfiguration } from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';
import {
  setFlowSliderLength,
  type FlowLengthObservation,
} from '../../apps/browser-worker/src/google-flow-duration';

function fakeLength(overrides: Partial<FlowLengthObservation> = {}, badChip = false) {
  let index = 9;
  const keys: string[] = [];
  return {
    keys,
    async read(): Promise<FlowLengthObservation> {
      return {
        model: 'Omni 1.2 Flash',
        mode: 'Frames',
        modeVerified: true,
        inputType: 'range',
        min: '0',
        max: '12',
        step: '1',
        value: String(index),
        valueText: String(index),
        visibleSeconds: `${index + 3} Sec`,
        ...overrides,
      };
    },
    async press(key: 'Home' | 'ArrowRight') {
      keys.push(key);
      index = key === 'Home' ? 0 : index + 1;
    },
    async readChip() {
      return `Video · 360p · ${badChip ? 9 : index + 3}s crop_9_16 x1`;
    },
  };
}
const expected = {
  model: 'Omni 1.2 Flash',
  mode: 'Frames' as const,
  duration: '8s',
  chip: 'Video · 360p · 8s crop_9_16 x1',
};
describe('observed Omni 1.2 native Length slider', () => {
  it('runs the production session driver against the observed fake page and refuses an unreadable mode before Length', async () => {
    let index = 9;
    let modesReadable = true;
    let lengthReads = 0;
    const keys: string[] = [];
    const slider = {
      count: async () => 1,
      isVisible: async () => true,
      inputValue: async () => {
        lengthReads++;
        return String(index);
      },
      getAttribute: async (name: string) =>
        ({ type: 'range', min: '0', max: '12', step: '1', 'aria-valuetext': String(index) })[
          name as 'type'
        ] ?? null,
      press: async (key: string) => {
        keys.push(key);
        index = key === 'Home' ? 0 : index + 1;
      },
    };
    const panel = {
      getByRole: (_role: string, options: { name: RegExp }) => ({
        count: async () => 1,
        getAttribute: async () => (modesReadable && options.name.test('Frames') ? 'true' : 'false'),
      }),
      locator: (selector: string) => {
        expect(selector).toBe('input[type=range]');
        return slider;
      },
      innerText: async () => `Frames\nIngredients\nLength\n${index + 3} Sec`,
    };
    const session = new AttachedChromeSession(
      'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      9222,
    );
    const diagnostic = session as unknown as {
      settingsPanel(page: object): Promise<typeof panel>;
      readSmokeModel(): Promise<{ matched: boolean; trigger: string }>;
      closeSmokeSettings(): Promise<void>;
      openSmokeSettings(): Promise<void>;
      smokeSettingsSignature(): Promise<string>;
      selectSliderLength(
        page: object,
        configuration: GoogleFlowSmokeConfiguration,
      ): Promise<boolean>;
    };
    diagnostic.settingsPanel = async () => panel;
    diagnostic.readSmokeModel = async () => ({
      matched: true,
      trigger: 'Omni 1.2 Flash arrow_drop_down',
    });
    diagnostic.closeSmokeSettings = async () => undefined;
    diagnostic.openSmokeSettings = async () => undefined;
    diagnostic.smokeSettingsSignature = async () => `Video · 360p · ${index + 3}s crop_9_16 x1`;
    const configuration: GoogleFlowSmokeConfiguration = {
      id: 'fake_page',
      mode: 'Video',
      model: 'Omni 1.2 Flash',
      videoMode: 'Frames',
      aspect: '9:16',
      resolution: '360p',
      duration: '8s',
      batch: 'x1',
      prompt: '',
    };
    expect(await diagnostic.selectSliderLength({}, configuration)).toBe(true);
    expect(index).toBe(5);
    expect(keys).toEqual(['Home', ...Array<string>(5).fill('ArrowRight')]);
    modesReadable = false;
    lengthReads = 0;
    keys.length = 0;
    expect(await diagnostic.selectSliderLength({}, configuration)).toBe(false);
    expect(lengthReads).toBe(0);
    expect(keys).toEqual([]);
  });
  it('drives Home then seconds steps and independently verifies native, visible seconds and chip', async () => {
    const port = fakeLength();
    expect(await setFlowSliderLength(port, expected)).toBe(true);
    expect(port.keys).toEqual(['Home', ...Array<string>(5).fill('ArrowRight')]);
  });
  it.each([
    { visibleSeconds: '9 Sec' },
    { valueText: 'seconds' },
    { mode: 'Ingredients' as const },
    { modeVerified: false },
    { model: 'Omni 1.1 Flash' },
    { step: '2' },
    { inputType: 'text' },
  ])('refuses observable mismatch %j', async (bad) => {
    expect(await setFlowSliderLength(fakeLength(bad), expected)).toBe(false);
  });
  it('refuses a stale summary chip even after keyboard readback succeeds', async () => {
    expect(await setFlowSliderLength(fakeLength({}, true), expected)).toBe(false);
  });
  it('refuses Frames 11 seconds without moving any control', async () => {
    const port = fakeLength();
    expect(await setFlowSliderLength(port, { ...expected, duration: '11s' })).toBe(false);
    expect(port.keys).toEqual([]);
  });
});
