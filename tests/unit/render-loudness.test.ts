import { expect, it } from 'vitest';
import { measuredLoudnessFilter } from '../../packages/domain/src/render-loudness';
it('uses measured linear gain and handles FFmpeg’s zero-LRA sentinel for short programs', () => {
  const data = {
    input_i: '-29',
    input_tp: '-20',
    input_lra: '1',
    input_thresh: '-39',
    target_offset: '-1.93',
  };
  const linear = measuredLoudnessFilter(JSON.stringify(data));
  expect(linear).toContain('measured_I=-29');
  expect(linear).toContain('offset=0:linear=true');
  expect(measuredLoudnessFilter(JSON.stringify({ ...data, input_lra: '0' }))).toContain(
    'measured_LRA=0.000001',
  );
  expect(measuredLoudnessFilter(JSON.stringify({ ...data, input_tp: '-10' }))).toContain(
    'offset=-1.93:linear=true',
  );
});
