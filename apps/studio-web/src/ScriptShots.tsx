import type { Dispatch, SetStateAction } from 'react';
import type { KocScriptView } from '../../../packages/loopback-transport/src/contracts/index';
import {
  primaryStudioShot,
  type StudioContentView,
  type StudioSceneCreativeDetailView,
  type StudioSceneResultView,
  type StudioShotFields,
  type StudioShotView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { useI18n, type MessageKey } from './i18n';
import { sceneFrameChoiceOwed, shotSceneResult } from './studio-rules';

/* ------------------------------------------------------------------------------------------------
 * Kịch bản shots (M06-2b, design §1.6.2–§1.6.3).
 *
 * Unsaved shot values are held per **shot key** in state owned by `ContentWorkspace`, so they survive
 * switching shot, scene and tab — the Kịch bản editor unmounts on a tab switch and would otherwise
 * lose them. Switching never saves and never discards. A key is a shot's id, `implicit:<scene>` for
 * the one shot of a scene with no shot rows, or `new:<scene>` for a shot not written yet; it is never
 * a position. Which shot is a scene's primary is read from the flag the store resolved.
 * ---------------------------------------------------------------------------------------------- */

/** The duration bound of a shot and of a script scene: a creative value, not a provider request. */
const MAX_SHOT_DURATION_SECONDS = 24 * 60 * 60;

export type ShotEditKind = 'implicit' | 'shot' | 'new';

/** One shot's values a person has typed and not saved. */
export type ShotEdit = {
  key: string;
  kind: ShotEditKind;
  sceneOrder: number;
  /** The shot's id for a saved shot; null for an implicit shot and for a new one. */
  shotId: string | null;
  /** The revision the edit started from, sent as the save's expected revision (saved shots only). */
  baseRevision: number | null;
  fields: StudioShotFields;
};

export type ShotEdits = Record<string, ShotEdit>;

export type ShotTarget = Pick<ShotEdit, 'key' | 'kind' | 'sceneOrder' | 'shotId'>;

export const implicitShotKey = (sceneOrder: number): string => `implicit:${String(sceneOrder)}`;
export const newShotKey = (sceneOrder: number): string => `new:${String(sceneOrder)}`;

export const EMPTY_SHOT_FIELDS: StudioShotFields = {
  visualDescription: '',
  durationSeconds: 8,
  camera: '',
  dialogue: '',
  voiceOver: '',
  onScreenText: '',
  storyboardPrompt: '',
  generationNotes: '',
};

const FIELD_ORDER = [
  'visualDescription',
  'durationSeconds',
  'camera',
  'dialogue',
  'voiceOver',
  'onScreenText',
  'storyboardPrompt',
  'generationNotes',
] as const satisfies ReadonlyArray<keyof StudioShotFields>;

function shotFieldsOf(shot: StudioShotView): StudioShotFields {
  return {
    visualDescription: shot.visualDescription,
    durationSeconds: shot.durationSeconds,
    camera: shot.camera,
    dialogue: shot.dialogue,
    voiceOver: shot.voiceOver,
    onScreenText: shot.onScreenText,
    storyboardPrompt: shot.storyboardPrompt,
    generationNotes: shot.generationNotes,
  };
}

/**
 * The saved values of a shot, or null when there are none to compare with.
 *
 * An implicit shot is read exactly where the store reads it (design §1.1.5): the visual description
 * and duration are the script scene's, the other six are the scene record's columns. A scene that has
 * become explicit has no implicit shot any more, and a removed shot has no saved values.
 */
export function savedShotFields(
  target: Pick<ShotEdit, 'kind' | 'sceneOrder' | 'shotId'>,
  script: KocScriptView | undefined,
  content: StudioContentView,
): StudioShotFields | null {
  const detail = content.sceneDetails?.[String(target.sceneOrder)];
  if (target.kind === 'implicit') {
    const scene = script?.scenes.find((item) => item.order === target.sceneOrder);
    if (!scene || detail?.shots) return null;
    return {
      visualDescription: scene.description,
      durationSeconds: scene.durationSeconds,
      camera: detail?.camera ?? '',
      dialogue: detail?.dialogue ?? '',
      voiceOver: detail?.voiceOver ?? '',
      onScreenText: detail?.onScreenText ?? '',
      storyboardPrompt: detail?.storyboardPrompt ?? '',
      generationNotes: detail?.generationNotes ?? '',
    };
  }
  if (target.kind === 'new') return null;
  const shot = detail?.shots?.find((item) => item.shotId === target.shotId);
  return shot && !shot.archived ? shotFieldsOf(shot) : null;
}

export function sameShotFields(left: StudioShotFields, right: StudioShotFields): boolean {
  return FIELD_ORDER.every((field) => left[field] === right[field]);
}

/** Whether an edit holds anything that would be lost: a new shot always does. */
export function shotEditDirty(edit: ShotEdit, saved: StudioShotFields | null): boolean {
  // A new shot holds something once anything was typed into it; until then it is an open form.
  if (edit.kind === 'new') return !sameShotFields(edit.fields, EMPTY_SHOT_FIELDS);
  if (!saved) return true;
  return !sameShotFields(edit.fields, saved);
}

/** The keys of every edit that holds unsaved values. */
export function dirtyShotKeys(
  edits: ShotEdits,
  script: KocScriptView | undefined,
  content: StudioContentView,
): string[] {
  return Object.values(edits)
    .filter((edit) => shotEditDirty(edit, savedShotFields(edit, script, content)))
    .map((edit) => edit.key);
}

/**
 * The shot Tạo generates for a scene in this slice (Amendment A02 §4, D7): the scene's primary by
 * its flag, or the implicit shot of a scene with no shot rows. A non-primary shot is not launchable
 * yet, so its unsaved values never block the scene.
 */
export function generatedShotKey(
  sceneOrder: number,
  detail: Pick<StudioSceneCreativeDetailView, 'shots'> | undefined,
): string {
  return primaryStudioShot(detail)?.shotId ?? implicitShotKey(sceneOrder);
}

/** Scenes whose generated shot has unsaved Kịch bản values (D7). */
export function scenesWithUnsavedGeneratedShot(
  edits: ShotEdits,
  script: KocScriptView | undefined,
  content: StudioContentView,
): number[] {
  const dirty = new Set(dirtyShotKeys(edits, script, content));
  return (script?.scenes ?? [])
    .map((scene) => scene.order)
    .filter((order) => dirty.has(generatedShotKey(order, content.sceneDetails?.[String(order)])));
}

/** A scene's active shots in display order. */
export function activeShots(detail: StudioSceneCreativeDetailView | undefined): StudioShotView[] {
  return (detail?.shots ?? [])
    .filter((shot) => !shot.archived)
    .sort((left, right) => (left.shotOrder ?? 0) - (right.shotOrder ?? 0));
}

/** The one-line state a shot row shows (wireframe §1.6.2). */
export function shotRowStatus(
  shot: StudioShotView,
  sceneResult: StudioSceneResultView | undefined,
  dirty: boolean,
): MessageKey {
  if (dirty) return 'script.shot.status.unsaved';
  if (shot.storyboardFrame) return 'script.shot.status.frame';
  // Each shot owes a choice only over its own outputs (M06-2c1): another shot's images never do.
  if (sceneFrameChoiceOwed(shotSceneResult(sceneResult, shot.shotId), null))
    return 'script.shot.status.choiceOwed';
  return 'script.shot.status.noFrame';
}

/* ------------------------------------------------------------------------------------------------
 * The shot detail panel (UI-02, wireframe §1.6.3).
 * ---------------------------------------------------------------------------------------------- */

const TEXT_FIELDS = [
  ['camera', 'shotPanel.field.camera'],
  ['dialogue', 'shotPanel.field.dialogue'],
  ['voiceOver', 'shotPanel.field.voiceOver'],
  ['onScreenText', 'shotPanel.field.onScreenText'],
  ['storyboardPrompt', 'shotPanel.field.storyboardPrompt'],
  ['generationNotes', 'shotPanel.field.generationNotes'],
] as const satisfies ReadonlyArray<readonly [keyof StudioShotFields, MessageKey]>;

export function ShotDetailPanel({
  sceneOrder,
  shotNumber,
  kind,
  isPrimary,
  dirty,
  fields,
  narrative,
  characterNames,
  needs,
  canMoveUp,
  canMoveDown,
  removal,
  conflict,
  saveBlockedReason,
  maxDescriptionLength,
  busy,
  onChange,
  onSave,
  onDiscard,
  onMove,
  onRemove,
  onReload,
  onClose,
}: {
  sceneOrder: number;
  shotNumber: number;
  kind: ShotEditKind;
  isPrimary: boolean;
  dirty: boolean;
  fields: StudioShotFields;
  /** The scene's story, shown read-only; absent for an implicit shot, whose story is its description. */
  narrative?: string;
  characterNames: string[];
  needs: string[];
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** What removing does, or null where nothing can be removed (an implicit or a new shot). */
  removal: { action: 'delete' | 'archive'; note: MessageKey | null; blocked: boolean } | null;
  conflict: boolean;
  saveBlockedReason: string;
  /** 500 for an implicit shot, whose description is the script scene's; 4000 for a shot row. */
  maxDescriptionLength: number;
  busy: boolean;
  onChange: (patch: Partial<StudioShotFields>) => void;
  onSave: () => void;
  onDiscard: () => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const title = t('shotPanel.title', { scene: sceneOrder, shot: shotNumber });
  const durationValid =
    Number.isInteger(fields.durationSeconds) &&
    fields.durationSeconds >= 1 &&
    fields.durationSeconds <= MAX_SHOT_DURATION_SECONDS;
  const canSave =
    !busy &&
    dirty &&
    !saveBlockedReason &&
    fields.visualDescription.trim().length > 0 &&
    durationValid;
  const idBase = `shot-panel-${String(sceneOrder)}`;
  return (
    <section className="shot-panel" aria-label={title}>
      <header className="shot-panel-header">
        <div>
          <h3>{title}</h3>
          {isPrimary && <span className="shot-tag">{t('shotPanel.primary')}</span>}
          {dirty && <small className="scene-dirty">{t('shotPanel.dirty')}</small>}
        </div>
        <button className="button button-quiet" type="button" onClick={onClose}>
          {t('common.close')}
        </button>
      </header>
      {kind === 'implicit' && <p className="field-note">{t('shotPanel.implicitNote')}</p>}
      <section className="shot-panel-section" aria-label={t('shotPanel.sceneData')}>
        <h4>{t('shotPanel.sceneData')}</h4>
        {narrative !== undefined && (
          <p>
            {t('shotPanel.story', { text: narrative })}{' '}
            <small className="field-note">{t('shotPanel.storyHint')}</small>
          </p>
        )}
        <p>
          {characterNames.length > 0
            ? t('shotPanel.characters', { names: characterNames.join(', ') })
            : t('script.noCharacter')}
          {needs.length > 0 && ` · ${t('shotPanel.needs', { labels: needs.join(', ') })}`}
        </p>
      </section>
      <section className="shot-panel-section" aria-label={t('shotPanel.shotData')}>
        <h4>{t('shotPanel.shotData')}</h4>
        <label>
          {t('shotPanel.field.visual')}
          <textarea
            rows={3}
            required
            maxLength={maxDescriptionLength}
            value={fields.visualDescription}
            onChange={(event) => onChange({ visualDescription: event.target.value })}
          />
        </label>
        <label>
          {t('shotPanel.field.duration')}
          <input
            type="number"
            min={1}
            max={MAX_SHOT_DURATION_SECONDS}
            step={1}
            value={Number.isNaN(fields.durationSeconds) ? '' : fields.durationSeconds}
            onChange={(event) => onChange({ durationSeconds: event.target.valueAsNumber })}
          />
        </label>
        {TEXT_FIELDS.map(([field, label]) => (
          <label key={field}>
            {t(label)}
            <textarea
              rows={2}
              value={fields[field]}
              onChange={(event) => onChange({ [field]: event.target.value })}
            />
          </label>
        ))}
      </section>
      {conflict && (
        <div className="shot-panel-conflict" role="alert">
          <p>{t('shotPanel.conflict')}</p>
          <button className="button button-secondary" type="button" onClick={onReload}>
            {t('shotPanel.reload')}
          </button>
        </div>
      )}
      {removal?.note && (
        <p id={`${idBase}-removal`} className="field-note">
          {t(removal.note)}
        </p>
      )}
      {saveBlockedReason && (
        <p id={`${idBase}-save`} className="field-note">
          {saveBlockedReason}
        </p>
      )}
      <div className="form-actions shot-panel-actions">
        {kind === 'shot' && (
          <>
            <button
              className="button button-quiet"
              type="button"
              onClick={() => onMove(-1)}
              disabled={busy || !canMoveUp}
            >
              {t('shotPanel.up')}
            </button>
            <button
              className="button button-quiet"
              type="button"
              onClick={() => onMove(1)}
              disabled={busy || !canMoveDown}
            >
              {t('shotPanel.down')}
            </button>
          </>
        )}
        <button
          className="button button-secondary"
          type="button"
          onClick={onDiscard}
          disabled={busy || !dirty}
        >
          {t('shotPanel.discard')}
        </button>
        <button
          className="button button-primary"
          type="button"
          onClick={onSave}
          disabled={!canSave}
          {...(saveBlockedReason ? { 'aria-describedby': `${idBase}-save` } : {})}
        >
          {t('shotPanel.save')}
        </button>
        {removal && (
          <button
            className="button button-quiet"
            type="button"
            onClick={onRemove}
            disabled={busy || removal.blocked}
            {...(removal.note ? { 'aria-describedby': `${idBase}-removal` } : {})}
          >
            {t(removal.action === 'archive' ? 'shotPanel.archive' : 'shotPanel.remove')}
          </button>
        )}
      </div>
    </section>
  );
}

/** Asks before leaving a content item while shots hold unsaved values (UNSAVED-SHOT rule 5). */
export function LeaveContentDialog({
  count,
  onStay,
  onLeave,
}: {
  count: number;
  onStay: () => void;
  onLeave: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        className="leave-content-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="leave-content-title"
      >
        <h2 id="leave-content-title">{t('content.leave.title', { count })}</h2>
        <p>{t('content.leave.body')}</p>
        <div className="form-actions">
          <button className="button button-primary" type="button" onClick={onStay}>
            {t('content.leave.stay')}
          </button>
          <button className="button button-secondary" type="button" onClick={onLeave}>
            {t('content.leave.discard')}
          </button>
        </div>
      </section>
    </div>
  );
}

export type ShotEditsState = [ShotEdits, Dispatch<SetStateAction<ShotEdits>>];
