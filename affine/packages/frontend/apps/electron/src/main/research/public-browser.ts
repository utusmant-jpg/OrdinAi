import { setTimeout as delay } from 'node:timers/promises';

import type { WebContents } from 'electron';

import type {
  ResearchProvider,
  ResearchSource,
} from '../../shared/ordin-research';
import {
  researchProviderRegistry,
  westlawUsesBooleanSearch,
} from '../../shared/ordin-research';
import {
  courtListenerSearch,
  providerHome,
  providerLoopbackOrigin,
  providerPageStatus,
  trustedSourceUrl,
} from './sources';
import { interruptible } from './workers';

export class ProviderSessionExpiredError extends Error {
  constructor(public readonly provider: 'lexis' | 'westlaw') {
    super('provider session expired');
  }
}

type PublicProvider = ResearchProvider;
export class PublicSourceBlocked extends Error {
  constructor(readonly provider: PublicProvider) {
    super('This source has restricted access.');
    this.name = 'PublicSourceBlocked';
  }
}
export const publicSourceBlockPattern =
  /403\s+ERROR|request could not be satisfied|request blocked|too much traffic|rate.?limit|just a moment|verify you are human/i;
function blockedPage(patternSource: string) {
  const title = document.title.slice(0, 240);
  const text = (document.title + '\n' + (document.body?.innerText ?? '')).slice(
    0,
    4000
  );
  return (
    /access denied/i.test(title) || new RegExp(patternSource, 'i').test(text)
  );
}
// Serialized functions have no access to Ordin, credentials, or Node.
function submitLexis(text: string) {
  if (
    document.querySelector(
      'input[type=password],input[autocomplete=one-time-code]'
    )
  )
    return false;
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    'input#searchTerms,textarea#searchTerms,input#searchTermsBox,input[placeholder*="search" i],textarea[aria-label*="search" i],input[aria-label="search" i]'
  );
  if (!field || !field.getClientRects().length || field.disabled) return false;
  const button =
    field.form?.querySelector<HTMLButtonElement>(
      'button[type=submit],input[type=submit]'
    ) ||
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Search" i],#searchButton'
    );
  if (!button && !field.form) return false;
  const form = field.form;
  if (button) {
    const label = (
      button.getAttribute('aria-label') ||
      button.textContent ||
      button.getAttribute('value') ||
      button.getAttribute('title') ||
      ''
    ).trim();
    if (
      !/^search(?: now| cases| documents| all)?$/i.test(label) &&
      !(button.id === 'searchButton' && !label)
    )
      return false;
  } else if (form?.getAttribute('role') !== 'search') return false;
  if (
    form &&
    (new URL(form.action, location.href).origin !== location.origin ||
      form.querySelector(
        'input[type=password],input[autocomplete=username],input[autocomplete=one-time-code]'
      ))
  )
    return false;
  if (
    button &&
    (button.disabled ||
      (button.form && button.form !== form) ||
      (button.hasAttribute('formaction') &&
        new URL(button.formAction, location.href).origin !== location.origin))
  )
    return false;
  const setter = Object.getOwnPropertyDescriptor(
    field.tagName === 'INPUT'
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype,
    'value'
  )?.set;
  if (!setter) return false;
  setter.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  if (button) button.click();
  else field.form?.requestSubmit();
  return true;
}
function providerAccessState() {
  const visible = (node: Element) => node.getClientRects().length > 0;
  if (
    /^(?:auth|signon)\.thomsonreuters\.com$/i.test(location.hostname) ||
    /^signin\.(?:lexisnexis|lexis)\.com$/i.test(location.hostname)
  )
    return 'sign-in';
  if (
    [
      ...document.querySelectorAll(
        'input[type=password],input[autocomplete=one-time-code],input[name*=password i]'
      ),
    ].some(visible)
  )
    return 'sign-in';
  if (
    /(?:^|\.)(?:thomsonreuters|westlaw)\.com$/i.test(location.hostname) &&
    /sign in to westlaw|thomson reuters account|select a client id/i.test(
      document.title + ' ' + (document.body?.innerText ?? '').slice(0, 1500)
    )
  )
    return 'sign-in';
  if (
    document.querySelector(
      '[data-session-state=active],a[href*=sign-out i],a[href*=logout i]'
    ) ||
    /sign out/i.test((document.body?.innerText ?? '').slice(0, 2500))
  )
    return 'ready';
  if (
    document.querySelector(
      '[data-session-state=expired],[data-testid*=sign-in i],[data-testid*=login i],a[href*=sign-in i],a[href*=login i],button[data-action*=sign-in i]'
    )
  )
    return 'sign-in';
  return 'ready';
}
// Read only. Even a prefilled client ID can incur charges, and controls
// such as "Resume session" may end a different user's active session.
export function inspectInterstitial() {
  const visible = (node: Element) => node.getClientRects().length > 0;
  if (
    [
      ...document.querySelectorAll(
        'input[type=password],input[autocomplete=one-time-code],input[name*=password i],input[autocomplete=username]'
      ),
    ].some(visible)
  )
    return 'sign-in';
  const text = (document.title + ' ' + (document.body?.innerText ?? '')).slice(
    0,
    3000
  );
  const actions = [
    ...document.querySelectorAll(
      'button,a[role=button],input[type=submit],input[type=button],[role=button]'
    ),
  ].filter(visible);
  const requiresDecision = actions.some(node =>
    /^(?:continue(?: to .+| session| with this session)?|resume(?: session)?|proceed|start (?:a )?new session|end other session and continue|sign in here instead|i agree|accept(?: terms)?|verify)$/i.test(
      (
        node.getAttribute('aria-label') ||
        node.textContent ||
        node.getAttribute('value') ||
        ''
      ).trim()
    )
  );
  if (
    /client id|client-id|clientid|billing reference/i.test(text) &&
    (requiresDecision ||
      /select (?:a |your )?client id|enter (?:a |your )?client id/i.test(text))
  )
    return 'client-id';
  if (
    requiresDecision ||
    /verify you are human|checking your browser|enter (?:a |your )?(?:verification|security) code/i.test(
      text
    )
  )
    return 'sign-in';
  return 'ready';
}

