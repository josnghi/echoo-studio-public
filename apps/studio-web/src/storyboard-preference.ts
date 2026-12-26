/** Per-viewer display preference, following the theme/locale storage convention. */
export type StoryboardGridSize = 'S' | 'M' | 'L';
export const STORYBOARD_GRID_STORAGE_KEY = 'echoo.storyboard.gridSize';
export const LIBRARY_GRID_STORAGE_KEY = 'echoo.library.gridSize';
export function readStoryboardGridSize(): StoryboardGridSize {
  try {
    const stored = window.localStorage.getItem(STORYBOARD_GRID_STORAGE_KEY);
    return stored === 'S' || stored === 'L' ? stored : 'M';
  } catch {
    return 'M';
  }
}
export function storeStoryboardGridSize(size: StoryboardGridSize): void {
  try {
    window.localStorage.setItem(STORYBOARD_GRID_STORAGE_KEY, size);
  } catch {
    // The display still changes for this session when storage is unavailable.
  }
}

export function readLibraryGridSize(): StoryboardGridSize {
  try {
    const stored = window.localStorage.getItem(LIBRARY_GRID_STORAGE_KEY);
    return stored === 'S' || stored === 'L' ? stored : 'M';
  } catch {
    return 'M';
  }
}
export function storeLibraryGridSize(size: StoryboardGridSize): void {
  try {
    window.localStorage.setItem(LIBRARY_GRID_STORAGE_KEY, size);
  } catch {
    // The display still changes for this session when storage is unavailable.
  }
}

export type ProductionMediaView = 'image' | 'video';
export const PRODUCTION_MEDIA_STORAGE_KEY = 'echoo.production.mediaView';
export function readProductionMediaView(): ProductionMediaView {
  try {
    return window.localStorage.getItem(PRODUCTION_MEDIA_STORAGE_KEY) === 'image'
      ? 'image'
      : 'video';
  } catch {
    return 'video';
  }
}
export function storeProductionMediaView(view: ProductionMediaView): void {
  try {
    window.localStorage.setItem(PRODUCTION_MEDIA_STORAGE_KEY, view);
  } catch {
    // The preference still applies in this session.
  }
}

/** M07 2b-i Dựng phim viewer/card size; a view preference, never an edit command. */
export const EDITOR_VIEWER_SIZE_STORAGE_KEY = 'echoo.editor.viewerSize';
export function readEditorViewerSize(): StoryboardGridSize {
  try {
    const stored = window.localStorage.getItem(EDITOR_VIEWER_SIZE_STORAGE_KEY);
    return stored === 'S' || stored === 'L' ? stored : 'M';
  } catch {
    return 'M';
  }
}
export function storeEditorViewerSize(size: StoryboardGridSize): void {
  try {
    window.localStorage.setItem(EDITOR_VIEWER_SIZE_STORAGE_KEY, size);
  } catch {
    // The display still changes for this session when storage is unavailable.
  }
}
