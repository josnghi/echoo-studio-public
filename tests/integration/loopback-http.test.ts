import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import { EchooApplication, ApplicationError } from '../../packages/application/src/index';
import type { ProjectFolderPickerLauncher } from '../../apps/control-plane/src/project-folder-picker';
import { discoverySchema } from '../../packages/loopback-transport/src/contracts/index';
import { newClientRequestId as aClientRequestId } from '../../packages/contracts/src/client-request';
import type { ControlPlaneTransportError } from '../../packages/loopback-transport/src/contracts/index';
import { RecordingPresenceChannel } from '../helpers/runtime';
import {
  rawLoopbackRequest,
  rawOversizedLoopbackRequest,
  temporaryStudio,
  type TestStudio,
} from '../helpers/studio';

describe('secured loopback HTTP and static serving', () => {
  it('P8 returns generic 500 and writes exactly one sanitized local diagnostic for an unexpected operation error', async () => {
    const holder = await studio();
    const lines: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((line: string | Uint8Array) => {
      lines.push(String(line));
      return true;
    });
    vi.spyOn(EchooApplication.prototype, 'studioTechnicalQcStart').mockImplementation(async () => {
      const error = new Error('BODY_MARKER token=TOKEN_MARKER');
      error.stack = `Error: BODY_MARKER\n at build (${process.cwd()}/packages/application/src/technical-qc-request-service.ts:401:9)\n at external (C:/private/auth.txt:12:1)`;
      throw error;
    });
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const response = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioTechnicalQcStart',
      method: 'POST',
      headers: {
        Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
        Origin: `http://127.0.0.1:${holder.server.port}`,
        'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
      },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'ecf34d07-b129-4b81-b5a1-5c9f805d0e5f',
        input: {
          contentId: 'BODY_MARKER',
          assemblyId: 'assembly',
          segmentId: 'segment',
          clientRequestId: 'request',
        },
      }),
    });
    expect(response.status).toBe(500);
    expect(JSON.parse(response.body)).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_REJECTED', message: 'The control plane rejected the request' },
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      operation: 'studioTechnicalQcStart',
      requestId: 'ecf34d07-b129-4b81-b5a1-5c9f805d0e5f',
      errorClass: 'Error',
      stack: ['packages/application/src/technical-qc-request-service.ts:401:9'],
    });
    expect(lines[0]).not.toMatch(/BODY_MARKER|TOKEN_MARKER|private|auth\.txt/u);
    vi.restoreAllMocks();
  });
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('P8 keeps named application refusals at 400 without an unexpected-error diagnostic', async () => {
    const holder = await studio();
    const lines: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((line: string | Uint8Array) => {
      lines.push(String(line));
      return true;
    });
    vi.spyOn(EchooApplication.prototype, 'studioTechnicalQcStart').mockRejectedValue(
      new ApplicationError(
        'TECHNICAL_QC_BINDING_UNAVAILABLE',
        'TECHNICAL_QC_BINDING_UNAVAILABLE: segment_revision',
        'validation',
        false,
      ),
    );
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const response = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioTechnicalQcStart',
      method: 'POST',
      headers: {
        Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
        Origin: `http://127.0.0.1:${holder.server.port}`,
        'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
      },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'p8_named',
        input: {
          contentId: 'content',
          assemblyId: 'assembly',
          segmentId: 'segment',
          clientRequestId: 'request',
        },
      }),
    });
    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({
      error: { code: 'TECHNICAL_QC_BINDING_UNAVAILABLE' },
    });
    expect(lines).toEqual([]);
  });

  async function studio(
    options: {
      presenceChannel?: RecordingPresenceChannel;
      folderPickerLauncher?: ProjectFolderPickerLauncher;
      systemSettingsAccessForTesting?: (operation: 'get' | 'set' | 'pick-folder') => void;
    } = {},
  ): Promise<TestStudio> {
    const holder = await temporaryStudio(0, options);
    cleanups.push(holder.cleanup);
    return holder;
  }

  it('accepts only the exact loopback Host and never exposes the service token in handshake', async () => {
    const holder = await studio();
    const valid = await rawLoopbackRequest(holder.server, { path: '/__echoo/handshake' });
    expect(valid.status).toBe(200);
    expect(JSON.parse(valid.body)).toMatchObject({ readiness: 'ready', protocolVersion: 1 });
    expect(valid.body).not.toContain('serviceToken');
    for (const host of ['evil.example', `localhost:${holder.server.port}`, '127.0.0.1.evil']) {
      const response = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/handshake',
        headers: { Host: host, 'X-Forwarded-Host': `127.0.0.1:${holder.server.port}` },
      });
      expect(response.status).toBe(421);
    }
  });

  it('separates UI session/CSRF/origin checks from service-token authorization', async () => {
    const holder = await studio();
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
    );
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    expect(cookie).toMatch(/^echoo_ui_session=/u);
    expect(session.headers['set-cookie']?.[0]).toMatch(/HttpOnly.*SameSite=Strict/u);
    const body = JSON.stringify({
      contractVersion: 1,
      requestId: 'corr_http_security',
      input: { name: 'HTTP security project' },
    });
    const validUi = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers: {
        Cookie: cookie!,
        Origin: `http://127.0.0.1:${holder.server.port}`,
        'X-Echoo-CSRF': csrf,
      },
      body,
    });
    expect(validUi.status).toBe(200);
    for (const headers of [
      { Cookie: cookie!, 'X-Echoo-CSRF': csrf },
      { Cookie: cookie!, Origin: 'http://evil.example', 'X-Echoo-CSRF': csrf },
      { Cookie: cookie!, Origin: `http://127.0.0.1:${holder.server.port}` },
      {
        Cookie: cookie!,
        Origin: `http://127.0.0.1:${holder.server.port}`,
        'X-Echoo-CSRF': 'invalid-csrf',
      },
    ]) {
      const rejected = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/api/v1/projectsCreate',
        method: 'POST',
        headers,
        body,
      });
      expect(rejected.status).toBe(403);
    }
    for (const authorization of [undefined, 'Bearer invalid-service-token']) {
      const rejected = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/api/v1/systemStatus',
        method: 'POST',
        headers: authorization ? { Authorization: authorization } : {},
        body: JSON.stringify({ contractVersion: 1, requestId: 'corr_auth', input: {} }),
      });
      expect(rejected.status).toBe(401);
    }
    const invalidSession = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers: {
        Cookie: 'echoo_ui_session=invalid-session',
        Origin: `http://127.0.0.1:${holder.server.port}`,
        'X-Echoo-CSRF': csrf,
      },
      body,
    });
    expect(invalidSession.status).toBe(401);
    const uiToken = cookie!.slice('echoo_ui_session='.length);
    const uiAsService = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/systemStatus',
      method: 'POST',
      headers: { Authorization: `Bearer ${uiToken}` },
      body: JSON.stringify({ contractVersion: 1, requestId: 'corr_ui_service', input: {} }),
    });
    expect(uiAsService.status).toBe(401);
    const service = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/systemStatus',
      method: 'POST',
      headers: { Authorization: `Bearer ${discovery.serviceToken}` },
      body: JSON.stringify({ contractVersion: 1, requestId: 'corr_service', input: {} }),
    });
    expect(service.status).toBe(200);
    const noApproval = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/generationApprove',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${discovery.serviceToken}`,
        'X-Echoo-Approval': 'service-token-is-not-human-proof',
      },
      body: JSON.stringify({ contractVersion: 1, requestId: 'corr_no_approval', input: {} }),
    });
    expect(noApproval.status).toBe(404);
  });

  it.each([
    '/../../package.json',
    '/..%2f..%2fpackage.json',
    '/%2e%2e%2fpackage.json',
    '/%252e%252e%252fpackage.json',
    '/..%5c..%5cpackage.json',
    '/C:%5cWindows%5cwin.ini',
    '/%5c%5cserver%5cshare%5cfile.js',
    '/%00.js',
    '/%E0%A4%A',
  ])('rejects unsafe static path %s', async (unsafePath) => {
    const holder = await studio();
    const response = await rawLoopbackRequest(holder.server, { path: unsafePath });
    expect([400, 404]).toContain(response.status);
    expect(response.body).not.toMatch(/package\.json|Windows|stateRoot|Echoo-studio/iu);
  });

  it('serves only allowlisted files and the single safe SPA index', async () => {
    const holder = await studio();
    expect((await rawLoopbackRequest(holder.server, { path: '/' })).status).toBe(200);
    expect((await rawLoopbackRequest(holder.server, { path: '/app.js' })).status).toBe(200);
    const spa = await rawLoopbackRequest(holder.server, { path: '/jobs/job_demo' });
    expect(spa.status).toBe(200);
    expect(spa.body).toContain('Echoo test UI');
    expect((await rawLoopbackRequest(holder.server, { path: '/folder/' })).status).toBe(404);
    expect((await rawLoopbackRequest(holder.server, { path: '/missing.js' })).status).toBe(404);
    expect((await rawLoopbackRequest(holder.server, { path: '/secret.txt' })).status).toBe(404);
    expect(
      (await rawLoopbackRequest(holder.server, { path: '/app.js', method: 'POST' })).status,
    ).toBe(405);
    const head = await rawLoopbackRequest(holder.server, { path: '/app.js', method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['x-content-type-options']).toBe('nosniff');
    expect(head.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(head.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('blocks a Windows junction or symlink escape beneath the web root', async () => {
    const holder = await studio();
    const outside = path.join(holder.root, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'leak.js'), 'private outside content', 'utf8');
    symlinkSync(outside, path.join(holder.webRoot, 'escape'), 'junction');
    const response = await rawLoopbackRequest(holder.server, { path: '/escape/leak.js' });
    expect(response.status).toBe(404);
    expect(response.body).not.toContain('private outside content');
  });

  it('distinguishes a second Studio instance from an unrelated port occupant', async () => {
    const first = await studio();
    const secondRoot = path.join(first.root, 'second-state');
    await expect(
      startStudio({ stateRoot: secondRoot, webRoot: first.webRoot, port: first.server.port }),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_ALREADY_RUNNING' });
    expect(existsSync(path.join(secondRoot, 'runtime', 'control-plane.discovery.json'))).toBe(
      false,
    );
    expect(existsSync(path.join(secondRoot, 'echoo-studio.sqlite'))).toBe(false);
    expect(existsSync(path.join(secondRoot, 'm02a-assets'))).toBe(false);

    const unrelated = http.createServer((_request, response) => response.end('not Echoo'));
    await new Promise<void>((resolve) => unrelated.listen(0, '127.0.0.1', resolve));
    const address = unrelated.address();
    if (!address || typeof address === 'string') throw new Error('No unrelated server address');
    try {
      await expect(
        startStudio({
          stateRoot: path.join(first.root, 'third-state'),
          webRoot: first.webRoot,
          port: address.port,
        }),
      ).rejects.toEqual(
        expect.objectContaining<Partial<ControlPlaneTransportError>>({
          code: 'CONTROL_PLANE_PORT_IN_USE',
        }),
      );
    } finally {
      await new Promise<void>((resolve) => unrelated.close(() => resolve()));
    }
  });

  it('refuses an oversized body by declared length and while streaming, before any application service runs', async () => {
    const holder = await studio();
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
    );
    const authorized = { Authorization: `Bearer ${discovery.serviceToken}` };

    const projectsList = async (): Promise<{ name: string }[]> => {
      const response = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/api/v1/projectsList',
        method: 'POST',
        headers: authorized,
        body: JSON.stringify({ contractVersion: 1, requestId: 'corr_list', input: {} }),
      });
      expect(response.status).toBe(200);
      return (JSON.parse(response.body) as { data: { name: string }[] }).data;
    };

    const before = await projectsList();

    // 1 MiB cap; each chunk is 100_000 bytes of a project name, so 12 chunks overshoot it.
    const chunk = 'y'.repeat(100_000);
    const marker = 'oversized-project-must-not-exist';

    for (const declareLength of [true, false]) {
      const response = await rawOversizedLoopbackRequest(holder.server, {
        path: '/__echoo/api/v1/projectsCreate',
        headers: authorized,
        chunk: `{"contractVersion":1,"requestId":"corr_big","input":{"name":"${marker}${chunk}`,
        repeat: 12,
        declareLength,
      });
      expect(response.status, `declareLength=${String(declareLength)}`).toBe(413);
      expect(
        (JSON.parse(response.body) as { error: { code: string } }).error.code,
        `declareLength=${String(declareLength)}`,
      ).toBe('REQUEST_TOO_LARGE');
    }

    const after = await projectsList();
    expect(after).toHaveLength(before.length);
    expect(after.some((project) => project.name.includes(marker))).toBe(false);
  });

  it('treats channel profile writes as mutations: missing CSRF and wrong Origin are both rejected', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;

    const project = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers: { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_profile_project',
        input: { name: 'Profile mutation project' },
      }),
    });
    expect(project.status).toBe(200);
    const projectId = (JSON.parse(project.body) as { data: { id: string } }).data.id;

    const createBody = (requestId: string, name: string) =>
      JSON.stringify({
        contractVersion: 1,
        requestId,
        input: { projectId, profileName: name },
      });

    // Negative control 1: a UI session without the CSRF header.
    const withoutCsrf = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocProfilesCreate',
      method: 'POST',
      headers: { Cookie: cookie!, Origin: origin },
      body: createBody('corr_profile_no_csrf', 'No CSRF'),
    });
    expect(withoutCsrf.status).toBe(403);
    expect((JSON.parse(withoutCsrf.body) as { error: { code: string } }).error.code).toBe(
      'CSRF_REJECTED',
    );

    // Negative control 2: a UI session presenting a foreign Origin.
    const wrongOrigin = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocProfilesCreate',
      method: 'POST',
      headers: { Cookie: cookie!, Origin: 'http://evil.example', 'X-Echoo-CSRF': csrf },
      body: createBody('corr_profile_bad_origin', 'Bad origin'),
    });
    expect(wrongOrigin.status).toBe(403);
    expect((JSON.parse(wrongOrigin.body) as { error: { code: string } }).error.code).toBe(
      'ORIGIN_REJECTED',
    );

    // The same checks must gate updates, not only creates.
    const updateWithoutCsrf = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocProfilesUpdate',
      method: 'POST',
      headers: { Cookie: cookie!, Origin: origin },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_profile_update_no_csrf',
        input: { profileId: 'koc_profile_missing', profileName: 'No CSRF' },
      }),
    });
    expect(updateWithoutCsrf.status).toBe(403);
    expect((JSON.parse(updateWithoutCsrf.body) as { error: { code: string } }).error.code).toBe(
      'CSRF_REJECTED',
    );

    // Positive control: the same request with both controls satisfied is accepted, so the
    // rejections above prove the gate rather than a broken route.
    const accepted = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocProfilesCreate',
      method: 'POST',
      headers: { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf },
      body: createBody('corr_profile_ok', 'Accepted profile'),
    });
    expect(accepted.status).toBe(200);
    expect((JSON.parse(accepted.body) as { data: { revision: number } }).data.revision).toBe(1);

    // Nothing was persisted by the rejected attempts.
    const list = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocProfilesList',
      method: 'POST',
      headers: { Cookie: cookie! },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_profile_list',
        input: { projectId },
      }),
    });
    expect(list.status).toBe(200);
    const names = (JSON.parse(list.body) as { data: { profileName: string }[] }).data.map(
      (profile) => profile.profileName,
    );
    expect(names).toEqual(['Accepted profile']);
  });

  it('treats every script write as a mutation: missing CSRF and wrong Origin are both rejected', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;
    const authorized = { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf };

    const call = (operation: string, input: unknown, headers: Record<string, string>) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });

    const project = await call('projectsCreate', { name: 'Script mutation project' }, authorized);
    const projectId = (JSON.parse(project.body) as { data: { id: string } }).data.id;
    const profile = await call(
      'kocProfilesCreate',
      { projectId, profileName: 'Script profile' },
      authorized,
    );
    const profileId = (JSON.parse(profile.body) as { data: { id: string } }).data.id;

    const scriptInput = {
      projectId,
      profileId,
      title: 'Gated script',
      brief: 'Brief',
      burnSubtitles: false,
      scenes: [{ order: 1, description: 'Only scene', durationSeconds: 5 }],
    };

    // Every new write operation must be gated, not just create.
    for (const [operation, input] of [
      ['kocScriptsCreate', scriptInput],
      [
        'kocScriptsUpdate',
        { scriptId: 'koc_script_missing', ...scriptInput, projectId: undefined },
      ],
      ['kocScriptsBuildWorkflow', { scriptId: 'koc_script_missing' }],
      [
        'kocScriptsEnqueue',
        { scriptId: 'koc_script_missing', clientRequestId: aClientRequestId() },
      ],
      // `preflightRun` writes a durable report row, so it is gated exactly like the others.
      ['preflightRun', { scriptId: 'koc_script_missing' }],
    ] as const) {
      const noCsrf = await call(operation, input, { Cookie: cookie!, Origin: origin });
      expect(noCsrf.status, `${operation} without CSRF`).toBe(403);
      expect((JSON.parse(noCsrf.body) as { error: { code: string } }).error.code).toBe(
        'CSRF_REJECTED',
      );

      const badOrigin = await call(operation, input, {
        Cookie: cookie!,
        Origin: 'http://evil.example',
        'X-Echoo-CSRF': csrf,
      });
      expect(badOrigin.status, `${operation} with a foreign Origin`).toBe(403);
      expect((JSON.parse(badOrigin.body) as { error: { code: string } }).error.code).toBe(
        'ORIGIN_REJECTED',
      );
    }

    // Positive control: with both controls satisfied the same create succeeds.
    const accepted = await call('kocScriptsCreate', scriptInput, authorized);
    expect(accepted.status).toBe(200);
    const scriptId = (JSON.parse(accepted.body) as { data: { id: string } }).data.id;

    // Enqueue is gated on preflight, so the positive control runs it first through the same
    // authorized path.
    const preflight = await call('preflightRun', { scriptId }, authorized);
    expect(preflight.status).toBe(200);
    expect((JSON.parse(preflight.body) as { data: { verdict: string } }).data.verdict).toBe(
      'ready',
    );

    const enqueued = await call(
      'kocScriptsEnqueue',
      { scriptId, clientRequestId: aClientRequestId() },
      authorized,
    );
    expect(enqueued.status).toBe(200);
    expect((JSON.parse(enqueued.body) as { data: { state: string } }).data.state).toBeDefined();

    // The two preflight reads need only the session cookie, proving the gate above is about
    // writes rather than about the whole preflight surface.
    for (const operation of ['preflightLatest', 'preflightList'] as const) {
      const read = await call(operation, { scriptId }, { Cookie: cookie! });
      expect(read.status, `${operation} as a read`).toBe(200);
    }

    // The rejected attempts persisted nothing beyond the one accepted script.
    const list = await call('kocScriptsList', { projectId }, { Cookie: cookie! });
    expect(list.status).toBe(200);
    expect(
      (JSON.parse(list.body) as { data: { title: string }[] }).data.map((item) => item.title),
    ).toEqual(['Gated script']);
  });

  it('treats every reference write as a mutation: missing CSRF and wrong Origin are both rejected', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;
    const authorized = { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf };

    const call = (operation: string, input: unknown, headers: Record<string, string>) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });

    const project = await call(
      'projectsCreate',
      { name: 'Reference mutation project' },
      authorized,
    );
    const projectId = (JSON.parse(project.body) as { data: { id: string } }).data.id;
    const profile = await call(
      'kocProfilesCreate',
      { projectId, profileName: 'Reference profile' },
      authorized,
    );
    const profileId = (JSON.parse(profile.body) as { data: { id: string } }).data.id;

    const createInput = {
      projectId,
      profileId,
      label: 'Gated reference',
      mimeType: 'image/png',
      bytesBase64: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'),
    };
    const updateInput = {
      referenceId: 'koc_reference_missing',
      profileId,
      label: 'Gated reference',
      kind: 'product',
      notes: '',
      orchestratorVisibility: 'private',
    };

    for (const [operation, input] of [
      ['kocReferencesCreate', createInput],
      ['kocReferencesUpdate', updateInput],
      [
        'kocReferencesArchive',
        { referenceId: 'koc_reference_missing', expectedRevision: 1, archived: true },
      ],
      ['kocReferencesDelete', { referenceId: 'koc_reference_missing' }],
    ] as const) {
      const noCsrf = await call(operation, input, { Cookie: cookie!, Origin: origin });
      expect(noCsrf.status, `${operation} without CSRF`).toBe(403);
      expect((JSON.parse(noCsrf.body) as { error: { code: string } }).error.code).toBe(
        'CSRF_REJECTED',
      );

      const badOrigin = await call(operation, input, {
        Cookie: cookie!,
        Origin: 'http://evil.example',
        'X-Echoo-CSRF': csrf,
      });
      expect(badOrigin.status, `${operation} with a foreign Origin`).toBe(403);
      expect((JSON.parse(badOrigin.body) as { error: { code: string } }).error.code).toBe(
        'ORIGIN_REJECTED',
      );
    }

    // Positive control: with both controls satisfied the create succeeds.
    const accepted = await call('kocReferencesCreate', createInput, authorized);
    expect(accepted.status).toBe(200);
    const reference = (
      JSON.parse(accepted.body) as {
        data: { id: string; orchestratorVisibility: string };
      }
    ).data;
    expect(reference.orchestratorVisibility).toBe('private');

    const deleted = await call('kocReferencesDelete', { referenceId: reference.id }, authorized);
    expect(deleted.status).toBe(200);

    // Nothing the rejected attempts sent was persisted.
    const list = await call('kocReferencesList', { projectId }, { Cookie: cookie! });
    expect(list.status).toBe(200);
    expect((JSON.parse(list.body) as { data: unknown[] }).data).toEqual([]);
  });

  it('streams reference bytes on the UI-only route with the same session, Origin, and CSRF gates', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;
    const authorized = { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf };
    const call = (operation: string, input: unknown) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers: authorized,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });
    const project = await call('projectsCreate', { name: 'Binary upload project' });
    const projectId = (JSON.parse(project.body) as { data: { id: string } }).data.id;
    const profile = await call('kocProfilesCreate', {
      projectId,
      profileName: 'Binary upload profile',
    });
    const profileId = (JSON.parse(profile.body) as { data: { id: string } }).data.id;
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const metadata = {
      'X-Echoo-Request-Id': 'corr_binary_upload',
      'X-Echoo-Project-Id': encodeURIComponent(projectId),
      'X-Echoo-Profile-Id': encodeURIComponent(profileId),
      'X-Echoo-Reference-Label': encodeURIComponent('Exact face'),
      'X-Echoo-Reference-Kind': encodeURIComponent('face'),
      'X-Echoo-Reference-Notes': encodeURIComponent('Binary, not base64 JSON'),
      'X-Echoo-Reference-Visibility': encodeURIComponent('private'),
      'Content-Type': 'image/png',
    };
    const rejected = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocReferencesUpload',
      method: 'POST',
      headers: { Cookie: cookie!, Origin: origin, ...metadata },
      body: png,
    });
    expect(rejected.status).toBe(403);
    expect((JSON.parse(rejected.body) as { error: { code: string } }).error.code).toBe(
      'CSRF_REJECTED',
    );
    const accepted = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/kocReferencesUpload',
      method: 'POST',
      headers: { ...authorized, ...metadata },
      body: png,
    });
    expect(accepted.status).toBe(200);
    expect(
      (JSON.parse(accepted.body) as { data: { label: string; sizeBytes: number } }).data,
    ).toMatchObject({
      label: 'Exact face',
      sizeBytes: png.byteLength,
    });
  });

  it('carries realistic 3 MB Studio images through the bounded binary upload routes', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;
    const authorized = { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf };
    const call = (operation: string, input: unknown) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers: authorized,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });
    const workspace = await call('studioWorkspacesCreate', {
      name: 'Realistic media workspace',
      description: '',
      providerLink: null,
    });
    const projectId = (JSON.parse(workspace.body) as { data: { projectId: string } }).data
      .projectId;
    const image = Buffer.alloc(3 * 1024 * 1024);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(image);
    const common = {
      ...authorized,
      'X-Echoo-Request-Id': 'corr_studio_binary',
      'X-Echoo-Project-Id': encodeURIComponent(projectId),
      'Content-Type': 'image/png',
    };
    const character = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioCharacterUpload',
      method: 'POST',
      headers: {
        ...common,
        'X-Echoo-Name': encodeURIComponent('Tiểu Hoa'),
        'X-Echoo-Invariant-Traits': encodeURIComponent('Tóc đen, mắt nâu'),
      },
      body: image,
    });
    expect(character.status).toBe(200);
    const characterData = (
      JSON.parse(character.body) as {
        data: { canonicalReferenceId: string };
      }
    ).data;
    expect(characterData.canonicalReferenceId).toMatch(/^koc_reference_/u);

    const library = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/studioProjectLibraryUploadBinary',
      method: 'POST',
      headers: {
        ...common,
        'X-Echoo-Request-Id': 'corr_studio_library_binary',
        'X-Echoo-Label': encodeURIComponent('Sản phẩm thật'),
        'X-Echoo-Kind': encodeURIComponent('product'),
        'X-Echoo-Source-Name': encodeURIComponent('Product Owner'),
      },
      body: image,
    });
    expect(library.status).toBe(200);
    expect(
      (JSON.parse(library.body) as { data: { sizeBytes: number; referenceId: string } }).data,
    ).toMatchObject({ sizeBytes: image.byteLength });

    const rendered = await rawLoopbackRequest(holder.server, {
      path: `/__echoo/ui/references/${encodeURIComponent(characterData.canonicalReferenceId)}`,
      headers: { Cookie: cookie! },
    });
    expect(rendered.status).toBe(200);
    expect(rendered.headers['content-length']).toBe(String(image.byteLength));
    expect(rendered.headers['content-type']).toBe('image/png');
  });

  /**
   * AC 5 and AC 8. The decision route is the only place in the product where a human authorizes a
   * consequential action, so its principal rule is a transport property, not a convention: a bearer
   * credential — which is exactly what the MCP adapter holds — is refused before the body is read.
   */
  it('refuses the service principal on the decision route and accepts only the browser one', async () => {
    const presence = new RecordingPresenceChannel();
    const holder = await studio({ presenceChannel: presence });
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
    );
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${holder.server.port}`;
    const authorized = { Cookie: cookie!, Origin: origin, 'X-Echoo-CSRF': csrf };

    const decision = (operation: string, input: unknown, headers: Record<string, string>) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/decision/v1/${operation}`,
        method: 'POST',
        headers,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });
    const api = (operation: string, input: unknown, headers: Record<string, string>) =>
      rawLoopbackRequest(holder.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });

    // Prepare a real request through the ordinary surface, which the service principal may use.
    const project = await api('projectsCreate', { name: 'Decision project' }, authorized);
    const projectId = (JSON.parse(project.body) as { data: { id: string } }).data.id;
    const profile = await api(
      'kocProfilesCreate',
      { projectId, profileName: 'Decision profile', speakingVoice: 'Warm' },
      authorized,
    );
    const profileId = (JSON.parse(profile.body) as { data: { id: string } }).data.id;
    const script = await api(
      'kocScriptsCreate',
      {
        projectId,
        profileId,
        title: 'Decision script',
        brief: 'Brief',
        burnSubtitles: false,
        scenes: [{ order: 1, description: 'Only scene', durationSeconds: 5 }],
      },
      authorized,
    );
    const scriptId = (JSON.parse(script.body) as { data: { id: string } }).data.id;
    const preflight = await api('preflightRun', { scriptId }, authorized);
    const report = (
      JSON.parse(preflight.body) as {
        data: { id: string; estimatedCredits: number; requiredCapabilities: string[] };
      }
    ).data;

    const prepareInput = {
      scriptId,
      kind: 'paid_generation',
      summary: {
        scriptRevision: 1,
        profileRevision: 1,
        sceneCount: 1,
        referenceCount: 0,
        capabilityCount: report.requiredCapabilities.length,
        estimatedCredits: report.estimatedCredits,
        preflightVerdict: 'ready',
        preflightReportId: report.id,
      },
    };

    // Preparing with the service credential is explicitly permitted: an orchestrator may prepare a
    // consequential action. This is the positive control for the refusal that follows.
    const preparedByService = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/approvalsPrepare',
      method: 'POST',
      headers: { Authorization: `Bearer ${discovery.serviceToken}` },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_service_prepare',
        input: prepareInput,
      }),
    });
    expect(preparedByService.status, preparedByService.body).toBe(200);
    const requestId = (JSON.parse(preparedByService.body) as { data: { id: string } }).data.id;

    // AC 5 negative control: the same credential cannot decide, list, or read a decision.
    for (const [operation, input] of [
      ['approvalsDecide', { requestId, expectedRevision: 1, decision: 'approve' }],
      ['approvalsList', {}],
      ['approvalsGet', { requestId }],
    ] as const) {
      const refused = await decision(operation, input, {
        Authorization: `Bearer ${discovery.serviceToken}`,
        Origin: origin,
        'X-Echoo-CSRF': csrf,
        Cookie: cookie!,
      });
      expect(refused.status, `${operation} with a service credential`).toBe(403);
      expect((JSON.parse(refused.body) as { error: { code: string } }).error.code).toBe(
        'APPROVAL_PRINCIPAL_REJECTED',
      );
    }

    // Nothing was decided by any of those attempts.
    const stillPending = await decision('approvalsGet', { requestId }, authorized);
    expect(stillPending.status).toBe(200);
    expect(
      (JSON.parse(stillPending.body) as { data: { request: { state: string } } }).data.request
        .state,
    ).toBe('pending');

    // AC 8: every decision operation is Origin- and CSRF-gated, reads included.
    for (const [operation, input] of [
      ['approvalsList', {}],
      ['approvalsGet', { requestId }],
      ['approvalsDecide', { requestId, expectedRevision: 1, decision: 'approve' }],
    ] as const) {
      const noCsrf = await decision(operation, input, { Cookie: cookie!, Origin: origin });
      expect(noCsrf.status, `${operation} without CSRF`).toBe(403);
      expect((JSON.parse(noCsrf.body) as { error: { code: string } }).error.code).toBe(
        'CSRF_REJECTED',
      );

      const badOrigin = await decision(operation, input, {
        Cookie: cookie!,
        Origin: 'http://evil.example',
        'X-Echoo-CSRF': csrf,
      });
      expect(badOrigin.status, `${operation} with a foreign Origin`).toBe(403);
      expect((JSON.parse(badOrigin.body) as { error: { code: string } }).error.code).toBe(
        'ORIGIN_REJECTED',
      );

      const noSession = await decision(operation, input, {
        Origin: origin,
        'X-Echoo-CSRF': csrf,
      });
      expect(noSession.status, `${operation} without a UI session`).toBe(401);
    }

    /**
     * M03F AC 2, at the transport, and the most important assertion in this file.
     *
     * `authorized` is a complete Studio browser principal: the session cookie, the exact Origin,
     * and the correct CSRF token. Until M03F that was enough to approve, which meant anything
     * running inside the Studio page could approve — including a browser-driving agent. It is now
     * refused with its own code, distinct from every transport refusal above it.
     */
    const withoutPresence = await decision(
      'approvalsDecide',
      { requestId, expectedRevision: 1, decision: 'approve', note: 'Looks right' },
      authorized,
    );
    expect(withoutPresence.status, 'a session alone must not approve').toBe(400);
    expect((JSON.parse(withoutPresence.body) as { error: { code: string } }).error.code).toBe(
      'HUMAN_PRESENCE_PROOF_REQUIRED',
    );
    expect(
      (
        JSON.parse((await decision('approvalsGet', { requestId }, authorized)).body) as {
          data: { request: { state: string } };
        }
      ).data.request.state,
      'the refused attempt decided nothing',
    ).toBe('pending');

    // Requesting a proof *is* something the browser principal may do — and it is all it may do.
    const challenged = await decision(
      'presenceChallengeCreate',
      {
        purpose: 'approval_decision',
        subjectId: requestId,
        subjectRevision: 1,
        decision: 'approve',
      },
      authorized,
    );
    expect(challenged.status, challenged.body).toBe(200);
    const challenge = (
      JSON.parse(challenged.body) as {
        data: { proofId: string; snapshotDigest: string; nonce: string };
      }
    ).data;
    // The response the browser got carries no code, and neither does any header on it.
    expect(challenged.body).not.toContain(presence.codeFor(challenge.proofId));

    // AC 5 and M03F AC 2 positive control: the same caller, plus a code that reached it only over
    // the out-of-band channel, decides successfully.
    const approved = await decision(
      'approvalsDecide',
      {
        requestId,
        expectedRevision: 1,
        decision: 'approve',
        note: 'Looks right',
        presence: { proofId: challenge.proofId, code: presence.codeFor(challenge.proofId) },
      },
      authorized,
    );
    expect(approved.status, approved.body).toBe(200);
    expect((JSON.parse(approved.body) as { data: { state: string } }).data.state).toBe('approved');

    // The decision surface is not reachable through the ordinary API route either.
    const wrongRoute = await api('approvalsDecide', { requestId }, authorized);
    expect(wrongRoute.status, 'deciding is not an ordinary control-plane operation').toBe(404);
  });

  it('still accepts a body below the cap so the limit is not simply refusing everything', async () => {
    const holder = await studio();
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
    );
    const response = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers: { Authorization: `Bearer ${discovery.serviceToken}` },
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_under_cap',
        input: { name: `under-cap-${'z'.repeat(100)}` },
      }),
    });
    expect(response.status).toBe(200);
    expect((JSON.parse(response.body) as { ok: boolean }).ok).toBe(true);
  });

  it('keeps project paths and Explorer actions on the browser-only local route', async () => {
    const holder = await studio();
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
    );
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const uiHeaders = {
      Cookie: cookie!,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    const created = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_project_storage_create',
        input: { name: 'Local storage route' },
      }),
    });
    const projectId = (JSON.parse(created.body) as { data: { id: string } }).data.id;
    const localGet = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/get',
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ projectId }),
    });
    expect(localGet.status).toBe(200);
    expect(JSON.parse(localGet.body)).toMatchObject({
      contractVersion: 1,
      data: { projectId, mediaOutputFolder: null },
    });

    const serviceRejected = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/get',
      method: 'POST',
      headers: { Authorization: `Bearer ${discovery.serviceToken}` },
      body: JSON.stringify({ projectId }),
    });
    expect(serviceRejected.status).toBe(403);

    const backfillPreview = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/export-existing/preview',
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ projectId }),
    });
    expect(backfillPreview.status).toBe(200);
    expect(JSON.parse(backfillPreview.body)).toMatchObject({
      data: { eligible: 0, willQueue: 0 },
    });
    expect(backfillPreview.body).not.toMatch(/[A-Z]:\\|destinationFolder|mediaOutputFolder/u);
    const backfillBearerRejected = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/export-existing/run',
      method: 'POST',
      headers: { Authorization: `Bearer ${discovery.serviceToken}` },
      body: JSON.stringify({ projectId, expectedRevision: 1 }),
    });
    expect(backfillBearerRejected.status).toBe(403);

    const clientPathRejected = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/open-file',
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({ path: 'C:\\client-supplied.png' }),
    });
    expect(clientPathRejected.status).toBeGreaterThanOrEqual(400);
  });

  it('runs one guarded native folder picker at a time without spawning PowerShell in tests', async () => {
    let completeFirst: ((value: { exitCode: number; stdout: string }) => void) | undefined;
    let firstLaunched: (() => void) | undefined;
    const launched = new Promise<void>((resolve) => {
      firstLaunched = resolve;
    });
    const launcher = vi.fn<ProjectFolderPickerLauncher>(async () => {
      if (launcher.mock.calls.length === 1) {
        firstLaunched?.();
        return new Promise((resolve) => {
          completeFirst = resolve;
        });
      }
      if (launcher.mock.calls.length === 2) return { exitCode: 0, stdout: '' };
      throw new Error('test picker failure');
    });
    const holder = await studio({ folderPickerLauncher: launcher });
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const uiHeaders = {
      Cookie: cookie!,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    const created = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'corr_picker_project',
        input: { name: 'Picker project' },
      }),
    });
    const projectId = (JSON.parse(created.body) as { data: { id: string } }).data.id;
    const saved = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/set',
      method: 'POST',
      headers: uiHeaders,
      body: JSON.stringify({
        projectId,
        mediaOutputFolder: 'D:\\Media\\Saved',
        autoExportGeneratedMedia: true,
        expectedRevision: 1,
      }),
    });
    expect(saved.status, saved.body).toBe(200);
    const projectPick = () =>
      rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/project-storage/pick-folder',
        method: 'POST',
        headers: uiHeaders,
        body: JSON.stringify({ projectId }),
      });
    const systemPick = () =>
      rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/system-settings/pick-folder',
        method: 'POST',
        headers: uiHeaders,
        body: JSON.stringify({}),
      });

    const first = projectPick();
    await launched;
    const busy = await systemPick();
    expect(busy.status).toBe(200);
    expect(JSON.parse(busy.body)).toMatchObject({
      data: { status: 'failed', reason: 'picker_busy' },
    });
    expect(launcher).toHaveBeenCalledTimes(1);
    expect(launcher).toHaveBeenCalledWith([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      expect.stringMatching(/select-folder\.ps1$/u),
      '-InitialDirectory',
      'D:\\Media\\Saved',
    ]);
    completeFirst?.({ exitCode: 0, stdout: 'D:\\Phim\\Tết\n' });
    expect(JSON.parse((await first).body)).toMatchObject({
      data: { status: 'selected', path: 'D:\\Phim\\Tết' },
    });
    expect(JSON.parse((await systemPick()).body)).toMatchObject({ data: { status: 'cancelled' } });
    expect(launcher).toHaveBeenNthCalledWith(2, [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      expect.stringMatching(/select-folder\.ps1$/u),
    ]);
    expect(JSON.parse((await projectPick()).body)).toMatchObject({
      data: { status: 'failed', reason: 'picker_failed' },
    });
    expect(launcher).toHaveBeenCalledTimes(3);

    for (const headers of [
      {},
      { Cookie: cookie!, Origin: `http://127.0.0.1:${holder.server.port}` },
      { Cookie: cookie!, 'X-Echoo-CSRF': csrf },
      { Authorization: 'Bearer mcp-shaped-service-token' },
    ]) {
      const refused = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/project-storage/pick-folder',
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId }),
      });
      expect(refused.status).toBe(403);
    }
    expect(launcher).toHaveBeenCalledTimes(3);
  });

  it('guards every system-settings operation and refuses malformed complete replacements', async () => {
    const launcher = vi.fn<ProjectFolderPickerLauncher>(async () => ({
      exitCode: 0,
      stdout: '',
    }));
    const accessed = vi.fn();
    const holder = await studio({
      folderPickerLauncher: launcher,
      systemSettingsAccessForTesting: accessed,
    });
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(holder.server.discoveryPath, 'utf8')) as unknown,
    );
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const validHeaders = {
      Cookie: cookie!,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    for (const operation of ['get', 'set', 'pick-folder']) {
      for (const headers of [
        {},
        { Cookie: cookie!, 'X-Echoo-CSRF': csrf },
        { Cookie: cookie!, Origin: `http://127.0.0.1:${holder.server.port}` },
        { ...validHeaders, Authorization: `Bearer ${discovery.serviceToken}` },
      ]) {
        const refused = await rawLoopbackRequest(holder.server, {
          path: `/__echoo/local/v1/system-settings/${operation}`,
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        });
        expect(refused.status).toBe(403);
      }
    }
    expect(accessed).not.toHaveBeenCalled();
    expect(launcher).not.toHaveBeenCalled();

    const fresh = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/system-settings/get',
      method: 'POST',
      headers: validHeaders,
      body: JSON.stringify({}),
    });
    expect(fresh.status, fresh.body).toBe(200);
    expect(accessed).toHaveBeenCalledWith('get');
    expect(JSON.parse(fresh.body)).toMatchObject({
      data: {
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: null,
        revision: 1,
        presence: { required: true, revision: 1 },
      },
    });

    for (const body of [
      { providerLibraryReconEnabled: true, expectedRevision: 1 },
      {
        providerLibraryReconEnabled: 1,
        defaultMediaOutputParent: null,
        expectedRevision: 1,
      },
    ]) {
      const refused = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/system-settings/set',
        method: 'POST',
        headers: validHeaders,
        body: JSON.stringify(body),
      });
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    }

    const saved = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/system-settings/set',
      method: 'POST',
      headers: validHeaders,
      body: JSON.stringify({
        providerLibraryReconEnabled: true,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: 'D:\\Media',
        expectedRevision: 1,
      }),
    });
    expect(saved.status, saved.body).toBe(200);
    expect(JSON.parse(saved.body)).toMatchObject({
      data: {
        providerLibraryReconEnabled: true,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: 'D:\\Media',
        revision: 2,
      },
    });
    const stale = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/system-settings/set',
      method: 'POST',
      headers: validHeaders,
      body: JSON.stringify({
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: null,
        expectedRevision: 1,
      }),
    });
    expect(stale.status).toBe(400);
    expect(JSON.parse(stale.body)).toMatchObject({
      error: { code: 'SYSTEM_SETTINGS_REVISION_CONFLICT' },
    });
  });

  it('applies the same data-root folder refusal to pasted and picked paths', async () => {
    const selected: string[] = [];
    const picker = vi.fn<ProjectFolderPickerLauncher>(async () => ({
      exitCode: 0,
      stdout: `${selected.shift() ?? ''}\n`,
    }));
    const holder = await studio({ folderPickerLauncher: picker });
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const headers = {
      Cookie: cookie!,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    const created = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers,
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'data_root_picker_project',
        input: { name: 'Data root picker project' },
      }),
    });
    const projectId = (JSON.parse(created.body) as { data: { id: string } }).data.id;
    const root = holder.stateRoot.replaceAll('/', '\\');
    const refused = [
      root,
      `${root}\\Exports`,
      `${root}\\m01-assets\\abc`,
      root.toUpperCase(),
      `${root}\\`,
    ];
    selected.push(...refused);
    for (const candidate of refused) {
      const saved = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/project-storage/set',
        method: 'POST',
        headers,
        body: JSON.stringify({
          projectId,
          mediaOutputFolder: candidate,
          autoExportGeneratedMedia: true,
          expectedRevision: 1,
        }),
      });
      expect(saved.status).toBe(400);
      expect(JSON.parse(saved.body)).toMatchObject({ error: { code: 'path_inside_data_root' } });
      const picked = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/project-storage/pick-folder',
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId }),
      });
      expect(JSON.parse(picked.body)).toMatchObject({
        data: { status: 'failed', reason: 'path_inside_data_root' },
      });
    }
    expect(picker.mock.calls[0]).not.toContain('-InitialDirectory');
    const sibling = `${root}-backup`;
    const allowed = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/set',
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectId,
        mediaOutputFolder: sibling,
        autoExportGeneratedMedia: true,
        expectedRevision: 1,
      }),
    });
    expect(allowed.status, allowed.body).toBe(200);
    expect(sibling.startsWith(root)).toBe(true); // Negative control: a prefix check would reject it.
  });

  it('uses one parent validator for system and project settings, including data-root links', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const headers = {
      Cookie: cookie!,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    const created = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers,
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'system_settings_validation_project',
        input: { name: 'Validation project' },
      }),
    });
    const projectId = (JSON.parse(created.body) as { data: { id: string } }).data.id;
    const root = holder.stateRoot.replaceAll('/', '\\');
    const candidates: Array<[string, string]> = [
      ['relative\\folder', 'path_not_absolute'],
      ['\\\\server\\share', 'path_unc_refused'],
      ['\\\\?\\C:\\Media', 'path_namespace_refused'],
      [root, 'path_inside_data_root'],
      [`${root}\\x`, 'path_inside_data_root'],
      [`${root}\\..hidden`, 'path_inside_data_root'],
    ];
    const junction = path.join(holder.root, 'state-link');
    try {
      symlinkSync(holder.stateRoot, junction, 'junction');
      candidates.push([junction.replaceAll('/', '\\'), 'path_inside_data_root']);
    } catch {
      // Junction creation may be unavailable on a constrained Windows runner.
    }

    for (const [candidate, expectedCode] of candidates) {
      const project = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/project-storage/set',
        method: 'POST',
        headers,
        body: JSON.stringify({
          projectId,
          mediaOutputFolder: candidate,
          autoExportGeneratedMedia: true,
          expectedRevision: 1,
        }),
      });
      const system = await rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/system-settings/set',
        method: 'POST',
        headers,
        body: JSON.stringify({
          providerLibraryReconEnabled: false,
          maxConcurrentJobs: 1,
          maxInFlightCredits: 100000,
          liveLaunchStaggerMs: 500,
          defaultMediaOutputParent: candidate,
          expectedRevision: 1,
        }),
      });
      expect(JSON.parse(project.body)).toMatchObject({ error: { code: expectedCode } });
      expect(JSON.parse(system.body)).toMatchObject({ error: { code: expectedCode } });
    }

    const sibling = `${root}-backup`;
    const systemAllowed = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/system-settings/set',
      method: 'POST',
      headers,
      body: JSON.stringify({
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: sibling,
        expectedRevision: 1,
      }),
    });
    const projectAllowed = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/set',
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectId,
        mediaOutputFolder: sibling,
        autoExportGeneratedMedia: true,
        expectedRevision: 1,
      }),
    });
    expect(systemAllowed.status, systemAllowed.body).toBe(200);
    expect(projectAllowed.status, projectAllowed.body).toBe(200);
  });

  it('returns a read-only project folder suggestion and never creates it', async () => {
    const holder = await studio();
    const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0];
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const headers = {
      Cookie: cookie!,
      Origin: `http://127.0.0.1:${holder.server.port}`,
      'X-Echoo-CSRF': csrf,
    };
    const created = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/api/v1/projectsCreate',
      method: 'POST',
      headers,
      body: JSON.stringify({
        contractVersion: 1,
        requestId: 'suggestion_project',
        input: { name: 'KOC AI' },
      }),
    });
    const projectId = (JSON.parse(created.body) as { data: { id: string } }).data.id;
    const suggest = () =>
      rawLoopbackRequest(holder.server, {
        path: '/__echoo/local/v1/project-storage/suggest-folder',
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId }),
      });
    expect(JSON.parse((await suggest()).body)).toMatchObject({ data: { suggestion: null } });

    const parent = path.join(holder.root, `output-${projectId}`).replaceAll('/', '\\');
    const configured = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/system-settings/set',
      method: 'POST',
      headers,
      body: JSON.stringify({
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: parent,
        expectedRevision: 1,
      }),
    });
    expect(configured.status, configured.body).toBe(200);
    const expected = `${parent}\\KOC AI`;
    expect(existsSync(expected)).toBe(false);
    expect(JSON.parse((await suggest()).body)).toMatchObject({
      data: { suggestion: expected },
    });
    expect(existsSync(expected)).toBe(false);

    const saved = await rawLoopbackRequest(holder.server, {
      path: '/__echoo/local/v1/project-storage/set',
      method: 'POST',
      headers,
      body: JSON.stringify({
        projectId,
        mediaOutputFolder: 'D:\\Saved',
        autoExportGeneratedMedia: true,
        expectedRevision: 1,
      }),
    });
    expect(saved.status, saved.body).toBe(200);
    expect(JSON.parse((await suggest()).body)).toMatchObject({ data: { suggestion: null } });
  });
});
