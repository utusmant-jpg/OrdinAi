export function csvRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  const finishField = () => {
    row.push(field);
    field = '';
    state = 'plain';
  };
  const finishRecord = () => {
    finishField();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (state === 'quoted') {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else state = 'closed';
      } else field += char;
    } else if (char === ',') {
      finishField();
    } else if (char === '\n' || char === '\r') {
      finishRecord();
      if (char === '\r' && text[i + 1] === '\n') i++;
    } else if (char === '"' && state === 'plain' && !field) {
      state = 'quoted';
    } else if (state === 'plain' && char !== '"') {
      field += char;
    } else return undefined;
  }
  if (state === 'quoted') return undefined;
  finishRecord();
  const columns = rows[0]?.length ?? 0;
  // Saved sections can end mid-record. Keep the original text visible when
  // records cannot be aligned without guessing how to split fields.
  if (columns < 2 || rows.some(record => record.length !== columns))
    return undefined;
  return rows;
}
