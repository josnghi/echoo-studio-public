import type { TimelineDocumentV1 } from '../../contracts/src/studio-editor';

type Clip = TimelineDocumentV1['clips'][number];
type Timebase = { num: number; den: number };
export type LinkedGroupAlignment =
  | { state: 'single' }
  | { state: 'aligned'; members: Clip[] }
  | { state: 'diverged' | 'unresolved'; reason: string };

/** Exact equality in rational seconds; never round mixed native clocks to a common tick. */
export function sameLinkedSourceTime(a: string, aClock: Timebase, b: string, bClock: Timebase) {
  return (
    BigInt(a) * BigInt(aClock.num) * BigInt(bClock.den) ===
    BigInt(b) * BigInt(bClock.num) * BigInt(aClock.den)
  );
}

/** Resolve clocks from existing pinned segment metadata; the timeline has no per-clip clock. */
export function linkedGroupAlignment(
  doc: TimelineDocumentV1,
  clipId: string,
  timebase: (member: Clip) => Timebase | undefined,
): LinkedGroupAlignment {
  const clip = doc.clips.find((c) => c.id === clipId && !c.archived);
  if (!clip) return { state: 'unresolved', reason: 'clip_missing' };
  const references = doc.linkedGroups.filter((g) => g.clipIds.includes(clipId));
  if (clip.linkedGroupId === null)
    return references.length
      ? { state: 'unresolved', reason: 'group_reference' }
      : { state: 'single' };
  const groups = doc.linkedGroups.filter((g) => g.id === clip.linkedGroupId);
  const group = groups[0];
  if (
    groups.length !== 1 ||
    references.length !== 1 ||
    references[0] !== group ||
    !group ||
    group.clipIds.length < 2 ||
    new Set(group.clipIds).size !== group.clipIds.length
  )
    return { state: 'unresolved', reason: 'group_members' };
  const members: Clip[] = [];
  for (const id of group.clipIds) {
    const matches = doc.clips.filter((c) => c.id === id && !c.archived);
    const member = matches[0];
    if (
      matches.length !== 1 ||
      member?.linkedGroupId !== group.id ||
      doc.linkedGroups.some((g) => g !== group && g.clipIds.includes(id))
    )
      return { state: 'unresolved', reason: 'group_members' };
    members.push(member);
  }
  if (
    doc.clips.some(
      (c) => !c.archived && c.linkedGroupId === group.id && !group.clipIds.includes(c.id),
    )
  )
    return { state: 'unresolved', reason: 'group_members' };
  try {
    const clock = (member: Clip) => {
      const value = timebase(member);
      return value &&
        Number.isSafeInteger(value.num) &&
        value.num > 0 &&
        Number.isSafeInteger(value.den) &&
        value.den > 0
        ? value
        : undefined;
    };
    const baseClock = clock(clip);
    if (!baseClock) return { state: 'unresolved', reason: 'timebase' };
    for (const member of members) {
      const memberClock = clock(member);
      if (!memberClock) return { state: 'unresolved', reason: 'timebase' };
      if (
        member.segmentId !== clip.segmentId ||
        member.segmentRevision !== clip.segmentRevision ||
        BigInt(member.startFrame) !== BigInt(clip.startFrame) ||
        BigInt(member.durationFrames) !== BigInt(clip.durationFrames) ||
        BigInt(member.speed.num) * BigInt(clip.speed.den) !==
          BigInt(clip.speed.num) * BigInt(member.speed.den) ||
        member.compositionGroupId !== null ||
        !sameLinkedSourceTime(member.sourceInPTS, memberClock, clip.sourceInPTS, baseClock) ||
        !sameLinkedSourceTime(member.sourceOutPTS, memberClock, clip.sourceOutPTS, baseClock)
      )
        return { state: 'diverged', reason: 'member_edit' };
    }
  } catch {
    return { state: 'unresolved', reason: 'timebase' };
  }
  return { state: 'aligned', members };
}
