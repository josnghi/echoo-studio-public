import { describe, expect, it } from 'vitest';
import { PostCreateNetworkRecorder } from '../../apps/browser-worker/src/post-create-network-evidence';

describe('M04M bounded post-Create network evidence', () => {
  it('joins response status to the request while retaining only sanitized bounded metadata', () => {
    const recorder = new PostCreateNetworkRecorder<object>(2);
    const first = {};
    const second = {};
    const dropped = {};
    recorder.recordRequest(first, {
      url: 'https://labs.google/fx/api/generate/8459e3ca-1f7b-42c5-b8d1-40dc3c0a1720?token=secret-value',
      method: 'post',
      relativeMilliseconds: 3,
    });
    recorder.recordRequest(second, {
      url: 'https://labs.google/fx/api/status/123456789',
      method: 'get',
      relativeMilliseconds: 8,
    });
    recorder.recordRequest(dropped, {
      url: 'https://labs.google/fx/api/ignored?authorization=never-persist',
      method: 'get',
      relativeMilliseconds: 9,
    });
    recorder.recordResponse(first, { status: 202, relativeMilliseconds: 12 });

    const evidence = recorder.snapshot();
    expect(evidence).toEqual({
      events: [
        {
          sanitizedPath: '/fx/api/generate/:id',
          method: 'POST',
          status: 202,
          requestSeen: true,
          responseSeen: true,
          relativeMilliseconds: 12,
        },
        {
          sanitizedPath: '/fx/api/status/:id',
          method: 'GET',
          requestSeen: true,
          responseSeen: false,
          relativeMilliseconds: 8,
        },
      ],
      totalRequestCount: 3,
      eventsDropped: 1,
      truncated: true,
    });
    const serialized = JSON.stringify(evidence);
    expect(serialized).not.toContain('labs.google');
    expect(serialized).not.toContain('?');
    expect(serialized).not.toContain('secret-value');
    expect(serialized).not.toContain('never-persist');
    for (const forbidden of [
      'headers',
      'cookies',
      'authorization',
      'requestBody',
      'responseBody',
    ]) {
      expect(serialized.toLocaleLowerCase('en-US')).not.toContain(forbidden.toLowerCase());
    }
    expect(Object.keys(evidence.events[0]!).sort()).toEqual(
      [
        'method',
        'relativeMilliseconds',
        'requestSeen',
        'responseSeen',
        'sanitizedPath',
        'status',
      ].sort(),
    );
  });

  it('clamps time, rejects unsafe methods, and ignores invalid response status', () => {
    const recorder = new PostCreateNetworkRecorder<object>(1);
    const request = {};
    recorder.recordRequest(request, {
      url: 'not a URL',
      method: 'GET\r\nAuthorization',
      relativeMilliseconds: -10,
    });
    recorder.recordResponse(request, { status: 999, relativeMilliseconds: Number.NaN });
    expect(recorder.snapshot().events).toEqual([
      {
        sanitizedPath: '/',
        method: 'UNKNOWN',
        requestSeen: true,
        responseSeen: true,
        relativeMilliseconds: 0,
      },
    ]);
  });
});
