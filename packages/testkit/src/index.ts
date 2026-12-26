import type { FakeScenario, KocWorkflow } from '../../contracts/src/index';

export function kocFixture(projectId: string, scenario: FakeScenario = 'success'): KocWorkflow {
  return {
    contractVersion: 1,
    workflowId: `workflow_${scenario}`,
    projectId,
    name: 'TikTok KOC fake fixture',
    targetFamily: 'short_vertical',
    platform: 'TikTok',
    aspectRatio: '9:16',
    language: 'vi',
    contentBrief: {
      product: 'Bình giữ nhiệt Echoo',
      audience: 'Người đi làm trẻ tại Việt Nam',
      valueProposition: 'Giữ lạnh bền và dễ mang theo',
      callToAction: 'Xem thông tin sản phẩm',
      tone: 'Gần gũi, thực tế',
    },
    channelConstraints: {
      voice: 'KOC trải nghiệm chân thật',
      brandRules: ['Không hứa hẹn tuyệt đối'],
      prohibitedClaims: ['Không đưa ra tuyên bố y tế'],
    },
    identity: {
      productKey: 'echoo_bottle_blue',
      characterKey: 'presenter_lan',
      attributes: { productColor: 'xanh dương', presenterStyle: 'năng động' },
    },
    scenes: [
      {
        id: 'scene_hook',
        order: 1,
        durationSeconds: 6,
        purpose: 'Hook',
        action: 'Presenter introduces the problem',
        voiceover: 'Đi làm cả ngày mà nước vẫn lạnh?',
      },
      {
        id: 'scene_demo',
        order: 2,
        durationSeconds: 9,
        purpose: 'Demo',
        action: 'Presenter demonstrates the bottle',
        continuity: 'Same product and presenter',
      },
    ],
    promptPlan: {
      templateRevision: 'koc_short_vertical_v1',
      references: [
        { assetId: 'asset_product_ref', role: 'product' },
        { assetId: 'asset_character_ref', role: 'character' },
      ],
      negativeConstraints: ['No unsupported product claims'],
    },
    graph: {
      nodes: [
        { id: 'node_brief', type: 'brief', inputs: {}, outputs: { brief: 'brief' } },
        {
          id: 'node_scenes',
          type: 'scene_plan',
          inputs: { brief: 'brief' },
          outputs: { plan: 'scene_plan' },
        },
        {
          id: 'node_artifact',
          type: 'fake_artifact',
          inputs: { plan: 'scene_plan' },
          outputs: { artifact: 'artifact' },
        },
      ],
      edges: [
        {
          id: 'edge_brief_scenes',
          fromNode: 'node_brief',
          fromPort: 'brief',
          toNode: 'node_scenes',
          toPort: 'brief',
        },
        {
          id: 'edge_scenes_artifact',
          fromNode: 'node_scenes',
          fromPort: 'plan',
          toNode: 'node_artifact',
          toPort: 'plan',
        },
      ],
    },
    fakeScenario: scenario,
  };
}