export async function inspectProviderSession(
  wc: WebContents,
  provider: 'lexis' | 'westlaw'
) {
  const status = providerPageStatus(wc.getURL(), provider);
  if (status !== 'provider-page') return 'sign-in';
  const state = await execute<string>(
    wc,
    provider,
    '(' + inspectInterstitial.toString() + ')()'
  ).catch(() => undefined);
  if (state === 'client-id') return 'client-id';
  if (state !== 'ready') return 'sign-in';
  const access = await execute<string>(
    wc,
    provider,
    '(' + providerAccessState.toString() + ')()'
  ).catch(() => undefined);
  return access === 'ready' ? 'provider-page' : 'sign-in';
}
export function westlawJurisdictionCode(jurisdiction?: string) {
  const normalized = (jurisdiction ?? '').trim().toLowerCase();
  if (
    !normalized ||
    /^(?:all|all jurisdictions|united states|us|usa)$/.test(normalized)
  )
    return undefined;
  const directDatabase = normalized.match(/^cta(?:\d{1,2}|dc|f)$/i)?.[0];
  if (directDatabase) return directDatabase.toUpperCase();
  const circuit = normalized.match(
    /\b(?:(\d{1,2})(?:st|nd|rd|th)|(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh)|(d\.?\s*c\.?|dc)|(federal))\s+circuit\b/
  );
  if (circuit) {
    if (circuit[3]) return 'CTADC';
    if (circuit[4]) return 'CTAF';
    const ordinalWords: Record<string, string> = {
      first: '1',
      second: '2',
      third: '3',
      fourth: '4',
      fifth: '5',
      sixth: '6',
      seventh: '7',
      eighth: '8',
      ninth: '9',
      tenth: '10',
      eleventh: '11',
    };
    const ordinal = circuit[1] ?? ordinalWords[circuit[2] ?? ''];
    if (ordinal && Number(ordinal) >= 1 && Number(ordinal) <= 11)
      return 'CTA' + ordinal;
  }
  const states: Record<string, string> = {
    alabama: 'AL',
    alaska: 'AK',
    arizona: 'AZ',
    arkansas: 'AR',
    california: 'CA',
    colorado: 'CO',
    connecticut: 'CT',
    delaware: 'DE',
    'district of columbia': 'DC',
    florida: 'FL',
    georgia: 'GA',
    hawaii: 'HI',
    idaho: 'ID',
    illinois: 'IL',
    indiana: 'IN',
    iowa: 'IA',
    kansas: 'KS',
    kentucky: 'KY',
    louisiana: 'LA',
    maine: 'ME',
    maryland: 'MD',
    massachusetts: 'MA',
    michigan: 'MI',
    minnesota: 'MN',
    mississippi: 'MS',
    missouri: 'MO',
    montana: 'MT',
    nebraska: 'NE',
    nevada: 'NV',
    'new hampshire': 'NH',
    'new jersey': 'NJ',
    'new mexico': 'NM',
    'new york': 'NY',
    'north carolina': 'NC',
    'north dakota': 'ND',
    ohio: 'OH',
    oklahoma: 'OK',
    oregon: 'OR',
    pennsylvania: 'PA',
    'rhode island': 'RI',
    'south carolina': 'SC',
    'south dakota': 'SD',
    tennessee: 'TN',
    texas: 'TX',
    utah: 'UT',
    vermont: 'VT',
    virginia: 'VA',
    washington: 'WA',
    'west virginia': 'WV',
    wisconsin: 'WI',
    wyoming: 'WY',
  };
  const direct = normalized
    .match(/^([a-z]{2})(?:\s*-\s*cs)?$/)?.[1]
    ?.toUpperCase();
  const code =
    states[normalized] ?? (direct?.length === 2 ? direct : undefined);
  return code ? code + '-CS' : undefined;
}
export function westlawSearchUrl(
  query: string,
  jurisdiction: string | undefined,
  home: string,
  loopbackOrigin?: string
) {
  const boolean = westlawUsesBooleanSearch(query);
  const base = loopbackOrigin ?? new URL(home).origin;
  const params = new URLSearchParams();
  params.set(
    'query',
    (boolean && !/^\s*adv\s*:/i.test(query) ? 'adv: ' : '') + query
  );
  const code = westlawJurisdictionCode(jurisdiction);
  if (code) params.set('jurisdiction', code);
  params.set('contentType', 'CASE');
  params.set('transitionType', 'Search');
  params.set('contextData', '(sc.Default)');
  return base + '/Search/Results.html?' + params.toString();
}
function snapshot(
  provider: PublicProvider,
  canonical: typeof trustedSourceUrl,
  courtId?: string,
  loopbackOrigin?: string
) {
  if (
    document.querySelector(
      'input[type=password],input[autocomplete=one-time-code]'
    )
  )
    return [];
  if (provider === 'courtlistener' && courtId) {
    const search = new URL(location.href).searchParams;
    if (
      search.get('type') !== 'o' ||
      search.getAll('court').length !== 1 ||
      search.get('court') !== courtId
    )
      return [];
  }
  const region =
    document.querySelector(
      'main,[role=main],#main-content,#results,#content'
    ) || document.body;
  const matches = new Map<string, ResearchSource>();
  if (
    provider === 'westlaw' &&
    !document.querySelector('a[id^="cobalt_result_case_title"]')
  ) {
    const current = canonical(location.href, provider, loopbackOrigin);
    const title = document.title.split('|')[0]?.trim().replace(/\s+/g, ' ');
    if (current && /\/Document\//.test(location.pathname) && title)
      return [
        {
          title: title.slice(0, 260),
          url: current,
          publisher: 'Westlaw',
        },
      ];
    return [];
  }
  const links =
    provider === 'courtlistener'
      ? document.querySelectorAll<HTMLAnchorElement>(
          '#search-results > article > h3 > a.visitable[href]'
        )
      : region.querySelectorAll<HTMLAnchorElement>('a[href]');
  for (const link of links) {
    const url = canonical(link.href, provider, loopbackOrigin),
      title = link.innerText.trim().replace(/\s+/g, ' ');
    if (!url || !title || !link.getClientRects().length || matches.has(url))
      continue;
    const row = link.closest(
      'article,.result,.search-result,.result-item,li'
    ) as HTMLElement | null;
    const metadata = (label: string) =>
      Array.from(row?.querySelectorAll('.meta-data-header') ?? [])
        .find(node => node.textContent?.trim().replace(/\s+/g, ' ') === label)
        ?.nextElementSibling?.textContent?.trim()
        .replace(/\s+/g, ' ')
        .slice(0, 240);
    const line = (labels: string[]): string | undefined => {
      const rows = row?.innerText.split('\n') ?? [];
      for (const label of labels) {
        const found = rows.find(text =>
          text.trim().toLowerCase().startsWith(label.toLowerCase())
        );
        const value = found
          ?.trim()
          .slice(label.length)
          .replace(/^\s*[:-]\s*/, '')
          .trim();
        if (value) return value.slice(0, 240);
      }
      return undefined;
    };
    const citation = metadata('Citations:');
    const date = metadata('Date Filed:');
    const courtMatch = title.match(/\(([^()]*?[A-Za-z][^()]*?)\s+(\d{4})\)$/);
    const titleCourt = courtMatch?.[1]?.trim();
    const westlawLines =
      provider === 'westlaw'
        ? (row?.innerText ?? '')
            .split('\n')
            .map(text => text.trim().replace(/\s+/g, ' '))
            .filter(Boolean)
        : [];
    const westlawDetail = westlawLines.find(
      text =>
        text !== title &&
        !/^\d+\.$/.test(text) &&
        /\b(?:court|supreme|appeals|district)\b/i.test(text) &&
        /\b\d{4}\b/.test(text)
    );
    const westlawDate = westlawDetail?.match(
      /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4}\b/i
    )?.[0];
    const westlawCitation = westlawDetail?.match(
      /(?:\d{4}\s+WL\s+\d+|\d{4}\s+-?[A-Z][A-Za-z.]*(?:-\s*)?\s*\d+|\d+\s+[A-Z][A-Za-z.\s]*\s+\d+(?:\s*\(\d{4}\))?)(?!.*WL)/i
    )?.[0];
    // The detail line mixes court, date and citation, sometimes without
    // separators ("Supreme Court of the United States December 14, 1953
    // 346 U.S. 485"). Remove the date and citation, then keep the court part.
    let westlawCourtText = westlawDetail ?? '';
    for (const part of [westlawDate, westlawCitation])
      if (part) westlawCourtText = westlawCourtText.split(part).join('|');
    const westlawCourt = westlawDetail
      ? westlawCourtText
          .split(/\s*[|·•]\s*/)
          .map(text => text.replace(/[\s,;:-]+$/, '').trim())
          .find(text =>
            /\b(?:court|circuit|supreme|appeals|district)\b/i.test(text)
          )
      : undefined;
    const excerpt = (
      row?.querySelector<HTMLElement>(
        '.co_snippet_link,.snippet,.highlight,.search-result-snippet,.description,p'
      )?.innerText ?? ''
    )
      .trim()
      .slice(0, 900);
    const treatment = row
      ?.querySelector<HTMLElement>(
        '[class*=treatment i],[class*=shepard i],[class*=signal i],[data-testid*=treatment i]'
      )
      ?.innerText.trim()
      .replace(/\s+/g, ' ')
      .slice(0, 500);
    // The KeyCite flag the result list shows, kept to compare with the
    // flag on the case's own page.
    const listFlag =
      provider === 'westlaw'
        ? (
            row
              ?.querySelector<HTMLElement>(
                'img[alt*=KeyCite i],a[title*=KeyCite i],[class*=citatorFlag i],[class*=Flag]'
              )
              ?.getAttribute('alt') ||
            row
              ?.querySelector<HTMLElement>(
                'a[title*=KeyCite i],[class*=citatorFlag i]'
              )
              ?.getAttribute('title') ||
            ''
          )
            .trim()
            .slice(0, 200) || undefined
        : undefined;
    matches.set(url, {
      ...(listFlag ? { listFlag } : {}),
      title: title.slice(0, 260),
      url,
      citation: citation ?? westlawCitation ?? line(['Citation', 'Citations']),
      court: line(['Court']) ?? westlawCourt ?? titleCourt,
      date: date ?? westlawDate ?? line(['Date', 'Decided', 'Filed']),
      excerpt,
      excerptKind: excerpt ? 'search-snippet' : undefined,
      publisher:
        provider === 'courtlistener'
          ? 'CourtListener'
          : provider === 'westlaw'
            ? 'Westlaw'
            : 'Lexis+',
      ...(treatment
        ? {
            treatment:
              'Provider result treatment indicator: ' +
              treatment +
              ' Verify treatment in the original provider report.',
          }
        : {}),
    });
    if (matches.size >= 8) break;
  }
  return [...matches.values()];
}
function opinion(terms: string, provider: PublicProvider) {
  if (
    document.querySelector(
      'input[type=password],input[autocomplete=one-time-code],input[name*=password i]'
    )
  )
    return { access: 'sign-in' };
  const westlawDocument =
    provider === 'westlaw'
      ? document.querySelector<HTMLElement>('#co_document')
      : null;
  const regions = westlawDocument
    ? [westlawDocument]
    : document.querySelectorAll<HTMLElement>(
        provider === 'courtlistener'
          ? '#opinion .subopinion-content'
          : '#document,article,main,[role=main]'
      );
  const bodies =
    provider === 'courtlistener' ? [...regions] : [...regions].slice(0, 1);
  const keywords = terms.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const nodes = bodies.flatMap(region => [
    ...region.querySelectorAll<HTMLElement>(
      provider === 'westlaw' ? '.co_paragraphText,p,pre' : 'p,pre'
    ),
  ]);
  const opinionNodes =
    provider === 'westlaw'
      ? nodes.filter(
          node =>
            !node.closest(
              '.co_synopsis,.co_headnoteRow,.co_headnote,.co_caseSummary'
            )
        )
      : nodes;
  const parts = opinionNodes
    .filter(
      node =>
        node.getClientRects().length &&
        (provider !== 'courtlistener' ||
          !node.closest(
            '.headnote,.headnotes,#headnotes,.syllabus,#syllabus,.case-summary'
          ))
    )
    .map((node, index) => {
      const text = node.innerText.trim();
      return {
        index,
        text,
        score: keywords.filter(token => text.toLowerCase().includes(token))
          .length,
      };
    })
    .filter(part => part.text.length >= 60);
  const selected = parts
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const excerpt = selected
    .map(part => part.text.slice(0, 1250))
    .join('\n[…]\n');
  const full = bodies
    .map(region => region.innerText)
    .join('\n')
    .replace(/\r/g, '')
    .slice(0, 30000);
  const field = (labels: string[]): string | undefined => {
    const lines = full.split('\n');
    for (const label of labels) {
      const wanted = label.toLowerCase();
      const line = lines.find(row =>
        row.trim().toLowerCase().startsWith(wanted)
      );
      const value = line
        ?.trim()
        .slice(label.length)
        .replace(/^\s*[:-]\s*/, '');
      if (value) return value.trim();
    }
    return undefined;
  };
  let holding = field(['Holding', 'Held']);
  if (!holding && provider === 'westlaw') {
    const exactHolding = nodes
      .filter(node => node.closest('.co_synopsis'))
      .map(node => node.innerText.trim().replace(/\s+/g, ' '))
      .find(
        text =>
          text.length >= 80 &&
          text.length <= 2200 &&
          /\bheld that\b/i.test(text)
      );
    holding = exactHolding?.slice(0, 1600);
  }
  if (!holding && provider !== 'westlaw') {
    const headnote = document.querySelector<HTMLElement>(
      '[class*=holding i],[class*=headnote i],[data-testid*=holding i]'
    );
    holding = headnote?.innerText.trim().replace(/\s+/g, ' ').slice(0, 1000);
  }
  const treatmentText =
    provider === 'westlaw'
      ? undefined
      : field([
          'Negative treatment',
          'Treatment',
          'Shepard treatment',
          'KeyCite treatment',
        ]) ||
        document
          .querySelector<HTMLElement>(
            '[class*=treatment i],[class*=shepard i],[class*=signal i],[data-testid*=treatment i]'
          )
          ?.innerText.trim()
          .replace(/\s+/g, ' ')
          .slice(0, 500);
  const pinpoints: ResearchSource['pinpoints'] = [];
  const pinpointLabels = new Set<string>();
  const addPinpoint = (text: string) => {
    const paragraph = text.match(
      /^\s*(?:\[\s*(\d{1,3})\s*\]|\{?¶\s*(\d{1,3})\}?|(\d{1,3}))(?=\s|$)/
    );
    const paragraphNumber = paragraph?.[1] ?? paragraph?.[2] ?? paragraph?.[3];
    const starPage = text.match(/(?:^|\s)\*(\d{1,3})\b/);
    const pinpoint = paragraphNumber
      ? {
          kind: 'paragraph' as const,
          label: '¶ ' + paragraphNumber,
          part: 'unverified' as const,
          text: text.slice(0, 1250),
        }
      : starPage?.[1]
        ? {
            kind: 'reporter-page' as const,
            label: '*' + starPage[1],
            part: 'unverified' as const,
            text: text.slice(0, 1250),
          }
        : undefined;
    if (
      pinpoint &&
      !pinpointLabels.has(pinpoint.label) &&
      pinpoints.length < 3
    ) {
      pinpointLabels.add(pinpoint.label);
      pinpoints.push(pinpoint);
    }
  };
  selected.forEach(part => addPinpoint(part.text));
  opinionNodes.forEach(node => {
    if (pinpoints.length < 3 && node.getClientRects().length)
      addPinpoint(node.innerText.trim());
  });
  let keyCite: ResearchSource['keyCite'];
  if (provider === 'westlaw') {
    const tab = (name: string) => {
      const textOf = (node: HTMLElement) =>
        [
          node.innerText,
          node.getAttribute('aria-label') ?? '',
          node.getAttribute('title') ?? '',
        ]
          .map(text => text.trim().replace(/\s+/g, ' '))
          .filter(Boolean)
          .find(text => text.toLowerCase().startsWith(name.toLowerCase()));
      const primary = [
        ...document.querySelectorAll<HTMLElement>(
          '#co_docPrimaryTabNavigation a'
        ),
      ]
        .map(textOf)
        .filter((text): text is string => Boolean(text));
      const nearby = [
        ...document.querySelectorAll<HTMLElement>(
          '#co_document_compositeHeader a,#co_document_compositeHeader button,[role=tab],a[href*=RelatedInformation i]'
        ),
      ]
        .filter(node => node.getClientRects().length)
        .map(textOf)
        .filter((text): text is string => Boolean(text));
      const matches = [...new Set([...primary, ...nearby])];
      return matches.find(text => /\([\d,]+\)/.test(text)) ?? matches[0];
    };
    const headerFlagNode = document.querySelector<HTMLElement>(
      '#co_docHeaderCitatorFlag'
    );
    const flagNode = document.querySelector<HTMLElement>(
      '#co_document_compositeHeader_citatorFlag'
    );
    const headerFlagText =
      headerFlagNode
        ?.querySelector<HTMLImageElement>('img[alt*=KeyCite i]')
        ?.getAttribute('alt')
        ?.trim()
        .replace(/\s+/g, ' ') ||
      headerFlagNode
        ?.querySelector<HTMLElement>('.co_citatorFlagText')
        ?.innerText.trim()
        .replace(/\s+/g, ' ') ||
      headerFlagNode
        ?.querySelector<HTMLElement>('a[title*=KeyCite i]')
        ?.getAttribute('title')
        ?.trim()
        .replace(/\s+/g, ' ');
    const flagClass =
      [
        typeof headerFlagNode?.querySelector('.co_citatorFlag')?.className ===
        'string'
          ? headerFlagNode.querySelector('.co_citatorFlag')?.className
          : '',
        typeof flagNode?.className === 'string' ? flagNode.className : '',
      ].join(' ') || '';
    const inferredFlag = /rStripedFlag|impliedOverruling/i.test(flagClass)
      ? 'Red striped flag (overruling risk)'
      : /(?:^|[_\s-])r(?:ed)?Flag/i.test(flagClass)
        ? 'Red flag (negative treatment)'
        : /(?:^|[_\s-])y(?:ellow)?Flag/i.test(flagClass)
          ? 'Yellow flag (negative treatment)'
          : /(?:^|[_\s-])b(?:lue)?Flag/i.test(flagClass)
            ? 'Blue H flag (direct history)'
            : /(?:^|[_\s-])(?:g|green|citing)Flag/i.test(flagClass)
              ? 'Green C flag (citing references)'
              : undefined;
    const flag =
      headerFlagText ||
      flagNode?.innerText.trim().replace(/\s+/g, ' ') ||
      flagNode?.getAttribute('aria-label')?.trim().replace(/\s+/g, ' ') ||
      inferredFlag;
    const collect = (selectors: string, minimum: number) => [
      ...new Set(
        [...document.querySelectorAll<HTMLElement>(selectors)]
          .filter(node => node.getClientRects().length)
          .map(node => node.innerText.trim().replace(/\s+/g, ' '))
          .filter(
            text =>
              text.length >= minimum &&
              text.length <= 1200 &&
              !/^\d+$/.test(text) &&
              !/^(?:document|filings|negative treatment|history|citing references)\b/i.test(
                text
              )
          )
          .slice(0, 8)
      ),
    ];
    const clean = (text?: string) =>
      text
        ?.trim()
        .replace(/\s+/g, ' ')
        .replace(/\u2009/g, ' ');
    const keyPair = (row: Element) => {
      const pairs = [
        ...row.querySelectorAll<HTMLElement>('.co_headnoteKeyPair'),
      ]
        .map(pair => {
          const reference = clean(
            pair.querySelector<HTMLElement>('.co_headnoteRefNumber')?.innerText
          );
          const topic = clean(
            pair.querySelector<HTMLElement>('.co_headnoteTopicKey')?.innerText
          );
          return reference && topic ? reference + ' ' + topic : undefined;
        })
        .filter((text): text is string => Boolean(text));
      return (
        pairs.find(text => /\d+k\d+/i.test(text)) ||
        clean(row.querySelector<HTMLElement>('.co_lastKeyNumber')?.innerText)
      );
    };
    const editorialRows = [
      ...document.querySelectorAll<HTMLElement>('.co_headnoteRow'),
    ].filter(row => row.getClientRects().length);
    const rowHeadnotes = editorialRows
      .map((row, index) => {
        const number =
          clean(
            row.querySelector<HTMLElement>('.co_headnoteNumber')?.innerText
          ) || String(index + 1);
        const topics = [
          ...row.querySelectorAll<HTMLElement>(
            '.co_primaryHeadnoteNodes .co_headnoteNode'
          ),
        ]
          .map(node => clean(node.innerText))
          .filter((text): text is string => Boolean(text));
        const key = keyPair(row);
        const paragraph = clean(
          row.querySelector<HTMLElement>('.co_headnoteParagraph')?.innerText
        );
        if (!paragraph) return undefined;
        return (
          number +
          '. ' +
          [...topics, key].filter(Boolean).join(' / ') +
          ' — ' +
          paragraph
        ).slice(0, 1200);
      })
      .filter((text): text is string => Boolean(text));
    const rowKeyNumbers = [
      ...new Set(
        editorialRows
          .map(row => keyPair(row))
          .filter((text): text is string => Boolean(text))
      ),
    ].slice(0, 40);
    const headnotes = rowHeadnotes.length
      ? [...new Set(rowHeadnotes)].slice(0, 40)
      : collect(
          '[class*=co_headtext],[class*=Athens-headnotes],[class*=headnote]',
          35
        );
    const keyNumbers = rowKeyNumbers.length
      ? rowKeyNumbers
      : collect(
          '[class*=keynumber i],[class*=key-number i],[class*=west-key i]',
          8
        );
    const negativeTreatmentDetail =
      clean(
        document.querySelector<HTMLElement>(
          '#co_readingModeNegativeTreatment,[id^=NegativeTreatmentWidget]'
        )?.innerText
      ) || undefined;
    const effectiveFlag =
      flag ||
      (negativeTreatmentDetail
        ? 'Negative treatment shown in document header'
        : undefined);
    keyCite = {
      ...(effectiveFlag ? { flag: effectiveFlag } : {}),
      ...(tab('Negative Treatment')
        ? { negativeTreatment: tab('Negative Treatment') }
        : {}),
      ...(negativeTreatmentDetail ? { negativeTreatmentDetail } : {}),
      ...(tab('History') ? { history: tab('History') } : {}),
      ...(tab('Citing References')
        ? { citingReferences: tab('Citing References') }
        : {}),
      ...(headnotes.length ? { headnotes } : {}),
      ...(keyNumbers.length ? { keyNumbers } : {}),
    };
  }
  const cited = new Map<
    string,
    { citation: string; kind: 'case' | 'statute' }
  >();
  const addCitation = (citation: string, kind: 'case' | 'statute') => {
    const clean = citation.replace(/\s+/g, ' ').trim().slice(0, 120);
    const key = clean.replace(/[\s.]+/g, '').toLowerCase();
    if (clean && key && !cited.has(key))
      cited.set(key, { citation: clean, kind });
  };
  for (const match of full.matchAll(
    /\b\d{1,4}\s+(?:U\.?\s?S\.?|S\.?\s?Ct\.?|F\.?\s?(?:2d|3d|4th)?|F\.\s?Supp\.?\s?(?:2d|3d)?|N\.?\s?E\.?\s?(?:2d|3d)?|N\.?\s?W\.?\s?(?:2d|3d)?|S\.?\s?E\.?\s?(?:2d|3d)?|S\.?\s?W\.?\s?(?:2d|3d)?|P\.?\s?(?:2d|3d)?|A\.?\s?(?:2d|3d)?)\s+\d{1,4}[a-z]?\b/gi
  ))
    addCitation(match[0], 'case');
  for (const match of full.matchAll(
    /\b(?:[1-9]|[1-4]\d|5[0-4])\s+U\.?\s*S\.?\s*C\.?\s*§?\s*\d{1,5}[a-z]{0,3}(?:-\d{1,5}[a-z]{0,3})?\b/gi
  ))
    addCitation(match[0], 'statute');
  // Westlaw lays each Key Number step out as a number and topic pair. Read
  // the pairs so a hidden window does not run them together
  // ("78Civil Rights78III…").
  const westlawTopics =
    provider === 'westlaw'
      ? [
          ...document.querySelectorAll<HTMLElement>(
            '.co_headnoteTopicsCell .co_topicKeyContentTable'
          ),
        ]
          .map(cell =>
            [...cell.querySelectorAll<HTMLElement>('.co_headnoteKeyPair')]
              .map(pair =>
                [
                  pair.querySelector('.co_headnoteRefNumber')?.textContent,
                  pair.querySelector('.co_headnoteTopicKey')?.textContent,
                ]
                  .map(text => text?.replace(/\s+/g, ' ').trim())
                  .filter(Boolean)
                  .join(' ')
              )
              .filter(Boolean)
              .join(' › ')
          )
          .filter(text => text.length >= 8)
          .map(text => text.slice(0, 240))
      : [];
  const topics = [
    ...new Set(
      westlawTopics.length
        ? westlawTopics
        : [
            ...document.querySelectorAll<HTMLElement>(
              '.headnote,.headnotes p,[class*=key-number i],[class*=topic i],[data-testid*=headnote i]'
            ),
          ]
            .map(node => node.innerText.trim().replace(/\s+/g, ' '))
            .filter(text => text.length >= 24)
            .map(text => text.slice(0, 180))
    ),
  ].slice(0, 5);
  return {
    access: 'ready',
    excerpt,
    holding,
    treatment: treatmentText,
    citation:
      provider === 'westlaw'
        ? [
            ...new Set(
              [
                ...document.querySelectorAll<HTMLElement>(
                  '#co_docHeaderCitation li[id^=cite]'
                ),
              ]
                .map(node => node.innerText.trim().replace(/\s+/g, ' '))
                .filter(Boolean)
            ),
          ].join('; ') || field(['Citation', 'Citations'])
        : field(['Citation', 'Citations']),
    court:
      provider === 'westlaw'
        ? document
            .querySelector<HTMLElement>('#courtline')
            ?.innerText.trim()
            .replace(/\s+/g, ' ') || field(['Court'])
        : field(['Court']),
    date:
      provider === 'westlaw'
        ? document
            .querySelector<HTMLElement>('#filedate')
            ?.innerText.trim()
            .replace(/\s+/g, ' ') || field(['Date', 'Decided', 'Filed'])
        : field(['Date', 'Decided', 'Filed']),
    pinpoints,
    ...(keyCite && Object.keys(keyCite).length ? { keyCite } : {}),
    topics,
    citedAuthorities: [
      ...[...cited.values()].filter(row => row.kind === 'case').slice(0, 8),
      ...[...cited.values()].filter(row => row.kind === 'statute').slice(0, 4),
    ],
  };
}

