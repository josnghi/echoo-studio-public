import { useEffect, useRef, useState } from 'react';
import type {
  DirectorPreviewMaterialSection,
  DirectorPreviewPlanItem,
  DirectorPreviewPromptSection,
  DirectorPreviewTarget,
  DirectorPreviewTargetKind,
  DirectorPreviewView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { ProviderCapabilityView } from '../../../packages/loopback-transport/src/contracts/studio';
import { errorCode } from './error-code';
import { useI18n } from './i18n';

/*
 * WS-M09-I1 — the read-only Director preview inside the script-import dialog.
 *
 * It shows what the M09A/B/C engines read from the script the person just checked: director notes,
 * the material plan against the project's library, and — for a route the person picks — the prompt
 * text each shot would get. It has no control that saves, approves, generates or sends anything,
 * and it never blocks the import: the "Nhập vào kịch bản" button does not read it.
 */

export type DirectorPreviewClient = {
  /** Optional on the shared services type; an absent operation is shown by name. */
  studioDirectorPreview?(input: unknown): Promise<DirectorPreviewView>;
  providerCapabilitiesList(): Promise<ProviderCapabilityView[]>;
};

/** Same pairs as the contract's `DIRECTOR_PREVIEW_TARGET_MEDIA`, restated so the browser loads no schema. */
const TARGET_MEDIA: Record<DirectorPreviewTargetKind, 'image' | 'video'> = {
  storyboard_frame: 'image',
  shot_video: 'video',
};

const KIND_LABEL = {
  storyboard_frame: 'directorPreview.kind.storyboard_frame',
  shot_video: 'directorPreview.kind.shot_video',
} as const;

type Route = {
  providerId: string;
  model: string;
  targetKind: DirectorPreviewTargetKind;
  aspectRatios: string[];
};

/** Every route the runtime publishes, one per provider × model × target kind. */
export function directorPreviewRoutes(providers: readonly ProviderCapabilityView[]): Route[] {
  const routes: Route[] = [];
  for (const provider of providers)
    for (const capability of provider.capabilities)
      for (const model of capability.models)
        for (const targetKind of Object.keys(TARGET_MEDIA) as DirectorPreviewTargetKind[])
          if (TARGET_MEDIA[targetKind] === capability.mediaType)
            routes.push({
              providerId: provider.id,
              model,
              targetKind,
              aspectRatios: [...capability.aspectRatios],
            });
  return routes;
}

/**
 * PO Q8: the content's default route — the first provider and model that serve the content's media
 * type (as the generation draft defaults do), at the content's own aspect. Without a content aspect
 * that route lists, there is no default and the prompt section stays in its no-target state.
 */
export function defaultDirectorPreviewTarget(
  providers: readonly ProviderCapabilityView[],
  contentKind: 'image' | 'video',
  defaultAspect: string | null,
): DirectorPreviewTarget | null {
  const targetKind: DirectorPreviewTargetKind =
    contentKind === 'image' ? 'storyboard_frame' : 'shot_video';
  const route = directorPreviewRoutes(providers).find((r) => r.targetKind === targetKind);
  if (!route || !defaultAspect || !route.aspectRatios.includes(defaultAspect)) return null;
  return {
    providerId: route.providerId,
    model: route.model,
    aspectRatio: defaultAspect,
    targetKind,
  };
}

const routeKey = (r: { providerId: string; model: string; targetKind: string }) =>
  JSON.stringify([r.providerId, r.model, r.targetKind]);

export function DirectorPreview({
  client,
  contentId,
  contentKind,
  defaultAspect,
  sourceText,
  target,
  onTarget,
}: {
  client: DirectorPreviewClient;
  contentId: string;
  contentKind: 'image' | 'video';
  defaultAspect: string | null;
  /** The source the M06 preview was checked with; the dialog unmounts this on any edit. */
  sourceText: string;
  /** `undefined` until a person (or the content default) chose; `null` is "no route". */
  target: DirectorPreviewTarget | null | undefined;
  onTarget: (target: DirectorPreviewTarget | null) => void;
}) {
  const { t } = useI18n();
  const [providers, setProviders] = useState<ProviderCapabilityView[]>();
  const [view, setView] = useState<DirectorPreviewView>();
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);

  useEffect(() => {
    let live = true;
    client.providerCapabilitiesList().then(
      (list) => {
        if (live) setProviders(list);
      },
      () => {
        if (live) setProviders([]);
      },
    );
    return () => {
      live = false;
    };
  }, [client]);

  useEffect(() => {
    if (providers && target === undefined)
      onTarget(defaultDirectorPreviewTarget(providers, contentKind, defaultAspect));
  }, [providers, target, contentKind, defaultAspect, onTarget]);

  useEffect(() => {
    if (target === undefined) return;
    const current = ++sequence.current;
    if (!client.studioDirectorPreview) {
      setView(undefined);
      setFailure('STUDIO_DIRECTOR_PREVIEW_UNSUPPORTED');
      return;
    }
    setLoading(true);
    setFailure('');
    client.studioDirectorPreview({ contentId, sourceText, target }).then(
      (result) => {
        if (current !== sequence.current) return;
        setView(result);
        setLoading(false);
      },
      (error: unknown) => {
        if (current !== sequence.current) return;
        setView(undefined);
        setFailure(errorCode(error) || 'DIRECTOR_PREVIEW_FAILED');
        setLoading(false);
      },
    );
  }, [client, contentId, sourceText, target]);

  const routes = directorPreviewRoutes(providers ?? []);
  const chosen = target ? routes.find((r) => routeKey(r) === routeKey(target)) : undefined;

  return (
    <section className="director-preview" aria-label={t('directorPreview.title')}>
      <header>
        <h4>{t('directorPreview.title')}</h4>
        <p className="field-note">{t('directorPreview.readOnly')}</p>
      </header>
      <div className="generation-fields">
        <label>
          {t('directorPreview.route')}
          <select
            value={target && chosen ? routeKey(target) : ''}
            disabled={!providers}
            onChange={(event) => {
              const route = routes.find((r) => routeKey(r) === event.target.value);
              if (!route) return onTarget(null);
              const aspectRatio =
                target && route.aspectRatios.includes(target.aspectRatio)
                  ? target.aspectRatio
                  : route.aspectRatios[0];
              onTarget(
                aspectRatio
                  ? {
                      providerId: route.providerId,
                      model: route.model,
                      targetKind: route.targetKind,
                      aspectRatio,
                    }
                  : null,
              );
            }}
          >
            <option value="">{t('directorPreview.noRoute')}</option>
            {routes.map((route) => (
              <option key={routeKey(route)} value={routeKey(route)}>
                {route.providerId} · {route.model} · {t(KIND_LABEL[route.targetKind])}
              </option>
            ))}
          </select>
        </label>
        {target && chosen && (
          <label>
            {t('directorPreview.aspect')}
            <select
              value={target.aspectRatio}
              onChange={(event) => onTarget({ ...target, aspectRatio: event.target.value })}
            >
              {chosen.aspectRatios.map((aspect) => (
                <option key={aspect} value={aspect}>
                  {aspect}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {loading && <p className="field-note">{t('common.loading')}</p>}
      {failure && (
        <p className="provider-notice" role="status">
          {t('directorPreview.failed')} <span className="mono">{failure}</span>
        </p>
      )}
      {view && !loading && (
        <>
          <DirectorSection view={view} />
          <MaterialSection section={view.material} />
          <PromptSection section={view.prompt} />
        </>
      )}
    </section>
  );
}

function Reasons({ reasons }: { reasons: Array<{ reason: string; ids: string[] }> }) {
  return (
    <ul>
      {reasons.map((r, index) => (
        <li key={index} className="mono">
          {r.reason}
          {r.ids.length > 0 ? ` · ${r.ids.join(', ')}` : ''}
        </li>
      ))}
    </ul>
  );
}

function where(sceneOrder: number | null, shotOrder: number | null) {
  if (sceneOrder === null) return '';
  return shotOrder === null
    ? `C${String(sceneOrder)}`
    : `C${String(sceneOrder)}·S${String(shotOrder)}`;
}

function DirectorSection({ view }: { view: DirectorPreviewView }) {
  const { t } = useI18n();
  const section = view.director;
  return (
    <section className="director-preview-section" aria-label={t('directorPreview.director')}>
      <h5>{t('directorPreview.director')}</h5>
      {section.state === 'refused' ? (
        <div className="provider-notice" role="status">
          <p>{t('directorPreview.refused')}</p>
          <Reasons reasons={section.reasons} />
        </div>
      ) : (
        <>
          <p className="field-note">
            {t('directorPreview.shots', {
              shots: section.shots.length,
              unusable: section.shots.filter((s) => !s.usable).length,
            })}
          </p>
          {section.findings.length === 0 ? (
            <p className="field-note">{t('directorPreview.noFindings')}</p>
          ) : (
            <ul>
              {section.findings.map((f, index) => (
                <li key={index}>
                  <span className="mono">
                    {f.severity} · {f.code}
                  </span>{' '}
                  {where(f.sceneOrder, f.shotOrder)}
                  {f.downgradedByFlag ? ` · ${f.downgradedByFlag}` : ''}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function PlanItem({ item }: { item: DirectorPreviewPlanItem }) {
  const { t } = useI18n();
  return (
    <li data-plan-action={item.action}>
      <span className="mono">{item.action}</span>
      {item.paid && (
        // Q12: a paid alternative is an inert proposal; it has no control here.
        <span className="compatibility-warning"> {t('directorPreview.paidSeparate')}</span>
      )}
    </li>
  );
}

function MaterialSection({ section }: { section: DirectorPreviewMaterialSection }) {
  const { t } = useI18n();
  return (
    <section className="director-preview-section" aria-label={t('directorPreview.material')}>
      <h5>{t('directorPreview.material')}</h5>
      {section.state === 'blocked' ? (
        <p className="field-note mono">{section.reason}</p>
      ) : section.state === 'refused' ? (
        <div className="provider-notice" role="status">
          <p>{t('directorPreview.refused')}</p>
          <Reasons reasons={section.reasons} />
        </div>
      ) : (
        <>
          <p className="field-note">
            {section.libraryComplete
              ? t('directorPreview.libraryComplete', { rows: section.libraryRowsRead })
              : t('directorPreview.libraryIncomplete', { cap: section.libraryCap })}
          </p>
          <ul>
            {section.requirements.map((r) => (
              <li key={r.requirementId}>
                {where(r.sceneOrder, r.shotOrder)} · {r.kind} · {r.subjectLabel} ·{' '}
                <span className="mono">{r.matchState}</span>
                {r.selectedLabel ? ` · ${r.selectedLabel}` : ''}
              </li>
            ))}
          </ul>
          {section.items.length > 0 && (
            <>
              <p className="field-note">{t('directorPreview.planItems')}</p>
              <ul>
                {section.items.map((item) => (
                  <PlanItem key={item.planItemId} item={item} />
                ))}
              </ul>
            </>
          )}
          {section.findings.map((f, index) => (
            <p key={index} className="field-note mono">
              {f.severity} · {f.code}
            </p>
          ))}
        </>
      )}
    </section>
  );
}

function PromptSection({ section }: { section: DirectorPreviewPromptSection }) {
  const { t } = useI18n();
  return (
    <section className="director-preview-section" aria-label={t('directorPreview.prompt')}>
      <h5>{t('directorPreview.prompt')}</h5>
      {section.state === 'no_target' ? (
        <p className="field-note" data-prompt-state="no_target">
          {t('directorPreview.noTarget')}
        </p>
      ) : section.state === 'blocked' ? (
        <p className="field-note mono">{section.reason}</p>
      ) : section.state === 'refused' ? (
        <div className="provider-notice" role="status">
          <p>{t('directorPreview.refused')}</p>
          <Reasons reasons={section.reasons} />
        </div>
      ) : (
        <>
          {section.packages.map((p) => (
            <article key={p.shotSpecId}>
              <strong>{where(p.sceneOrder, p.shotOrder)}</strong>{' '}
              <span className="mono">
                {p.usedChars}/{p.maxChars}
                {p.duration ? ` · ${p.duration}` : ''}
              </span>
              <pre className="director-preview-text">{p.renderedText}</pre>
            </article>
          ))}
          {section.refusals.map((r, index) => (
            <div key={index} className="provider-notice">
              <strong>{where(r.sceneOrder, r.shotOrder)}</strong>
              <Reasons reasons={r.reasons} />
            </div>
          ))}
        </>
      )}
    </section>
  );
}
