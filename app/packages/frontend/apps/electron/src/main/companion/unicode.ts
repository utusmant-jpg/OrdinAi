// Protocol character limits count Unicode code points, matching Array.from.
// JavaScript string length instead counts UTF-16 code units and rejects
// non-BMP text too early.
export function unicodeLength(value: string) {
  return Array.from(value).length;
}
