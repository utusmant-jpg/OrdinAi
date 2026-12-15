const messages = {
  size: 'This image exceeds 12 MiB. Keep the original and use a smaller verified copy for review.',
  dimensions:
    'This image exceeds 48 megapixels or 16,384 pixels per side. Review the original or supply smaller sections.',
  animated:
    'This file contains multiple frames. Open the original to review the animation. No still frame was sent.',
  decode:
    'Ordin could not render this image. Check that the original opens as a still JPEG, PNG or WebP.',
};
export type PhotoProblem = keyof typeof messages;
export class PhotoInputError extends Error {
  constructor(readonly problem: PhotoProblem) {
    super(messages[problem]);
  }
}
