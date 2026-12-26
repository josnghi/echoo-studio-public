import type {
  ProviderCapabilityView,
  StudioCharacterView,
  StudioScriptImportPreview,
} from '../../contracts/src/index';
import type { DirectorBlueprintSidecarV1 } from '../../contracts/src/director-blueprint';
import {
  buildDirectorBlueprintSidecar,
  parseDirectorSourceValue,
} from '../../domain/src/director-sidecar';
import { parseStudioScriptImport } from './studio-script-import';

/*
 * WS-M09A Slice 1 director intake. Standalone: not wired into `ApplicationService`, loopback, MCP
 * or UI, and nothing is persisted. The M06 import is the gate and stays the single source of the
 * preview a person sees and commits.
 */

export type DirectorIntakeOptions = {
  characters: readonly StudioCharacterView[];
  providers: readonly ProviderCapabilityView[];
  /** A non-negative safe integer, as the M06 import expects. */
  existingSceneCount: number;
};

export type DirectorIntakeResult = {
  /** `parseStudioScriptImport`'s own preview, unchanged. */
  preview: StudioScriptImportPreview;
  /** In-memory only; never stored by this slice. */
  sidecar: DirectorBlueprintSidecarV1;
};

/**
 * Runs the M06 import first: any refusal propagates exactly as M06 raised it, with no sidecar.
 * Only an accepted source is read again into the lossless director sidecar beside the preview.
 */
export function directorIntake(
  sourceText: string,
  options: DirectorIntakeOptions,
): DirectorIntakeResult {
  const preview = parseStudioScriptImport(
    sourceText,
    options.characters,
    options.providers,
    options.existingSceneCount,
  );
  const sidecar = buildDirectorBlueprintSidecar({
    sourceText,
    value: parseDirectorSourceValue(sourceText),
    preview,
  });
  return { preview, sidecar };
}
