// Older runs saved these stock instructions alongside actual retrieval gaps.
// Limit cleanup to system metadata. Never edit the reply or quoted sources.
export function researchNoticeText(notice = '') {
  return notice
    .replaceAll('Check OCR against the original.', '')
    .replaceAll('Some findings rely on excerpts.', '')
    .replaceAll('Review the complete opinions for qualifications.', '')
    .replaceAll(
      'Public searches cannot establish complete subsequent treatment.',
      ''
    )
    .replace(/ {2,}/g, ' ')
    .trim();
}
