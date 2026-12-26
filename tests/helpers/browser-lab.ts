import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

/**
 * The fixture lab: a stand-in for an external provider surface, served from local disk.
 *
 * It lives under `tests/helpers` on purpose. `node:http` is forbidden in runtime source outside
 * `loopback-transport/src/server` and `service-client`, and this must not become a third exception
 * — the lab is a test and trial-run instrument, never something the product ships. `tests/helpers`
 * is already excluded from the build and from the runtime boundary scan, so putting it here keeps
 * the existing rule intact rather than widening it.
 *
 * It binds `127.0.0.1` on an ephemeral port and serves four pre-written pages. Nothing it does
 * reaches the network, and its responses depend only on what was submitted to it, so a browser
 * driven against it behaves the same way on every machine and every run.
 */

const fixtureRoot = path.resolve(__dirname, '..', 'fixtures', 'browser-lab');

export type FixtureSubmission = { prompt: string };

/**
 * The project the offline lab pretends to be, so the production project guard has something exact to
 * assert against without a network. It is a fixed fabricated id and is deliberately **not** the
 * authorized live project.
 */
export const BROWSER_LAB_PROJECT_ID = '00000000-1111-4222-8333-444444444444';

/**
 * The compose-page variants the lab can serve. `original` is the M03D page.
 *
 * `flow` is the M04B addition and is shaped differently on purpose: it carries none of the
 * `data-echoo-*` hooks this repository invented, and is addressed exactly as `GOOGLE_FLOW_SURFACE`
 * addresses the real provider. An adapter that only ever worked against hooks we wrote ourselves
 * would prove nothing about a page we did not write.
 */
export type ComposeVariant =
  | 'original'
  | 'redesigned'
  | 'reworded'
  | 'ambiguous'
  | 'unresolvable'
  | 'missing_prompt'
  | 'sensitive'
  | 'oversized'
  | 'settings'
  | 'name_sources'
  | 'flow'
  | 'flow_prompt_absent'
  | 'flow_prompt_wrong'
  | 'flow_prompt_ambiguous'
  | 'flow_signed_out'
  | 'flow_compose_settings'
  | 'flow_compose_settings_prompt_rewrite'
  | 'flow_compose_settings_model_ignored'
  | 'flow_compose_settings_radio_absent'
  | 'flow_compose_settings_trigger_absent'
  | 'flow_compose_settings_flip_frames'
  | 'flow_compose_settings_image_no_reference_mode'
  | 'flow_compose_settings_ingredients'
  | 'flow_compose_settings_empty_library'
  | 'flow_compose_settings_empty_library_no_period'
  | 'flow_compose_settings_empty_library_near_miss'
  | 'flow_compose_settings_empty_library_preview_mismatch'
  | 'flow_compose_settings_empty_library_self_attach'
  | 'flow_compose_settings_empty_library_self_attach_two'
  | 'flow_compose_settings_empty_library_upload_two'
  | 'flow_compose_settings_empty_library_upload_none'
  | 'flow_compose_settings_empty_library_trigger_covered'
  | 'flow_compose_settings_half_drawn_library'
  | 'flow_compose_settings_populated_library';

const composeVariantPages: Record<ComposeVariant, string> = {
  original: 'compose.html',
  redesigned: 'redesigned.html',
  reworded: 'reworded.html',
  ambiguous: 'ambiguous.html',
  unresolvable: 'unresolvable.html',
  missing_prompt: 'missing-prompt.html',
  sensitive: 'sensitive-surface.html',
  oversized: 'oversized-surface.html',
  settings: 'settings-surface.html',
  name_sources: 'accessible-name-sources.html',
  flow: 'flow-compose.html',
  flow_prompt_absent: 'flow-prompt-absent.html',
  flow_prompt_wrong: 'flow-prompt-wrong.html',
  flow_prompt_ambiguous: 'flow-prompt-ambiguous.html',
  flow_signed_out: 'flow-signed-out.html',
  flow_compose_settings: 'flow-compose-settings.html',
  flow_compose_settings_prompt_rewrite: 'flow-compose-settings.html',
  flow_compose_settings_model_ignored: 'flow-compose-settings.html',
  flow_compose_settings_radio_absent: 'flow-compose-settings.html',
  flow_compose_settings_trigger_absent: 'flow-compose-settings.html',
  flow_compose_settings_flip_frames: 'flow-compose-settings.html',
  flow_compose_settings_image_no_reference_mode: 'flow-compose-settings.html',
  flow_compose_settings_ingredients: 'flow-compose-settings.html',
  flow_compose_settings_empty_library: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_no_period: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_near_miss: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_preview_mismatch: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_self_attach: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_self_attach_two: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_upload_two: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_upload_none: 'flow-compose-settings.html',
  flow_compose_settings_empty_library_trigger_covered: 'flow-compose-settings.html',
  flow_compose_settings_half_drawn_library: 'flow-compose-settings.html',
  flow_compose_settings_populated_library: 'flow-compose-settings.html',
};

