import { parentPort, workerData } from 'node:worker_threads';

import { extractSource, extractStagedOffice } from './extract';
import { readUfdr } from './phone-export';
const task = workerData.officePath
  ? extractStagedOffice(workerData.format, workerData.officePath)
  : workerData.reportPath
    ? readUfdr(workerData.reportPath)
    : extractSource(
        workerData.format,
        Buffer.from(workerData.bytes),
        workerData.wasm,
        workerData.name
      );
void task.then(
  result => parentPort?.postMessage(result),
  error => {
    const ambiguous =
      workerData.format === 'spreadsheet' &&
      /^(?:Duplicate spreadsheet cell|Ambiguous spreadsheet row|Inconsistent spreadsheet cell address|Unreadable spreadsheet (?:row|cell))$/.test(
        error?.message
      );
    const note = ambiguous
      ? 'Cell addresses are missing, duplicated or inconsistent. Check the original worksheet before relying on any row.'
      : workerData.format === 'spreadsheet'
        ? 'The workbook could not be read safely. Check for damage, encryption or oversized worksheets.'
        : workerData.format === 'docx'
          ? 'The Word document could not be read safely. Check that it opens and is unlocked.'
          : undefined;
    parentPort?.postMessage({
      sourceStatus: 'failed',
      passages: [],
      ...(note ? { coverageNotes: [note] } : {}),
    });
  }
);
