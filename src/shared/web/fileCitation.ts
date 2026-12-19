/** The exact indexed file revision and page that a model may cite. */
export interface FileCitationRef {
  id: string;
  revision: string;
  page: number;
}

export function fileCitationId(id: string, revision: string, page: number): string {
  return `file:${encodeURIComponent(id)}:${encodeURIComponent(revision)}:${page}`;
}

export function parseFileCitationId(value: string): FileCitationRef | null {
  const match = /^file:([^:]+):([^:]+):([1-9]\d*)$/.exec(value);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]!);
    const revision = decodeURIComponent(match[2]!);
    const page = Number(match[3]);
    if (!id || !revision || !Number.isSafeInteger(page)) return null;
    if (fileCitationId(id, revision, page) !== value) return null;
    return { id, revision, page };
  } catch {
    return null;
  }
}