function westlawCitingReferences() {
  if (
    document.querySelector(
      'input[type=password],input[autocomplete=one-time-code],input[name*=password i]'
    )
  )
    return { access: 'sign-in' };
  const clean = (text?: string | null) => {
    if (text == null) return;
    return text
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\u2009/g, ' ');
  };
  const rows = [
    ...document.querySelectorAll<HTMLTableRowElement>(
      '#co_relatedInfo_table_citingRefs tbody tr'
    ),
  ]
    .filter(row => row.querySelector('.co_keyCite_treatment'))
    .slice(0, 3);
  const references = rows.flatMap(row => {
    const title = clean(
      row.querySelector<HTMLElement>('a.co_relatedInfo_grid_documentLink')
        ?.innerText
    );
    const citation = clean(
      [
        ...row.querySelectorAll<HTMLElement>(
          '[class*=coid_relatedInfo_Citations],[class*=coid_relatedInfo_courtline]'
        ),
      ]
        .map(node => node.innerText)
        .join('')
    );
    const treatment = clean(
      row.querySelector<HTMLElement>('td.co_detailsTable_treatment')?.innerText
    );
    const depth = clean(
      row
        .querySelector<HTMLElement>('.Depth-Dash-Bar')
        ?.getAttribute('aria-label') ||
        row.querySelector<HTMLElement>('.Depth-Dash-Bar')?.innerText
    );
    const headnotes = clean(
      row.querySelector<HTMLElement>('td.co_detailsTable_headnotes')?.innerText
    );
    const flag = clean(
      row
        .querySelector<HTMLElement>('a[id^=coid_relatedInfo_keyciteItem]')
        ?.getAttribute('aria-label')
    );
    if (!title) return [];
    return [
      {
        depth,
        highlight: [
          title,
          citation,
          treatment,
          depth,
          flag,
          headnotes && headnotes !== '—'
            ? 'cited headnote(s) ' + headnotes
            : undefined,
        ]
          .filter(Boolean)
          .join(' — ')
          .slice(0, 900),
      },
    ];
  });
  return {
    access: 'ready',
    depthOfTreatment: [
      ...new Set(
        references
          .map(reference => reference.depth)
          .filter((text): text is string => Boolean(text))
      ),
    ],
    citingReferenceHighlights: references.map(reference => reference.highlight),
  };
}

