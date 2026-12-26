import { useRef, useState } from 'react';
import type { DirectorShotProposalView } from '../../../packages/loopback-transport/src/contracts/index';
import { errorCode } from './error-code';
import { useI18n } from './i18n';

type Target = {
  providerId: string;
  model: string;
  targetKind: 'storyboard_frame' | 'shot_video';
  aspectRatio: string;
  generationDuration?: string;
  videoMode?: 'Frames' | 'Ingredients' | undefined;
};
export function DirectorShotPanel({
  client,
  contentId,
  shotId,
  target,
  referenceContext,
  pickableKeys,
  onFillSlots,
  onFillPrompt,
  onApplyRegenerationBrief,
}: {
  client: { studioDirectorShotProposal?(input: unknown): Promise<DirectorShotProposalView> };
  contentId: string;
  shotId: string;
  target: Target;
  referenceContext: string;
  pickableKeys: readonly string[];
  onFillSlots: (
    slots: Array<{
      role: 'character' | 'product' | 'location' | 'style' | 'other' | 'video';
      key: string;
    }>,
  ) => void;
  onFillPrompt: (text: string) => void;
  onApplyRegenerationBrief?: (brief: { prompt: string; duration: string | null }) => void;
}) {
  const { t } = useI18n();
  const signature = JSON.stringify([contentId, shotId, target, referenceContext]);
  const current = useRef(signature);
  current.current = signature;
  const [shown, setShown] = useState<{ signature: string; view: DirectorShotProposalView }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const stale = shown !== undefined && shown.signature !== signature;
  const load = async () => {
    const requested = signature;
    setBusy(true);
    setError('');
    try {
      if (!client.studioDirectorShotProposal)
        throw Object.assign(new Error('Director shot proposal unavailable'), {
          code: 'STUDIO_DIRECTOR_SHOT_PROPOSAL_UNSUPPORTED',
        });
      const view = await client.studioDirectorShotProposal({ contentId, shotId, target });
      if (current.current === requested) setShown({ signature: requested, view });
    } catch (e) {
      if (current.current === requested) setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };
  const view = shown?.view;
  const slots = view?.material?.proposedSlots ?? [];
  const missing = slots.filter((s) => !pickableKeys.includes(s.key));
  return (
    <section aria-label={t('directorShot.title')}>
      <h4>{t('directorShot.title')}</h4>
      <button type="button" disabled={busy} onClick={() => void load()}>
        {t(shown ? 'directorShot.refresh' : 'directorShot.load')}
      </button>
      {error && <p role="alert">{error}</p>}
      {stale && <p role="status">{t('directorShot.stale')}</p>}
      {view && (
        <>
          <p>{view.shotStatus}</p>
          {view.director && (
            <>
              <p>{Object.values(view.director.camera).filter(Boolean).join(' · ')}</p>
              {view.director.findings.map((f, i) => (
                <p key={i}>
                  {f.severity}: {f.code}
                </p>
              ))}
            </>
          )}
          {view.material?.requirements.map((r, i) => (
            <p key={i}>
              {r.kind}: {r.subjectLabel} — {r.matchState}
            </p>
          ))}
          {view.material?.items.map((item, i) => (
            <p key={i}>
              {item.action}
              {item.paid ? ' — ' + t('directorShot.paid') : ''}
            </p>
          ))}
          {missing.map((s) => (
            <p key={s.key}>
              {t('directorShot.unresolved')}: {s.key}
            </p>
          ))}
          {slots.length > 0 && (
            <button
              type="button"
              disabled={stale || view.shotStatus !== 'ready'}
              onClick={() => onFillSlots(slots.filter((s) => pickableKeys.includes(s.key)))}
            >
              {t('directorShot.fillSlots')}
            </button>
          )}
          {view.regenerationBrief && (
            <section aria-label={t('directorShot.briefTitle')}>
              <p>{t('si.quota', view.regenerationBrief.directorBriefQuota)}</p>
              <p>
                {view.regenerationBrief.state} ·{' '}
                {view.regenerationBrief.route ?? view.regenerationBrief.domainRoute ?? ''}
              </p>
              {view.regenerationBrief.proposedProviderDuration && (
                <p>{view.regenerationBrief.proposedProviderDuration}</p>
              )}
              <p>{view.regenerationBrief.addressedDefects.join(', ')}</p>
              {view.regenerationBrief.unmappedDefects.length > 0 && (
                <p>
                  {t('directorShot.briefUnmapped')}:{' '}
                  {view.regenerationBrief.unmappedDefects.join(', ')}
                </p>
              )}
              {view.regenerationBrief.state === 'exhausted' && (
                <p role="status">
                  {t('directorShot.briefExhausted')} ·{' '}
                  {view.regenerationBrief.stopReason ?? view.regenerationBrief.domainRoute}
                </p>
              )}
              {view.regenerationBrief.state === 'resolved' && (
                <p role="status">{t('directorShot.briefResolved')}</p>
              )}
              {view.regenerationBrief.state === 'stale' && (
                <p role="status">{t('directorShot.briefStale')}</p>
              )}
              {view.regenerationBrief.state === 'corrupt' && (
                <p role="status">{t('directorShot.briefCorrupt')}</p>
              )}
              {view.regenerationBrief.repairPrompt.state === 'ready' ? (
                <pre>{view.regenerationBrief.repairPrompt.renderedText}</pre>
              ) : (
                <p>{view.regenerationBrief.repairPrompt.reasons.join(', ')}</p>
              )}
              <button
                type="button"
                disabled={
                  stale ||
                  view.shotStatus !== 'ready' ||
                  view.regenerationBrief.state !== 'active' ||
                  view.regenerationBrief.repairPrompt.state !== 'ready'
                }
                onClick={() => {
                  const brief = view.regenerationBrief;
                  if (!brief || brief.state !== 'active' || brief.repairPrompt.state !== 'ready')
                    return;
                  setShown({
                    view,
                    signature: JSON.stringify([
                      contentId,
                      shotId,
                      {
                        ...target,
                        ...(brief.proposedProviderDuration
                          ? { generationDuration: brief.proposedProviderDuration }
                          : {}),
                      },
                      referenceContext,
                    ]),
                  });
                  onApplyRegenerationBrief?.({
                    prompt: brief.repairPrompt.renderedText,
                    duration: brief.proposedProviderDuration,
                  });
                }}
              >
                {t('directorShot.applyRegenerationBrief')}
              </button>
            </section>
          )}
          {view.prompt.state === 'ready' ? (
            <>
              <pre>{view.prompt.renderedText}</pre>
              <p>
                {view.prompt.budget.usedChars}/{view.prompt.budget.maxChars} ·{' '}
                {view.prompt.target.editorialDurationSeconds ?? '—'} /{' '}
                {view.prompt.target.duration ?? '—'}
              </p>
              <button
                type="button"
                disabled={stale || view.shotStatus !== 'ready'}
                onClick={() => {
                  if (view.prompt.state === 'ready') onFillPrompt(view.prompt.renderedText);
                }}
              >
                {t('directorShot.fillPrompt')}
              </button>
            </>
          ) : (
            <p>
              {view.prompt.state}: {view.prompt.reasons.join(', ')}
            </p>
          )}
        </>
      )}
    </section>
  );
}
