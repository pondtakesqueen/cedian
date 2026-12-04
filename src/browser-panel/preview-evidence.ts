/** The shareable local route, stripped of credentials, query parameters and fragments. */
export function previewUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return undefined;
    if (url.username || url.password) return undefined;
    return url.origin + url.pathname;
  } catch {
    return undefined;
  }
}
