import { SqliteStore } from '../../packages/persistence/src/index';
import { FakeClock } from './runtime';
import { FakeMediaTooling, recordedFfprobe, fakeToolIdentity } from './media-tooling';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { EditorImportFiles } from '../../packages/asset-store/src/editor-import';
import { EditorImportService } from '../../packages/application/src/editor-import';
const [db, root, staging, metadata] = process.argv.slice(2) as [string, string, string, string];
const store = new SqliteStore(db, new FakeClock(new Date('2026-10-16T00:00:00.000Z'))),
  tools = new FakeMediaTooling();
tools.next = () => {
  const raw = recordedFfprobe('cfr') as { streams: Array<{ codec_type: string }> };
  raw.streams = raw.streams.filter((s) => s.codec_type === 'audio');
  const r = parseFfprobeDocument(raw, {
    profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
    toolDigest: fakeToolIdentity.toolDigest,
  });
  if (r.status !== 'supported') throw Error(r.reason);
  return { status: 'supported', reason: null, probe: r.probe };
};
const original = tools.probe.bind(tools);
tools.probe = async (dir, file) => {
  const r = await original(dir, file);
  await new Promise((resolve) => setTimeout(resolve, 1200));
  return r;
};
const files = new EditorImportFiles(staging, root, (p) => store.editorImports().referenced(p), {
  leaseMs: 4000,
});
const service = new EditorImportService(
  store.editorImports(),
  files,
  tools,
  () => 'D:\\Application\\ffmpeg\\bin',
  {
    afterPromotion: () => {
      process.exit(77);
    },
  },
);
async function* body() {
  const b = Buffer.alloc(100);
  b.write('RIFF');
  b.write('WAVE', 8);
  yield b;
}
void service.importMedia(JSON.parse(metadata), body()).then(
  () => process.exit(2),
  () => process.exit(3),
);
