/**
 * Slugify a project title for use as a filename prefix (e.g. recordings/).
 * Lowercase, runs of non-alphanumerics collapsed to `-`, leading/trailing
 * dashes trimmed, max 60 chars. Returns "untitled" when the input would
 * slugify to an empty string.
 *
 * MUST be the single source of truth so writers (electron/main.ts
 * saveRecording) and readers (scripts/diagnoseLatestRecording.ts) can't
 * drift.
 */
export function slugifyTitle(title: string | null | undefined): string {
  const slug = (title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'untitled';
}
