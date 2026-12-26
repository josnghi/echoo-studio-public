import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GOOGLE_FLOW_SUBMIT_AMBIGUITY_FIXTURE,
  GOOGLE_FLOW_SUBMIT_NEAR_MISS_FIXTURE,
  GOOGLE_FLOW_SUBMIT_POSITIVE_FIXTURE,
  GOOGLE_FLOW_ICON_SUBMIT_ABSENT_FIXTURE,
  GOOGLE_FLOW_ICON_SUBMIT_ADD_NEAR_MISS_FIXTURE,
  GOOGLE_FLOW_ICON_SUBMIT_AMBIGUITY_FIXTURE,
  GOOGLE_FLOW_ICON_SUBMIT_POSITIVE_FIXTURE,
  GOOGLE_FLOW_ICON_SUBMIT_WRONG_ICON_FIXTURE,
  promoteObservedGoogleFlowIconSubmit,
  promoteObservedGoogleFlowSubmit,
} from '../../apps/browser-worker/src/google-flow-submit-promotion';
import {
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  LOCATOR_REGRESSION_REJECTED_WRONG,
  LOCATOR_REGRESSION_SELECTED_INTENDED,
} from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function store(): SqliteStore {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m04l-promotion-'));
  roots.push(root);
  return new SqliteStore(path.join(root, 'echoo-studio.sqlite'));
}

describe('M04L submit promotion through D-079', () => {
  it('promotes only the observed submit version after positive, near-miss, and ambiguity controls', async () => {
    const database = store();
    try {
      const report = await promoteObservedGoogleFlowSubmit(database);
      expect(report).toEqual({
        version: 1,
        positive: {
          fixtureKey: GOOGLE_FLOW_SUBMIT_POSITIVE_FIXTURE,
          selectedElementKey: 'observed_submit',
          outcome: LOCATOR_REGRESSION_SELECTED_INTENDED,
        },
        negativeNearMiss: {
          fixtureKey: GOOGLE_FLOW_SUBMIT_NEAR_MISS_FIXTURE,
          selectedElementKey: null,
          outcome: LOCATOR_REGRESSION_REJECTED_WRONG,
        },
        negativeAmbiguity: {
          fixtureKey: GOOGLE_FLOW_SUBMIT_AMBIGUITY_FIXTURE,
          selectedElementKey: null,
          outcome: LOCATOR_REGRESSION_REJECTED_WRONG,
        },
        promoted: true,
      });
      expect(
        database.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
      ).toMatchObject({
        version: 1,
      });
      expect(
        database.hasPromotedLocator(LIVE_PROVIDER, LIVE_SURFACE, 'flow.compose.settings'),
      ).toBe(false);
    } finally {
      database.close();
    }
  });
});

describe('M04M locale-resilient icon submit promotion through D-079', () => {
  it('requires the exact descendant icon and rejects add, wrong-icon, absent, and ambiguity controls', async () => {
    const database = store();
    try {
      const report = await promoteObservedGoogleFlowIconSubmit(database);
      expect(report).toEqual({
        version: 1,
        positiveLocale: {
          fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_POSITIVE_FIXTURE,
          selectedElementKey: 'translated_submit',
          outcome: LOCATOR_REGRESSION_SELECTED_INTENDED,
        },
        negativeAddCreate: {
          fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_ADD_NEAR_MISS_FIXTURE,
          selectedElementKey: null,
          outcome: LOCATOR_REGRESSION_REJECTED_WRONG,
        },
        negativeWrongIcon: {
          fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_WRONG_ICON_FIXTURE,
          selectedElementKey: null,
          outcome: LOCATOR_REGRESSION_REJECTED_WRONG,
        },
        negativeAbsent: {
          fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_ABSENT_FIXTURE,
          selectedElementKey: null,
          outcome: LOCATOR_REGRESSION_REJECTED_WRONG,
        },
        negativeAmbiguity: {
          fixtureKey: GOOGLE_FLOW_ICON_SUBMIT_AMBIGUITY_FIXTURE,
          selectedElementKey: null,
          outcome: LOCATOR_REGRESSION_REJECTED_WRONG,
        },
        promoted: true,
      });
      expect(
        database.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
      ).toMatchObject({ version: 1 });
    } finally {
      database.close();
    }
  });

  it('creates a new version after v19-style promotion and makes the new plan authoritative', async () => {
    const database = store();
    try {
      await promoteObservedGoogleFlowSubmit(database);
      expect(
        database.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
      ).toMatchObject({ version: 1 });
      const report = await promoteObservedGoogleFlowIconSubmit(database);
      expect(report.version).toBe(2);
      expect(
        database.locatorPlanFor(LIVE_PROVIDER, LIVE_SURFACE, LIVE_TARGET_SUBMIT),
      ).toMatchObject({ version: 2 });
    } finally {
      database.close();
    }
  });
});
