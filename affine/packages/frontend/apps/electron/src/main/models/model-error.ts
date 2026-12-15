// Kept apart from provider.ts so modules that provider.ts imports can throw
// the same error without a circular import.
export class ModelError extends Error {}
export type Transport = typeof fetch;

/** Some services send valid-looking text or even valid JSON after truncation. */
export function clippedReply(reason: unknown) {
  return (
    reason === 'length' ||
    reason === 'max_tokens' ||
    reason === 'MAX_TOKENS' ||
    reason === 'model_context_window_exceeded' ||
    reason === 'incomplete' ||
    reason === 'pause_turn' ||
    reason === 'max_output_tokens'
  );
}
export function requireCompleteReply(reason: unknown) {
  if (clippedReply(reason))
    throw new ModelError(
      'The AI service stopped before finishing the answer. Ask for a smaller section or choose a model with more room.'
    );
  if (
    reason === 'content_filter' ||
    reason === 'SAFETY' ||
    reason === 'failed' ||
    reason === 'cancelled'
  )
    throw new ModelError(
      'The AI service could not complete the answer. No partial result was used.'
    );
}