function publisher(
  raw: string,
  provider: PublicProvider,
  loopbackOrigin?: string
) {
  try {
    const url = new URL(raw);
    if (loopbackOrigin && url.origin === loopbackOrigin) return true;
    return (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      (researchProviderRegistry[provider].contentHosts.test(url.hostname) ||
        researchProviderRegistry[provider].signInHosts.includes(
          url.hostname.toLowerCase()
        ))
    );
  } catch {
    return false;
  }
}
async function execute<T>(
  wc: WebContents,
  provider: PublicProvider,
  source: string
): Promise<T | undefined> {
  if (wc.isDestroyed()) return;
  const current = wc.getURL();
  const loopback = providerLoopbackOrigin(provider);
  if (
    !publisher(current, provider, loopback) ||
    providerPageStatus(current, provider) !== 'provider-page'
  )
    return;
  const expected = JSON.stringify(current);
  return wc.executeJavaScriptInIsolatedWorld(1634, [
    { code: 'location.href===' + expected + ' ? (' + source + ') : undefined' },
  ]);
}
function sameSourcePage(current: string, expected: URL) {
  if (!URL.canParse(current)) return false;
  const url = new URL(current);
  return (
    url.origin === expected.origin &&
    url.pathname.toLowerCase() === expected.pathname.toLowerCase()
  );
}

