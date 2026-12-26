import { useEffect, useState, type ReactNode } from 'react';
import {
  BrowserApplicationError,
  type StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  MediaSourceInfoView,
  MediaToolingView,
  SystemSettingsView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { studioMessages, useI18n, type MessageKey } from './i18n';

/**
 * M07 2a: the small media-readiness UI for the Product Owner live check. It reads and shows; it does
 * not edit. Bounds are shown only for a supported ffprobe document; anything else is said in words.
 */

function errorCode(error: unknown): string {
  return error instanceof BrowserApplicationError ? error.code : 'default';
}

function known(key: string): MessageKey | null {
  return key in studioMessages.vi ? (key as MessageKey) : null;
}

/** "2000000" µs → "2.000000 s", exactly, without floating point. */
export function formatMicroseconds(value: string): string {
  const negative = value.startsWith('-');
  const digits = (negative ? value.slice(1) : value).padStart(7, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -6)}.${digits.slice(-6)} s`;
}

function rational(value: { num: number; den: number } | null): string {
  return value ? `${String(value.num)}/${String(value.den)}` : '?';
}

/** System Settings → FFmpeg: directory, Save, "Kiểm tra", readiness, versions, short hashes. */
export function MediaToolingCard({
  client,
  settings,
  onSettings,
  loading,
  icon,
}: {
  client: StudioBrowserClient;
  /** Passed in so this module does not import the Studio shell (no import cycle). */
  icon: ReactNode;
  settings: SystemSettingsView | undefined;
  onSettings: (next: SystemSettingsView) => void;
  loading: boolean;
}) {
  const { t } = useI18n();
  const [directory, setDirectory] = useState('');
  const [tooling, setTooling] = useState<MediaToolingView>();
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<MessageKey>();
  const stored = settings?.ffmpegBinDirectory ?? null;

  useEffect(() => setDirectory(stored ?? ''), [stored]);
  useEffect(() => {
    if (!client.mediaToolingStatus) return;
    void client
      .mediaToolingStatus()
      .then(setTooling)
      .catch(() => setTooling(undefined));
  }, [client, stored]);

  const message = (code: string): MessageKey =>
    code === 'SYSTEM_SETTINGS_REVISION_CONFLICT'
      ? 'systemSettings.conflict'
      : (known(`mediaTooling.${code}`) ??
        known(`projectStorage.validation.${code}`) ??
        'systemSettings.error');

  const save = async () => {
    if (!settings || !client.systemSettingsSetMediaTooling) return;
    setSaving(true);
    setError(undefined);
    try {
      const next = await client.systemSettingsSetMediaTooling({
        ffmpegBinDirectory: directory.trim() || null,
        expectedRevision: settings.revision,
      });
      onSettings(next);
    } catch (caught) {
      setError(message(errorCode(caught)));
    } finally {
      setSaving(false);
    }
  };

  const check = async () => {
    if (!client.mediaToolingCheck) return;
    setChecking(true);
    setError(undefined);
    try {
      setTooling(await client.mediaToolingCheck());
    } catch (caught) {
      setError(message(errorCode(caught)));
    } finally {
      setChecking(false);
    }
  };

  const reason = tooling?.reason ? known(`mediaTooling.reason.${tooling.reason}`) : null;
  return (
    <section className="system-settings-card" aria-label={t('mediaTooling.title')}>
      <header className="system-settings-card-header">
        <span className="system-settings-icon-tile">{icon}</span>
        <div>
          <h2>{t('mediaTooling.title')}</h2>
          <p>{t('mediaTooling.help')}</p>
        </div>
      </header>
      <label className="system-settings-field">
        {t('mediaTooling.label')}
        <input
          disabled={loading || saving}
          value={directory}
          onChange={(event) => setDirectory(event.target.value)}
          placeholder={t('mediaTooling.hint')}
        />
      </label>
      <div className="system-settings-actions">
        <button
          className="button button-primary"
          disabled={loading || saving || !settings || !client.systemSettingsSetMediaTooling}
          onClick={() => void save()}
          type="button"
        >
          {saving ? t('systemSettings.saving') : t('mediaTooling.save')}
        </button>
        <button
          className="button button-secondary"
          disabled={loading || checking || !client.mediaToolingCheck}
          onClick={() => void check()}
          type="button"
        >
          {checking ? t('mediaTooling.checking') : t('mediaTooling.check')}
        </button>
      </div>
      {tooling && (
        <div className="media-tooling-status" data-state={tooling.state} role="status">
          <strong>{t(`mediaTooling.state.${tooling.state}` as MessageKey)}</strong>
          {reason && <p className="field-note">{t(reason)}</p>}
          {tooling.state === 'ready' && (
            <>
              {tooling.identityVerification === 'full_hash_fallback' && (
                <p className="field-note">{t('mediaTooling.identityFallback')}</p>
              )}
              <p className="field-note">
                {t('mediaTooling.versions', {
                  ffmpeg: tooling.ffmpegVersion ?? '?',
                  ffprobe: tooling.ffprobeVersion ?? '?',
                  architecture: tooling.architecture ?? '?',
                })}
              </p>
              <p className="field-note">
                {t('mediaTooling.hashes', {
                  ffmpeg: tooling.ffmpegShortHash ?? '?',
                  ffprobe: tooling.ffprobeShortHash ?? '?',
                })}
              </p>
              <p className="field-note">
                {t('mediaTooling.build', {
                  licence: tooling.licence ?? '?',
                  encoders: tooling.encoderCount ?? 0,
                  filters: tooling.filterCount ?? 0,
                })}
              </p>
            </>
          )}
          {tooling.checkedAt && (
            <p className="field-note">{t('mediaTooling.checkedAt', { time: tooling.checkedAt })}</p>
          )}
          {tooling.diagnostic && (
            <p className="field-note">
              {t('mediaTooling.diagnostic', { text: tooling.diagnostic })}
            </p>
          )}
        </div>
      )}
      <p className="field-note">{t('mediaTooling.licence')}</p>
      {error && (
        <p className="system-settings-error" role="alert">
          {t(error)}
        </p>
      )}
    </section>
  );
}

function SourceDetails({
  info,
  src,
  onClose,
}: {
  info: MediaSourceInfoView;
  src: string | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const probe = info.probe;
  let body;
  if (info.tooling.state === 'not_configured') {
    body = <p>{t('mediaSource.notConfigured')}</p>;
  } else if (info.tooling.state !== 'ready' || !probe) {
    body = (
      <p>
        {t('mediaSource.notReady', {
          state: t(`mediaTooling.state.${info.tooling.state}` as MessageKey),
        })}
      </p>
    );
  } else {
    const reason = probe.reason ? known(`mediaSource.reason.${probe.reason}`) : null;
    body = (
      <>
        <p>
          <strong>
            {probe.status === 'supported'
              ? t('mediaSource.supported')
              : t('mediaSource.unsupported', {
                  reason: reason ? t(reason) : (probe.reason ?? '?'),
                })}
          </strong>
        </p>
        {probe.status !== 'supported' && <p className="field-note">{t('mediaSource.noBounds')}</p>}
        {probe.containerDurationMicroseconds && (
          <p className="field-note">
            {t('mediaSource.container', {
              duration: formatMicroseconds(probe.containerDurationMicroseconds),
            })}
          </p>
        )}
        <ul className="media-source-streams">
          {probe.streams.map((stream) => (
            <li key={stream.index}>
              <span>
                {stream.kind === 'video'
                  ? t('mediaSource.streamVideo', {
                      index: stream.index,
                      codec: stream.codec ?? '?',
                      size:
                        stream.width !== null && stream.height !== null
                          ? `${String(stream.width)}×${String(stream.height)}`
                          : '?',
                      fps: rational(stream.fps),
                      timebase: rational(stream.timebase),
                    })
                  : t('mediaSource.streamAudio', {
                      index: stream.index,
                      codec: stream.codec ?? '?',
                      rate: stream.sampleRate ?? '?',
                      channels: stream.channels ?? '?',
                      timebase: rational(stream.timebase),
                    })}
              </span>
              {stream.endPTS !== null && stream.originPTS !== null && (
                <span className="field-note">
                  {t('mediaSource.bounds', {
                    origin: stream.originPTS,
                    end: stream.endPTS,
                    duration: stream.durationMicroseconds
                      ? formatMicroseconds(stream.durationMicroseconds)
                      : '?',
                  })}
                </span>
              )}
              {stream.frameCount !== null && (
                <span className="field-note">
                  {t('mediaSource.frames', {
                    frames: stream.frameCount,
                    keyframes: stream.keyframeCount ?? 0,
                  })}
                </span>
              )}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="media-source-details" aria-label={t('mediaSource.title')}>
      <header className="media-source-details-header">
        <h3>{t('mediaSource.title')}</h3>
        <button className="button button-quiet" type="button" onClick={onClose}>
          {t('common.close')}
        </button>
      </header>
      {src && (
        <figure className="media-source-player">
          <video src={src} controls preload="metadata" />
          <figcaption>{t('mediaSource.player')}</figcaption>
        </figure>
      )}
      {body}
    </div>
  );
}

/** "Thông tin nguồn" on a generated or library video. Reads on open; no write, no edit. */
export function MediaSourceInfoAction({
  client,
  assetId,
}: {
  client: StudioBrowserClient;
  assetId: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<MediaSourceInfoView>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  if (!client.mediaSourceInfo) return null;
  const load = async () => {
    if (!client.mediaSourceInfo) return;
    setLoading(true);
    setError(undefined);
    try {
      setInfo(await client.mediaSourceInfo(assetId));
    } catch (caught) {
      setError(errorCode(caught));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="media-source">
      <button
        className="button button-secondary"
        type="button"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load();
        }}
      >
        {open ? t('mediaSource.close') : t('mediaSource.action')}
      </button>
      {open && loading && <p className="field-note">{t('mediaSource.loading')}</p>}
      {open && error && (
        <p className="system-settings-error" role="alert">
          {t('mediaSource.error', { code: error })}
        </p>
      )}
      {open && info && !loading && (
        <SourceDetails
          info={info}
          src={client.studioManagedAssetUrl?.(assetId) ?? null}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