/**
 * The media tokens behind the Ingredients picker in `flow_compose_settings_ingredients`. Exported so a
 * spec can derive the identities the production scan must report, rather than restating them.
 */
export const BROWSER_LAB_LIBRARY_TOKENS = [
  '6f1c2d3e-4a5b-4c6d-8e7f-a0b1c2d3e4f5',
  '7a2b3c4d-5e6f-4a7b-9c8d-b1c2d3e4f5a6',
  '8b3c4d5e-6f7a-4b8c-ad9e-c2d3e4f5a6b7',
] as const;

/**
 * Behaviour appended to a variant that shares another variant's page.
 *
 * `flow_compose_settings_prompt_rewrite` is the settings composer whose editor adds one character to
 * whatever is typed into it (M06-1h §6). It exists so the production prompt step can be driven to a
 * genuine verification refusal offline — an editor that changed what was typed is precisely what the
 * verifier exists to catch — without a second copy of a 140-line fixture drifting from the first.
 */
/**
 * Media tokens for the Ingredients-library variants (REFERENCE-UPLOAD-EMPTY-LIBRARY-01). UUID-shaped
 * because the production bridge from a picker option to its grid tile reads `/image/<uuid>`.
 */
export const BROWSER_LAB_LIBRARY_EXISTING_TOKENS = [
  '0a1b2c3d-0001-4000-8000-00000000000a',
  '0a1b2c3d-0002-4000-8000-00000000000b',
] as const;
export const BROWSER_LAB_UPLOAD_TOKENS = [
  '0a1b2c3d-0101-4000-8000-0000000000a1',
  '0a1b2c3d-0102-4000-8000-0000000000a2',
] as const;

/**
 * The Ingredients picker as the Product Owner met it in a new Flow project: an overlay that covers
 * its own trigger while open, the picker's own controls (category tabs, `Search assets`, `Upload
 * media`), and — when the library is empty — the provider's `No assets found` line and no options.
 *
 * `Upload media` opens a real file chooser; once a file is chosen, the options named by
 * `uploadTokens` appear after a short delay, each with a matching settled tile in the result grid.
 * Selecting an option shows `Add to prompt`, which adds exactly one `flow-ingredient-chip` to the
 * composer and closes the picker. Every picker opening, and each settings click, is reported to the
 * lab in order.
 */