async function visit(
  wc: WebContents,
  provider: PublicProvider,
  url: string,
  signal: AbortSignal
): Promise<'loaded' | 'http-error' | 'failed'> {
  signal.throwIfAborted();
  if (providerPageStatus(url, provider) !== 'provider-page')
    throw new Error('Invalid source navigation.');
  let httpStatus: number | undefined;
  const navigation = (
    _event: Electron.Event,
    _url: string,
    responseCode: number
  ) => {
    if (Number.isFinite(responseCode)) httpStatus = responseCode;
  };
  wc.on('did-navigate', navigation);
  try {
    const deadline = AbortSignal.timeout(25000);
    const active = AbortSignal.any([deadline, signal]);
    const stop = () => {
      if (!wc.isDestroyed()) wc.stop();
    };
    active.addEventListener('abort', stop, { once: true });
    try {
      await interruptible(active, () => wc.loadURL(url));
    } finally {
      active.removeEventListener('abort', stop);
    }
  } catch (error) {
    signal.throwIfAborted();
    if (httpStatus === 401 && provider !== 'courtlistener')
      throw new ProviderSessionExpiredError(provider);
    if (
      httpStatus === 403 ||
      httpStatus === 429 ||
      /ERR_HTTP_RESPONSE_CODE_FAILURE|HTTP response code/i.test(String(error))
    )
      throw new PublicSourceBlocked(provider);
    return (httpStatus ?? 0) >= 400 ? 'http-error' : 'failed';
  } finally {
    wc.removeListener('did-navigate', navigation);
  }
  signal.throwIfAborted();
  if (httpStatus === 401 && provider !== 'courtlistener')
    throw new ProviderSessionExpiredError(provider);
  if (httpStatus === 403 || httpStatus === 429)
    throw new PublicSourceBlocked(provider);
  if ((httpStatus ?? 0) >= 400) return 'http-error';
  const destination = providerPageStatus(wc.getURL(), provider);
  if (destination === 'sign-in' && provider !== 'courtlistener')
    throw new ProviderSessionExpiredError(provider);
  if (destination !== 'provider-page') return 'failed';
  if (
    await execute<boolean>(
      wc,
      provider,
      '(' +
        blockedPage.toString() +
        ')(' +
        JSON.stringify(publicSourceBlockPattern.source) +
        ')'
    )
  )
    throw new PublicSourceBlocked(provider);
  return 'loaded';
}

