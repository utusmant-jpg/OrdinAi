export type PresentationGrant = {
  projectId: string;
  fileId: string;
  locator?: string;
  lease?: string;
  kind?: 'pdf' | 'audio' | 'video';
};
let current: PresentationGrant | undefined;
export function setPresentationGrant(grant: PresentationGrant) {
  current = { ...grant };
}
export function clearPresentationGrant() {
  current = undefined;
}
export function presentationGrant() {
  return current ? { ...current } : undefined;
}

export function presentationGrantMatches(
  grant: PresentationGrant | undefined,
  match: Pick<PresentationGrant, 'projectId' | 'fileId' | 'locator'>
) {
  return (
    !!grant &&
    grant.projectId === match.projectId &&
    grant.fileId === match.fileId &&
    (match.locator === undefined || grant.locator === match.locator)
  );
}
