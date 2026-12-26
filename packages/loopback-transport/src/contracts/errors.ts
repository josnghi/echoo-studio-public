export const transportErrorCodes = [
  'CONTROL_PLANE_UNAVAILABLE',
  'CONTROL_PLANE_TIMEOUT',
  'CONTROL_PLANE_IDENTITY_MISMATCH',
  'CONTROL_PLANE_UNAUTHORIZED',
  'CONTROL_PLANE_ALREADY_RUNNING',
  'CONTROL_PLANE_PORT_IN_USE',
  'CONTROL_PLANE_PROTOCOL_MISMATCH',
  'CONTROL_PLANE_RESPONSE_INVALID',
] as const;
export type TransportErrorCode = (typeof transportErrorCodes)[number];

export class ControlPlaneTransportError extends Error {
  public constructor(
    public readonly code: TransportErrorCode,
    public readonly publicMessage: string,
    public readonly retryable: boolean,
  ) {
    super(publicMessage);
    this.name = 'ControlPlaneTransportError';
  }
}