export async function courtListenerAccess(wc: WebContents) {
  const current = new URL(wc.getURL() || 'about:blank');
  if (
    !publisher(
      current.href,
      'courtlistener',
      providerLoopbackOrigin('courtlistener')
    )
  )
    return 'unavailable';
  if (/^\/(?:sign-in|login|accounts\/login)(?:\/|$)/i.test(current.pathname))
    return 'sign-in';
  function checkPage() {
    if (document.querySelector('input[type=password]')) return 'sign-in';
    if (
      /just a moment|verify you are human|access denied|checking your browser/i.test(
        document.title + ' ' + document.body.innerText.slice(0, 1000)
      )
    )
      return 'verification';
    if (document.querySelector('a[href*="sign-out"],a[href*="logout"]'))
      return 'signed-in';
    if (document.querySelector('a[href*="sign-in"],a[href*="login"]'))
      return 'guest';
    return 'unavailable';
  }
  return execute<string>(
    wc,
    'courtlistener',
    '(' + checkPage.toString() + ')()'
  );
}

// Runs in the Westlaw window: the links of the document's "Negative
// Treatment" and "History" tabs. No outer references.
function westlawTabLinks() {
  const find = (name: string) =>
    [
      ...document.querySelectorAll<HTMLAnchorElement>(
        '#co_docPrimaryTabNavigation a,[role=tab] a,a[role=tab],a[href*=RelatedInformation i]'
      ),
    ].find(link =>
      (link.innerText + ' ' + (link.getAttribute('aria-label') ?? ''))
        .trim()
        .toLowerCase()
        .startsWith(name)
    )?.href;
  return { negative: find('negative treatment'), history: find('history') };
}
// Runs in the Westlaw window on a Negative Treatment or History tab: each
// row as one line, such as "Overruled by Smith v. Jones, 500 U.S. 1 (1991)".
// No outer references.
function westlawTreatmentRows() {
  const password = document.querySelector('input[type=password]');
  if (password) return { access: 'sign-in', rows: [] as string[] };
  const rows = [
    ...document.querySelectorAll<HTMLElement>(
      'table tbody tr,[class*=relatedInfo i] li,[class*=history i] li'
    ),
  ]
    .filter(row => row.getClientRects().length)
    .map(row => row.innerText.replace(/\s+/g, ' ').trim())
    .filter(
      text =>
        text.length > 12 &&
        text.length < 1200 &&
        /\b(?:v\.|in re|ex parte|overrul|abrogat|revers|vacat|supersed|disapprov|declin|distinguish|called into doubt|criticiz|limit|question|affirm|modif|repeal|unconstitutional|preempt|amend)/i.test(
          text
        )
    );
  return { access: 'ready', rows: [...new Set(rows)].slice(0, 40) };
}
/**
 * The entries on a Westlaw document's Negative Treatment and History tabs.
 * The flag only summarizes them; the entries say what happened and by whom.
 */
