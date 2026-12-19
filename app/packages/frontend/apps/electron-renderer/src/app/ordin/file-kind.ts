import { recordingKind } from '@affine/electron/ordin-recordings';

export function fileKind(name: string) {
  const extension = name.split('.').at(-1)?.toLowerCase() || '';
  if (extension === 'pdf') return 'PDF';
  if (
    ['doc', 'docx', 'txt', 'rtf', 'md', 'odt', 'csv', 'xls', 'xlsx'].includes(
      extension
    )
  )
    return 'Document';
  const kind = recordingKind(name);
  if (kind === 'video') return 'Video';
  if (kind === 'audio') return 'Audio';
  if (
    [
      'png',
      'jpg',
      'jpeg',
      'bmp',
      'tif',
      'tiff',
      'heic',
      'webp',
      'gif',
    ].includes(extension)
  )
    return 'Image';
  return 'Other';
}
