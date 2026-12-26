import { PromptAssistSettings } from './PromptAssistSettings';
import { useEffect, useState } from 'react';
import {
  BrowserApplicationError,
  type StudioBrowserClient,
  type StudioDecisionClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  PresenceStateView,
  SystemSettingsView as SettingsView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { StudioIcon } from './M06Studio';
import { MediaToolingCard } from './MediaSource';
import { PageHeading, PresenceSetting } from './StudioViews';
import { studioMessages, useI18n, type MessageKey } from './i18n';

function errorCode(error: unknown): string {
  return error instanceof BrowserApplicationError ? error.code : 'default';
}

/** Milliseconds shown as seconds with one decimal place: 500 → "0.5". */
export function launchDelaySeconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(1);
}

/** Seconds typed by the operator → integer milliseconds, or `null` when outside 0–10 in 0.1 steps. */
export function launchDelayMilliseconds(seconds: string): number | null {
  const match = /^(\d{1,2})(?:\.(\d))?$/u.exec(seconds.trim());
  if (!match) return null;
  const milliseconds = Number(match[1]) * 1000 + Number(match[2] ?? '0') * 100;
  return milliseconds <= 10000 ? milliseconds : null;
}

function messageFor(code: string): MessageKey {
  if (code === 'SYSTEM_SETTINGS_REVISION_CONFLICT') return 'systemSettings.conflict';
  const key = `projectStorage.validation.${code}` as MessageKey;
  return key in studioMessages.vi ? key : 'systemSettings.error';
}

