import { Component, createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { BrowserApplicationError } from '../../../packages/loopback-transport/src/browser-client/index';
import { ControlPlaneTransportError } from '../../../packages/loopback-transport/src/contracts/errors';
import { providerMessage, useI18n, type Locale } from './i18n';
import { ErrorReportButton, type ErrorReportFields } from './StudioPrimitives';
import { isStudioSessionFailure, SessionRecovery } from './session-recovery';
import { errorCode } from './error-code';

type FailureContext = Partial<Pick<ErrorReportFields, 'project' | 'scene' | 'jobId' | 'provider'>>;

type StudioFailure = {
  message: string;
  fields: ErrorReportFields;
  sessionFailure: boolean;
};

type StudioErrorApi = {
  capture<T>(operation: () => Promise<T>, context?: FailureContext): Promise<T | undefined>;
  report(error: unknown, context?: FailureContext): void;
  clear(): void;
};

const StudioErrorContext = createContext<StudioErrorApi | null>(null);

function normalizedFailure(error: unknown, context: FailureContext = {}): StudioFailure {
  const known =
    error instanceof BrowserApplicationError || error instanceof ControlPlaneTransportError
      ? error
      : null;
  const message =
    error instanceof Error && error.message ? error.message : 'Unexpected Studio error';
  const correlationId =
    error instanceof BrowserApplicationError && error.correlationId
      ? error.correlationId
      : 'not_available';
  return {
    message,
    sessionFailure: isStudioSessionFailure(error),
    fields: {
      time: new Date().toISOString(),
      project: context.project ?? 'not_available',
      scene: context.scene ?? 'not_available',
      errorCode:
        known?.code ??
        (isStudioSessionFailure(error) ? errorCode(error) : 'UNEXPECTED_STUDIO_ERROR'),
      correlationId,
      jobId: context.jobId ?? 'not_available',
      provider: context.provider ?? 'not_available',
      locatorVersion: 'not_available',
      appVersion: '1',
    },
  };
}

class StudioErrorBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  public state = { failed: false };

  public static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  public componentDidCatch(error: Error): void {
    this.props.onError(error);
  }

  public render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function StudioErrorProvider({ children, locale }: { children: ReactNode; locale: Locale }) {
  const { t } = useI18n();
  const [failure, setFailure] = useState<StudioFailure | null>(null);
  const api = useMemo<StudioErrorApi>(
    () => ({
      async capture<T>(operation: () => Promise<T>, context?: FailureContext) {
        try {
          return await operation();
        } catch (error) {
          setFailure(normalizedFailure(error, context));
          return undefined;
        }
      },
      report(error: unknown, context?: FailureContext) {
        setFailure(normalizedFailure(error, context));
      },
      clear() {
        setFailure(null);
      },
    }),
    [],
  );
  return (
    <StudioErrorContext.Provider value={api}>
      <StudioErrorBoundary onError={(error) => api.report(error)}>{children}</StudioErrorBoundary>
      {failure && (
        <aside className="studio-error-surface" role="alert" aria-live="assertive">
          <div>
            <strong>{t('error.title')}</strong>
            {failure.sessionFailure ? (
              <SessionRecovery error={{ code: failure.fields.errorCode }} />
            ) : (
              <p>{providerMessage(locale, failure.message)}</p>
            )}
          </div>
          <div className="studio-error-actions">
            <ErrorReportButton fields={failure.fields} />
            <button type="button" onClick={() => api.clear()}>
              {t('common.close')}
            </button>
          </div>
        </aside>
      )}
    </StudioErrorContext.Provider>
  );
}

export function useStudioErrors(): StudioErrorApi {
  const value = useContext(StudioErrorContext);
  if (!value) throw new Error('StudioErrorProvider is missing');
  return value;
}
