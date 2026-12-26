/** Infrastructure authority only; never a generation permit or a job lease. */
export type ChromeOwnership = {
  resourceId: string;
  owner: string;
  epoch: number;
};

export interface ChromeOwnershipPort {
  acquireChromeOwnership(
    resourceId: string,
    owner: string,
    leaseMilliseconds: number,
  ): ChromeOwnership | null;
  heartbeatChromeOwnership(ownership: ChromeOwnership, leaseMilliseconds: number): void;
  assertChromeOwnership(ownership: ChromeOwnership): void;
  releaseChromeOwnership(ownership: ChromeOwnership): void;
}
