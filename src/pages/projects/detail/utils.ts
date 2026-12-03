export function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatRelative(dateStr: string): string | null {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  if (Number.isNaN(then)) return null;
  const diffMin = Math.floor((now - then) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return null;
}

/**
 * Canonical project hostname convention: a bare host, no scheme, no trailing
 * slash. Historic rows may have been saved with `https://` already, so every
 * read path normalizes before use. This is why a link must never be built as
 * `https://${value}` — that produces `https://https://…` for legacy rows.
 */
export function normalizeHostname(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

/** Safe absolute URL for a stored domain value, or null when nothing is set. */
export function domainUrl(value: string | null | undefined): string | null {
  const host = normalizeHostname(value);
  return host ? `https://${host}` : null;
}

/** Normalizes an absolute URL so it never doubles the scheme. */
export function absoluteUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, '');
  return domainUrl(trimmed);
}