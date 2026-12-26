import { afterEach, expect, it } from 'vitest';
import { temporaryStudio, rawLoopbackRequest, type TestStudio } from '../helpers/studio';
import { startStudio } from '../../apps/control-plane/src/studio';

let holder: TestStudio | undefined;
const fixtureRuntimeAcl = { establishAndVerify: () => undefined };
afterEach(async () => {
  await holder?.cleanup();
  holder = undefined;
});
it('Studio request/get/cancel/settings use the authenticated browser route and never the service route', async () => {
  holder = await temporaryStudio(0, { runtimeAcl: fixtureRuntimeAcl });
  const session = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
  const headers = {
    Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
    Origin: `http://127.0.0.1:${holder.server.port}`,
    'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
  };
  const call = (operation: string, input: unknown, supplied: Record<string, string> = headers) =>
    rawLoopbackRequest(holder!.server, {
      path: `/__echoo/local/v1/prompt-assist/${operation}`,
      method: 'POST',
      headers: supplied,
      body: JSON.stringify(input),
    });
  const denied = await call(
    'settings-get',
    {},
    { ...headers, Authorization: 'Bearer test-service-principal' },
  );
  expect(denied.status).toBe(403);
  expect(JSON.parse(denied.body)).toMatchObject({
    error: { code: 'LOCAL_ACTION_PRINCIPAL_REJECTED' },
  });
  const settings = await call('settings-set', {
    skillsFolder: 'D:\\Skills',
    agyPath: 'C:\\test\\agy.exe',
  });
  expect(JSON.parse(settings.body)).toMatchObject({
    ok: true,
    data: { skillsFolder: 'D:\\Skills' },
  });
  const requested = await call('request', {
    projectId: 'project_missing',
    contentId: 'content_missing',
    shotId: 'shot_missing',
    preset: 'film',
    note: '',
    currentPrompt: 'Tiểu Hoa',
    attachedReferenceKeys: [],
    target: {
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      targetKind: 'shot_video',
      aspectRatio: '9:16',
      generationDuration: '8s',
    },
  });
  expect(requested.status).toBe(200);
  const id = (JSON.parse(requested.body) as { data: { id: string } }).data.id;
  expect(id).toMatch(/^assist_/u);
  const got = await call('get', { id });
  expect(got.status).toBe(200);
  expect((JSON.parse(got.body) as { data: { id: string } }).data.id).toBe(id);
  expect((await call('cancel', { id })).status).toBe(200);
  const recovered = await call('latest', {
    projectId: 'project_missing',
    contentId: 'content_missing',
    shotId: 'shot_missing',
  });
  expect(JSON.parse(recovered.body)).toMatchObject({ ok: true, data: { id } });
  expect((await call('preset-get', { projectId: 'project_missing' })).status).toBe(200);
  await holder.server.close();
  const restarted = await startStudio({
    stateRoot: holder.stateRoot,
    webRoot: holder.webRoot,
    port: 0,
    runtimeAcl: fixtureRuntimeAcl,
  });
  try {
    const fresh = await rawLoopbackRequest(restarted, { path: '/__echoo/ui/session' });
    const loaded = await rawLoopbackRequest(restarted, {
      path: '/__echoo/local/v1/prompt-assist/settings-get',
      method: 'POST',
      body: '{}',
      headers: {
        Cookie: fresh.headers['set-cookie']![0]!.split(';', 1)[0]!,
        Origin: `http://127.0.0.1:${restarted.port}`,
        'X-Echoo-CSRF': (JSON.parse(fresh.body) as { csrfToken: string }).csrfToken,
      },
    });
    const restored = await rawLoopbackRequest(restarted, {
      path: '/__echoo/local/v1/prompt-assist/latest',
      method: 'POST',
      body: JSON.stringify({
        projectId: 'project_missing',
        contentId: 'content_missing',
        shotId: 'shot_missing',
      }),
      headers: {
        Cookie: fresh.headers['set-cookie']![0]!.split(';', 1)[0]!,
        Origin: 'http://127.0.0.1:' + String(restarted.port),
        'X-Echoo-CSRF': (JSON.parse(fresh.body) as { csrfToken: string }).csrfToken,
      },
    });
    expect(JSON.parse(restored.body)).toMatchObject({ ok: true, data: { id } });
    expect(loaded.status).toBe(200);
    expect(JSON.parse(loaded.body)).toMatchObject({
      data: { skillsFolder: 'D:\\Skills', agyPath: 'C:\\test\\agy.exe' },
    });
  } finally {
    await restarted.close();
  }
}, 30_000);
