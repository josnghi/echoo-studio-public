import { useEffect, useState } from 'react';
import type {
  PromptAssistSettings as Settings,
  StudioPromptAssistClient,
} from '../../../packages/loopback-transport/src/contracts/studio-production';

export function PromptAssistSettings({ client }: { client: StudioPromptAssistClient }) {
  const [settings, setSettings] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let disposed = false;
    void client
      .studioPromptAssistSettingsGet?.()
      .then((next) => {
        if (!disposed) setSettings(next);
      })
      .catch(() => {
        if (!disposed) setMessage('Không đọc được cài đặt AI — tải lại Studio');
      });
    return () => {
      disposed = true;
    };
  }, [client]);
  const save = async () => {
    if (!settings || !client.studioPromptAssistSettingsSet) return;
    setBusy(true);
    try {
      setSettings(await client.studioPromptAssistSettingsSet(settings));
      setMessage('Đã lưu cài đặt AI');
    } catch {
      setMessage('Không lưu được cài đặt AI — thử lại');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="system-settings-card" aria-label="Viết prompt bằng AI">
      <h2>Viết prompt bằng AI</h2>
      <label>
        Skills folder
        <input
          value={settings?.skillsFolder ?? ''}
          disabled={!settings || busy}
          onChange={(e) => settings && setSettings({ ...settings, skillsFolder: e.target.value })}
        />
      </label>
      <label>
        agy path
        <input
          value={settings?.agyPath ?? ''}
          disabled={!settings || busy}
          onChange={(e) => settings && setSettings({ ...settings, agyPath: e.target.value })}
        />
      </label>
      <button type="button" disabled={!settings || busy} onClick={() => void save()}>
        Lưu cài đặt AI
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
