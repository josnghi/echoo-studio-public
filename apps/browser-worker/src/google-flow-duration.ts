import {
  OMNI_1_2_DURATION_RANGE,
  providerDurationValues,
  type GenerationVideoMode,
} from '../../../packages/contracts/src/studio';
import { normalizeFlowVisibleName } from './google-flow-zero-cost-smoke';

/** Native attributes are indices on the observed Flow surface, not seconds. */
export type FlowLengthObservation = {
  model: string;
  mode: GenerationVideoMode | null;
  modeVerified: boolean;
  inputType: string | null;
  min: string | null;
  max: string | null;
  step: string | null;
  value: string | null;
  valueText: string | null;
  visibleSeconds: string | null;
};
export type FlowLengthPort = {
  read(): Promise<FlowLengthObservation>;
  press(key: 'Home' | 'ArrowRight'): Promise<void>;
  readChip(): Promise<string>;
};

export function flowLengthMatches(
  observation: FlowLengthObservation,
  expected: { model: string; mode: GenerationVideoMode; duration: string },
): boolean {
  const index = Number(observation.value);
  return (
    observation.model === expected.model &&
    observation.modeVerified &&
    observation.mode === expected.mode &&
    observation.inputType === 'range' &&
    observation.min === '0' &&
    observation.max === '12' &&
    observation.step === '1' &&
    observation.value !== null &&
    Number.isInteger(index) &&
    index >= 0 &&
    index <= 12 &&
    observation.valueText === String(index) &&
    normalizeFlowVisibleName(observation.visibleSeconds ?? '') === `${String(index + 3)} Sec` &&
    `${String(index + 3)}s` === expected.duration
  );
}

/** Only ordinary keyboard input; every step must agree with native and visible readback. */
export async function setFlowSliderLength(
  port: FlowLengthPort,
  expected: { model: string; mode: GenerationVideoMode; duration: string; chip: string },
): Promise<boolean> {
  if (
    expected.model !== 'Omni 1.2 Flash' ||
    !providerDurationValues(
      { durations: [], durationRange: OMNI_1_2_DURATION_RANGE },
      expected.mode,
    ).includes(expected.duration)
  )
    return false;
  const before = await port.read();
  if (
    !before.modeVerified ||
    before.mode !== expected.mode ||
    before.model !== expected.model ||
    before.inputType !== 'range'
  )
    return false;
  await port.press('Home');
  if (!flowLengthMatches(await port.read(), { ...expected, duration: '3s' })) return false;
  const seconds = Number(expected.duration.slice(0, -1));
  for (let n = 4; n <= seconds; n++) {
    await port.press('ArrowRight');
    if (!flowLengthMatches(await port.read(), { ...expected, duration: `${String(n)}s` }))
      return false;
  }
  return (
    normalizeFlowVisibleName(await port.readChip()) === normalizeFlowVisibleName(expected.chip) &&
    flowLengthMatches(await port.read(), expected)
  );
}
