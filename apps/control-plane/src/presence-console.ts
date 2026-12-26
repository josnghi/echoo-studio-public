import type {
  HumanPresenceChannel,
  HumanPresenceNotice,
} from '../../../packages/contracts/src/index';

/**
 * The operator-console presence channel (D-081).
 *
 * The code is written to the control-plane process's own standard output — the terminal the local
 * user started Echoo Studio in. That stream is not reachable from the Studio page: the page's
 * `connect-src` is `'self'`, it has no filesystem access, and there is no route, cookie, or header
 * that renders a process's stdout. So a caller with a full Studio session, the exact Origin, and
 * the correct CSRF token can ask for a code and still not read one.
 *
 * **What this proves.** Someone with access to the console of the process that owns the database
 * read a fresh 100-bit code and typed it back into the Studio, within two minutes, for exactly the
 * decision and exactly the content named beside it.
 *
 * **What this does not prove**, stated plainly because an overclaim here is worse than no claim at
 * all — it is what stops people looking for the next hole:
 *
 *   * not *who* the person is. There is no identity, no authentication, and no attestation. It
 *     shows presence at a console, not the presence of a particular human being;
 *   * not that a human read it rather than a program. Any process able to read this stdout — a
 *     terminal multiplexer, a log collector, a wrapper that captured the child's pipes, a debugger
 *     attached to the process — can obtain the code as easily as a person can;
 *   * nothing at all against an agent with OS-level access to the terminal, the process, or the
 *     database file. This separates the browser channel from the issuance channel; it does not
 *     defend the machine from itself;
 *   * no hardware root of trust. No TPM, no biometric, no OS credential, no signature. If those
 *     are wanted later they are a different channel behind the same port, not a stronger reading
 *     of this one;
 *   * nothing about intent beyond the fields printed beside the code. A person who approves without
 *     reading them has approved just as validly.
 *
 * What it *does* close is precisely KI-105: an agent that fully controls the Studio page can no
 * longer approve, because the evidence it would need never enters the page's world.
 */
export class ConsolePresenceChannel implements HumanPresenceChannel {
  public readonly label = 'operator_console';

  public constructor(private readonly write: (line: string) => void = defaultWrite) {}

  public publish(notice: HumanPresenceNotice): void {
    // Fixed fields only: identifiers, a revision, the decision, a digest prefix, and the deadline.
    // No script text, no note, no filesystem location — the console is a screen a person reads, and
    // it is held to the same content rule as an audit row.
    this.write(
      [
        '',
        '--- Echoo Studio human-presence code -------------------------------------',
        `  code       ${notice.code}`,
        `  decision   ${notice.decision}`,
        `  about      ${notice.purpose} ${notice.subjectId} r${String(notice.subjectRevision)}`,
        `  content    ${notice.snapshotDigest.slice(0, 16)}`,
        `  expires    ${notice.expiresAt}`,
        `  proof      ${notice.proofId}`,
        '  Type this code into Echoo Studio. It works once, for this decision only.',
        '--------------------------------------------------------------------------',
        '',
      ].join('\n'),
    );
  }
}

function defaultWrite(line: string): void {
  process.stdout.write(`${line}\n`);
}