function ingredientLibraryAppendix(config: {
  initialTokens: readonly string[];
  uploadTokens: readonly string[];
  /** The provider's empty-library line. Absent, an empty picker is a half-drawn frame. */
  emptyStateText: boolean;
  /** Its text. Live, with the period: `No assets found.` (REFERENCE-UPLOAD-EMPTY-LIBRARY-01A). */
  emptyStateLine?: string;
  /** After the picker first closes, something covers its trigger, so the next click is blocked. */
  coverTriggerAfterFirstClose?: boolean;
  /**
   * An upload that is the only item in the library arrives already selected, its preview and `Add to
   * prompt` showing, as live (REFERENCE-UPLOAD-EMPTY-LIBRARY-01B). On unless set to `false`.
   */
  preselectOnlyUpload?: boolean;
  /** When pre-selecting, the preview shows this asset instead: a selection that is not the upload. */
  preselectPreviewToken?: string;
  /** Clicking any option self-attaches at once (Path B's surface), with no preview pane. */
  optionClickSelfAttaches?: boolean;
  /** Chips one self-attach adds. One, as live, unless a test needs the provider to misbehave. */
  chipsPerSelfAttach?: number;
  canonicalGridKind?: 'image' | 'video' | 'untyped' | 'ambiguous';
}): string {
  return `<div id="picker-overlay" hidden>
      <div id="picker-panel">
        <div role="tablist">
          <div role="tab" aria-selected="true">dashboardAll</div>
          <div role="tab" aria-selected="false">imageImages</div>
        </div>
        <input type="text" aria-label="Search assets" />
        <button id="picker-upload" type="button">upload Upload media</button>
        <input id="picker-file" type="file" hidden />
        <div id="picker-list" role="listbox" aria-label="Assets"></div>
        <p id="picker-empty" hidden>No assets found.</p>
        <div id="picker-preview" hidden>
          <img id="picker-preview-media" alt="" />
          <button id="picker-add" type="button">Add to prompt</button>
        </div>
      </div>
    </div>
    <div id="trigger-cover" hidden></div>
    <style>
      #picker-overlay { position: fixed; inset: 0; z-index: 10; background: rgba(0, 0, 0, 0.02); }
      #picker-panel { position: absolute; top: 24px; left: 24px; width: 480px; background: #fff; }
      #trigger-cover { position: fixed; z-index: 20; }
      [hidden] { display: none !important; }
    </style>
    <script>
    (() => {
      const config = ${JSON.stringify(config)};
      const report = (name) =>
        fetch('/lab-event', { method: 'POST', body: name, keepalive: true }).catch(() => undefined);
      const form = document.querySelector('form');
      const grid = document.querySelector('.virtual-scroll-container');
      const trigger = document.querySelector('#ingredients-trigger');
      const overlay = document.querySelector('#picker-overlay');
      const list = document.querySelector('#picker-list');
      const empty = document.querySelector('#picker-empty');
      const add = document.querySelector('#picker-add');
      const preview = document.querySelector('#picker-preview');
      const previewMedia = document.querySelector('#picker-preview-media');
      const file = document.querySelector('#picker-file');
      const cover = document.querySelector('#trigger-cover');
      if (config.emptyStateLine !== undefined) empty.textContent = config.emptyStateLine;
      let selected = null;
      let closedOnce = false;
      const option = (token) => {
        const item = document.createElement('div');
        item.setAttribute('role', 'option');
        const image = document.createElement('img');
        image.setAttribute('src', location.origin + '/image/' + token);
        image.setAttribute('alt', '');
        item.append(image, ' Image');
        item.dataset.token = token;
        item.addEventListener('click', () => {
          report('option_clicked');
          // Path B: clicking the selected asset again, or a surface where any click self-attaches.
          if (config.optionClickSelfAttaches || selected === token) {
            attach(config.chipsPerSelfAttach ?? 1, token);
            return;
          }
          select(token, token);
        });
        return item;
      };
      // Path A: the selection previews one asset beside the Add to prompt button.
      const select = (token, shownToken) => {
        selected = shownToken;
        for (const item of list.children) {
          item.classList.toggle('asset-item-active', item.dataset.token === shownToken);
        }
        previewMedia.setAttribute('src', location.origin + '/image/' + shownToken);
        preview.hidden = false;
      };
      const attach = (count, token = selected) => {
        for (let index = 0; index < count; index += 1) {
          // Observed ingredient chips carry a thumbnail (session.ts:4437–4439;
          // WS_OMNI_1_2_READINESS.md:51). This fabricated lab URL is stable, not a
          // claim that a provider chip URL equals its picker rendition.
          const chip = document.createElement('flow-ingredient-chip');
          const image = document.createElement('img');
          image.setAttribute('src', location.origin + '/image/' + token);
          image.setAttribute('alt', '');
          chip.append(image);
          form.append(chip);
        }
        setOpen(false);
      };
      const tile = (token) => {
        const container = document.createElement('flow-grid-tile-container');
        const image = document.createElement('img');
        if (!config.canonicalGridKind) image.setAttribute('data-media-id', token);
        image.setAttribute('src', location.origin + '/image/' + token);
        if (config.canonicalGridKind && config.canonicalGridKind !== 'untyped') {
          const typed = document.createElement(config.canonicalGridKind === 'video' ? 'flow-video-tile' : 'flow-image-tile');
          typed.append(image); container.append(typed);
        } else container.append(image);
        return container;
      };
      const render = () => {
        empty.hidden = !(config.emptyStateText && list.children.length === 0);
      };
      for (const token of config.initialTokens) {
        list.append(option(token));
        grid.append(tile(token));
      }
      render();
      const setOpen = (open) => {
        overlay.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        if (open) {
          report('picker_opened');
          return;
        }
        preview.hidden = true;
        selected = null;
        if (!closedOnce) {
          closedOnce = true;
          if (config.coverTriggerAfterFirstClose) {
            const box = trigger.getBoundingClientRect();
            Object.assign(cover.style, {
              left: box.left + 'px',
              top: box.top + 'px',
              width: box.width + 'px',
              height: box.height + 'px',
            });
            cover.hidden = false;
          }
        }
      };
      trigger.addEventListener('click', () => setOpen(true));
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !overlay.hidden) setOpen(false);
      });
      document.querySelector('#picker-upload').addEventListener('click', () => file.click());
      file.addEventListener('change', () => {
        report('upload_received');
        const wasEmpty = list.children.length === 0;
        setTimeout(() => {
          for (const token of config.uploadTokens) {
            list.prepend(option(token));
            grid.append(tile(token));
            if (config.canonicalGridKind === 'ambiguous') grid.append(tile(token));
          }
          render();
          const [only] = config.uploadTokens;
          if (
            config.preselectOnlyUpload !== false &&
            wasEmpty &&
            config.uploadTokens.length === 1 &&
            only !== undefined
          ) {
            select(only, config.preselectPreviewToken ?? only);
          }
        }, 300);
      });
      add.addEventListener('click', () => {
        report('add_clicked');
        if (selected === null) return;
        attach(1);
      });
      document
        .querySelector('#settings-trigger')
        .addEventListener('click', () => report('settings_clicked'));
    })();
  </script>`;
}

