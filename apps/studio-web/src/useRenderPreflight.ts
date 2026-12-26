import { useEffect, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  EditorAssemblyPin,
  RenderPreflight,
} from '../../../packages/loopback-transport/src/contracts/index';
import { codeOf } from './editor-stage-state';

/** An observation only: prepare and submit always revalidate on the control plane. */
export function useRenderPreflight(
  client: StudioBrowserClient,
  pin: EditorAssemblyPin | null,
  refreshKey = 0,
) {
  const key = JSON.stringify(pin);
  const [state, setState] = useState<{
    key: string;
    value: RenderPreflight | null;
    loading: boolean;
    failure: string | null;
  }>({ key: '', value: null, loading: false, failure: null });
  useEffect(() => {
    let active = true,
      serial = 0;
    const refresh = async () => {
      const ticket = ++serial;
      if (!pin || !client.render?.preflight) {
        setState({
          key,
          value: null,
          loading: false,
          failure: pin ? 'render_not_supported' : null,
        });
        return;
      }
      setState({ key, value: null, loading: true, failure: null });
      try {
        const value = await client.render.preflight({ pin });
        if (active && ticket === serial) setState({ key, value, loading: false, failure: null });
      } catch (error) {
        if (active && ticket === serial)
          setState({ key, value: null, loading: false, failure: codeOf(error) });
      }
    };
    const check = () => {
      if (document.visibilityState !== 'hidden') void refresh();
    };
    void refresh();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      serial++;
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [client, key, refreshKey]);
  return state.key === key ? state : { value: null, loading: Boolean(pin), failure: null };
}
