import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { StudioPromptAssistJob } from '../../../packages/contracts/src/studio-prompt-assist';
import { PromptBatchPanel } from './PromptBatchPanel';
import { subscribeShotPromptDraft } from './shot-prompt-draft';

it('adopts only valid current drafts and opens the invalid Shot for an individual retry', async () => {
  const id = 'assist_' + 'a'.repeat(32);
  const sourceRevision = { scriptRevision: 2, shotContentRevision: 3 };
  const job: StudioPromptAssistJob = {
    id,
    projectId: 'p',
    contentId: 'batch-content',
    shotId: 'content:all',
    state: 'completed',
    startedAt: '2026-12-01T00:00:00.000Z',
    durationMs: 1200,
    message: null,
    missingFiles: [],
    rawSupplierText: '',
    deterministic: null,
    assisted: null,
    batch: {
      continuity: {
        character: 'Tiểu Hoa',
        wardrobe: 'cream cardigan',
        props: 'canvas bag',
        location: 'café',
        light: 'morning',
      },
      shots: [
        {
          shotId: 'one',
          sourceRevision,
          text: 'Tiểu Hoa in a cream cardigan.',
          packageDigest: 'c'.repeat(64),
        },
        { shotId: 'two', sourceRevision, refusal: 'ASSIST_OUTPUT_BUDGET' },
        {
          shotId: 'stale',
          sourceRevision: { ...sourceRevision, shotContentRevision: 1 },
          text: 'Old',
          packageDigest: 'd'.repeat(64),
        },
      ],
    },
  };
  const good = vi.fn();
  const invalid = vi.fn();
  const stale = vi.fn();
  const retry = vi.fn();
  const request = vi.fn(async () => job);
  const unsubscribers = [
    subscribeShotPromptDraft(job.contentId, 'one', good),
    subscribeShotPromptDraft(job.contentId, 'two', invalid),
    subscribeShotPromptDraft(job.contentId, 'stale', stale),
  ];
  try {
    render(
      <PromptBatchPanel
        client={{ studioPromptAssistBatch: request }}
        projectId={job.projectId}
        contentId={job.contentId}
        scriptRevision={2}
        shots={['one', 'two', 'stale'].map((id) => ({ id, label: id, revision: 3 }))}
        onRetry={retry}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Viết prompt cho tất cả Shot' }));
    const start = await screen.findByRole('button', { name: /^Viết$/u });
    fireEvent.click(start);
    const adopt = await screen.findByRole('button', { name: 'Dùng tất cả' });
    expect(good).not.toHaveBeenCalled();
    expect(screen.getByText('canvas bag')).toBeVisible();
    fireEvent.click(adopt);
    expect(good).toHaveBeenCalledWith(
      'Tiểu Hoa in a cream cardigan.',
      expect.objectContaining({ jobId: id, packageDigest: 'c'.repeat(64) }),
    );
    expect(invalid).not.toHaveBeenCalled();
    expect(stale).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Mở Shot để viết lại' })[0]!);
    expect(retry).toHaveBeenCalledWith('two');
  } finally {
    for (const unsubscribe of unsubscribers) unsubscribe();
  }
});