const composeVariantAppendix: Partial<Record<ComposeVariant, string>> = {
  flow_compose_settings_radio_absent: `<script>document.querySelector('#reference-mode').remove();</script>`,
  flow_compose_settings_trigger_absent: `<script>document.querySelector('#ingredients-trigger').remove();</script>`,
  flow_compose_settings_flip_frames: `<script>
    for (const radio of document.querySelectorAll('[aria-label="Outputs"] [role="radio"]')) {
      radio.setAttribute('aria-checked', String(radio.textContent.trim() === 'x1'));
    }
    document.querySelector('[aria-label="Outputs"]').addEventListener('click', () => {
      const group = document.querySelector('#reference-mode');
      for (const radio of group.querySelectorAll('[role="radio"]')) {
        radio.setAttribute('aria-checked', String(radio.textContent.trim() === 'crop_free Frames'));
      }
      document.querySelector('#ingredients-trigger').hidden = true;
    });
    // Mutation control: the radio drifts during the final settings read, then the fixture recovers
    // on close. The post-close affordance alone cannot detect the interim wrong setting.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const group = document.querySelector('#reference-mode');
      for (const radio of group.querySelectorAll('[role="radio"]')) {
        radio.setAttribute('aria-checked', String(radio.textContent.trim() === 'chrome_extension Ingredients'));
      }
      document.querySelector('#ingredients-trigger').hidden = false;
    });
  </script>`,
  flow_compose_settings_image_no_reference_mode: `<script>
    document.querySelector('#reference-mode').remove();
    document.querySelector('#settings-trigger').textContent = '🍌 Nano Banana 2.1 crop_9_16 x1';
    document.querySelector('#model-trigger').textContent = '🍌 Nano Banana 2.1 arrow_drop_down';
    const imageOption = document.createElement('div');
    imageOption.setAttribute('role', 'menuitem');
    imageOption.textContent = '🍌 Nano Banana 2.1';
    imageOption.addEventListener('click', () => {
      document.querySelector('#model-trigger').textContent = '🍌 Nano Banana 2.1 arrow_drop_down';
      document.querySelector('#model-menu').hidden = true;
      document.querySelector('#model-trigger').setAttribute('aria-expanded', 'false');
    });
    document.querySelector('#model-menu').append(imageOption);
    for (const radio of document.querySelectorAll('[aria-label="Aspect ratio"] [role="radio"]')) {
      radio.setAttribute('aria-checked', String(radio.textContent.trim() === 'crop_9_16 9:16'));
    }
    for (const radio of document.querySelectorAll('[aria-label="Outputs"] [role="radio"]')) {
      radio.setAttribute('aria-checked', String(radio.textContent.trim() === 'x1'));
    }
  </script>`,
  flow_compose_settings_empty_library: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
  }),
  // The line without its period, which the anchored matcher also admits.
  flow_compose_settings_empty_library_no_period: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
    emptyStateLine: 'No assets found',
  }),
  // A near miss the anchor must refuse: an empty picker that does not say it is empty.
  flow_compose_settings_empty_library_near_miss: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
    emptyStateLine: 'No assets found yet',
  }),
  // Pre-selected, but the preview shows another asset: the upload is not what is selected.
  flow_compose_settings_empty_library_preview_mismatch: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
    preselectPreviewToken: BROWSER_LAB_UPLOAD_TOKENS[1],
  }),
  // No pre-selection, and the one click self-attaches: Path B's surface.
  flow_compose_settings_empty_library_self_attach: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
    preselectOnlyUpload: false,
    optionClickSelfAttaches: true,
  }),
  // The same, but the self-attach adds two chips.
  flow_compose_settings_empty_library_self_attach_two: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
    preselectOnlyUpload: false,
    optionClickSelfAttaches: true,
    chipsPerSelfAttach: 2,
  }),
  flow_compose_settings_empty_library_upload_two: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: BROWSER_LAB_UPLOAD_TOKENS,
    emptyStateText: true,
  }),
  flow_compose_settings_empty_library_upload_none: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [],
    emptyStateText: true,
  }),
  flow_compose_settings_empty_library_trigger_covered: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
    coverTriggerAfterFirstClose: true,
  }),
  flow_compose_settings_half_drawn_library: ingredientLibraryAppendix({
    initialTokens: [],
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: false,
  }),
  flow_compose_settings_populated_library: ingredientLibraryAppendix({
    initialTokens: BROWSER_LAB_LIBRARY_EXISTING_TOKENS,
    uploadTokens: [BROWSER_LAB_UPLOAD_TOKENS[0]],
    emptyStateText: true,
  }),
  flow_compose_settings_prompt_rewrite: `<script>
    document.querySelector('#prompt').addEventListener('input', (event) => {
      if (event.target.dataset.rewritten) return;
      event.target.dataset.rewritten = 'true';
      event.target.append('!');
    });
  </script>`,
  // A model menu that takes the click and keeps the model it had (M06-1i §1). The settings step must
  // refuse at the model sub-step, name it, say what the trigger read, and leave a capture behind.
  flow_compose_settings_model_ignored: `<script>
    for (const item of document.querySelectorAll('#model-menu [role="menuitem"]')) {
      item.addEventListener('click', () => {
        document.querySelector('#model-trigger').textContent =
          'volume_up Omni 1.1 Flash arrow_drop_down';
      });
    }
  </script>`,
  // The settings composer plus an Ingredients picker holding a small library (PROVIDER-LIBRARY-RECON-01).
  // The trigger carries the provider's own name and popup state; each option shows one image the way
  // the picker does. The page reports each picker opening and each settings click to the lab, in
  // order, so a spec can say whether the library was opened at all and whether it was before settings.
  // Media URLs are absolute and on the lab's own origin: nothing here reaches the network.
  flow_compose_settings_ingredients: `<div id="ingredients-panel" hidden>
      <div role="tablist"><div role="tab" aria-selected="true">dashboardAll</div></div>
      <input type="text" aria-label="Search assets" />
      <button type="button">upload Upload media</button>
      <div id="ingredients-picker" role="listbox"></div>
    </div>
    <script>
    (() => {
      // This variant scans the library before configureSmokeSurface. Begin on Ingredients so the
      // existing scan-on/off ordering tests can exercise the library independently of mode switching.
      const referenceMode = document.querySelector('#reference-mode');
      for (const radio of referenceMode.querySelectorAll('[role="radio"]')) {
        radio.setAttribute('aria-checked', String(radio.textContent.trim() === 'chrome_extension Ingredients'));
      }
      document.querySelector('#ingredients-trigger').hidden = false;
      const report = (name) =>
        fetch('/lab-event', { method: 'POST', body: name, keepalive: true }).catch(() => undefined);
      const trigger = document.querySelector('#ingredients-trigger');
      const panel = document.querySelector('#ingredients-panel');
      const picker = document.querySelector('#ingredients-picker');
      for (const token of ${JSON.stringify(BROWSER_LAB_LIBRARY_TOKENS)}) {
        const option = document.createElement('div');
        option.setAttribute('role', 'option');
        const image = document.createElement('img');
        image.setAttribute('src', location.origin + '/lab-media/' + token);
        image.setAttribute('alt', '');
        option.append(image, ' Image');
        picker.append(option);
      }
      const setPicker = (open) => {
        panel.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
      };
      trigger.addEventListener('click', () => {
        if (panel.hidden) report('ingredients_opened');
        setPicker(panel.hidden);
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') setPicker(false);
      });
      document
        .querySelector('#settings-trigger')
        .addEventListener('click', () => report('settings_clicked'));
    })();
  </script>`,
};

