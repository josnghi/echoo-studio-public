import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquiredMediaMatchesIntent,
  canonicalizeProviderMediaUrl,
  expectedGoogleFlowDimensions,
  mp4CodedDimensions,
  isAllowedGoogleFlowOriginalDownload,
  isForbiddenGoogleFlowMediaAction,
  providerMediaIdentity,
  providerPickerGridIdentity,
  providerPickerIdentityObservation,
} from '../../apps/browser-worker/src/attached-chrome-session';
import { ManagedAssetStore, mediaTypeFromMagicBytes } from '../../packages/asset-store/src/index';

describe('M05 managed media acquisition controls', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('canonicalises signed media URLs without treating signatures as identity', () => {
    expect(
      canonicalizeProviderMediaUrl(
        'https://media.example/video.mp4?x-goog-signature=secret&expires=123&variant=original&b=2',
      ),
    ).toBe('https://media.example/video.mp4?b=2&variant=original');
    expect(canonicalizeProviderMediaUrl('javascript:alert(1)')).toBeNull();
  });

  it('reduces a signed picker URL to UUID facts without persisting the URL or query', () => {
    const mediaId = '4a24b769-8d1b-4c51-a076-aeef13856f44';
    const observed = providerPickerIdentityObservation(
      `https://flow-content.google/image/${mediaId}?KeyName=credential-shaped&sig=secret`,
      mediaId.toUpperCase(),
    );
    expect(observed).toEqual({
      originClass: 'flow-content.google',
      redactedPathShape: '/image/<media-id>',
      pathMediaId: mediaId,
      pickerDataMediaId: mediaId,
      canonicalProviderIdentity: expect.stringMatching(/^flow_media_sha256_[0-9a-f]{64}$/u),
    });
    expect(JSON.stringify(observed)).not.toMatch(/KeyName|credential-shaped|secret|https?:|\?/u);
    expect(providerPickerGridIdentity(observed)).toBe(`flow_media_id_${mediaId}`);
    expect(providerPickerGridIdentity(observed, 'video')).toBe(observed.canonicalProviderIdentity);
    expect(
      providerPickerGridIdentity({
        ...observed,
        pathMediaId: null,
        pickerDataMediaId: null,
      }),
    ).toBeNull();
  });

  it('records an opaque Flow media path only as a redacted shape', () => {
    const observed = providerPickerIdentityObservation(
      'https://lh3.googleusercontent.com/asb/credential-shaped-object=s512-rw?sig=secret',
      null,
    );
    expect(observed).toMatchObject({
      originClass: 'lh3.googleusercontent.com',
      redactedPathShape: '/asb/<opaque>',
      pathMediaId: null,
      pickerDataMediaId: null,
    });
    expect(JSON.stringify(observed)).not.toMatch(/credential-shaped|secret|https?:|\?/u);
    expect(providerPickerGridIdentity(observed)).toBeNull();
    expect(providerPickerGridIdentity(observed, 'video')).toBeNull();
  });

  it('normalises Flow CDN render variants before deriving a provider media identity', () => {
    const flow = canonicalizeProviderMediaUrl('https://flow.google.com/asb/stable-media=s1600-rw');
    const library = canonicalizeProviderMediaUrl(
      'https://lh3.googleusercontent.com/asb/stable-media=s512-rw',
    );
    expect(flow).toBe('https://flow.google.com/asb/stable-media');
    expect(library).toBe(flow);
    expect(flow && providerMediaIdentity(flow)).toMatch(/^flow_media_sha256_[0-9a-f]{64}$/u);
  });

  /**
   * The regression that cost a paid generation, written from the exact strings the surface emitted.
   *
   * MACHINE-OBSERVED, 2026-09-05: one completed video tile was seen under two URLs sharing one
   * `/asb/` object token — the poster `img` with no suffix, and the inline `video[src]` the tile
   * renders while it plays its preview, suffixed `=mm,22,15`. With only `=s<size>` stripped, those
   * were two identities for one tile, and a paid x2 run attributed a pre-existing tile that had
   * merely started playing.
   */
  it('gives one tile one identity across every rendition suffix it renders', () => {
    const token =
      'https://flow.google.com/asb/AB-nOUZLucYVCHGzNvHkLeb2nrhtCm_CxhLsVur6PkXgIPlrF1cMRg_mkqsu2gdR_FvcR5MZnQ242mawwcH234pgt1EhfuTVG-rchdz8-SgTnE-zSM_LizaTcGSeoIZFzM3UV4yoa0aLQUn2Ntti29ZxhA9NNNxL6zqER_ZG7TCGEg';
    const poster = canonicalizeProviderMediaUrl(token);
    const playing = canonicalizeProviderMediaUrl(`${token}=mm,22,15`);
    const thumbnail = canonicalizeProviderMediaUrl(`${token}=s512-rw`);
    expect(poster).toBe(token);
    expect(playing).toBe(poster);
    expect(thumbnail).toBe(poster);
    expect(providerMediaIdentity(playing as string)).toBe(providerMediaIdentity(poster as string));
  });

  it('still separates two different objects, suffix or no suffix', () => {
    const left = canonicalizeProviderMediaUrl('https://flow.google.com/asb/AB-nOUZfirst=mm,22,15');
    const right = canonicalizeProviderMediaUrl('https://flow.google.com/asb/AB-nOUZsecond');
    expect(left).not.toBe(right);
    expect(providerMediaIdentity(left as string)).not.toBe(providerMediaIdentity(right as string));
    // A `=` earlier in the path must never truncate the token: only the last segment is a rendition.
    expect(canonicalizeProviderMediaUrl('https://flow.google.com/asb/a=1/AB-nOUZthird')).toBe(
      'https://flow.google.com/asb/a=1/AB-nOUZthird',
    );
  });

  /**
   * A minimal ISO-BMFF `tkhd` box, so the guard is exercised without shipping a video fixture.
   * Layout: 4-byte size, `tkhd`, version/flags, and dimensions as 16.16 fixed in the last 8 bytes.
   */
  function trackBox(width: number, height: number): Uint8Array {
    const size = 92;
    const box = Buffer.alloc(size);
    box.writeUInt32BE(size, 0);
    box.write('tkhd', 4, 'ascii');
    box.writeUInt32BE(Math.round(width * 65_536), size - 8);
    box.writeUInt32BE(Math.round(height * 65_536), size - 4);
    return new Uint8Array(box);
  }

  /**
   * MACHINE-OBSERVED, 2026-09-05, and the reason this guard exists. Two paid x2 runs at 360p 9:16
   * each recorded a 720x1280 file — the same file both times by SHA-256 — acquired from a tile an
   * earlier zero-cost 720p run had produced. Nothing downstream asked whether a 360p generation
   * could have made a 720p frame.
   */
  it('refuses acquired bytes whose frame the approved settings could not have produced', () => {
    const settings = { resolution: '360p', aspectRatio: '9:16' };
    expect(acquiredMediaMatchesIntent(trackBox(720, 1280), settings)).toBe(false);
    expect(acquiredMediaMatchesIntent(trackBox(640, 360), settings)).toBe(false);
    // Unreadable bytes are a refusal, never a pass.
    expect(acquiredMediaMatchesIntent(new Uint8Array([1, 2, 3, 4]), settings)).toBe(false);
    expect(
      acquiredMediaMatchesIntent(trackBox(360, 640), { resolution: '480p', aspectRatio: '9:16' }),
    ).toBe(false);
  });

  it('accepts the frame each approved combination actually produced', () => {
    // Both rows are the real acquired dimensions of live assets from this repository's own runs.
    expect(
      acquiredMediaMatchesIntent(trackBox(360, 640), { resolution: '360p', aspectRatio: '9:16' }),
    ).toBe(true);
    expect(
      acquiredMediaMatchesIntent(trackBox(640, 360), { resolution: '360p', aspectRatio: '16:9' }),
    ).toBe(true);
    expect(expectedGoogleFlowDimensions({ resolution: '720p', aspectRatio: '9:16' })).toEqual({
      width: 720,
      height: 1280,
    });
    expect(mp4CodedDimensions(trackBox(360, 640))).toEqual({ width: 360, height: 640 });
  });

  it('makes every forbidden context-menu action unreachable by the download allowlist', () => {
    for (const name of [
      'Publish to YouTube',
      'Share',
      '1080p Upscaled',
      '2K Upscaled',
      '4K Upscaled · 50 credits',
      'Trash',
      'Delete',
    ]) {
      expect(isForbiddenGoogleFlowMediaAction(name), name).toBe(true);
    }
    expect(isForbiddenGoogleFlowMediaAction('Download original')).toBe(false);
    // MACHINE-OBSERVED, 2026-09-04: the provider labels this entry with the size it stored, which is
    // not the resolution that was requested. A 360p generation's menu offers `720p Original size`
    // and no `360p Original size`, so the allowlist identifies the entry by its role.
    expect(isAllowedGoogleFlowOriginalDownload('720p Original size')).toBe(true);
    expect(isAllowedGoogleFlowOriginalDownload('360p Original size')).toBe(true);
    expect(isAllowedGoogleFlowOriginalDownload('download 720p Original size')).toBe(true);
    expect(isAllowedGoogleFlowOriginalDownload('Original size')).toBe(true);
    for (const forbidden of [
      '270p Animated GIF',
      '1080p Upscaled',
      '2K Upscaled',
      '4K Upscaled · 50 credits',
      '720p Original size extra',
      'Publish to YouTube',
      'Share',
      'Move to trash',
    ]) {
      expect(isAllowedGoogleFlowOriginalDownload(forbidden), forbidden).toBe(false);
    }
  });

  it('recognises MP4 and WebM by magic bytes and refuses declaration mismatches', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m05-media-'));
    roots.push(root);
    const store = new ManagedAssetStore(root);
    const mp4 = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86]);
    expect(mediaTypeFromMagicBytes(mp4)).toBe('video/mp4');
    expect(mediaTypeFromMagicBytes(webm)).toBe('video/webm');
    await expect(store.putMediaBytes(mp4, 'video/webm', new Date().toISOString())).rejects.toThrow(
      /does not match/u,
    );
    await expect(
      store.putMediaBytes(Uint8Array.from([1, 2, 3]), 'video/mp4', new Date().toISOString()),
    ).rejects.toThrow(/not recognized/u);
  });

  it('uses the SHA-256 digest as durable content identity on a re-download', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m05-hash-'));
    roots.push(root);
    const store = new ManagedAssetStore(root);
    const bytes = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const expected = createHash('sha256').update(bytes).digest('hex');
    const first = await store.putMediaBytes(bytes, 'video/mp4', '2026-09-02T00:00:00.000Z');
    const second = await store.putMediaBytes(bytes, 'video/mp4', '2026-09-02T00:00:01.000Z');
    expect(first.sha256).toBe(expected);
    expect(second.sha256).toBe(expected);
    expect(second.internalRelativePath).toBe(first.internalRelativePath);
    expect(second.assetId).not.toBe(first.assetId);
  });
});
