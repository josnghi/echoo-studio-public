import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BrowserApplicationError,
  type MediaRegisterSourceInput,
  type StudioBrowserClient,
} from '../../../packages/loopback-transport/src/browser-client/index';

/**
 * M07 2b-i: every durable editor change is one shared command with a real command id. Commands run
 * one at a time (so two edits never overlap on one timeline), and the one in flight is kept as the
 * single pending envelope: a lost connection or a reload replays that same id, and the server's
 * receipt decides what happened. Nothing else is persisted in the browser.
 */
export type EditorEnvelope =
  | { route: 'create'; input: Record<string, unknown> & { commandId: string } }
  | { route: 'command'; input: Record<string, unknown> & { commandId: string } }
  | { route: 'root'; input: Record<string, unknown> & { commandId: string } }
  | { route: 'register'; input: MediaRegisterSourceInput };

export type EditorSaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'offline'; envelope: EditorEnvelope }
  | { kind: 'refused'; code: string };

export class EditorCommandRefused extends Error {
  public constructor(public readonly code: string) {
    super(code);
    this.name = 'EditorCommandRefused';
  }
}
export class EditorCommandOffline extends Error {
  public constructor() {
    super('EDITOR_COMMAND_OFFLINE');
    this.name = 'EditorCommandOffline';
  }
}

export const editorPendingStorageKey = (contentId: string) => `echoo.editor.pending.${contentId}`;

function readPending(key: string): EditorEnvelope | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as EditorEnvelope;
    return value && typeof value === 'object' && 'route' in value && 'input' in value
      ? value
      : null;
  } catch {
    return null;
  }
}
function writePending(key: string, envelope: EditorEnvelope | null): void {
  try {
    if (envelope) window.sessionStorage.setItem(key, JSON.stringify(envelope));
    else window.sessionStorage.removeItem(key);
  } catch {
    // Without storage the envelope still lives for this page; a reload then reads the head.
  }
}

export async function sendEditorEnvelope(
  client: StudioBrowserClient,
  envelope: EditorEnvelope,
): Promise<unknown> {
  switch (envelope.route) {
    case 'create':
      if (!client.studioEditorCreate) throw new EditorCommandRefused('EDITOR_FEATURE_UNSUPPORTED');
      return client.studioEditorCreate(envelope.input);
    case 'command':
      if (!client.studioEditorCommand) throw new EditorCommandRefused('EDITOR_FEATURE_UNSUPPORTED');
      return client.studioEditorCommand(envelope.input);
    case 'root':
      if (!client.studioEditorRootCommand)
        throw new EditorCommandRefused('EDITOR_FEATURE_UNSUPPORTED');
      return client.studioEditorRootCommand(envelope.input);
    case 'register':
      if (!client.mediaRegisterSource) throw new EditorCommandRefused('EDITOR_FEATURE_UNSUPPORTED');
      return client.mediaRegisterSource(envelope.input);
  }
}

/** A refusal is the server's answer; anything else (no answer) leaves the envelope pending. */
function isRefusal(error: unknown): error is BrowserApplicationError | EditorCommandRefused {
  return error instanceof BrowserApplicationError || error instanceof EditorCommandRefused;
}

export function useEditorCommands(
  client: StudioBrowserClient,
  contentId: string,
  onCommitted: () => Promise<void> | void,
) {
  const storageKey = editorPendingStorageKey(contentId);
  const [state, setState] = useState<EditorSaveState>(() => {
    const pending = readPending(storageKey);
    return pending ? { kind: 'offline', envelope: pending } : { kind: 'idle' };
  });
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const offline = useRef<EditorEnvelope | null>(readPending(storageKey));
  const committed = useRef(onCommitted);
  committed.current = onCommitted;

  const attempt = useCallback(
    async (envelope: EditorEnvelope): Promise<unknown> => {
      setState({ kind: 'saving' });
      writePending(storageKey, envelope);
      try {
        const result = await sendEditorEnvelope(client, envelope);
        offline.current = null;
        writePending(storageKey, null);
        setState({ kind: 'saved' });
        await committed.current();
        return result;
      } catch (error) {
        if (isRefusal(error)) {
          offline.current = null;
          writePending(storageKey, null);
          setState({ kind: 'refused', code: error.code });
          throw new EditorCommandRefused(error.code);
        }
        offline.current = envelope;
        setState({ kind: 'offline', envelope });
        throw new EditorCommandOffline();
      }
    },
    [client, storageKey],
  );

  /** Queues one command behind the one in flight. Refused while an unsent one waits for replay. */
  const run = useCallback(
    (envelope: EditorEnvelope): Promise<unknown> => {
      const next = chain.current
        .catch(() => undefined)
        .then(() => {
          // Nothing new is sent while an unanswered command waits; the person replays it first.
          if (offline.current && offline.current.input.commandId !== envelope.input.commandId)
            throw new EditorCommandRefused('EDITOR_COMMAND_OFFLINE');
          return attempt(envelope);
        });
      chain.current = next;
      return next;
    },
    [attempt],
  );

  /** Replays the pending envelope with its own command id. */
  const retry = useCallback((): Promise<unknown> => {
    const envelope = offline.current;
    if (!envelope) return Promise.resolve(undefined);
    return run(envelope);
  }, [run]);

  // A reload while a command was pending replays that same command once.
  useEffect(() => {
    if (offline.current) void retry().catch(() => undefined);
  }, [retry]);

  const refuseIntent = (code: string) => {
    if (!offline.current) setState({ kind: 'refused', code });
  };
  return {
    state,
    run,
    retry,
    refuseIntent,
    pending: state.kind === 'saving' || state.kind === 'offline',
  };
}
