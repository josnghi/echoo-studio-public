import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  canonicalPresenceSnapshot,
  HUMAN_PRESENCE_CODE_ALPHABET,
  HUMAN_PRESENCE_CODE_GROUP,
  HUMAN_PRESENCE_CODE_LENGTH,
  HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED,
  HUMAN_PRESENCE_PROOF_CODE_MISMATCH,
  HUMAN_PRESENCE_PROOF_CONTENT_CHANGED,
  HUMAN_PRESENCE_PROOF_DECISION_MISMATCH,
  HUMAN_PRESENCE_PROOF_EXPIRED,
  HUMAN_PRESENCE_PROOF_NOT_FOUND,
  HUMAN_PRESENCE_PROOF_PURPOSE_MISMATCH,
  HUMAN_PRESENCE_PROOF_SUBJECT_MISMATCH,
  presenceSubjectIdentity,
  type HumanPresenceProofRecord,
  type PresenceDecision,
  type PresenceProofPurpose,
  type PresenceSubject,
} from '../../contracts/src/index';

/**
 * The digest a presence proof is bound to (D-081).
 *
 * One function, called by issuance and by verification, over the one canonical serializer in
 * `contracts/src/presence`. That is the point rather than a tidiness preference: two digest
 * functions that agree today are two that will disagree after the next field is added, and the
 * failure mode is the silent, safe-looking one — a proof that still verifies although the content
 * it described has moved.
 *
 * It lives here rather than beside the serializer because hashing needs `node:crypto`, and nothing
 * the Studio bundle can reach may import that.
 */
export function presenceSnapshotDigest(subject: PresenceSubject): string {
  return createHash('sha256').update(canonicalPresenceSnapshot(subject), 'utf8').digest('hex');
}

/**
 * The comparable form of an out-of-band code.
 *
 * The channel prints the code in dashed groups because that is what a person can read back without
 * losing their place; a person typing it may or may not reproduce the dashes and may or may not
 * hold shift. Normalizing both sides means the mechanism is not quietly a test of transcription
 * style. It removes no entropy: the alphabet contains neither lowercase letters nor a dash.
 */
export function normalizePresenceCode(code: string): string {
  return code.toUpperCase().replaceAll(/[^0-9A-Z]/gu, '');
}

/**
 * What is stored instead of the code.
 *
 * Salted with the proof's nonce, so a hash lifted out of the database is useless against any other
 * proof and two proofs that happened to draw the same code do not share a stored value. The nonce
 * rather than the proof id, because the nonce is generated before the row exists and the id is not
 * — and a salt that has to wait for the insert is a salt that gets skipped.
 */
export function presenceCodeHash(nonce: string, code: string): string {
  return createHash('sha256')
    .update(`${nonce}:${normalizePresenceCode(code)}`, 'utf8')
    .digest('hex');
}

/** Fresh per-proof randomness. Salts the stored code hash and distinguishes identical snapshots. */
export function newPresenceNonce(): string {
  return randomBytes(16).toString('hex');
}

/**
 * A fresh out-of-band code.
 *
 * Rejection sampling over the 32-symbol alphabet rather than a modulo of a random byte: a modulo
 * would make the first eight symbols very slightly likelier than the rest, which costs nothing to
 * avoid and is exactly the sort of detail nobody revisits once written. Twenty symbols is 100 bits,
 * so the code is not guessable inside the two minutes it lives.
 */
export function newPresenceCode(): string {
  const symbols: string[] = [];
  const ceiling = 256 - (256 % HUMAN_PRESENCE_CODE_ALPHABET.length);
  while (symbols.length < HUMAN_PRESENCE_CODE_LENGTH) {
    for (const byte of randomBytes(HUMAN_PRESENCE_CODE_LENGTH)) {
      if (symbols.length === HUMAN_PRESENCE_CODE_LENGTH) break;
      if (byte >= ceiling) continue;
      const symbol = HUMAN_PRESENCE_CODE_ALPHABET.charAt(
        byte % HUMAN_PRESENCE_CODE_ALPHABET.length,
      );
      symbols.push(symbol);
    }
  }
  const groups: string[] = [];
  for (let index = 0; index < symbols.length; index += HUMAN_PRESENCE_CODE_GROUP) {
    groups.push(symbols.slice(index, index + HUMAN_PRESENCE_CODE_GROUP).join(''));
  }
  return groups.join('-');
}

/**
 * Constant-time hash comparison. The length check comes first because `timingSafeEqual` throws on a
 * length mismatch instead of returning `false`.
 */
function hashEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

export type PresenceVerification =
  { ok: true; proof: HumanPresenceProofRecord } | { ok: false; code: string };

/**
 * The second layer, at the application boundary (D-080).
 *
 * The transport gate from D-062 is untouched and still refuses every bearer credential before the
 * body is read. This runs inside it and answers a question the transport cannot: not "which
 * principal sent this?" but "did a person, present now, agree to exactly this?".
 *
 * Everything fails closed. No branch reaches `ok: true` by default, every refusal names its own
 * stable code, and single use is deliberately **not** decided here — that is decided by the durable
 * write, because a use-check outside the transaction is a check two callers can both pass.
 *
 * Order affects only which refusal a caller sees first; every path refuses.
 */
export function verifyPresenceProof(input: {
  proof: HumanPresenceProofRecord | null;
  submittedCode: string;
  expectedPurpose: PresenceProofPurpose;
  expectedDecision: PresenceDecision;
  /** The consequential content as it stands **now**, not as it stood when the proof was minted. */
  subject: PresenceSubject;
  now: Date;
}): PresenceVerification {
  const { proof } = input;
  if (!proof) return { ok: false, code: HUMAN_PRESENCE_PROOF_NOT_FOUND };
  if (!hashEqual(presenceCodeHash(proof.nonce, input.submittedCode), proof.codeHash)) {
    return { ok: false, code: HUMAN_PRESENCE_PROOF_CODE_MISMATCH };
  }
  // Before every binding check, because a spent proof is usually *also* a proof whose subject has
  // since moved — the decision it authorized moved it. Reporting "the content changed" for "you
  // already used this" would hide the invariant that matters and leave it untestable. The durable
  // write still owns the guarantee; this only decides which true thing the caller is told first.
  if (proof.consumed) return { ok: false, code: HUMAN_PRESENCE_PROOF_ALREADY_CONSUMED };
  if (input.now.getTime() >= Date.parse(proof.expiresAt)) {
    return { ok: false, code: HUMAN_PRESENCE_PROOF_EXPIRED };
  }
  if (proof.purpose !== input.expectedPurpose) {
    return { ok: false, code: HUMAN_PRESENCE_PROOF_PURPOSE_MISMATCH };
  }
  if (proof.subjectId !== presenceSubjectIdentity(input.subject).subjectId) {
    return { ok: false, code: HUMAN_PRESENCE_PROOF_SUBJECT_MISMATCH };
  }
  if (proof.decision !== input.expectedDecision) {
    return { ok: false, code: HUMAN_PRESENCE_PROOF_DECISION_MISMATCH };
  }
  if (proof.snapshotDigest !== presenceSnapshotDigest(input.subject)) {
    return { ok: false, code: HUMAN_PRESENCE_PROOF_CONTENT_CHANGED };
  }
  return { ok: true, proof };
}
