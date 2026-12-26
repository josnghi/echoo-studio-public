type Permission = { mode: 'read' };

export type BgmDirectory = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
  queryPermission(options: Permission): Promise<PermissionState>;
  requestPermission(options: Permission): Promise<PermissionState>;
};

export type BgmEntry = { name: string; file: () => Promise<File> };
export const isBgmFile = (name: string) => /\.(wav|mp3|m4a)$/iu.test(name);

export function directoryPreference(handle?: BgmDirectory): Promise<BgmDirectory | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('echoo-film-audio', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('preferences');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('preferences', handle ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('preferences');
      const request = handle ? store.put(handle, 'bgm-directory') : store.get('bgm-directory');
      transaction.oncomplete = () => {
        db.close();
        resolve(handle ?? (request.result as BgmDirectory | undefined));
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    };
  });
}

export async function listBgmEntries(directory: BgmDirectory, prefix = ''): Promise<BgmEntry[]> {
  const entries: BgmEntry[] = [];
  for await (const handle of directory.values()) {
    const name = prefix + handle.name;
    if (handle.kind === 'directory') {
      entries.push(...(await listBgmEntries(handle as BgmDirectory, name + '/')));
    } else if (isBgmFile(name)) {
      entries.push({ name, file: () => (handle as FileSystemFileHandle).getFile() });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}
