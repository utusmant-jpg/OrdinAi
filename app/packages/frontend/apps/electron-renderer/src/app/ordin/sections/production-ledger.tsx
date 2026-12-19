import { Button } from '@affine/component/ui/button';
import type { ProductionItem } from '@affine/electron/ordin-discovery';
import { useId, useMemo, useState } from 'react';

import type {
  LibraryFile,
  Project,
  SectionPageProps,
  WorkspaceState,
} from '../workspace-state';
import { dateLabel } from './common';
import { ProductionChanges } from './production-changes-view';
import { productionGaps } from './production-gaps';

const labels: Record<ProductionItem['status'], string> = {
  new: 'New',
  duplicate: 'Duplicate',
  replacement: 'Replacement',
  missing: 'Still missing',
  ambiguous: 'Identity unresolved',
};
function count(items: ProductionItem[], status: ProductionItem['status']) {
  return items.filter(item => item.status === status).length;
}
function itemLabel(item: ProductionItem) {
  return item.productionPath ?? item.name;
}
function normalizePath(value: string) {
  return value.replace(/\\/g, '/').toLocaleLowerCase();
}
function expectedDigest(item: ProductionItem) {
  return (
    item.expectedSha256 ?? (item.status === 'missing' ? item.sha256 : undefined)
  )?.toLocaleLowerCase();
}
function receivedDigest(item: ProductionItem) {
  return item.status === 'missing'
    ? undefined
    : item.sha256?.toLocaleLowerCase();
}
function productionItemKey(item: ProductionItem) {
  const keys: string[] = [];
  const expected = expectedDigest(item);
  const received = receivedDigest(item);
  if (expected) keys.push('expected-sha256:' + expected);
  if (received) keys.push('sha256:' + received);
  if (item.bates) keys.push('bates:' + item.bates.toLocaleLowerCase());
  keys.push('path:' + normalizePath(item.productionPath ?? item.name));
  return keys.join('|');
}
export function outstandingProductionItems(
  batches: { items: ProductionItem[] }[]
) {
  const items = batches.flatMap(batch => batch.items);
  const pending = items.filter(
    item =>
      item.status === 'missing' ||
      (item.status === 'ambiguous' && item.unresolvedExpectation)
  );
  if (!pending.length) return [];
  // A manifest can list thousands of missing exhibits. Index the delivered
  // identities once instead of searching the whole production for each gap.
  const hashes = new Set<string>();
  const labels = new Set<string>();
  const paths = new Set<string>();
  const unlabelledPaths = new Set<string>();
  for (const item of items) {
    if (item.status === 'missing' || item.status === 'ambiguous') continue;
    const hash = receivedDigest(item);
    const path = normalizePath(itemLabel(item));
    if (hash) hashes.add(hash);
    if (item.bates) labels.add(item.bates.toLocaleLowerCase());
    else unlabelledPaths.add(path);
    paths.add(path);
  }
  const outstanding = new Map<string, ProductionItem>();
  for (const item of pending) {
    const hash = expectedDigest(item);
    const path = normalizePath(itemLabel(item));
    const fulfilled = hash
      ? hashes.has(hash)
      : item.bates
        ? labels.has(item.bates.toLocaleLowerCase()) ||
          unlabelledPaths.has(path)
        : paths.has(path);
    if (fulfilled) continue;
    const key = productionItemKey(item);
    if (!outstanding.has(key)) outstanding.set(key, item);
  }
  return [...outstanding.values()];
}
export function replacementImpact(project: Project, item: ProductionItem) {
  if (!item.replacesFileId) return [];
  return (project.findings ?? []).filter(
    finding =>
      finding.fileId === item.replacesFileId ||
      finding.secondFileId === item.replacesFileId ||
      finding.countSource?.fileId === item.replacesFileId
  );
}
export function ProductionLedger({
  project,
  files,
  state,
  navigate,
}: {
  project: Project;
  files: LibraryFile[];
  state: WorkspaceState;
  navigate: SectionPageProps['navigate'];
}) {
  const [panel, setPanel] = useState<'attention' | 'ledger' | 'changes'>();
  const panelId = useId();
  const batches = useMemo(
    () => project.productions ?? [],
    [project.productions]
  );
  const outstanding = useMemo(
    () => outstandingProductionItems(batches),
    [batches]
  );
  if (!batches.length) return null;
  const latest = batches[0];
  const receipts = batches.flatMap(batch => batch.items);
  const gaps = panel === 'ledger' ? productionGaps(receipts) : [];
  const earlierIds = new Set(
    receipts
      .filter(item => item.status === 'replacement')
      .map(item => item.replacesFileId)
      .filter(Boolean)
  );
  const affected = new Set(
    (project.findings ?? [])
      .filter(
        f =>
          earlierIds.has(f.fileId) ||
          earlierIds.has(f.secondFileId) ||
          earlierIds.has(f.countSource?.fileId)
      )
      .map(f => f.id)
  );

  const outstandingKeys = new Set(outstanding.map(productionItemKey));
  const conflicts = new Map(
    receipts
      .filter(
        item =>
          item.status === 'ambiguous' &&
          !outstandingKeys.has(productionItemKey(item))
      )
      .map(item => [productionItemKey(item), item] as const)
  );
  const attentionGroups = [
    { heading: 'Outstanding exhibits', items: outstanding },
    { heading: 'Exhibit identity conflicts', items: [...conflicts.values()] },
  ];
  const attention = [
    outstanding.length &&
      outstanding.length +
        ' ' +
        (outstanding.every(item => item.status === 'missing')
          ? 'missing'
          : 'outstanding') +
        (outstanding.length === 1 ? ' exhibit' : ' exhibits'),
    conflicts.size &&
      conflicts.size +
        (conflicts.size === 1 ? ' identity conflict' : ' identity conflicts'),
    affected.size &&
      affected.size +
        (affected.size === 1 ? ' affected finding' : ' affected findings'),
  ]
    .filter(Boolean)
    .join(' · ');
  const openPanel = (next: typeof panel) =>
    setPanel(current => (current === next ? undefined : next));
  return (
    <section
      className="ordin-production-ledger"
      aria-label="Production receipts"
    >
      <div className="ordin-production-tools">
        <Button
          variant={panel === 'ledger' ? 'secondary' : 'plain'}
          aria-expanded={panel === 'ledger'}
          aria-controls={panelId}
          onClick={() => openPanel('ledger')}
        >
          Production ledger
        </Button>
        {(batches.length > 1 ||
          latest.items.some(
            item => item.status === 'replacement' || item.status === 'duplicate'
          )) && (
          <Button
            variant={panel === 'changes' ? 'secondary' : 'plain'}
            aria-expanded={panel === 'changes'}
            aria-controls={panelId}
            onClick={() => openPanel('changes')}
          >
            What changed?
          </Button>
        )}
        {attention && (
          <Button
            variant={panel === 'attention' ? 'secondary' : 'plain'}
            className="ordin-production-attention"
            aria-expanded={panel === 'attention'}
            aria-controls={panelId}
            onClick={() => openPanel('attention')}
          >
            {attention}
          </Button>
        )}
      </div>
      <div id={panelId} className="ordin-production-panel" hidden={!panel}>
        {panel === 'changes' && (
          <ProductionChanges {...{ state, project, navigate }} />
        )}
        {panel === 'attention' && (
          <>
            {attentionGroups.map(({ heading, items }) =>
              items.length > 0 ? (
                <div key={heading}>
                  <h3>{heading}</h3>
                  <ul className="ordin-production-items">
                    {items.map(item => (
                      <li key={productionItemKey(item)}>
                        <strong>{itemLabel(item)}</strong>
                        <span>
                          {labels[item.status]}
                          {item.bates && ' · Bates ' + item.bates}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null
            )}
            {!!affected.size && (
              <>
                <p>
                  Replacement productions affect {affected.size}{' '}
                  {affected.size === 1 ? 'finding' : 'findings'}. Those findings
                  still cite their original exhibits.
                </p>
                <Button
                  onClick={() =>
                    navigate({
                      section: 'projects',
                      projectId: project.id,
                      id: 'defense-review',
                    })
                  }
                >
                  Review affected findings
                </Button>
              </>
            )}
          </>
        )}
        {panel === 'ledger' && (
          <>
            <h3>Latest receipt</h3>
            <p>
              {count(latest.items, 'new')} new,{' '}
              {count(latest.items, 'duplicate')} duplicate,{' '}
              {count(latest.items, 'replacement')} replacement,{' '}
              {count(latest.items, 'missing')} still missing,{' '}
              {count(latest.items, 'ambiguous')} unmatched.
            </p>
            {!!gaps.length && (
              <details className="ordin-production-batch">
                <summary>Bates numbering gaps ({gaps.length})</summary>
                <p>
                  These numbers fall between receipt entries. Check numbering
                  conventions, multi-page files and agreed exclusions before
                  requesting more discovery.
                </p>
                <ul className="ordin-production-items">
                  {gaps.map(gap => (
                    <li key={gap}>{gap}</li>
                  ))}
                </ul>
              </details>
            )}
            {batches.map(batch => (
              <details key={batch.id} className="ordin-production-batch">
                <summary>
                  {batch.name} <span>· {dateLabel(batch.receivedAt)}</span>
                </summary>
                <ul className="ordin-production-items">
                  {batch.items.map((item, index) => {
                    const duplicate = item.duplicateOfFileId
                      ? files.find(file => file.id === item.duplicateOfFileId)
                      : undefined;
                    const replaced = item.replacesFileId
                      ? files.find(file => file.id === item.replacesFileId)
                      : undefined;
                    const impact = replacementImpact(project, item);
                    return (
                      <li key={batch.id + ':' + index}>
                        <strong>{item.name}</strong>
                        <span>
                          {labels[item.status]}
                          {item.bates && ' · Bates ' + item.bates}
                          {duplicate &&
                            ' · Already present as ' + duplicate.name}
                          {replaced && ' · Replaces ' + replaced.name}
                        </span>
                        {item.productionPath !== item.name &&
                          item.productionPath && (
                            <span>{item.productionPath}</span>
                          )}
                        {receivedDigest(item) && (
                          <span>
                            Received SHA-256 <code>{receivedDigest(item)}</code>
                          </span>
                        )}
                        {expectedDigest(item) && (
                          <span>
                            Expected SHA-256 <code>{expectedDigest(item)}</code>
                          </span>
                        )}
                        {item.status === 'ambiguous' && (
                          <span>
                            Identity conflict; not treated as a fulfillment or
                            replacement.
                          </span>
                        )}
                        {item.status === 'replacement' ? (
                          <span>
                            {impact.length} linked{' '}
                            {impact.length === 1
                              ? 'finding still cites'
                              : 'findings still cite'}{' '}
                            the replaced original.
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </details>
            ))}
          </>
        )}
      </div>
    </section>
  );
}
