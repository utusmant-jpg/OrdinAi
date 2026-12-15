import { Button } from '@affine/component/ui/button';
import type { ResearchSource } from '@affine/electron/ordin-research';

import {
  authorityFromResearch,
  authorityPinKey,
  authorityPinLocation,
  markAuthorityPinReviewed,
  removeAuthorityPin,
  standaloneAuthorityFinding,
  upsertAuthorityPin,
} from './authority-pins';
import type { ProposalContext } from './propose-finding';

export function AuthorityQuickReview({
  source,
  context,
}: {
  source: ResearchSource;
  context: ProposalContext;
}) {
  if (!authorityFromResearch(source)) return null;
  const key = authorityPinKey(source);
  const pinned = authorityPinLocation(context.project, key);
  const pin = () =>
    context.update(
      previous => upsertAuthorityPin(previous, context.project.id, source).state
    );
  const markReviewed = () =>
    context.update(previous =>
      markAuthorityPinReviewed(previous, context.project.id, key, true)
    );
  const remove = () =>
    context.update(previous =>
      removeAuthorityPin(previous, context.project.id, key)
    );
  return (
    <section aria-label="Matter authority review state">
      {!pinned ? (
        <Button variant="plain" onClick={pin}>
          Pin
        </Button>
      ) : (
        <>
          <p className="ordin-source-info" role="status">
            {standaloneAuthorityFinding(pinned.finding)
              ? pinned.finding.status === 'confirmed'
                ? 'Pinned authority is marked reviewed in Defense Review.'
                : 'Pinned as a proposed, unreviewed Defense Review entry.'
              : 'Pinned on a Defense Review worksheet issue; review state follows that issue.'}
          </p>
          <div className="ordin-assistant-dialog-footer">
            {standaloneAuthorityFinding(pinned.finding) &&
              pinned.finding.status !== 'confirmed' && (
                <Button variant="plain" onClick={markReviewed}>
                  Mark reviewed
                </Button>
              )}
            {standaloneAuthorityFinding(pinned.finding) && (
              <Button variant="plain" onClick={remove}>
                Remove
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
