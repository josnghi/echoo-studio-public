/** Phase A only: instrument the existing M09C runner without changing product code. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createSupplierCli,
  nodeSupplierCliFiles,
} from '../../packages/adapters/src/supplier-cli/runner';
import { agyDialect } from '../../packages/adapters/src/supplier-cli/agy';
import { createSupplierProcessRunner } from '../../packages/adapters/src/supplier-cli/process';
import { promptSkillContext } from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { promptEngineAssist } from '../../packages/application/src/prompt-engine-service';
import type { SupplierCliRequest } from '../../packages/contracts/src/supplier-cli';
import type { StudioPromptAssistJob } from '../../packages/contracts/src/studio-prompt-assist';

async function main() {
  const mode = process.argv[2] ?? '';
  if (
    !['frames', 'sheet', 'frames-attachment', 'm09c-ledger', 'm09c-no-ledger'].includes(mode ?? '')
  )
    throw new Error('mode required');
  const root = process.cwd();
  const work = path.join(root, 'tmp/m08-aiqc-phase-a');
  const settings = JSON.parse(
    await readFile(path.join(root, '.echoo-data/prompt-assist/settings.json'), 'utf8'),
  ).settings;
  const scratch = path.join(work, 'scratch');
  await mkdir(scratch, { recursive: true });
  const started = performance.now();
  const marks: Record<string, number> = {};
  const events: { ms: number; event: string }[] = [];
  const processRunner = createSupplierProcessRunner();
  const port = createSupplierCli({
    dialect: agyDialect,
    executablePath: settings.agyPath,
    contextRoot: mode.startsWith('m09c') ? settings.skillsFolder : path.join(work, 'context'),
    scratchRoot: scratch,
    files: {
      ...nodeSupplierCliFiles,
      mkdir: async (target) => {
        if (path.basename(target) === 'workspace') marks.stageStart = performance.now();
        await nodeSupplierCliFiles.mkdir(target);
      },
    },
    processRunner: async (request) => {
      const mainCall = request.args.some((arg) => arg.startsWith('--print='));
      if (!mainCall) return processRunner(request);
      marks.stageEnd = performance.now();
      marks.processStart = performance.now();
      return processRunner({
        ...request,
        onSpawn: () => {
          marks.spawn = performance.now();
          request.onSpawn?.();
        },
        onLine: (line) => {
          try {
            const e = JSON.parse(line);
            marks.firstEvent ??= performance.now();
            events.push({ ms: performance.now() - started, event: e.event });
            if (e.event === 'result') marks.result = performance.now();
            if (events.length === 1 || e.event === 'result')
              console.log(
                JSON.stringify({
                  mode,
                  event: e.event,
                  ms: Math.round(performance.now() - started),
                }),
              );
          } catch {
            /* Existing parser handles invalid lines. */
          }
          request.onLine(line);
        },
      });
    },
  });
  let result: unknown;
  let supplier: unknown;
  if (mode.startsWith('m09c')) {
    const sourceId = 'assist_a50a66ac29044e88b6fefbb5f7425cb3';
    const source = JSON.parse(
      await readFile(path.join(root, '.echoo-data/prompt-assist', sourceId + '.json'), 'utf8'),
    ) as StudioPromptAssistJob;
    if (!source.input || !source.context || !source.deterministic)
      throw new Error('source snapshot missing');
    let { files } = await promptSkillContext(settings, 'film', source.input.target.model);
    if (mode === 'm09c-no-ledger')
      files = files.filter((f) => !f.endsWith('prompt-lessons-ledger.md'));
    result = await promptEngineAssist(source.deterministic, [port], {
      enabled: true,
      mode: 'live',
      ...source.input,
      shotContext: source.context,
      files,
      onResult: (r) => {
        supplier = r;
      },
      runOptions: {
        onEvent: (e) => {
          if (e.kind === 'progress')
            events.push({ ms: performance.now() - started, event: e.stage });
        },
      },
    });
  } else {
    const files = mode === 'sheet' ? ['sheet.png'] : ['f1.png', 'f2.png', 'f3.png', 'f4.png'];
    let prompt =
      mode === 'sheet'
        ? 'Inspect the image context/sheet.png. It is a labelled contact sheet. Describe tiles 2, 5 and 7, identified by their displayed timecode. For each return subject, clothing, action, background, dominant colours, subject position/framing, visible defects with location and details you cannot resolve at this tile size. Return JSON only. Do not generate media or change files.'
        : 'Inspect all four image files under context/. For each file return the main subject, what they wear and do, the background, dominant colours, subject position (left/centre/right; close/wide), and visible defects with their location; state none when none is evident. Also identify which two files are from the same shot and describe the differences. Return one JSON object with frames and pairing. Ground every claim in visible pixels; admit if you cannot view an image. Do not generate media or change files.';
    if (mode === 'frames-attachment') prompt += '\n' + files.map((f) => '@context/' + f).join(' ');
    const request: SupplierCliRequest = {
      requestId: 'm08_phase_a_' + mode.replaceAll('-', '_'),
      prompt,
      context: { files },
      responseFormat: 'json',
      jsonSchema: {
        type: 'object',
        properties:
          mode === 'sheet'
            ? { frames: { type: 'array', items: { type: 'object', additionalProperties: true } } }
            : {
                frames: { type: 'array', items: { type: 'object', additionalProperties: true } },
                pairing: { type: 'object', additionalProperties: true },
              },
        required: mode === 'sheet' ? ['frames'] : ['frames', 'pairing'],
        additionalProperties: false,
      },
      timeoutMs: 600000,
    };
    await port.check();
    result = await port.run(request);
    supplier = result;
  }
  marks.end = performance.now();
  const delta = (a: string, b: string) =>
    marks[a] !== undefined && marks[b] !== undefined ? Math.round(marks[b] - marks[a]) : null;
  const timings = {
    contextStagingMs: delta('stageStart', 'stageEnd'),
    agyStartToFirstEventMs: delta('processStart', 'firstEvent'),
    firstEventToResultMs: delta('firstEvent', 'result'),
    totalMs: Math.round(marks.end - started),
    preStagingMs: marks.stageStart ? Math.round(marks.stageStart - started) : null,
    postResultMs: delta('result', 'end'),
  };
  await writeFile(
    path.join(work, mode + '.json'),
    JSON.stringify({ mode, timings, events, supplier, result }, null, 2),
  );
  console.log(JSON.stringify({ mode, timings, status: (supplier as { status?: string })?.status }));
}
void main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'spike failed');
  process.exitCode = 1;
});
