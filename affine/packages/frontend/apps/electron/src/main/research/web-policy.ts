import { BlockList, isIP } from 'node:net';

import {
  type PublicSearchScope,
  researchLoopbackOrigin,
  researchSites,
  unsafePublicQuery,
  type WebSearchEngine,
} from '../../shared/ordin-research';

export class WebResearchError extends Error {}
export class PublicAccessRestricted extends WebResearchError {}

export function webLoopbackOrigin() {
  return researchLoopbackOrigin(process.env.ORDIN_TEST_WEB_LOOPBACK_URL);
}

// Deny non-routable, transition, multicast, documentation and local addresses.
// No numeric destination is accepted in a URL. DNS answers get a separate
// check, also applied by the lookup callback at the socket boundary.
const reserved = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [network, prefix] = cidr.split('/');
  reserved.addSubnet(
    network,
    Number(prefix),
    network.includes(':') ? 'ipv6' : 'ipv4'
  );
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
export function publicAddress(ip: string) {
  const family = isIP(ip);
  if (family === 4) return !reserved.check(ip, 'ipv4');
  return (
    family === 6 &&
    !ip.includes('%') &&
    globalV6.check(ip, 'ipv6') &&
    !reserved.check(ip, 'ipv6')
  );
}

export function publicSearchTerms(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 300)
    throw new WebResearchError(
      'Use a short public search of up to 300 characters.'
    );
  if (unsafePublicQuery(raw))
    throw new WebResearchError(
      'This query may contain private data. Use only public legal terms or a public docket identifier.'
    );
  return raw.trim().replace(/ +/g, ' ');
}

export function publicWebUrl(raw: string, loopback = webLoopbackOrigin()) {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\p{Cc}\\]/u.test(raw))
    return;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return;
    url.hash = '';
    if (loopback) return url.origin === loopback ? url : undefined;
    if (url.protocol !== 'https:' || url.port) return;
    const host = url.hostname;
    if (
      !host.includes('.') ||
      host.endsWith('.') ||
      isIP(host) ||
      host.includes(':') ||
      host.length > 253 ||
      host
        .split('.')
        .some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:local|localhost|internal|lan|home|corp|intranet|test|invalid|onion|arpa|localdomain)$/.test(
        host
      ) ||
      /(?:^|\.)(?:nip\.io|sslip\.io|localtest\.me|lvh\.me)$/.test(host)
    )
      return;
    if (
      /\/(?:login|logout|signin|signout|oauth2?|authenticate|account\/session)(?:[/.]|$)/i.test(
        url.pathname
      )
    )
      return;
    const referral: string[] = [];
    for (const key of url.searchParams.keys()) {
      if (
        /^(?:access_token|id_token|token|sig|signature|password|api[-_]?key|auth|session(?:id)?|x-amz-.*)$/i.test(
          key
        )
      )
        return;
      if (/^(?:utm_.*|gclid|fbclid|msclkid)$/i.test(key)) referral.push(key);
    }
    for (const key of referral) url.searchParams.delete(key);
    return url;
  } catch {
    return;
  }
}

export function searchService(url: URL): WebSearchEngine | undefined {
  if (/^(?:www\.)?google\.com$/.test(url.hostname)) return 'google';
  if (/^(?:html\.|www\.)?duckduckgo\.com$/.test(url.hostname))
    return 'duckduckgo';
  if (/^(?:www\.)?bing\.com$/.test(url.hostname)) return 'bing';
  if (/^(?:www\.)?courtlistener\.com$/.test(url.hostname))
    return 'courtlistener';
  return;
}

export function resultTarget(raw: string, base = 'https://duckduckgo.com') {
  try {
    const url = new URL(raw, base);
    const engine = searchService(url);
    if (engine === 'google' && url.pathname === '/url')
      return (
        url.searchParams.get('q') || url.searchParams.get('url') || undefined
      );
    if (engine === 'duckduckgo' && url.pathname === '/l/')
      return url.searchParams.get('uddg') || undefined;
    if (engine === 'bing' && url.pathname === '/ck/a') {
      const encoded = url.searchParams.get('u');
      return encoded?.startsWith('a1')
        ? Buffer.from(encoded.slice(2), 'base64url').toString('utf8')
        : undefined;
    }
    return url.href;
  } catch {
    return;
  }
}

export function docketSource(url: URL) {
  if (searchService(url) === 'courtlistener')
    return /^\/docket\/\d+(?:\/|$)/.test(url.pathname);
  return /(?:^|\.)(?:gov|gov\.uk|gov\.au|gc\.ca|justice\.gouv\.fr|canlii\.org|dockets\.justia\.com|courts?\.state\.[a-z]{2}\.us|court\.ca|uscourts\.gov)$/.test(
    url.hostname
  );
}
export type SearchTarget = { engine: WebSearchEngine; url: URL };
export function searchTargets(
  query: string,
  scope: PublicSearchScope,
  loopback = webLoopbackOrigin()
): SearchTarget[] {
  const make = (
    engine: WebSearchEngine,
    base: string,
    q: string
  ): SearchTarget => {
    const url = new URL(base);
    url.searchParams.set('q', q);
    return { engine, url };
  };
  if (loopback) return [make('google', loopback + '/html/', query)];
  const terms =
    scope === 'docket'
      ? query +
        ' (docket OR "case information")' +
        (researchSites(query).some(site => !site.startsWith('-'))
          ? ''
          : ' site:gov')
      : query;
  // Search public pages through general engines only. A court's own docket
  // search must never inherit a separate opinion database's sign-in or limits.
  return [
    make('google', 'https://www.google.com/search?hl=en', terms),
    make('duckduckgo', 'https://html.duckduckgo.com/html/?kl=us-en', terms),
    make('bing', 'https://www.bing.com/search?setlang=en-US', terms),
  ];
}

// A saved citation can outlive the in-memory search session. Only public,
// fixed-format court records can be reopened by identifier alone. This is
// an open-in-browser permission, never permission to fetch an arbitrary URL.
export function officialRecord(url: URL) {
  if (
    url.search ||
    url.hash ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password
  )
    return false;
  switch (url.hostname) {
    case 'www.govinfo.gov':
      return /^\/content\/pkg\/USREPORTS-([1-9]\d{0,2})\/pdf\/USREPORTS-\1-[1-9]\d{0,3}\.pdf$/.test(
        url.pathname
      );
    case 'www.supremecourt.gov':
      return /^\/(?:docket\/docketfiles\/html\/public\/\d\d-[1-9]\d{0,5}\.html|opinions\/\d{2}pdf\/\d\d-[\da-z]{1,8}_[a-z\d]{4}\.pdf)$/i.test(
        url.pathname
      );
    case 'www.supremecourt.ohio.gov':
      return /^\/rod\/docs\/pdf\/\d{1,2}\/((?:19|20)\d\d)\/\1-Ohio-\d{1,6}\.pdf$/i.test(
        url.pathname
      );
    default:
      return false;
  }
}
