import type { AuditEvent } from '../workspace-state';

function compact(text: string) {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
function receiptName(name: string, withheldTerms: string[]) {
  const safe = !withheldTerms.some(term => {
    const needle = compact(term);
    return needle && compact(name).includes(needle);
  });
  return (safe ? name : '[name omitted from receipt]').slice(0, 80);
}
export type RedactedPdfReceiptInput = {
  action: Extract<
    AuditEvent['action'],
    | 'redacted-pdf-previewed'
    | 'redacted-pdf-save-completed'
    | 'redacted-pdf-save-canceled'
    | 'redacted-pdf-save-failed'
  >;
  fileId: string;
  sourceName: string;
  sourceSha256: string;
  outputFileName: string;
  outputSha256: string;
  includedPages: number[];
  withheldTerms: string[];
};
export function redactedPdfReceiptSubject(input: RedactedPdfReceiptInput) {
  const source = receiptName(input.sourceName, input.withheldTerms);
  const output = receiptName(input.outputFileName, input.withheldTerms);
  const base =
    'source ' +
    source +
    ' (file ' +
    input.fileId +
    ') · original SHA-256 ' +
    input.sourceSha256 +
    ' · included pages ' +
    input.includedPages.join(', ') +
    ' · exact output ' +
    output +
    ' SHA-256 ' +
    input.outputSha256;
  if (input.action === 'redacted-pdf-previewed')
    return base + ' · prepared for exact local review';
  if (input.action === 'redacted-pdf-save-completed')
    return base + ' · local save completed';
  if (input.action === 'redacted-pdf-save-canceled')
    return base + ' · local save canceled before completion';
  return base + ' · local save failed before completion';
}
