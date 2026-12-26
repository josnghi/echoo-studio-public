import { sanitizeEvidenceUrl } from './surface-evidence';

/** A diagnostic action can be noisy; this bounds durable post-Create request evidence. */
export const GOOGLE_FLOW_POST_CREATE_NETWORK_EVENT_CAP = 32;

export type PostCreateNetworkEvent = {
  sanitizedPath: string;
  method: string;
  status?: number;
  requestSeen: true;
  responseSeen: boolean;
  relativeMilliseconds: number;
};

export type PostCreateNetworkEvidence = {
  events: PostCreateNetworkEvent[];
  totalRequestCount: number;
  eventsDropped: number;
  truncated: boolean;
};

function boundedRelativeMilliseconds(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.trunc(value), 24 * 60 * 60 * 1000));
}

function safeMethod(value: string): string {
  const normalized = value.toUpperCase();
  return /^[A-Z]{1,16}$/u.test(normalized) ? normalized : 'UNKNOWN';
}

/**
 * Records request/response metadata without ever accepting headers, query strings, or bodies.
 * The opaque key is memory-only and exists solely to join a later response to its request.
 */
export class PostCreateNetworkRecorder<Key extends object = object> {
  private readonly events: PostCreateNetworkEvent[] = [];
  private readonly byRequest = new Map<Key, PostCreateNetworkEvent>();
  private totalRequestCount = 0;

  public constructor(private readonly cap = GOOGLE_FLOW_POST_CREATE_NETWORK_EVENT_CAP) {
    if (!Number.isInteger(cap) || cap < 1) throw new Error('NETWORK_EVENT_CAP_INVALID');
  }

  public recordRequest(
    key: Key,
    input: { url: string; method: string; relativeMilliseconds: number },
  ): void {
    this.totalRequestCount += 1;
    if (this.events.length >= this.cap) return;
    const event: PostCreateNetworkEvent = {
      sanitizedPath: sanitizeEvidenceUrl(input.url).path,
      method: safeMethod(input.method),
      requestSeen: true,
      responseSeen: false,
      relativeMilliseconds: boundedRelativeMilliseconds(input.relativeMilliseconds),
    };
    this.events.push(event);
    this.byRequest.set(key, event);
  }

  public recordResponse(key: Key, input: { status: number; relativeMilliseconds: number }): void {
    const event = this.byRequest.get(key);
    if (!event) return;
    event.responseSeen = true;
    if (Number.isInteger(input.status) && input.status >= 100 && input.status <= 599) {
      event.status = input.status;
    }
    event.relativeMilliseconds = boundedRelativeMilliseconds(input.relativeMilliseconds);
  }

  public snapshot(): PostCreateNetworkEvidence {
    const eventsDropped = Math.max(0, this.totalRequestCount - this.events.length);
    return {
      events: this.events.map((event) => ({ ...event })),
      totalRequestCount: this.totalRequestCount,
      eventsDropped,
      truncated: eventsDropped > 0,
    };
  }
}

export function emptyPostCreateNetworkEvidence(): PostCreateNetworkEvidence {
  return { events: [], totalRequestCount: 0, eventsDropped: 0, truncated: false };
}
