function romanValue(token: string) {
  const values: Record<string, number> = {
    i: 1,
    v: 5,
    x: 10,
    l: 50,
    c: 100,
    d: 500,
    m: 1000,
  };
  let total = 0;
  for (let index = 0; index < token.length; index++) {
    const current = values[token[index]];
    const next = values[token[index + 1]] ?? 0;
    if (!current) return 0;
    total += current < next ? -current : current;
  }
  return total;
}
function romanNumeral(value: number) {
  const rows: [number, string][] = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let result = '';
  for (const [amount, letters] of rows)
    while (value >= amount) {
      result += letters;
      value -= amount;
    }
  return result;
}
function canonicalRoman(token: string) {
  const value = romanValue(token);
  return value > 0 && romanNumeral(value) === token ? value : 0;
}
function nextRoman(token: string) {
  const value = canonicalRoman(token);
  return value ? romanNumeral(value + 1) : '';
}
export function statuteMarkerDepth(
  token: string,
  levels: readonly string[]
): number {
  if (/^\d+$/.test(token)) return 1;
  // Nested federal subclauses follow (A)(i)(I)(aa)(AA). A leading
  // capital I at the subparagraph level, following H, is still alphabetic.
  if (/^([A-Z])\1$/.test(token) && levels[5] && token !== 'II') return 6;
  if (/^[A-Z]+$/.test(token)) {
    if (
      levels[3] &&
      levels[2] !== '(H)' &&
      canonicalRoman(token.toLowerCase()) &&
      (token === 'I' ||
        token.length > 1 ||
        nextRoman((levels[4] ?? '').slice(1, -1).toLowerCase()) ===
          token.toLowerCase())
    )
      return 4;
    return 2;
  }
  if (/^([a-z])\1$/.test(token) && levels[4] && token !== 'ii') return 5;
  const lower = token.toLowerCase();
  const roman = /^[ivxlcdm]+$/.test(lower) && canonicalRoman(lower) > 0;
  // The first nested Roman clause is ordinarily (i). Later single letters
  // are Roman only when they continue a Roman sequence already established
  // beneath the same capital-letter clause; otherwise letters such as (c)
  // remain top-level statutory subsections.
  if (roman && levels[2] !== undefined) {
    if (lower === 'i' || token.length > 1) return 3;
    const prior = /^\(([ivxlcdm]+)\)$/i.exec(levels[3] ?? '')?.[1];
    if (prior && nextRoman(prior.toLowerCase()) === lower) return 3;
  }
  if (/^[a-z]$/.test(token)) return 0;
  return 3;
}
