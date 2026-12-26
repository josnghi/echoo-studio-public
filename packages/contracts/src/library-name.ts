/** Shared by exact reference matching and project label uniqueness. */
export function normalizeLibraryName(value: string): string {
  return value
    .trim()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/gu, 'd')
    .replace(/\.(png|jpe?g|webp|mp4|webm)$/iu, '')
    .toLowerCase();
}

export function libraryNameSlug(value: string): string {
  return (
    normalizeLibraryName(value)
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '') || 'media'
  );
}