async function westlawTreatmentTabs(
  wc: WebContents,
  documentUrl: string,
  signal: AbortSignal,
  links: { negative?: string; history?: string } | undefined
) {
  const found = { negative: [] as string[], history: [] as string[] };
  for (const tab of ['negative', 'history'] as const) {
    const href = links?.[tab];
    if (!href) continue;
    const target = URL.canParse(href) ? new URL(href) : undefined;
    const documentId = new URL(documentUrl).pathname.split('/')[2];
    if (
      !target ||
      target.origin !== new URL(documentUrl).origin ||
      !target.pathname
        .toLowerCase()
        .startsWith('/relatedinformation/' + documentId.toLowerCase() + '/')
    )
      continue;
    if ((await visit(wc, 'westlaw', href, signal)) !== 'loaded') continue;
    if (!sameSourcePage(wc.getURL(), target)) continue;
    for (let n = 0; n < 20; n++) {
      const read = await execute<{ access: string; rows: string[] }>(
        wc,
        'westlaw',
        '(' + westlawTreatmentRows.toString() + ')()'
      ).catch(() => undefined);
      if (read?.access === 'sign-in')
        throw new ProviderSessionExpiredError('westlaw');
      if (read?.rows.length) {
        found[tab] = read.rows;
        break;
      }
      await delay(400, undefined, { signal });
    }
  }
  return found;
}

/**
 * Opens one result and reads what its own page shows: the opinion text and
 * holding, and for Westlaw the KeyCite flag, negative-treatment and history
 * counts, the entries on the Negative Treatment and History tabs, and the
 * citing references. A flag is never taken from the result list alone.
 */
export async function readDocument(
  wc: WebContents,
  provider: PublicProvider,
  row: ResearchSource,
  query: string,
  signal: AbortSignal
): Promise<ResearchSource> {
  if (
    trustedSourceUrl(row.url, provider, providerLoopbackOrigin(provider)) !==
    row.url
  )
    return row;
  if ((await visit(wc, provider, row.url, signal)) !== 'loaded') return row;
  const matchesAuthority = () =>
    trustedSourceUrl(
      wc.getURL(),
      provider,
      providerLoopbackOrigin(provider)
    ) === row.url;
  if (!matchesAuthority()) return row;
  if (provider === 'westlaw') {
    for (let n = 0; n < 16; n++) {
      const documentReady = await execute<boolean>(
        wc,
        provider,
        'Boolean(document.querySelector("#co_document .co_paragraphText,#co_document p,#co_document pre")?.innerText.trim().length>30)'
      );
      if (documentReady) break;
      await delay(350, undefined, { signal });
    }
  }
  let details:
    | {
        access?: string;
        excerpt?: string;
        holding?: string;
        treatment?: string;
        citation?: string;
        court?: string;
        date?: string;
        pinpoints?: ResearchSource['pinpoints'];
        keyCite?: ResearchSource['keyCite'];
        topics?: string[];
        citedAuthorities?: ResearchSource['citedAuthorities'];
      }
    | undefined;
  for (let n = 0; n < 20; n++) {
    if (!matchesAuthority()) return row;
    details = await execute<{
      access?: string;
      excerpt?: string;
      holding?: string;
      treatment?: string;
      citation?: string;
      court?: string;
      date?: string;
      pinpoints?: ResearchSource['pinpoints'];
      keyCite?: ResearchSource['keyCite'];
      topics?: string[];
      citedAuthorities?: ResearchSource['citedAuthorities'];
    }>(
      wc,
      provider,
      '(' +
        opinion.toString() +
        ')(' +
        JSON.stringify(query) +
        ',' +
        JSON.stringify(provider) +
        ')'
    );
    if (
      provider !== 'westlaw' ||
      details?.access === 'sign-in' ||
      (details?.excerpt &&
        /\([\d,]+\)/.test(details.keyCite?.negativeTreatment ?? '') &&
        /\([\d,]+\)/.test(details.keyCite?.citingReferences ?? ''))
    )
      break;
    await delay(350, undefined, { signal });
  }
  if (
    (provider === 'lexis' || provider === 'westlaw') &&
    details?.access === 'sign-in'
  )
    throw new ProviderSessionExpiredError(provider);
  if (!matchesAuthority()) return row;
  // The Negative Treatment and History tab links, read while still on the
  // case's own page (the citing references visit below leaves it).
  const tabLinks =
    provider === 'westlaw' && details?.keyCite
      ? await execute<{ negative?: string; history?: string }>(
          wc,
          provider,
          '(' + westlawTabLinks.toString() + ')()'
        ).catch(() => undefined)
      : undefined;
  if (details) {
    row.keyCite = details.keyCite;
    if (provider === 'westlaw') {
      row.citation = details.citation ?? row.citation;
      row.court = details.court ?? row.court;
      row.date = details.date ?? row.date;
    } else {
      row.citation ??= details.citation;
      row.court ??= details.court;
      row.date ??= details.date;
    }
  }
  if (
    provider === 'westlaw' &&
    details?.keyCite?.citingReferences &&
    !/\(0\)/.test(details.keyCite.citingReferences)
  ) {
    const documentId = row.url.match(/\/Document\/(I[a-f0-9]{32})/i)?.[1];
    if (documentId) {
      const citingUrl =
        new URL(row.url).origin +
        '/RelatedInformation/' +
        documentId +
        '/kcCitingReferences.html?transitionType=CitingReferences&contextData=' +
        encodeURIComponent('(sc.Default)');
      const loaded = await visit(wc, provider, citingUrl, signal);
      if (
        loaded === 'loaded' &&
        sameSourcePage(wc.getURL(), new URL(citingUrl))
      ) {
        let citing:
          | {
              access?: string;
              depthOfTreatment?: string[];
              citingReferenceHighlights?: string[];
            }
          | undefined;
        for (let n = 0; n < 30; n++) {
          citing = await execute<{
            access?: string;
            depthOfTreatment?: string[];
            citingReferenceHighlights?: string[];
          }>(wc, provider, '(' + westlawCitingReferences.toString() + ')()');
          if (
            citing?.access === 'sign-in' ||
            citing?.citingReferenceHighlights?.length
          )
            break;
          await delay(500, undefined, { signal });
        }
        if (citing?.access === 'sign-in')
          throw new ProviderSessionExpiredError(provider);
        if (
          citing?.depthOfTreatment?.length ||
          citing?.citingReferenceHighlights?.length
        )
          row.keyCite = {
            ...row.keyCite,
            ...(citing.depthOfTreatment?.length
              ? { depthOfTreatment: citing.depthOfTreatment }
              : {}),
            ...(citing.citingReferenceHighlights?.length
              ? {
                  citingReferenceHighlights: citing.citingReferenceHighlights,
                }
              : {}),
          };
      }
    }
  }
  if (details?.excerpt) {
    row.excerpt = details.excerpt;
    row.excerptKind = 'opinion';
    row.holding = details.holding;
    row.pinpoints = details.pinpoints?.length ? details.pinpoints : undefined;
    row.topics = details.topics?.length ? details.topics : undefined;
    row.citedAuthorities = details.citedAuthorities?.length
      ? details.citedAuthorities
      : undefined;
    if (details.treatment)
      row.treatment =
        'Provider treatment indicator: ' +
        details.treatment +
        ' Verify treatment in the original provider report.';
  }

  if (provider === 'westlaw' && row.keyCite) {
    const tabs = await westlawTreatmentTabs(wc, row.url, signal, tabLinks);
    if (tabs.negative.length || tabs.history.length)
      row.keyCite = {
        ...row.keyCite,
        ...(tabs.negative.length ? { negativeEntries: tabs.negative } : {}),
        ...(tabs.history.length ? { historyEntries: tabs.history } : {}),
      };
  }
  return row;
}

