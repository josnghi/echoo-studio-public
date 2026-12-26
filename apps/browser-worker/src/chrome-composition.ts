import { CdpConnectionBroker, type ChromeReleaseAuthority } from './cdp-broker';

type Entry = {
  databaseIdentity: string;
  authorities: ChromeReleaseAuthority[];
  broker: CdpConnectionBroker;
};
// Infrastructure only: no job, page, approval, network recorder or attribution state.
const owners = new Map<string, Entry>();

/** All runtimes in this process share one broker for a configured loopback Chrome resource. */
export function registerChromeBroker(
  endpoint: string,
  databaseIdentity: string,
  authority: ChromeReleaseAuthority,
): {
  broker: CdpConnectionBroker;
  unregister(): void;
} {
  let entry = owners.get(endpoint);
  if (entry && entry.databaseIdentity !== databaseIdentity)
    throw new Error('CHROME_AUTHORITY_DATABASE_MISMATCH');
  if (!entry) {
    const authorities = [authority];
    const current = (): ChromeReleaseAuthority => {
      const first = authorities[0];
      if (!first) throw new Error('CHROME_AUTHORITY_CLOSED');
      return first;
    };
    const broker = new CdpConnectionBroker(endpoint, {
      acquireChromeOwnership: (...args) => current().acquireChromeOwnership(...args),
      assertChromeOwnership: (...args) => current().assertChromeOwnership(...args),
      heartbeatChromeOwnership: (...args) => current().heartbeatChromeOwnership(...args),
      releaseChromeOwnership: (...args) => current().releaseChromeOwnership(...args),
      releaseChromeOwnershipConfirmed: (ownership) => {
        const active = current();
        if (active.releaseChromeOwnershipConfirmed)
          return active.releaseChromeOwnershipConfirmed(ownership);
        active.releaseChromeOwnership(ownership);
        return false;
      },
      allowHeadlessChrome: () => current().allowHeadlessChrome?.() === true,
    });
    entry = { databaseIdentity, authorities, broker };
    owners.set(endpoint, entry);
  } else entry.authorities.push(authority);
  const registered = entry;
  let removed = false;
  return {
    broker: entry.broker,
    unregister() {
      if (removed) return;
      removed = true;
      registered.authorities.splice(registered.authorities.indexOf(authority), 1);
      if (registered.authorities.length === 0) owners.delete(endpoint);
    },
  };
}
