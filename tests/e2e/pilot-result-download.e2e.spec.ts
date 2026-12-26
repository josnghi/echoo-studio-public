import { test, expect, type Browser, type Page, type Locator } from '@playwright/test';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import type { ResultRecoveryTarget } from '../../packages/contracts/src/result-recovery';

const target: ResultRecoveryTarget = {
  jobId: 'download_job',
  providerExecutionId: 'execution',
  project: {
    projectId: 'project',
    providerId: 'google_flow',
    providerProjectId: 'fixture',
    providerProjectUrl: 'https://flow.google.com/project/fixture',
    providerLinkRevision: 1,
  },
  candidates: [{ ordinal: 1, providerResultId: 'fe_id_original' }],
  intent: {
    contractVersion: 1,
    jobId: 'download_job',
    intentDigest: 'a'.repeat(64),
    prompt: 'Synthetic',
    settings: {
      mediaType: 'video',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      resolution: '720p',
      duration: '8s',
      batchCount: 1,
    },
    references: [],
    outputDelivery: 'provider_original',
    authorizedCreditBudget: 24,
    createdAt: '2026-11-16T00:00:00Z',
  },
};
function mp4() {
  const b = Buffer.alloc(116);
  b.writeUInt32BE(24, 0);
  b.write('ftypmp42', 4);
  b.writeUInt32BE(92, 24);
  b.write('tkhd', 28);
  b.writeUInt32BE(720 * 65536, 108);
  b.writeUInt32BE(1280 * 65536, 112);
  return b;
}
function session(browser: Browser, extraTrigger = false) {
  const instance = new AttachedChromeSession(target.project.providerProjectUrl, 9223, undefined, {
    cdpBroker: { acquire: async () => ({ browser, release: async () => undefined }) },
  });
  const seams = instance as unknown as {
    navigateOwnedTab(page: Page): Promise<void>;
    waitForColdComposer(page: Page): Promise<{ field: Locator }>;
    recordSurfaceEvidence(page: Page, outcome: string, before: boolean): Promise<void>;
  };
  seams.navigateOwnedTab = async (page) => {
    await page.setContent(`<style>flow-video-tile{display:block;width:100px;height:100px}</style>
      <textarea></textarea><button id="create" onclick="window.createCalls++">Create</button>
      <div data-tile-id="fe_id_original"><flow-video-tile><button aria-label="More options" id="more">more_vert</button>
      ${extraTrigger ? '<button aria-label="More options">more_vert</button>' : ''}</flow-video-tile></div><div id="menu"></div>
      <script>window.createCalls=0;more.onclick=()=>{setTimeout(()=>{menu.innerHTML='<button role="menuitem" id="dl">download Download</button>';dl.onclick=()=>{
      menu.innerHTML='<button role="menuitem" id="original">720p Original size</button><button role="menuitem" id="upscale">4K Upscaled · 50 credits</button>';
      original.onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([new Uint8Array(${JSON.stringify([...mp4()])})],{type:'video/mp4'}));a.download='original.mp4';a.click()};
      upscale.onclick=()=>{window.createCalls++};};},150);};</script>`);
  };
  seams.waitForColdComposer = async (page) => ({
    field: page.locator('textarea'),
  });
  const evidence: unknown[][] = [];
  seams.recordSurfaceEvidence = async (...args) => {
    evidence.push(args);
  };
  let createCalls = 0;
  instance.runGeneration = async () => {
    createCalls++;
    throw new Error('Create must not run');
  };
  return {
    instance,
    evidence,
    get createCalls() {
      return createCalls;
    },
  };
}
test('downloads the attributed original through its menu without Create or an upscale', async ({
  browser,
}) => {
  await browser.newContext({ acceptDownloads: true });
  const h = session(browser);
  const output = await h.instance.recoverResult(target);
  expect(output).toHaveLength(1);
  expect(Buffer.from(output[0]!.bytes)).toEqual(mp4());
  expect(output[0]).toMatchObject({ providerResultId: 'fe_id_original', mimeType: 'video/mp4' });
  expect(h.createCalls).toBe(0);
});
test('returns the exact failed branch and captures surface evidence when More is ambiguous', async ({
  browser,
}) => {
  await browser.newContext({ acceptDownloads: true });
  const h = session(browser, true);
  await expect(h.instance.recoverResult(target)).rejects.toThrow(
    'download_unavailable:trigger_count=2',
  );
  expect(h.evidence).toContainEqual([expect.anything(), 'unresolved', false]);
  expect(h.createCalls).toBe(0);
});
