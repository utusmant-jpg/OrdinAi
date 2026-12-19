import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';

export class CompanionHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly currentRevision?: number
  ) {
    super(message);
  }
}
export function badRequest(message: string) {
  return new CompanionHttpError(400, 'bad_request', message);
}
export function notFound(
  message = 'The requested companion resource was not found.'
) {
  return new CompanionHttpError(404, 'not_found', message);
}
export async function readJsonBody(
  request: IncomingMessage,
  maxJsonBytes = 1024 * 1024
) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxJsonBytes)
      throw new CompanionHttpError(
        413,
        'payload_too_large',
        'The companion request body is too large.'
      );
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('not object');
    return { value: value as Record<string, unknown>, raw };
  } catch {
    throw badRequest('The companion request body must be a JSON object.');
  }
}
export async function readBinaryBody(
  request: IncomingMessage,
  maxBytes: number
) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes)
      throw new CompanionHttpError(
        413,
        'payload_too_large',
        'The companion request body is too large.'
      );
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
export function prepareCompanionResponse(
  request: IncomingMessage,
  response: ServerResponse
) {
  (
    response as ServerResponse & { companionAcceptsGzip?: boolean }
  ).companionAcceptsGzip = String(request.headers['accept-encoding'] ?? '')
    .split(',')
    .map(part => part.trim().split(';')[0])
    .includes('gzip');
}
export function setCompanionRevisionEtag(
  response: ServerResponse,
  revision: number,
  suffix?: string
) {
  const etag = `"rev-${revision}${suffix ? `-${suffix}` : ''}"`;
  (response as ServerResponse & { companionRevisionEtag?: string })
    .companionRevisionEtag = etag;
  return etag;
}
export function writeJson(
  response: ServerResponse,
  status: number,
  value: unknown,
  headers?: Record<string, string>
) {
  let body = Buffer.from(JSON.stringify(value), 'utf8');
  const row = response as ServerResponse & {
    companionAcceptsGzip?: boolean;
    companionRevisionEtag?: string;
  };
  const compressed = row.companionAcceptsGzip && body.length >= 1024;
  if (compressed) body = gzipSync(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...(compressed
      ? {
          'content-encoding': 'gzip',
          vary: 'Accept-Encoding',
        }
      : {}),
    ...(status === 200 && row.companionRevisionEtag
      ? { etag: row.companionRevisionEtag }
      : {}),
    ...headers,
  });
  response.end(body);
}
export function writeError(response: ServerResponse, error: unknown) {
  const row =
    error instanceof CompanionHttpError
      ? error
      : new CompanionHttpError(
          500,
          'server_error',
          'The companion server could not complete the request.',
          true
        );
  if (!(error instanceof CompanionHttpError)) console.error(error);
  writeJson(response, row.status, {
    error: {
      code: row.code,
      message: row.message,
      retryable: row.retryable,
    },
    ...(row.currentRevision === undefined
      ? {}
      : { currentRevision: row.currentRevision }),
  });
}
