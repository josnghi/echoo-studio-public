export {
  planImportedAudio,
  type ImportAudioRole,
} from '../../../packages/loopback-transport/src/contracts/editor-import';
/** Browser hashing covers metadata only, never the uploaded media body. */
export async function importedSegmentIdentity(ownerId: string, sourceId: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify([ownerId, sourceId])),
    ),
  );
  return (
    'iseg_' +
    [...digest]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32)
  );
}
