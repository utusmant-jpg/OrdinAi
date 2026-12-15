import { createContext, useContext } from 'react';

import type { AuditEvent } from './workspace-state';

export type AuditInput = {
  action: AuditEvent['action'];
  subject: string;
  projectId?: string;
  contentDigest?: string;
};
export const AuditRecorderContext = createContext<
  (input: AuditInput) => Promise<boolean>
>(async () => false);
export function useAuditRecorder() {
  return useContext(AuditRecorderContext);
}
