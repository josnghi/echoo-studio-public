import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StudioDecisionClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  HumanPresenceChallengeView,
  UncertainRequestDetailView,
  UncertainRequestView,
} from '../../../packages/loopback-transport/src/contracts/presence';
import { Reconciliation } from './Reconciliation';
import { I18nProvider } from './i18n';

const idempotencyKey = 'req:job_11111111111111111111111111111111:node_artifact';
const proofId = 'presence_11111111111111111111111111111111';

function uncertain(overrides: Partial<UncertainRequestView> = {}): UncertainRequestView {
  return {
    contractVersion: 1,
    idempotencyKey,
    jobId: 'job_11111111111111111111111111111111',
    scope: 'node_artifact',
    requestDigest: 'c'.repeat(64),
    state: 'uncertain',
    actionAttemptId: 'action_11111111111111111111111111111111',
    reconciliationId: null,
    revision: 2,
    createdAt: '2026-08-25T00:00:00.000Z',
    updatedAt: '2026-08-25T00:01:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<UncertainRequestDetailView> = {}): UncertainRequestDetailView {
  return { request: uncertain(), reconciliations: [], ...overrides };
}

function challenge(
  overrides: Partial<HumanPresenceChallengeView> = {},
): HumanPresenceChallengeView {
  return {
    contractVersion: 1,
    proofId,
    purpose: 'ledger_reconciliation',
    subjectId: idempotencyKey,
    subjectRevision: 2,
    decision: 'effect_occurred',
    snapshotDigest: 'd'.repeat(64),
    nonce: 'e'.repeat(32),
    issuedAt: '2026-08-25T00:02:00.000Z',
    expiresAt: '2026-08-25T00:04:00.000Z',
    channel: 'operator_console',
    ...overrides,
  };
}

function client(overrides: Partial<StudioDecisionClient> = {}): StudioDecisionClient {
  return {
    initialize: vi.fn(async () => undefined),
    approvalsList: vi.fn(async () => []),
    approvalsGet: vi.fn(async () => null),
    approvalsDecide: vi.fn(async () => {
      throw new Error('unused by this fixture');
    }),
    presenceChallengeCreate: vi.fn(async () => challenge()),
    reconciliationsList: vi.fn(async () => [uncertain()]),
    reconciliationsGet: vi.fn(async () => detail()),
    reconciliationsRecord: vi.fn(async () => detail()),
    // M06-1c §6. The default fixture is a fresh database: presence required, nothing unlocked,
    // which is the state the Studio must render without anybody having chosen it.
    presenceState: vi.fn(async () => ({
      contractVersion: 1 as const,
      runtimeInstanceId: 'runtime_00000000000000000000000000000000',
      policy: {
        contractVersion: 1 as const,
        presenceRequired: true,
        sessionTtlSeconds: 8 * 60 * 60,
        revision: 1,
        updatedAt: null,
      },
      session: null,
    })),
    presenceSessionOpen: vi.fn(async () => {
      throw new Error('unused');
    }),
    presenceSessionEnd: vi.fn(async () => {
      throw new Error('unused');
    }),
    presencePolicySet: vi.fn(async () => {
      throw new Error('unused');
    }),
    ...overrides,
  };
}

const render_ = (overrides: Partial<StudioDecisionClient> = {}, props = {}) =>
  render(
    <I18nProvider locale="en">
      <Reconciliation client={client(overrides)} disconnected={false} {...props} />
    </I18nProvider>,
  );

describe('Uncertain request reconciliation', () => {
  it('shows the disconnected state without querying', () => {
    const list = vi.fn(async () => []);
    render_({ reconciliationsList: list }, { disconnected: true });
    expect(screen.getByText(/studio is disconnected/iu)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('shows an empty state when nothing is waiting', async () => {
    render_({ reconciliationsList: vi.fn(async () => []) });
    expect(await screen.findByText(/nothing is waiting to be reconciled/iu)).toBeInTheDocument();
  });

  /** AC 10 at the UI: recording a conclusion goes through the same presence step an approval does. */
  it('requires a presence code before it will record a conclusion', async () => {
    const resolved: UncertainRequestDetailView = {
      request: uncertain({
        state: 'succeeded',
        revision: 3,
        reconciliationId: 'reconciliation_1111',
      }),
      reconciliations: [
        {
          contractVersion: 1,
          id: 'reconciliation_1111',
          idempotencyKey,
          sequence: 1,
          fromState: 'uncertain',
          observedOutcome: 'effect_occurred',
          resultingState: 'succeeded',
          reconciledBy: 'local_user',
          note: 'Provider shows one render',
          presenceProofId: proofId,
          reconciledAt: '2026-08-25T00:03:00.000Z',
        },
      ],
    };
    const presenceChallengeCreate = vi.fn(async () => challenge());
    const reconciliationsRecord = vi.fn(async () => resolved);
    render_({ presenceChallengeCreate, reconciliationsRecord });

    fireEvent.click(await screen.findByRole('button', { name: idempotencyKey }));
    expect(await screen.findByText(/node_artifact/u)).toBeVisible();
    expect(screen.getByText(/no conclusion recorded yet/iu)).toBeVisible();

    fireEvent.change(screen.getByLabelText(/reconciliation note/iu), {
      target: { value: 'Provider shows one render' },
    });
    fireEvent.click(screen.getByRole('button', { name: /it happened \(succeeded\)/iu }));

    await waitFor(() => expect(presenceChallengeCreate).toHaveBeenCalledTimes(1));
    expect(presenceChallengeCreate).toHaveBeenCalledWith({
      purpose: 'ledger_reconciliation',
      subjectId: idempotencyKey,
      subjectRevision: 2,
      decision: 'effect_occurred',
    });
    expect(reconciliationsRecord, 'choosing an outcome must not record it').not.toHaveBeenCalled();

    fireEvent.change(await screen.findByLabelText(/presence code/iu), {
      target: { value: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });
    fireEvent.click(screen.getByRole('button', { name: /record: it happened/iu }));

    await waitFor(() => expect(reconciliationsRecord).toHaveBeenCalledTimes(1));
    expect(reconciliationsRecord).toHaveBeenCalledWith({
      idempotencyKey,
      expectedRevision: 2,
      outcome: 'effect_occurred',
      note: 'Provider shows one render',
      presence: { proofId, code: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });

    expect(await screen.findByText(/is now succeeded/iu)).toBeVisible();
    expect(await screen.findByText('uncertain to succeeded')).toBeVisible();
    expect(screen.getByText(/has already been settled/iu)).toBeVisible();
  });

  it('offers no controls for a row that is no longer uncertain', async () => {
    render_({
      reconciliationsList: vi.fn(async () => [uncertain({ state: 'failed' })]),
      reconciliationsGet: vi.fn(async () => detail({ request: uncertain({ state: 'failed' }) })),
    });
    fireEvent.click(await screen.findByRole('button', { name: idempotencyKey }));
    expect(await screen.findByText(/has already been settled/iu)).toBeVisible();
    expect(screen.queryByRole('button', { name: /it happened/iu })).toBeNull();
    expect(screen.queryByRole('button', { name: /it did not happen/iu })).toBeNull();
  });

  it('surfaces a refused conclusion without losing the note', async () => {
    render_({
      reconciliationsRecord: vi.fn(async () => {
        throw new Error('This request changed since it was shown');
      }),
    });
    fireEvent.click(await screen.findByRole('button', { name: idempotencyKey }));
    fireEvent.change(await screen.findByLabelText(/reconciliation note/iu), {
      target: { value: 'Keep me' },
    });
    fireEvent.click(screen.getByRole('button', { name: /it happened \(succeeded\)/iu }));
    fireEvent.change(await screen.findByLabelText(/presence code/iu), {
      target: { value: 'ABCDE-FGHJK-MNPQR-STVWX' },
    });
    fireEvent.click(screen.getByRole('button', { name: /record: it happened/iu }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since it was shown/iu);
    expect(screen.getByLabelText(/reconciliation note/iu)).toHaveValue('Keep me');
  });
});

it('renders the reconciliation surface in Vietnamese', async () => {
  render(
    <I18nProvider locale="vi">
      <Reconciliation
        client={client({ reconciliationsList: vi.fn(async () => []) })}
        disconnected={false}
      />
    </I18nProvider>,
  );
  expect(await screen.findByText('Không có yêu cầu cần đối soát.')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Yêu cầu chưa rõ kết quả' })).toBeVisible();
});