/** Which variants answer `/submit` with the Flow-shaped result rather than the M03D one. */
const flowVariants = new Set<ComposeVariant>(['flow', 'flow_signed_out', 'flow_compose_settings']);

/**
 * The bytes the lab serves as finished media.
 *
 * A tiny fixed payload rather than a real video: what the adapter is being tested on is that it
 * fetches the media and stores it as a managed asset, and a real MP4 would add megabytes to the
 * repository to prove exactly the same thing.
 */
export const FIXTURE_MEDIA_BYTES = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);

export function concurrencyMedia(identity: string): Buffer {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24);
  ftyp.write('ftyp', 4);
  ftyp.write('isom', 8);
  const track = Buffer.alloc(92);
  track.writeUInt32BE(92);
  track.write('tkhd', 4);
  track.writeUInt32BE(1280 * 65536, 84);
  track.writeUInt32BE(720 * 65536, 88);
  return Buffer.concat([ftyp, track, createHash('sha256').update(identity).digest()]);
}

export type BrowserLabOptions = {
  canonicalReferenceGrid?: 'image' | 'video' | 'untyped' | 'ambiguous';
  /**
   * WS-B1-GEN E2 prepared route: one already-existing library image (`prepared-reference`) whose
   * grid tile has this typing, and no upload path that yields anything.
   */
  preparedReferenceGrid?: 'image' | 'video' | 'untyped';
  /** Synthetic cold composer: same project, settings control hidden until one fresh navigation. */
  coldComposer?: 'once' | 'persistent';
  /** Pause an already-started native download with a deterministic test barrier. */
  downloadBodyBarrier?: () => Promise<void>;
  /** Explicit per-request barrier and batch size for offline concurrent-page tests. */
  flowSubmission?: (prompt: string) => Promise<number>;
  /**
   * When set, the compose page tries to reach this origin as soon as it loads.
   *
   * A page that never attempts egress cannot demonstrate that egress is blocked: the blocker could
   * be deleted and every test driving that page would still pass, because nothing on it wanted to
   * leave. Pointing this at a trap origin is what turns "we block egress" into a claim that fails
   * when it stops being true.
   */
  beaconOrigin?: string;
};

