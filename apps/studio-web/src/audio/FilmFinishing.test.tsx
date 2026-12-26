import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../../packages/loopback-transport/src/browser-client/index';
import { FilmRenderLoudness } from './FilmFinishing';

it('reports the latest completed Film master for the selected assembly and labels its revision', async () => {
  const job = {
    assemblyId: 'film',
    timelineRevision: 3,
    outputRole: 'muxed',
    state: 'completed',
    updatedAt: '2026-12-01T01:00:00Z',
    ordinal: 1,
    audioReceipt: { finalLoudness: { integratedLufs: -14.2, truePeakDbtp: -2.3 } },
  };
  const list = vi.fn(async () => [
    { ...job, assemblyId: 'other', updatedAt: '2026-12-01T06:00:00Z' },
    { ...job, state: 'queued', updatedAt: '2026-12-01T05:00:00Z', timelineRevision: 5 },
    { ...job, purpose: 'preview', updatedAt: '2026-12-01T04:00:00Z' },
    job,
  ]);
  const client = { render: { list } } as unknown as StudioBrowserClient;
  render(<FilmRenderLoudness client={client} ownerId="owner" assemblyId="film" />);
  expect(await screen.findByText('r3 · -14.20 LUFS · -2.30 dBTP')).toBeInTheDocument();
  expect(list).toHaveBeenCalledExactlyOnceWith({ ownerId: 'owner' });
});
