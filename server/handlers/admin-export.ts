/**
 * GET /api/admin/experiments/:id/export/:file, one of participants.csv, interactions.csv and
 * events.csv (spec section 14; CLAUDE.md, "Export columns"). It runs the lazy sweep first, so due
 * timeouts and drops appear, then streams the file page by page (server/export), during a session
 * and after it: UTF-8 with the BOM, CRLF, the formula guard on text cells, and the file name
 * `<experiment title>_<file>` as the reference saved it.
 */
import { contentDisposition } from '../export/csv.js';
import { exportChunks, isExportFile } from '../export/files.js';
import { sweepExperiment } from '../sweep.js';
import { BAD_ID, failure, pathId } from './admin-common.js';
import type { AdminHandler } from './types.js';

export const exportCsv: AdminHandler = async (input, { db, rng }) => {
  const id = pathId(input);
  if (!id) return BAD_ID;
  const file = input.params.file ?? '';
  if (!isExportFile(file)) return failure(404, 'not_found');
  const found = await db.query<{ title: string }>('SELECT title FROM experiments WHERE id = $1', [id]);
  const experiment = found.rows[0];
  if (!experiment) return failure(404, 'experiment_not_found');
  await sweepExperiment(db, id, rng);
  return {
    status: 200,
    body: null,
    headers: [
      ['content-type', 'text/csv; charset=utf-8'],
      ['content-disposition', contentDisposition(experiment.title, file)],
    ],
    stream: exportChunks(db, file, id),
  };
};