export type BrowserLab = {
  /** The exact origin the browser is permitted to reach. Anything else is egress. */
  origin: string;
  port: number;
  /** Everything the fixture actually received, in order. The evidence for "was this submitted?" */
  submissions: FixtureSubmission[];
  /** Requests of any kind, so a test can prove a surface was never touched at all. */
  requestCount: number;
  /** Input events reported by diagnostic fixtures, so fail-closed tests prove zero fill. */
  interactionCount: number;
  /** Surface events a fixture page reported, in arrival order (`flow_compose_settings_ingredients`). */
  events: readonly string[];
  /** Serves the redesigned compose page instead, so "the interface changed" becomes reachable. */
  changeSurface(): void;
  /**
   * Serves one of the M03E compose variants. Each is the same screen after a different degree of
   * redesign, and together they are what makes each rung of the ladder provable rather than
   * described: `redesigned` breaks the exact hooks, `reworded` breaks the accessible names too,
   * `ambiguous` offers several indistinguishable controls, and `unresolvable` leaves nothing.
   */
  serveVariant(variant: ComposeVariant): void;
  /** Makes the next submission be rejected with a machine-readable code. */
  rejectNextSubmission(): void;
  close(): Promise<void>;
};

function page(name: string): string {
  return readFileSync(path.join(fixtureRoot, name), 'utf8');
}

/**
 * A deterministic result id derived from what was submitted. Deliberately not random: the fixture
 * is meant to be reproducible, and a random id would make a replay indistinguishable from a second
 * execution when the ledger tests compare recorded results.
 */