export async function publicSearch(
  wc: WebContents,
  provider: PublicProvider,
  query: string,
  jurisdiction: string | undefined,
  signal: AbortSignal,
  courtId?: string,
  deep = 2
): Promise<ResearchSource[]> {
  const stop = () => {
    if (!wc.isDestroyed()) wc.stop();
  };
  signal.addEventListener('abort', stop, { once: true });
  const read = () =>
    execute<ResearchSource[]>(
      wc,
      provider,
      '(' +
        snapshot.toString() +
        ')(' +
        JSON.stringify(provider) +
        ',(' +
        trustedSourceUrl.toString() +
        '),' +
        JSON.stringify(courtId) +
        ',' +
        JSON.stringify(providerLoopbackOrigin(provider)) +
        ')'
    );
  try {
    signal.throwIfAborted();
    let before: ResearchSource[] | undefined;
    const start = wc.getURL();
    if (provider === 'courtlistener') {
      const loaded = await visit(
        wc,
        provider,
        courtListenerSearch(query, jurisdiction, courtId),
        signal
      );
      if (loaded === 'http-error') throw new PublicSourceBlocked(provider);
      if (loaded !== 'loaded')
        throw new Error('The opinion search could not be opened.');
    } else if (provider === 'westlaw') {
      const loaded = await visit(
        wc,
        provider,
        westlawSearchUrl(
          query,
          jurisdiction,
          providerHome(provider),
          providerLoopbackOrigin(provider)
        ),
        signal
      );
      if (loaded !== 'loaded') return [];
    } else {
      if (
        !publisher(start, provider, providerLoopbackOrigin(provider)) &&
        (await visit(wc, provider, providerHome(provider), signal)) !== 'loaded'
      )
        return [];
      if ((await inspectProviderSession(wc, provider)) !== 'provider-page')
        throw new ProviderSessionExpiredError(provider);
      before = await read();
      const submitted = await execute<boolean>(
        wc,
        provider,
        '(' +
          submitLexis.toString() +
          ')(' +
          JSON.stringify([query, jurisdiction].filter(Boolean).join(' ')) +
          ')'
      );
      if (!submitted) {
        const access = await execute<string>(
          wc,
          provider,
          '(' + providerAccessState.toString() + ')()'
        );
        if (
          (provider === 'lexis' || provider === 'westlaw') &&
          access === 'sign-in'
        )
          throw new ProviderSessionExpiredError(provider);
        return [];
      }
    }
    if (
      provider === 'westlaw' &&
      (await inspectProviderSession(wc, provider)) !== 'provider-page'
    )
      throw new ProviderSessionExpiredError(provider);
    let results: ResearchSource[] = [];
    // Westlaw Advantage can take 15 s or more to render its result list.
    for (let n = 0; n < (provider === 'westlaw' ? 130 : 30); n++) {
      signal.throwIfAborted();
      if (
        provider !== 'courtlistener' &&
        providerPageStatus(wc.getURL(), provider) === 'sign-in'
      )
        throw new ProviderSessionExpiredError(provider);
      const rows = (await read()) ?? [];
      if (
        rows.length &&
        (!before ||
          start !== wc.getURL() ||
          JSON.stringify(rows) !== JSON.stringify(before))
      ) {
        results = rows;
        break;
      }
      await delay(350, undefined, { signal });
    }
    if (!results.length) {
      const access = await execute<string>(
        wc,
        provider,
        '(' + providerAccessState.toString() + ')()'
      );
      if (
        (provider === 'lexis' || provider === 'westlaw') &&
        access === 'sign-in'
      )
        throw new ProviderSessionExpiredError(provider);
    }
    for (const row of results.slice(0, Math.max(0, Math.min(deep, 10))))
      await readDocument(wc, provider, row, query, signal);
    return results.map(row => ({
      ...row,
      treatment:
        row.treatment ??
        (row.keyCite
          ? 'Document treatment indicators: ' +
            [
              row.keyCite.flag,
              row.keyCite.negativeTreatment,
              row.keyCite.history,
              row.keyCite.citingReferences,
            ]
              .filter(Boolean)
              .join('; ')
          : 'Subsequent treatment and current validity were not checked.'),
    }));
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
