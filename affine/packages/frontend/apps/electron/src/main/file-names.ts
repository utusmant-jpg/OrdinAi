// Keep the original C0 range (U+0000 to U+001F) for both validation
// and display. Do not strip valid non-ASCII characters from exhibit names.
export function unsafeFileName(name: string) {
  if (/[/\\:]/.test(name)) return true;
  for (const ch of name) if (ch.charCodeAt(0) < 32) return true;
  return false;
}

export function printableFileName(name: string) {
  return Array.from(name, ch => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('');
}