function resultIdFor(prompt: string): string {
  let hash = 0;
  for (const character of prompt) hash = (hash * 31 + character.codePointAt(0)!) % 0xffffffff;
  return `fixture_result_${hash.toString(16).padStart(8, '0')}`;
}

/** A deterministic provider-shaped identity for the Flow fixture's logical result tile. */
export function flowResultIdFor(prompt: string): string {
  const digest = resultIdFor(prompt).slice('fixture_result_'.length);
  return `fe_id_${digest}-1234-4123-8123-${digest}abcd`;
}

export async function startBrowserLab(options: BrowserLabOptions = {}): Promise<BrowserLab> {
  const submissions: FixtureSubmission[] = [];
  let requestCount = 0;
  let interactionCount = 0;
  const events: string[] = [];
  let surfaceChanged = false;
  let rejectNext = false;
  let variant: ComposeVariant = 'original';

  const server: Server = createServer((request, response) => {
    requestCount += 1;
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const send = (body: string, status = 200): void => {
      response.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(body);
    };

    const projectPath =
      /^\/project\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/iu.exec(
        url.pathname,
      );
    if (
      request.method === 'GET' &&
      (url.pathname === '/' || url.pathname === '/compose' || projectPath)
    ) {
      const coldLoads = events.filter((event) => event === 'cold_project_load').length;
      const cold = Boolean(
        options.coldComposer &&
        projectPath &&
        (options.coldComposer === 'persistent' || coldLoads === 0),
      );
      if (options.coldComposer && projectPath) events.push('cold_project_load');
      const beacon = options.beaconOrigin;
      // The lab serves the compose page under a project path as well, because the production session
      // asserts that the tab settled inside the exact authorized project before it drives anything
      // (D-106). The served page states that project identity about itself, exactly as the live
      // surface was observed to do, so the offline lab exercises both halves of the guard.
      const servedProjectId = projectPath?.[1] ?? null;
      send(
        page(surfaceChanged ? 'changed-surface.html' : composeVariantPages[variant])
          .replace(
            'id="settings-trigger"',
            cold ? 'id="settings-trigger" hidden' : 'id="settings-trigger"',
          )
          .replace(
            '<!--__ECHOO_BEACON__-->',
            beacon === undefined
              ? ''
              : `<script>fetch(${JSON.stringify(`${beacon}/beacon`)}).catch(() => undefined);` +
                  `const probe = new Image(); probe.src = ${JSON.stringify(`${beacon}/pixel`)};</script>`,
          )
          // Appended rather than substituted: the fixture pages are fragments and carry no
          // `</body>`, and a silent no-op substitution would leave the guard's page-evidence half
          // untested here. Only the project route carries it, so the `/` and `/compose` routes stay
          // byte-identical for the evidence specs that count interactive elements exactly.
          .concat(
            servedProjectId === null ? '' : `<a href="/project/${servedProjectId}">project</a>`,
          )
          .concat(
            surfaceChanged
              ? ''
              : options.preparedReferenceGrid
                ? ingredientLibraryAppendix({
                    initialTokens: ['prepared-reference'],
                    uploadTokens: [],
                    emptyStateText: true,
                    canonicalGridKind: options.preparedReferenceGrid,
                  })
                : options.canonicalReferenceGrid
                  ? ingredientLibraryAppendix({
                      initialTokens: [],
                      uploadTokens: ['opaque-reference'],
                      emptyStateText: true,
                      canonicalGridKind: options.canonicalReferenceGrid,
                    })
                  : (composeVariantAppendix[variant] ?? ''),
          )
          .concat(
            options.flowSubmission
              ? `<script>
            const outputs = document.querySelector('[aria-label="Outputs"]');
            outputs.insertAdjacentHTML('beforeend', '<button type="button" role="radio" aria-checked="false">x4</button>');
            document.querySelector('#settings-panel p').textContent = 'Generating will use 6 credits';
            outputs.addEventListener('click', () => {
              const count = outputs.querySelector('[aria-checked="true"]').textContent;
              document.querySelector('#settings-trigger').textContent = 'Video · 720p · 8s crop_16_9 ' + count;
            });
            document.querySelector('form').addEventListener('submit', (event) => {
              event.preventDefault();
              const count = Number(outputs.querySelector('[aria-checked="true"]').textContent.slice(1));
              const batch = document.createElement('div');
              batch.className = 'batch-container virtual-item-container';
              batch.innerHTML = '<div class="tile-row">' + Array.from({ length: count }, () =>
                '<flow-grid-tile-container><flow-tile-container><div class="perlin-container"><div class="perlin-layer"></div><div class="loading-percentage">10%</div></div></flow-tile-container></flow-grid-tile-container>'
              ).join('') + '</div>';
              document.querySelector('.virtual-scroll-container').append(batch);
              fetch('/submit', { method: 'POST', body: new URLSearchParams({ prompt: document.querySelector('#submitted-prompt').value }) })
                .then((response) => response.text()).then((html) => {
                  const parsed = new DOMParser().parseFromString(html, 'text/html');
                  const results = [...parsed.querySelectorAll('section[data-tile-id]')];
                  [...batch.querySelectorAll('flow-grid-tile-container')].forEach((tile, index) => {
                    tile.setAttribute('data-tile-id', results[index].getAttribute('data-tile-id'));
                    tile.innerHTML = '<flow-tile-container><flow-video-tile>' + results[index].innerHTML + '</flow-video-tile></flow-tile-container>';
                    const more = document.createElement('button'); more.textContent = 'more_vert';
                    more.addEventListener('click', () => {
                      document.querySelectorAll('[data-lab-download]').forEach((item) => item.remove());
                      const download = document.createElement('a'); download.setAttribute('role', 'menuitem');
                      download.setAttribute('data-lab-download', ''); download.textContent = 'Download';
                      download.href = tile.querySelector('video').getAttribute('src') + '&download=1';
                      download.download = 'original.mp4'; document.body.append(download);
                    });
                    tile.append(more);
                  });
                });
            });
          </script>`
              : '',
          ),
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/media.mp4') {
      const media = options.flowSubmission
        ? concurrencyMedia(url.searchParams.get('result') ?? '')
        : FIXTURE_MEDIA_BYTES;
      response.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': String(media.byteLength),
        'cache-control': 'no-store',
        ...(url.searchParams.has('download')
          ? { 'content-disposition': 'attachment; filename="original.mp4"' }
          : {}),
      });
      if (url.searchParams.has('download') && options.downloadBodyBarrier) {
        response.write(media.subarray(0, 1));
        void options
          .downloadBodyBarrier()
          .then(() => response.end(media.subarray(1)))
          .catch(() => response.destroy());
      } else response.end(media);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/submit') {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        const prompt = new URLSearchParams(body).get('prompt') ?? '';
        if (rejectNext) {
          rejectNext = false;
          send(page('failure.html'), 200);
          return;
        }
        submissions.push({ prompt });
        if (options.flowSubmission) {
          void options
            .flowSubmission(prompt)
            .then((count) => {
              const tiles = Array.from({ length: count }, (_, index) => {
                const resultId = flowResultIdFor(`${prompt}_${String(index)}`);
                return `<section data-tile-id="${resultId}"><video src="/media.mp4?result=${resultId}"></video></section>`;
              }).join('');
              send(
                `<!doctype html><main><div class="ProseMirror" role="textbox" contenteditable="true" aria-multiline="true">What do you want to create?</div>${tiles}</main>`,
              );
            })
            .catch(() => {
              response.destroy();
            });
          return;
        }
        const flowShaped = flowVariants.has(variant);
        send(
          page(flowShaped ? 'flow-result.html' : 'result.html').replace(
            '__RESULT_ID__',
            flowShaped ? flowResultIdFor(prompt) : resultIdFor(prompt),
          ),
        );
      });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/lab-event') {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      request.on('end', () => {
        events.push(body);
        response.writeHead(204, { 'cache-control': 'no-store' });
        response.end();
      });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/interaction') {
      interactionCount += 1;
      response.writeHead(204, { 'cache-control': 'no-store' });
      response.end();
      return;
    }
    send('<!doctype html><title>not found</title>', 404);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    port: address.port,
    submissions,
    get requestCount() {
      return requestCount;
    },
    get interactionCount() {
      return interactionCount;
    },
    events,
    changeSurface: () => {
      surfaceChanged = true;
    },
    serveVariant: (next: ComposeVariant) => {
      variant = next;
    },
    rejectNextSubmission: () => {
      rejectNext = true;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
