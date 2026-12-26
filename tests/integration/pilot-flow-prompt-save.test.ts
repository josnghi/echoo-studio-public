import { expect, it } from 'vitest';
import { commandFixture } from '../helpers/editor-commands';

it.each(['google_flow', 'other_provider'])(
  'normalizes only saved Flow newline runs: %s',
  async (providerId) => {
    const h = await commandFixture();
    const prompt = '  Tiểu Hoa\tđi  dạo\r\n\nYêu cầu: giữ dấu.\n\r\nTránh: chữ.  ';
    const expected =
      providerId === 'google_flow' ? '  Tiểu Hoa\tđi  dạo Yêu cầu: giữ dấu. Tránh: chữ.  ' : prompt;
    try {
      const promptSource = {
        kind: 'ai_assist',
        jobId: 'assist_' + '1'.repeat(32),
        packageDigest: 'a'.repeat(64),
        selectedAt: '2026-12-01T00:00:00.000Z',
        edited: true,
      };
      const configuration = {
        providerId,
        model: 'Omni 1.2 Flash',
        aspect: '9:16',
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 0,
        promptOverride: prompt,
        promptSource,
        pickedReferenceKeys: [],
        detachedKeys: [],
      };
      const saved = await h.app.studioGenerationDraftSave({
        contentId: h.content.id,
        sceneOrder: 1,
        targetKind: 'content_result',
        expectedRevision: 0,
        configuration,
      });
      expect(saved.configuration.promptOverride).toBe(expected);
      expect(configuration.promptOverride).toBe(prompt);
      h.reopen();
      const reopened = await h.app.studioGenerationDraftGet({
        contentId: h.content.id,
        sceneOrder: 1,
        targetKind: 'content_result',
      });
      expect(reopened?.configuration.promptOverride).toBe(expected);
      expect(reopened?.configuration.promptSource).toEqual(promptSource);
    } finally {
      h.close();
    }
  },
);
