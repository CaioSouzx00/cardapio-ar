export function sanitizeFailureReason(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : fallback;
  const normalized = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\bat\s+[^\s(]+\s*\([^)]*\)/g, " ")
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s]+/g, "[url]")
    .replace(/[A-Za-z]:\\[^\s]+/g, "[path]")
    .replace(/\/(?:[\w.-]+\/)+[\w.-]+/g, "[path]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[host]")
    .replace(/\s{2,}/g, " ")
    .trim();
  const safe = normalized.length > 0 ? normalized : fallback;
  return safe.slice(0, 480);
}
