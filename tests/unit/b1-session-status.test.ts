import { describe, expect, it, vi } from 'vitest';
import {
  BrowserControlPlaneClient,
  BrowserHumanDecisionClient,
  BrowserLiveExecutionClient,
} from '../../packages/loopback-transport/src/browser-client/index';

function syntheticRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input !== 'string') throw new Error('Synthetic client expects a relative URL string');
  return input;
}

describe('C-b HTTP session refusals precede response identity/body parsing', () => {
  for (const stage of ['review', 'challenge', 'approve', 'start'] as const) {
    for (const status of [401, 403]) {
      it(`${stage} HTTP ${status}: named refusal, no body read and no resend`, async () => {
        const json = vi.fn(async () => {
          throw new Error('Auth body must not be parsed');
        });
        const fetchImplementation = vi.fn<typeof fetch>(async (input) => {
          if (syntheticRequestUrl(input).endsWith('/session'))
            return new Response(
              JSON.stringify({
                contractVersion: 1,
                csrfToken: 's'.repeat(32),
                expiresAt: '2026-11-12T00:00:00.000Z',
              }),
            );
          return { status, json } as unknown as Response;
        });
        const options = { fetchImplementation };
        const client =
          stage === 'review'
            ? new BrowserControlPlaneClient(options)
            : stage === 'start'
              ? new BrowserLiveExecutionClient(options)
              : new BrowserHumanDecisionClient(options);
        const operation = () =>
          stage === 'review'
            ? (client as BrowserControlPlaneClient).approvalsPrepare({})
            : stage === 'challenge'
              ? (client as BrowserHumanDecisionClient).presenceChallengeCreate({})
              : stage === 'approve'
                ? (client as BrowserHumanDecisionClient).approvalsDecide({})
                : (client as BrowserLiveExecutionClient).liveJobsEnqueue({});
        await expect(operation()).rejects.toMatchObject({ code: 'CONTROL_PLANE_UNAUTHORIZED' });
        expect(json).not.toHaveBeenCalled();
        expect(
          fetchImplementation.mock.calls.filter(([, init]) => init?.method === 'POST'),
        ).toHaveLength(1);
        await Promise.resolve();
        expect(fetchImplementation).toHaveBeenCalledTimes(2); // one session GET, one POST, no retry
      });
    }
  }

  for (const stage of ['review', 'challenge', 'approve', 'start'] as const) {
    for (const status of [401, 403]) {
      it(`${stage} bootstrap HTTP ${status}: named refusal and zero mutations`, async () => {
        const json = vi.fn(async () => {
          throw new Error('Auth body must not be parsed');
        });
        const fetchImplementation = vi.fn<typeof fetch>(
          async () => ({ status, json }) as unknown as Response,
        );
        const options = { fetchImplementation };
        const result =
          stage === 'review'
            ? new BrowserControlPlaneClient(options).approvalsPrepare({})
            : stage === 'challenge'
              ? new BrowserHumanDecisionClient(options).presenceChallengeCreate({})
              : stage === 'approve'
                ? new BrowserHumanDecisionClient(options).approvalsDecide({})
                : new BrowserLiveExecutionClient(options).liveJobsEnqueue({});
        await expect(result).rejects.toMatchObject({ code: 'CONTROL_PLANE_UNAUTHORIZED' });
        expect(json).not.toHaveBeenCalled();
        expect(fetchImplementation).toHaveBeenCalledTimes(1);
        expect(fetchImplementation.mock.calls[0]?.[1]?.method).toBe('GET');
      });
    }
  }

  it('an authorized matching response still succeeds once through each affected client', async () => {
    for (const stage of ['review', 'challenge', 'approve', 'start'] as const) {
      const data = { synthetic: 'authorized-result' };
      const fetchImplementation = vi.fn<typeof fetch>(async (input, init) => {
        if (syntheticRequestUrl(input).endsWith('/session'))
          return new Response(
            JSON.stringify({
              contractVersion: 1,
              csrfToken: 's'.repeat(32),
              expiresAt: '2026-11-12T00:00:00.000Z',
            }),
          );
        if (typeof init?.body !== 'string') throw new Error('Synthetic JSON request body absent');
        const body = JSON.parse(init.body) as { requestId: string };
        return new Response(
          JSON.stringify({ contractVersion: 1, requestId: body.requestId, ok: true, data }),
        );
      });
      const options = { fetchImplementation };
      const result =
        stage === 'review'
          ? new BrowserControlPlaneClient(options).approvalsPrepare({})
          : stage === 'challenge'
            ? new BrowserHumanDecisionClient(options).presenceChallengeCreate({})
            : stage === 'approve'
              ? new BrowserHumanDecisionClient(options).approvalsDecide({})
              : new BrowserLiveExecutionClient(options).liveJobsEnqueue({});
      await expect(result).resolves.toEqual(data);
      expect(fetchImplementation).toHaveBeenCalledTimes(2);
    }
  });

  it('an ordinary successful-status response still rejects a mismatched request identity', async () => {
    const fetchImplementation = vi.fn<typeof fetch>(
      async (input) =>
        new Response(
          JSON.stringify(
            syntheticRequestUrl(input).endsWith('/session')
              ? {
                  contractVersion: 1,
                  csrfToken: 's'.repeat(32),
                  expiresAt: '2026-11-12T00:00:00.000Z',
                }
              : { contractVersion: 1, requestId: 'unknown', ok: true, data: {} },
          ),
        ),
    );
    await expect(
      new BrowserLiveExecutionClient({ fetchImplementation }).liveJobsEnqueue({}),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_RESPONSE_INVALID' });
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });
});
