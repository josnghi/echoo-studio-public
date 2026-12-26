import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SceneShotCard } from './SceneShotCard';
import type { SceneBlock, SceneShot } from './scene-model';
import { EditorUiScope } from './ui';
import { I18nProvider } from './i18n';

const build = {
  assemblyId: 'build',
  title: 'Bản một',
  ordinal: 1,
  revision: 2,
  archived: false,
  timelineId: 'timeline',
  timelineRevision: 3,
  clips: [{ clipId: 'clip' }],
};
const pin = {
  groupId: 'group',
  shotKey: 'shot',
  pin: { assemblyId: 'build', assemblyRevision: 2, timelineId: 'timeline', timelineRevision: 3 },
} as SceneBlock;
function fixture(active: string | null, builds = [build]) {
  return {
    key: 'shot',
    shotOrder: 1,
    owner: { activeAssemblyId: active },
    assemblies: builds,
  } as SceneShot;
}
function mount(shot: SceneShot, blocks: SceneBlock[] = []) {
  const actions = {
    onFootage: vi.fn(),
    onComplete: vi.fn(),
    onInsert: vi.fn(),
    onPlaceholder: vi.fn(),
    onInspect: vi.fn(),
    onPointerDown: vi.fn(),
  };
  const view = render(
    <I18nProvider locale="vi">
      <EditorUiScope>
        <SceneShotCard shot={shot} blocks={blocks} pending={false} hasScene {...actions} />
      </EditorUiScope>
    </I18nProvider>,
  );
  return { ...view, ...actions };
}
describe('M07 Scene Shot handoff rows', () => {
  it('no_build names the missing footage and offers navigation and an explicit placeholder', () => {
    const f = mount(fixture(null, []));
    expect(screen.getByText('Chưa chọn footage')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Mở Chọn footage' }));
    expect(f.onFootage).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm giữ chỗ…' }));
    expect(f.onPlaceholder).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Hoàn tất Shot' })).toBeNull();
    expect(f.onComplete).not.toHaveBeenCalled();
  });
  it('draft_not_active completes only the named candidate on explicit click', () => {
    const f = mount(fixture(null));
    expect(screen.getByText('Có bản dựng, chưa hoàn tất Shot')).toBeVisible();
    expect(screen.getByText('Bản sẽ dùng: Bản một')).toBeVisible();
    expect(f.onComplete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tất Shot' }));
    expect(f.onComplete).toHaveBeenCalledWith(build);
    expect(screen.getByRole('button', { name: 'Thêm giữ chỗ…' })).toBeVisible();
    expect(f.onInsert).not.toHaveBeenCalled();
  });
  it('ready offers insertion separately from completion', () => {
    const f = mount(fixture('build'));
    expect(screen.getByText('Sẵn sàng thêm vào Cảnh')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm vào cảnh' }));
    expect(f.onInsert).toHaveBeenCalledOnce();
    expect(f.onComplete).not.toHaveBeenCalled();
  });
  it('in_scene distinguishes the active build from the pinned revision', () => {
    mount(fixture('build'), [pin]);
    expect(screen.getByText('Đã có trong Cảnh')).toBeVisible();
    expect(screen.getByText('Bản đang dùng: Bản một')).toBeVisible();
    expect(screen.getByText('Bản Cảnh đang ghim: Bản một · r2/t3')).toBeVisible();
  });
  it('newer_than_pin opens existing compare/update controls without changing the pin', () => {
    const newer = { ...build, assemblyId: 'new', title: 'Bản hai', ordinal: 2 };
    const f = mount(fixture('new', [build, newer]), [pin]);
    expect(screen.getByText('Có bản Shot mới hơn bản Cảnh đang dùng')).toBeVisible();
    expect(screen.getByText('Bản đang dùng: Bản hai')).toBeVisible();
    expect(screen.getByText('Bản Cảnh đang ghim: Bản một · r2/t3')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Xem bản mới / so sánh' }));
    expect(f.onInspect).toHaveBeenCalledWith('group');
    expect(f.onInsert).not.toHaveBeenCalled();
    expect(f.onComplete).not.toHaveBeenCalled();
  });
});
