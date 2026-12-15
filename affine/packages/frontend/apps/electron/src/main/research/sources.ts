import type {
  ResearchBot,
  ResearchPortalSessionStatus,
  ResearchProvider,
  WestlawSessionStatus,
} from '../../shared/ordin-research';
import {
  providerFor,
  publicResearchCourts,
  researchLoopbackOrigin,
  researchProviderRegistry,
} from '../../shared/ordin-research';

export const homes: Record<ResearchProvider, string> = Object.fromEntries(
  Object.entries(researchProviderRegistry).map(([id, provider]) => [
    id,
    provider.home,
  ])
) as Record<ResearchProvider, string>;

export function providerLoopbackOrigin(provider: ResearchProvider) {
  return researchLoopbackOrigin(
    process.env['ORDIN_TEST_' + provider.toUpperCase() + '_LOOPBACK_URL']
  );
}

export function providerHome(provider: ResearchProvider) {
  const loopback = providerLoopbackOrigin(provider);
  return loopback ? loopback + '/' : homes[provider];
}

export function providerPageStatus(
  raw: string,
  provider: ResearchProvider
): ResearchPortalSessionStatus {
  const definition = researchProviderRegistry[provider];
  try {
    const url = new URL(raw);
    const expectedLoopback = providerLoopbackOrigin(provider);
    const loopback = !!expectedLoopback && url.origin === expectedLoopback;
    if (
      (!loopback && (url.protocol !== 'https:' || !!url.port)) ||
      url.username ||
      url.password
    )
      return 'other-page';
    if (definition.signInHosts.includes(url.hostname)) return 'sign-in';
    if (loopback || definition.contentHosts.test(url.hostname))
      return 'provider-page';
  } catch {
    // A URL alone cannot establish sign-in or account entitlement.
  }
  return 'other-page';
}

export function westlawPageStatus(raw: string): WestlawSessionStatus {
  const status = providerPageStatus(raw, 'westlaw');
  return status === 'provider-page'
    ? 'westlaw-page'
    : status === 'client-id'
      ? 'sign-in'
      : status;
}

/**
 * One CourtListener court id, or several separated by spaces (CourtListener
 * searches them together), each a known court, at most six.
 */
function validCourts(value: string) {
  const ids = value.split(' ');
  return (
    ids.length <= 6 &&
    new Set(ids).size === ids.length &&
    ids.every(id => Object.hasOwn(publicResearchCourts, id))
  );
}

export function checkedBot(input: ResearchBot): ResearchBot {
  if (
    !input ||
    typeof input.id !== 'string' ||
    !/^[\w-]{1,96}$/.test(input.id) ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 48 ||
    typeof providerFor(input) !== 'string' ||
    !Object.hasOwn(homes, providerFor(input)) ||
    (input.federalStatute !== undefined &&
      (input.federalStatute !== true ||
        providerFor(input) !== 'courtlistener' ||
        input.courtId !== undefined)) ||
    (input.courtId !== undefined &&
      (providerFor(input) !== 'courtlistener' ||
        typeof input.courtId !== 'string' ||
        !validCourts(input.courtId))) ||
    (input.jurisdiction !== undefined &&
      (typeof input.jurisdiction !== 'string' ||
        input.jurisdiction.length > 150)) ||
    (input.instructions !== undefined &&
      (typeof input.instructions !== 'string' ||
        input.instructions.length > 2000))
  ) {
    throw new Error('Invalid research bot');
  }
  return {
    id: input.id,
    name: input.name,
    provider: providerFor(input),
    jurisdiction: input.jurisdiction?.trim(),
    courtId: input.courtId,
    federalStatute: input.federalStatute,
  };
}

export function courtListenerSearch(
  query: string,
  jurisdiction?: string,
  courtId?: string
) {
  const url = new URL(providerHome('courtlistener'));
  url.searchParams.set('type', 'o');
  url.searchParams.set(
    'q',
    courtId
      ? query.trim()
      : [query.trim(), jurisdiction?.trim()].filter(Boolean).join(' ')
  );
  if (courtId) url.searchParams.set('court', courtId);
  return url.href;
}

// This function also runs in Chromium's isolated world. No outer references.
export function trustedSourceUrl(
  raw: string,
  provider: ResearchProvider,
  loopbackOrigin?: string
): string | undefined {
  try {
    const url = new URL(raw);
    const loopback =
      typeof loopbackOrigin === 'string' && url.origin === loopbackOrigin;
    if (
      (!loopback && (url.protocol !== 'https:' || url.port)) ||
      url.password ||
      url.username
    )
      return;
    if (
      provider === 'westlaw' &&
      (loopback || /(^|\.)westlaw\.com$/i.test(url.hostname))
    ) {
      const match = url.pathname.match(/^\/Document\/(I[a-f0-9]{32})(?:\/|$)/i);
      if (match)
        return url.origin + '/Document/' + match[1] + '/View/FullText.html';
    }
    if (
      provider === 'courtlistener' &&
      (loopback || /^(?:www\.)?courtlistener\.com$/i.test(url.hostname)) &&
      /^\/opinion\/\d+(?:\/[\w%-]+)?\/?$/i.test(url.pathname)
    ) {
      return url.origin + url.pathname;
    }
    if (
      provider === 'lexis' &&
      (loopback || /(^|\.)(?:lexis|lexisnexis)\.com$/i.test(url.hostname))
    ) {
      const path = url.searchParams.get('pddocfullpath');
      const urn = url.searchParams.get('id');
      if (
        /^\/document\/?$/i.test(url.pathname) &&
        path &&
        /^\/shared\/document\/cases\/urn:contentItem:[\w-]+$/i.test(path)
      ) {
        const clean = new URL(url.origin + url.pathname);
        clean.searchParams.set('pddocfullpath', path);
        return clean.href;
      }
      if (
        /^\/api\/document\/?$/i.test(url.pathname) &&
        urn &&
        /^urn:contentItem:[\w-]+$/i.test(urn)
      ) {
        const clean = new URL(url.origin + url.pathname);
        clean.searchParams.set('collection', 'cases');
        clean.searchParams.set('id', urn);
        return clean.href;
      }
      if (/^\/(?:api\/)?permalink\/[\w-]+\/?$/i.test(url.pathname))
        return url.origin + url.pathname;
    }
  } catch {
    /* Ignore navigation, sign-in and transient result links. */
  }
  return undefined;
}
