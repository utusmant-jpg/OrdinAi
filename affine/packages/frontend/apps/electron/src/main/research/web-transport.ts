import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import {
  Agent as HttpsAgent,
  type AgentOptions,
  get as httpsGet,
} from 'node:https';
import type { LookupFunction } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import {
  officialRecord,
  PublicAccessRestricted,
  publicAddress,
  publicWebUrl,
  webLoopbackOrigin,
  WebResearchError,
} from './web-policy';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const unavailable =
  'The public page could not be reached. Check network access or open the source.';

// Scanned U.S. Reports can exceed the ordinary PDF limit. Recheck the
// publisher and exact locator on each redirect before allowing more bytes.
export function publicPageLimit(url: URL, pdf: boolean) {
  if (!pdf) return MAX_BYTES;
  return url.hostname === 'www.govinfo.gov' && officialRecord(url)
    ? 32 * 1024 * 1024
    : MAX_PDF_BYTES;
}

export async function publicAnswers(host: string, resolve = lookup) {
  const answers = await resolve(host, { all: true, verbatim: true });
  if (
    !answers.length ||
    !answers.every(answer => publicAddress(answer.address))
  )
    throw new WebResearchError('This host is not a public web destination.');
  return answers;
}

// Supply the checked addresses to the actual TLS socket. A separate validation
// lookup followed by a second, unchecked lookup would leave a rebinding gap.
const publicLookup: LookupFunction = (host, options, done) => {
  void publicAnswers(host).then(
    answers => {
      const selected = options.family
        ? answers.filter(a => a.family === options.family)
        : answers;
      if (!selected.length) return done(new Error(unavailable), '', 0);
      if (options.all) return done(null, selected);
      done(null, selected[0].address, selected[0].family);
    },
    () => done(new Error(unavailable), '', 0)
  );
};

type PublicResponse =
  | { html: string; redirect?: never; pdf?: never }
  | { pdf: Uint8Array; html?: never; redirect?: never }
  | { redirect: string; html?: never; pdf?: never };
export type PublicGet = (
  url: URL,
  signal: AbortSignal
) => Promise<PublicResponse>;

export const publicGet: PublicGet = async (url, signal) => {
  signal.throwIfAborted();
  if (!publicWebUrl(url.href))
    throw new WebResearchError('Choose a public HTTPS source.');
  const test = url.origin === webLoopbackOrigin();
  const get = test ? httpGet : httpsGet;
  // Respect an explicitly configured network proxy. The proxy is responsible
  // for its own DNS, so also reject nonpublic answers before a CONNECT.
  const proxy = !test && !!(process.env.HTTPS_PROXY || process.env.https_proxy);
  if (proxy) {
    await publicAnswers(url.hostname);
    signal.throwIfAborted();
  }
  const agent = proxy
    ? new HttpsAgent({
        proxyEnv: process.env,
        keepAlive: false,
      } as AgentOptions)
    : false;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = get(
      url,
      {
        signal,
        agent,
        ...(test || proxy ? {} : { lookup: publicLookup }),
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.8',
          'Accept-Language': 'en',
          'Accept-Encoding': 'identity',
          'User-Agent': 'Ordin public legal research/1.0',
        },
      },
      resolve
    );
    req.on('error', reject);
  });
  const status = response.statusCode ?? 0;
  try {
    if ([301, 302, 303, 307, 308].includes(status) && response.headers.location)
      return { redirect: response.headers.location };
    if (status !== 200) {
      if ([401, 403, 407, 429, 451].includes(status))
        throw new PublicAccessRestricted(
          'Access to this public page was restricted. Open the source to check availability.'
        );
      throw new WebResearchError(
        'The public page was unavailable (HTTP ' + status + ').'
      );
    }
    const type = response.headers['content-type'] ?? '';
    const pdf =
      /^application\/pdf(?:\s*;|$)/i.test(type) ||
      (/^application\/octet-stream(?:\s*;|$)/i.test(type) &&
        /\.pdf$/i.test(url.pathname));
    const limit = publicPageLimit(url, pdf);
    if (
      !pdf &&
      (!/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:\s*;|$)/i.test(
        type
      ) ||
        /attachment/i.test(response.headers['content-disposition'] ?? ''))
    )
      throw new WebResearchError(
        'This result is a document or download. Open the original source to inspect it.'
      );
    if (Number(response.headers['content-length']) > limit)
      throw new WebResearchError('This page is too large to inspect safely.');
    const encoding = (
      response.headers['content-encoding'] ?? 'identity'
    ).toLowerCase();
    const decoder =
      encoding === 'gzip'
        ? createGunzip()
        : encoding === 'br'
          ? createBrotliDecompress()
          : encoding === 'deflate'
            ? createInflate()
            : undefined;
    if (!decoder && encoding !== 'identity')
      throw new WebResearchError(
        'The source returned an unsupported encoding.'
      );
    const stream = decoder ? response.pipe(decoder) : response;
    if (decoder) response.on('error', error => decoder.destroy(error));
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of stream) {
      signal.throwIfAborted();
      length += chunk.length;
      if (length > limit)
        throw new WebResearchError('This page is too large to inspect safely.');
      chunks.push(chunk);
    }
    if (pdf) {
      const bytes = Buffer.concat(chunks);
      if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))
        throw new WebResearchError('The source did not return a PDF.');
      return { pdf: bytes };
    }
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8';
    const content = new TextDecoder(charset, { fatal: true }).decode(
      Buffer.concat(chunks)
    );
    const html = /^text\/plain/i.test(type)
      ? '<main><pre>' +
        content
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;') +
        '</pre></main>'
      : content;
    return { html };
  } finally {
    response.destroy();
  }
};

export async function publicPage(
  initial: URL,
  signal: AbortSignal,
  get: PublicGet = publicGet
) {
  let url = initial;
  const host = initial.hostname.replace(/^www\./, '');
  for (let count = 0; count < 4; count++) {
    signal.throwIfAborted();
    const response = await get(url, signal);
    signal.throwIfAborted();
    if (response.html !== undefined) return { html: response.html, url };
    if (response.pdf !== undefined) return { pdf: response.pdf, url };
    const next = publicWebUrl(new URL(response.redirect, url).href);
    if (
      !next ||
      next.hostname.replace(/^www\./, '') !== host ||
      /\/(?:sorry|consent|captcha|challenge)(?:\/|$)/i.test(next.pathname)
    )
      throw new WebResearchError(
        'The source redirected away from the public page. Open the source to check access.'
      );
    url = next;
  }
  throw new WebResearchError('The public page redirected too many times.');
}
