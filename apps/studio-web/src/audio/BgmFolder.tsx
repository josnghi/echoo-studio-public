import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui';
import {
  directoryPreference,
  isBgmFile,
  listBgmEntries,
  type BgmDirectory,
  type BgmEntry,
} from './bgm-preference';

export function BgmFolder({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (file: File) => void;
}) {
  const fallbackPicker = useRef<HTMLInputElement>(null);
  const [directory, setDirectory] = useState<BgmDirectory>();
  const [files, setFiles] = useState<BgmEntry[] | null>(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = (
    window as Window & {
      showDirectoryPicker?(options: { mode: 'read'; id: string }): Promise<BgmDirectory>;
    }
  ).showDirectoryPicker;
  const choice = files?.find((file) => file.name === selected);

  function display(entries: BgmEntry[]) {
    setFiles(entries);
    setSelected(entries[0]?.name ?? '');
  }

  useEffect(() => {
    if (!picker) return;
    let active = true;
    void (async () => {
      try {
        const stored = await directoryPreference();
        if (!stored || !active) return;
        setDirectory(stored);
        if ((await stored.queryPermission({ mode: 'read' })) !== 'granted') return;
        const entries = await listBgmEntries(stored);
        if (active) display(entries);
      } catch {
        // The native picker can still open even when preference storage is unavailable.
      }
    })();
    return () => {
      active = false;
    };
  }, [picker]);

  async function load(remembered?: BgmDirectory) {
    if (!picker) {
      fallbackPicker.current?.click();
      return;
    }
    setError('');
    setBusy(true);
    try {
      const chosen = remembered ?? (await picker.call(window, { mode: 'read', id: 'echoo-bgm' }));
      if (remembered && (await chosen.requestPermission({ mode: 'read' })) !== 'granted') {
        setError('Cần quyền đọc thư mục đã chọn.');
        return;
      }
      const entries = await listBgmEntries(chosen);
      setDirectory(chosen);
      display(entries);
      if (!remembered) {
        try {
          await directoryPreference(chosen);
        } catch {
          setError('Trình duyệt chỉ lưu thư mục cho phiên hiện tại.');
        }
      }
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError'))
        setError('Không mở được thư mục nhạc nền.');
    } finally {
      setBusy(false);
    }
  }

  async function choose(entry: BgmEntry) {
    setError('');
    setBusy(true);
    try {
      onChoose(await entry.file());
    } catch {
      setError('Không đọc được tệp nhạc đã chọn.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <input
        ref={(node) => {
          fallbackPicker.current = node;
          node?.setAttribute('webkitdirectory', '');
        }}
        type="file"
        hidden
        aria-label="Thư mục nhạc nền"
        onChange={(e) => {
          const audio = Array.from(e.currentTarget.files ?? [])
            .filter((file) => isBgmFile(file.name))
            .map((file) => ({ name: file.webkitRelativePath, file: async () => file }))
            .sort((a, b) => a.name.localeCompare(b.name));
          display(audio);
          e.currentTarget.value = '';
        }}
      />
      <Button size="sm" disabled={disabled || busy} onClick={() => void load()}>
        {directory ? 'Đổi thư mục nhạc nền' : 'Chọn thư mục nhạc nền'}
      </Button>
      {directory && !files && (
        <Button size="sm" disabled={disabled || busy} onClick={() => void load(directory)}>
          Mở lại {directory.name}
        </Button>
      )}
      {files &&
        (files.length ? (
          <>
            <select
              aria-label="Tệp nhạc nền"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              {files.map((file) => (
                <option key={file.name} value={file.name}>
                  {file.name}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={disabled || busy || !choice}
              onClick={() => choice && void choose(choice)}
            >
              Nhập nhạc đã chọn
            </Button>
          </>
        ) : (
          <p>Thư mục chưa có tệp WAV, MP3 hoặc M4A.</p>
        ))}
      {error && <p role="status">{error}</p>}
    </div>
  );
}