export function SystemSettingsView({
  client,
  decisionClient,
  presence,
  onPresenceChanged,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  presence?: PresenceStateView;
  onPresenceChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<SettingsView>();
  const [parent, setParent] = useState('');
  const [loading, setLoading] = useState(typeof client.systemSettingsGet === 'function');
  const [savingParent, setSavingParent] = useState(false);
  const [picking, setPicking] = useState(false);
  const [savingRecon, setSavingRecon] = useState(false);
  const [savingHeadless, setSavingHeadless] = useState(false);
  const [savingLimits, setSavingLimits] = useState(false);
  const [concurrentJobs, setConcurrentJobs] = useState('');
  const [inFlightCredits, setInFlightCredits] = useState('');
  const [launchDelay, setLaunchDelay] = useState('');
  const [error, setError] = useState<MessageKey>();

  const reload = async (): Promise<SettingsView | undefined> => {
    if (!client.systemSettingsGet) return undefined;
    const next = await client.systemSettingsGet();
    setSettings(next);
    setParent(next.defaultMediaOutputParent ?? '');
    setConcurrentJobs(String(next.maxConcurrentJobs));
    setInFlightCredits(String(next.maxInFlightCredits));
    setLaunchDelay(launchDelaySeconds(next.liveLaunchStaggerMs));
    return next;
  };

  useEffect(() => {
    if (!client.systemSettingsGet) return;
    void client
      .systemSettingsGet()
      .then((next) => {
        setSettings(next);
        setParent(next.defaultMediaOutputParent ?? '');
        setConcurrentJobs(String(next.maxConcurrentJobs));
        setInFlightCredits(String(next.maxInFlightCredits));
        setLaunchDelay(launchDelaySeconds(next.liveLaunchStaggerMs));
      })
      .catch((caught: unknown) => setError(messageFor(errorCode(caught))))
      .finally(() => setLoading(false));
  }, [client]);

  const save = async (
    nextParent: string | null,
    nextRecon = settings?.providerLibraryReconEnabled,
    limits?: { maxConcurrentJobs: number; maxInFlightCredits: number; liveLaunchStaggerMs: number },
    nextHeadless?: boolean,
  ) => {
    if (!settings || nextRecon === undefined || !client.systemSettingsSet) return;
    setError(undefined);
    try {
      const next = await client.systemSettingsSet({
        providerLibraryReconEnabled: nextRecon,
        // Sent only when the switch is toggled; absent keeps the stored value.
        ...(nextHeadless === undefined ? {} : { allowHeadlessChrome: nextHeadless }),
        maxConcurrentJobs: limits?.maxConcurrentJobs ?? settings.maxConcurrentJobs,
        maxInFlightCredits: limits?.maxInFlightCredits ?? settings.maxInFlightCredits,
        liveLaunchStaggerMs: limits?.liveLaunchStaggerMs ?? settings.liveLaunchStaggerMs,
        defaultMediaOutputParent: nextParent,
        expectedRevision: settings.revision,
      });
      setSettings(next);
      setParent(next.defaultMediaOutputParent ?? '');
      setConcurrentJobs(String(next.maxConcurrentJobs));
      setInFlightCredits(String(next.maxInFlightCredits));
      setLaunchDelay(launchDelaySeconds(next.liveLaunchStaggerMs));
      return true;
    } catch (caught) {
      const code = errorCode(caught);
      if (code === 'SYSTEM_SETTINGS_REVISION_CONFLICT') {
        try {
          await reload();
        } catch {
          // The original conflict is still the most helpful truthful message.
        }
      }
      setError(messageFor(code));
      return false;
    }
  };

  const saveParent = async () => {
    setSavingParent(true);
    await save(parent.trim() || null);
    setSavingParent(false);
  };

  const clearParent = async () => {
    setSavingParent(true);
    await save(null);
    setSavingParent(false);
  };

  const pickParent = async () => {
    if (!client.systemSettingsPickFolder) return;
    setPicking(true);
    setError(undefined);
    try {
      const result = await client.systemSettingsPickFolder();
      if (result.status === 'selected') setParent(result.path);
      else if (result.status === 'failed') setError(messageFor(result.reason));
    } catch (caught) {
      setError(messageFor(errorCode(caught)));
    } finally {
      setPicking(false);
    }
  };

  const toggleRecon = async () => {
    if (!settings) return;
    setSavingRecon(true);
    await save(settings.defaultMediaOutputParent, !settings.providerLibraryReconEnabled);
    setSavingRecon(false);
  };

  const toggleHeadless = async () => {
    if (!settings) return;
    setSavingHeadless(true);
    await save(
      settings.defaultMediaOutputParent,
      settings.providerLibraryReconEnabled,
      undefined,
      !settings.allowHeadlessChrome,
    );
    setSavingHeadless(false);
  };

  const saveLimits = async () => {
    if (!settings) return;
    if (!/^[1-4]$/u.test(concurrentJobs)) {
      setError('systemSettings.limits.jobsError');
      return;
    }
    const credits = Number(inFlightCredits);
    if (!/^\d+$/u.test(inFlightCredits) || credits > 400000) {
      setError('systemSettings.limits.creditsError');
      return;
    }
    // An unedited field keeps the stored milliseconds exactly, even one the display rounds.
    const launchStagger =
      launchDelay === launchDelaySeconds(settings.liveLaunchStaggerMs)
        ? settings.liveLaunchStaggerMs
        : launchDelayMilliseconds(launchDelay);
    if (launchStagger === null) {
      setError('systemSettings.limits.launchDelayError');
      return;
    }
    setSavingLimits(true);
    try {
      await save(settings.defaultMediaOutputParent, settings.providerLibraryReconEnabled, {
        maxConcurrentJobs: Number(concurrentJobs),
        maxInFlightCredits: credits,
        liveLaunchStaggerMs: launchStagger,
      });
    } finally {
      setSavingLimits(false);
    }
  };

  return (
    <section className="system-settings" aria-label={t('systemSettings.title')}>
      <PageHeading title={t('systemSettings.title')} subtitle={t('systemSettings.subtitle')} />
      <PromptAssistSettings client={client} />
      <section className="system-settings-card system-settings-presence-card">
        <header className="system-settings-card-header">
          <span className="system-settings-icon-tile">
            <StudioIcon name="shield" />
          </span>
        </header>
        <PresenceSetting
          decisionClient={decisionClient}
          presence={presence}
          onChanged={onPresenceChanged}
        />
      </section>
      <section className="system-settings-card">
        <header className="system-settings-card-header">
          <span className="system-settings-icon-tile">
            <StudioIcon name="folder" />
          </span>
          <div>
            <h2>{t('systemSettings.output.title')}</h2>
            <p>{t('systemSettings.output.help')}</p>
          </div>
        </header>
        <label className="system-settings-field">
          {t('systemSettings.output.label')}
          <input
            disabled={loading || savingParent}
            value={parent}
            onChange={(event) => setParent(event.target.value)}
            placeholder={t('systemSettings.output.hint')}
          />
        </label>
        <div className="system-settings-actions">
          <button
            className="button button-secondary"
            disabled={loading || picking || !client.systemSettingsPickFolder}
            onClick={() => void pickParent()}
            type="button"
          >
            {picking ? t('systemSettings.output.picking') : t('systemSettings.output.pick')}
          </button>
          <button
            className="button button-primary"
            disabled={loading || savingParent || !settings}
            onClick={() => void saveParent()}
            type="button"
          >
            {savingParent ? t('systemSettings.saving') : t('systemSettings.output.save')}
          </button>
          <button
            className="button button-secondary"
            disabled={loading || savingParent || !settings?.defaultMediaOutputParent}
            onClick={() => void clearParent()}
            type="button"
          >
            {t('systemSettings.output.clear')}
          </button>
        </div>
      </section>
      <section className="system-settings-card">
        <header className="system-settings-card-header">
          <span className="system-settings-icon-tile">
            <StudioIcon name="refresh" />
          </span>
          <div>
            <h2>{t('systemSettings.recon.title')}</h2>
            <p>{t('systemSettings.recon.help')}</p>
          </div>
        </header>
        <button
          aria-checked={settings?.providerLibraryReconEnabled ?? false}
          aria-label={t('systemSettings.recon.title')}
          className="project-storage-switch"
          disabled={loading || savingRecon || !settings}
          onClick={() => void toggleRecon()}
          role="switch"
          type="button"
        >
          <span className="project-storage-switch-knob" aria-hidden="true" />
        </button>
        {savingRecon && <p className="field-note">{t('systemSettings.saving')}</p>}
      </section>
      <section className="system-settings-card">
        <header className="system-settings-card-header">
          <span className="system-settings-icon-tile">
            <StudioIcon name="shield" />
          </span>
          <div>
            <h2>{t('systemSettings.headless.title')}</h2>
            <p>{t('systemSettings.headless.help')}</p>
          </div>
        </header>
        <button
          aria-checked={settings?.allowHeadlessChrome ?? false}
          aria-label={t('systemSettings.headless.title')}
          className="project-storage-switch"
          disabled={loading || savingHeadless || !settings}
          onClick={() => void toggleHeadless()}
          role="switch"
          type="button"
        >
          <span className="project-storage-switch-knob" aria-hidden="true" />
        </button>
        {savingHeadless && <p className="field-note">{t('systemSettings.saving')}</p>}
      </section>
      <section className="system-settings-card">
        <header className="system-settings-card-header">
          <span className="system-settings-icon-tile">
            <StudioIcon name="shield" />
          </span>
          <div>
            <h2>{t('systemSettings.limits.title')}</h2>
            <p>{t('systemSettings.limits.help', { count: settings?.maxConcurrentJobs ?? 1 })}</p>
          </div>
        </header>
        <label className="system-settings-field">
          {t('systemSettings.limits.jobs')}
          <input
            type="number"
            min="1"
            max="4"
            step="1"
            disabled={loading || savingLimits || !settings}
            value={concurrentJobs}
            onChange={(event) => setConcurrentJobs(event.target.value)}
          />
        </label>
        <label className="system-settings-field">
          {t('systemSettings.limits.credits')}
          <input
            type="number"
            min="0"
            max="400000"
            step="1"
            disabled={loading || savingLimits || !settings}
            value={inFlightCredits}
            onChange={(event) => setInFlightCredits(event.target.value)}
          />
        </label>
        <label className="system-settings-field">
          {t('systemSettings.limits.launchDelay')}
          <input
            type="number"
            min="0"
            max="10"
            step="0.1"
            disabled={loading || savingLimits || !settings}
            value={launchDelay}
            onChange={(event) => setLaunchDelay(event.target.value)}
          />
        </label>
        <p className="field-note">{t('systemSettings.limits.launchDelayHelp')}</p>
        <p className="field-note">{t('systemSettings.limits.noKill')}</p>
        <div className="system-settings-actions">
          <button
            className="button button-primary"
            disabled={loading || savingLimits || !settings}
            onClick={() => void saveLimits()}
            type="button"
          >
            {savingLimits ? t('systemSettings.saving') : t('systemSettings.limits.save')}
          </button>
        </div>
      </section>
      <MediaToolingCard
        client={client}
        icon={<StudioIcon name="folder" />}
        settings={settings}
        loading={loading}
        onSettings={setSettings}
      />
      <section className="system-settings-card" data-placeholder="systemSettings.secrets.title">
        <header className="system-settings-card-header">
          <span className="system-settings-icon-tile">
            <StudioIcon name="key" />
          </span>
          <div>
            <span className="dev-badge">{t('placeholder.badge')}</span>
            <h2>{t('systemSettings.secrets.title')}</h2>
            <p>{t('systemSettings.secrets.help')}</p>
          </div>
        </header>
      </section>
      {error && (
        <p className="system-settings-error" role="alert">
          {t(error)}
        </p>
      )}
    </section>
  );
}
