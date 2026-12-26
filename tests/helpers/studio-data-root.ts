import path from 'node:path';
import { DEFAULT_ASSET_DIRECTORY } from '../../apps/control-plane/src/runtime';
import { SURFACE_EVIDENCE_DIRECTORY } from '../../apps/browser-worker/src/surface-evidence';
import { AI_CUT_DATA_DIRECTORY } from '../../packages/adapters/src/ai-cut-storage';
import { AI_QC_DATA_DIRECTORY } from '../../packages/adapters/src/studio-ai-qc-storage';
import { PROMPT_ASSIST_DATA_DIRECTORY } from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { EDITOR_IMPORT_STAGING_DIRECTORY } from '../../packages/asset-store/src/editor-import';
import { LEGACY_MEDIA_SCRATCH_ENTRY } from '../../packages/loopback-transport/src/bootstrap/index';

/** Writer-owned names, deliberately independent of bootstrap's acceptance list. */
export const studioDataDirectories = [
  DEFAULT_ASSET_DIRECTORY,
  path.dirname(SURFACE_EVIDENCE_DIRECTORY),
  AI_CUT_DATA_DIRECTORY,
  AI_QC_DATA_DIRECTORY,
  PROMPT_ASSIST_DATA_DIRECTORY,
  EDITOR_IMPORT_STAGING_DIRECTORY,
  LEGACY_MEDIA_SCRATCH_ENTRY,
] as const;
