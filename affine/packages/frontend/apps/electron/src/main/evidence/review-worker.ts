import { parentPort, workerData } from 'node:worker_threads';

import type { OverviewRequest } from '../../shared/ordin-case-brain';
import { CaseBrain } from './case-brain';

// Read just the current committed snapshot. No discovery writes, AI
// credentials, model calls, or access to another project's directory.
const { directory, projectId } = workerData as {
  directory: string;
  projectId: string;
};
const unavailable = async (): Promise<never> => {
  throw new Error('Read-only review');
};
const reader = new CaseBrain({
  directory: () => directory,
  enabled: () => false,
  list: unavailable,
  read: unavailable,
  complete: unavailable,
  notify: () => {},
});
if (!parentPort) throw new Error('Missing review worker channel');
const port = parentPort;
port.on(
  'message',
  ({ id, request }: { id: number; request: OverviewRequest }) => {
    reader
      .page(projectId, request)
      .then(page => port.postMessage({ id, page }))
      .catch(() => port.postMessage({ id }));
  }
);
