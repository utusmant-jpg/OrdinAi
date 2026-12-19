import type { AuditEvent } from './workspace-state';

export async function sha256Hex(text: string | Uint8Array) {
  const bytes =
    typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes as unknown as ArrayBuffer
  );
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

function auditPayload(event: Omit<AuditEvent, 'digest'>) {
  return JSON.stringify({
    id: event.id,
    at: event.at,
    action: event.action,
    subject: event.subject,
    previousDigest: event.previousDigest,
    projectId: event.projectId,
    contentDigest: event.contentDigest,
  });
}

export function auditDigest(event: Omit<AuditEvent, 'digest'>) {
  return sha256Hex(auditPayload(event));
}

export async function createAuditEvent(
  previousEvents: AuditEvent[],
  input: {
    action: AuditEvent['action'];
    subject: string;
    projectId?: string;
    contentDigest?: string;
  }
): Promise<AuditEvent> {
  const unsigned: Omit<AuditEvent, 'digest'> = {
    id: crypto.randomUUID(),
    at: Date.now(),
    action: input.action,
    subject: input.subject.slice(0, 500),
    previousDigest: previousEvents.at(-1)?.digest ?? 'genesis',
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.contentDigest ? { contentDigest: input.contentDigest } : {}),
  };
  return { ...unsigned, digest: await auditDigest(unsigned) };
}

export async function verifyAuditLog(events: AuditEvent[]) {
  let previousDigest = 'genesis';
  for (const event of events) {
    if (event.previousDigest !== previousDigest) return false;
    const unsigned = { ...event };
    delete (unsigned as Partial<AuditEvent>).digest;
    if ((await sha256Hex(auditPayload(unsigned))) !== event.digest)
      return false;
    previousDigest = event.digest;
  }
  return true;
}
