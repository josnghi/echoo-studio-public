/** An unsaved QC suggestion follows its shot until its prompt editor opens. Never saves a draft. */
import type { PromptSource } from '../../../packages/loopback-transport/src/contracts/studio-production';

const pending = new Map<string, { text: string; source?: PromptSource }>();
const listeners = new Set<() => void>();
const keyOf = (contentId: string, shotId: string) => JSON.stringify([contentId, shotId]);
export function stageShotPromptDraft(
  contentId: string,
  shotId: string,
  text: string,
  source?: PromptSource,
) {
  pending.set(keyOf(contentId, shotId), { text, ...(source ? { source } : {}) });
  for (const notify of listeners) notify();
}
export function subscribeShotPromptDraft(
  contentId: string,
  shotId: string,
  use: (text: string, source?: PromptSource) => void,
) {
  const key = keyOf(contentId, shotId);
  const receive = () => {
    const draft = pending.get(key);
    if (draft === undefined) return;
    pending.delete(key);
    if (draft.source) use(draft.text, draft.source);
    else use(draft.text);
  };
  listeners.add(receive);
  receive();
  return () => {
    listeners.delete(receive);
  };
}
