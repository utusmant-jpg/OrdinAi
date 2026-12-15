import { Modal } from '@affine/component/ui/modal';
import { useSyncExternalStore } from 'react';

import type { ConsentRequest } from './work-tools';

/**
 * Asks counsel before anything from a matter leaves the computer for an
 * online service (for example two addresses for a route). One question at a
 * time; "Allow for this matter" holds until Ordin restarts.
 */
type Pending = ConsentRequest & { resolve: (allowed: boolean) => void };
let pending: Pending[] = [];
const listeners = new Set<() => void>();
const allowedMatters = new Map<string, Set<string>>();

function emit() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function current() {
  return pending[0];
}

export function requestConsent(request: ConsentRequest): Promise<boolean> {
  if (allowedMatters.get(request.projectId)?.has(request.service))
    return Promise.resolve(true);
  return new Promise(resolve => {
    pending = [...pending, { ...request, resolve }];
    emit();
  });
}

function answer(allowed: boolean, wholeMatter = false) {
  const [first, ...rest] = pending;
  if (!first) return;
  if (allowed && wholeMatter) {
    const set = allowedMatters.get(first.projectId) ?? new Set<string>();
    set.add(first.service);
    allowedMatters.set(first.projectId, set);
  }
  pending = rest;
  emit();
  first.resolve(allowed);
}

/** Declines every open question, for example when a request is stopped. */
export function declinePendingConsent() {
  const open = pending;
  pending = [];
  emit();
  for (const item of open) item.resolve(false);
}

export function WorkConsentDialog() {
  const request = useSyncExternalStore(subscribe, current, current);
  if (!request) return null;
  return (
    <Modal
      open
      onOpenChange={open => {
        if (!open) answer(false);
      }}
      title={request.title}
      description={
        'Ordin will send only the text below to ' +
        request.service +
        (request.service === 'OpenStreetMap'
          ? ' and download map pictures of that area'
          : '') +
        '. Nothing else from the case is sent.'
      }
      width="min(480px, 92vw)"
    >
      <ul className="ordin-consent-items" aria-label="Text to send">
        {request.items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
      <div className="ordin-consent-actions">
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          onClick={() => answer(false)}
        >
          Don’t send
        </button>
        <button
          type="button"
          className="o-btn"
          onClick={() => answer(true, true)}
        >
          Always allow for this case
        </button>
        <button
          type="button"
          className="o-btn"
          data-variant="primary"
          onClick={() => answer(true)}
        >
          Allow once
        </button>
      </div>
    </Modal>
  );
}
