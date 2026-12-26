import { copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { EchooApplication, HumanDecisionApplication } from '../../packages/application/src/index';
import { StudioEditorService } from '../../packages/application/src/studio-editor';
import { SqliteStore } from '../../packages/persistence/src/index';
import { startLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { BrowserControlPlaneClient } from '../../packages/loopback-transport/src/browser-client/index';
import { LoopbackServiceClient } from '../../packages/loopback-transport/src/service-client/index';
import { editorHash } from '../../packages/persistence/src/studio-editor';
import type {
  EditorCommand,
  EditorCreate,
  EditorRootCommand,
} from '../../packages/contracts/src/studio-editor';
import * as render from '../../packages/domain/src/editor-render';
import {
  commandFixture,
  coreDocument,
  setupOperations,
  editorNow,
} from '../helpers/editor-commands';
import { emptyEditorDocument, editorFixtureDigest as digest } from '../helpers/editor';
import {
  outputFixture,
  toolchainFixture,
  renderFixture,
  renderBuilderForTest,
} from '../helpers/editor-render';
import { FakeClock } from '../helpers/runtime';
import { rawLoopbackRequest } from '../helpers/studio';

describe('M07 transport-command/headless parity', () => {
  it('commits identical revisions, pins, origins and history through guarded client/server requests and direct typed application calls', async () => {
    const builder = await renderBuilderForTest();
    vi.spyOn(render, 'buildRenderSpec').mockImplementation(builder);
    const h = await commandFixture();
    h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = path.join(h.dir, 'headless.sqlite');
    copyFileSync(h.dbFile, file);
    const directStore = new SqliteStore(file, new FakeClock(new Date(editorNow)), {
      editorFixturesForTesting: true,
    });
    const direct = new EchooApplication(directStore),
      otherDb = new DatabaseSync(file);
    const server = await startLoopbackServer({
      stateRoot: path.join(h.dir, 'server'),
      webRoot: h.dir,
      port: 0,
      now: () => new Date(editorNow),
      initialize: () => ({
        services: h.app,
        decisions: new HumanDecisionApplication(h.store),
        close: async () => {
          return;
        },
      }),
    });
    // Only synthetic test session state lives here; it is never printed or persisted in evidence.
    let testCookie = '';
    const guarded = new BrowserControlPlaneClient({
      fetchImplementation: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('Origin', `http://127.0.0.1:${server.port}`);
        if (testCookie) headers.set('Cookie', testCookie);
        const response = await rawLoopbackRequest(server, {
          path: typeof url === 'string' ? url : url instanceof URL ? url.pathname : url.url,
          method: init?.method ?? 'GET',
          headers: Object.fromEntries(headers.entries()),
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        });
        if (response.headers['set-cookie'])
          testCookie = response.headers['set-cookie'][0]!.split(';', 1)[0]!;
        return new Response(response.body, { status: response.status });
      },
    });
    const serviceClient = new LoopbackServiceClient({
      runtimeRoot: `${path.join(h.dir, 'server')}.runtime`,
    });
    const graph = (db: DatabaseSync) =>
      Object.fromEntries(
        [
          'studio_timeline_revisions',
          'studio_timeline_revision_sources',
          'studio_assembly_revision_origins',
          'studio_edit_history',
          'studio_edit_receipts',
        ].map((table) => {
          const statement = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`);
          statement.setReadBigInts(true);
          return [
            table,
            JSON.stringify(statement.all(), (_, value: unknown) =>
              typeof value === 'bigint' ? value.toString() : value,
            ),
          ];
        }),
      );
    try {
      const commands: EditorCommand[] = [
        { ...h.envelope(setupOperations(coreDocument(4)), 'parity_setup') },
      ];
      for (const input of commands)
        expect(await guarded.studioEditorCommand(input, { correlationId: 'transport' })).toEqual(
          await direct.studioEditorCommand(input, { correlationId: 'typed' }),
        );
      const base = {
        schemaVersion: 1 as const,
        actorKind: 'person' as const,
        expectedRevision: 0 as const,
      };
      const creations: EditorCreate[] = [
        {
          ...base,
          kind: 'owner',
          commandId: 'scene_owner',
          id: 'scene_owner',
          workspaceId: 'workspace',
          contentId: h.content.id,
          scope: 'scene',
          sceneOrder: 1,
          shotId: null,
        },
        {
          ...base,
          kind: 'assembly',
          commandId: 'scene',
          id: 'scene',
          ownerId: 'scene_owner',
          expectedOwnerRevision: 1,
          title: 'Scene',
        },
        {
          ...base,
          kind: 'timeline',
          commandId: 'scene_timeline',
          id: 'scene_timeline',
          assemblyId: 'scene',
          expectedAssemblyRevision: 1,
          document: emptyEditorDocument(),
        },
      ];
      for (const input of creations)
        expect(await guarded.studioEditorCreate(input)).toEqual(
          await direct.studioEditorCreate(input),
        );
      const composition: EditorCommand = {
        schemaVersion: 1,
        actorKind: 'person',
        commandId: 'parity_compose',
        timelineId: 'scene_timeline',
        expectedTimelineRevision: 1,
        expectedHistoryCursorId: null,
        operations: [
          {
            kind: 'insertAssemblyRevision',
            child: {
              assemblyId: 'assembly',
              assemblyRevision: 1,
              timelineId: 'timeline',
              timelineRevision: 2,
            },
            destinationFrame: '30',
            targetTracks: coreDocument(4).tracks.map((t) => ({
              childTrackId: t.id,
              order: t.order,
            })),
          },
        ],
      };
      for (const auth of [
        { Cookie: testCookie },
        { Cookie: testCookie, Origin: 'http://evil.example', 'X-Echoo-CSRF': 'wrong' },
      ]) {
        const before = graph(h.db);
        expect(
          (
            await rawLoopbackRequest(server, {
              path: '/__echoo/api/v1/studioEditorCommand',
              method: 'POST',
              headers: auth,
              body: JSON.stringify({ contractVersion: 1, requestId: 'guard', input: composition }),
            })
          ).status,
        ).toBe(403);
        expect(graph(h.db)).toEqual(before);
      }
      const composed = await guarded.studioEditorCommand(composition);
      expect(composed).toEqual(await direct.studioEditorCommand(composition));
      const profile: EditorCommand = {
        ...composition,
        commandId: 'parity_profile',
        expectedTimelineRevision: 2,
        expectedHistoryCursorId: composed.historyCursorId,
        operations: [
          {
            kind: 'setOutputProfile',
            output: { ...emptyEditorDocument().output, fitPolicy: 'contain' },
          },
        ],
      };
      expect(await guarded.studioEditorCommand(profile)).toEqual(
        await direct.studioEditorCommand(profile),
      );
      const root: EditorRootCommand = {
        schemaVersion: 1,
        actorKind: 'person',
        commandId: 'parity_active',
        kind: 'setActiveAssembly',
        ownerId: 'scene_owner',
        expectedOwnerRevision: 1,
        assemblyId: 'scene',
        expectedAssemblyRevision: 1,
      };
      expect(await guarded.studioEditorRootCommand(root)).toEqual(
        await direct.studioEditorRootCommand(root),
      );
      // The service client is a separate transport principal; it replays the exact same command.
      expect(await serviceClient.studioEditorCommand(profile)).toEqual(
        await direct.studioEditorCommand(profile),
      );
      expect(graph(h.db)).toEqual(graph(otherDb));
      const pin = {
        assemblyId: 'scene',
        assemblyRevision: 1,
        timelineId: 'scene_timeline',
        timelineRevision: 3,
      };
      const throughTransport = new StudioEditorService(h.store).buildRenderSpec(
        pin,
        toolchainFixture,
        outputFixture,
        digest,
      );
      const headless = new StudioEditorService(directStore).buildRenderSpec(
        pin,
        toolchainFixture,
        outputFixture,
        digest,
      );
      expect(throughTransport.canonicalBytes).toEqual(headless.canonicalBytes);
      expect(throughTransport.digest).toBe(headless.digest);
      // A separate identity exclusion assertion in the gate is necessary: matching command IDs
      // alone cannot detect a compiler that incorrectly includes commandId in identity.
      const fixture = renderFixture();
      const a = builder(
        {
          ...fixture,
          authoringContext: { commandId: 'transport_request', actor: 'person', label: 'UI label' },
        },
        toolchainFixture,
        outputFixture,
        digest,
      );
      const b = builder(
        {
          ...fixture,
          authoringContext: { commandId: 'typed_request', actor: 'fixture', label: 'Other label' },
        },
        toolchainFixture,
        outputFixture,
        digest,
      );
      expect(a.canonicalBytes).toEqual(b.canonicalBytes);
      expect(a.digest).toBe(b.digest);
      console.info(
        'M07_TRANSPORT_HEADLESS',
        JSON.stringify({
          graphDigest: editorHash(graph(h.db)),
          renderDigest: headless.digest,
          bytes: headless.canonicalBytes.byteLength,
          paths: [
            'guarded BrowserControlPlaneClient/server',
            'LoopbackServiceClient replay',
            'typed EchooApplication',
          ],
          browserUiParity: false,
        }),
      );
      if (process.env.ECHOO_PARITY_REPORT)
        writeFileSync(
          process.env.ECHOO_PARITY_REPORT,
          JSON.stringify(
            {
              graphDigest: editorHash(graph(h.db)),
              renderDigest: headless.digest,
              bytes: headless.canonicalBytes.byteLength,
              paths: [
                'guarded BrowserControlPlaneClient/server',
                'LoopbackServiceClient replay',
                'typed EchooApplication',
              ],
              browserUiParity: false,
            },
            null,
            2,
          ),
        );
    } finally {
      vi.restoreAllMocks();
      await server.close();
      otherDb.close();
      directStore.close();
      h.close();
    }
  });
});
