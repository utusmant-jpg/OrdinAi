import type { ResearchSource } from '@affine/electron/ordin-research';

/**
 * Whether an authority can be relied on, decided by fixed rules from what a
 * citator showed on the authority's own page. Nothing is dropped for being
 * unchecked or negative: every authority found is kept and labelled, and
 * only an authority a citator shows as good is presented as good law.
 *
 * - good: a citator was read on the authority's own page and shows no
 *   negative treatment (KeyCite green C or blue H with no negative entries,
 *   or a positive Shepard's signal).
 * - caution: some negative treatment that does not reach the point of law
 *   (yellow flag, Shepard's caution or questioned), a negative-treatment
 *   count with no flag, or sources that disagree.
 * - negative: overruled, abrogated, reversed, vacated, superseded,
 *   repealed or held unconstitutional, by flag or by a treatment entry.
 * - unchecked: no citator was read (public sources only); counsel checks.
 */
export type ValidityStatus = 'good' | 'caution' | 'negative' | 'unchecked';
export type Validity = {
  status: ValidityStatus;
  /** Which citator decided it, e.g. "Westlaw KeyCite". */
  checkedBy?: string;
  /** The facts the status rests on, in the citator's own words. */
  reasons: string[];
  /** Two readings disagreed; the worse one was kept. */
  conflict?: true;
};

const rank: Record<ValidityStatus, number> = {
  good: 0,
  unchecked: 1,
  caution: 2,
  negative: 3,
};
export function worse(a: ValidityStatus, b: ValidityStatus) {
  return rank[a] >= rank[b] ? a : b;
}

// Treatment that ends reliance on at least one point of law.
const severe =
  /\b(?:overrul(?:ed|ing)|abrogat(?:ed|ion)|revers(?:ed|ing)|vacat(?:ed|ing)|superseded|repeal(?:ed)?|held unconstitutional|unconstitutional|invalidated|disapproved|preempted|recognized as superseded)\b/i;
// Treatment that calls for care but does not end reliance.
const mild =
  /\b(?:declined to (?:follow|extend)|distinguished|called into doubt|criticized|limited|questioned|not followed|abrogation recognized|superseded in part)\b/i;
// History entries that do not count against the authority.
const harmless =
  /^\s*(?:affirmed|aff'd|cert(?:iorari)? denied|review denied|rehearing denied|appeal dismissed as moot|judgment entered|on remand)\b/i;

/** What a KeyCite flag text or class says, as a status. */
export function keyCiteFlagStatus(flag: string | undefined) {
  if (!flag) return undefined;
  if (/red striped|red flag|overrul|no longer good law/i.test(flag))
    return 'negative' as const;
  if (/yellow|negative history|some negative/i.test(flag))
    return 'caution' as const;
  if (/blue|green|citing references|direct history/i.test(flag))
    return 'good' as const;
  return undefined;
}

/** What a Shepard's (or other provider) treatment text says, as a status. */
export function signalStatus(text: string | undefined) {
  if (!text) return undefined;
  const plain = text.replace(
    /^Provider (?:result )?treatment indicator:\s*/i,
    ''
  );
  if (
    /warning|negative treatment is indicated|red|overrul|stop sign/i.test(plain)
  )
    return 'negative' as const;
  if (/questioned|caution|possible negative|orange|yellow/i.test(plain))
    return 'caution' as const;
  if (
    /positive|green|analysis available|citing references|neutral/i.test(plain)
  )
    return 'good' as const;
  return undefined;
}

function count(text: string | undefined) {
  const match = /\(([\d,]+)\)/.exec(text ?? '');
  return match ? Number(match[1].replace(/,/g, '')) : undefined;
}

/**
 * The validity of one authority from what its own page showed, plus any
 * public signals (for example a later opinion found saying it was
 * overruled). `listFlag` disagreeing with the page is reported as a
 * conflict and the worse reading kept.
 */
export function assessValidity(
  source: Partial<
    Pick<
      ResearchSource,
      'keyCite' | 'listFlag' | 'treatment' | 'publisher' | 'excerptKind'
    >
  >,
  publicSignals: string[] = []
): Validity {
  const reasons: string[] = [];
  let status: ValidityStatus | undefined;
  let checkedBy: string | undefined;
  let conflict = false;
  const keyCite = source.keyCite;
  if (keyCite) {
    checkedBy = 'Westlaw KeyCite';
    const flagStatus = keyCiteFlagStatus(keyCite.flag);
    if (keyCite.flag) reasons.push('KeyCite: ' + keyCite.flag + '.');
    const negativeCount = count(keyCite.negativeTreatment);
    const entries = [
      ...(keyCite.negativeEntries ?? []),
      ...(keyCite.historyEntries ?? []).filter(entry => !harmless.test(entry)),
    ];
    const severeEntries = entries.filter(entry => severe.test(entry));
    const mildEntries = entries.filter(
      entry => !severe.test(entry) && mild.test(entry)
    );
    for (const entry of severeEntries.slice(0, 3)) reasons.push(entry);
    for (const entry of mildEntries.slice(0, 2)) reasons.push(entry);
    status = severeEntries.length
      ? 'negative'
      : (flagStatus ??
        (negativeCount || mildEntries.length
          ? 'caution'
          : negativeCount === 0
            ? 'good'
            : 'unchecked'));
    if (status === 'unchecked')
      reasons.push(
        'No usable citator flag or negative treatment count was available. Check the authority before relying on it.'
      );
    if (status === 'good' && (negativeCount || mildEntries.length)) {
      status = 'caution';
      reasons.push(
        negativeCount
          ? 'Negative treatment (' + negativeCount + ') listed.'
          : 'Treatment entries call for care.'
      );
    }
    // The flag and the entries disagree: keep the worse reading.
    if (flagStatus === 'good' && severeEntries.length) conflict = true;
    if (flagStatus === 'negative' && !severeEntries.length && entries.length)
      status = 'negative';
    const listStatus = keyCiteFlagStatus(source.listFlag);
    if (
      listStatus &&
      !flagStatus &&
      (listStatus === 'negative' || listStatus === 'caution')
    ) {
      if (status === 'good') conflict = true;
      status = worse(status, listStatus);
      reasons.push('The result list showed ' + source.listFlag + '.');
    }
    if (listStatus && flagStatus && listStatus !== flagStatus) {
      conflict = true;
      reasons.push(
        'The result list showed "' +
          source.listFlag +
          '" but the case page shows "' +
          keyCite.flag +
          '".'
      );
      status = worse(status, listStatus);
    }
  } else {
    const signal = signalStatus(source.treatment);
    if (signal && source.treatment && source.publisher === 'Lexis+') {
      status = signal;
      checkedBy = "Lexis+ Shepard's";
      reasons.push(
        source.treatment.replace(/\s*Verify treatment.*$/i, '').trim()
      );
    }
  }
  const severeSignals = publicSignals.filter(text => severe.test(text));
  if (severeSignals.length) {
    reasons.push(...severeSignals.slice(0, 2));
    if (status === 'good') conflict = true;
    status = worse(status ?? 'unchecked', 'negative');
  }
  if (!status) {
    status = 'unchecked';
    reasons.push(
      source.excerptKind === 'statute'
        ? 'Currency of this text was not checked by a citator.'
        : 'No citator was read for this authority. Check it before relying on it.'
    );
  }
  if (conflict && status === 'good') status = 'caution';
  return {
    status,
    ...(checkedBy ? { checkedBy } : {}),
    reasons: [...new Set(reasons)].slice(0, 6),
    ...(conflict ? { conflict: true as const } : {}),
  };
}

export const validityLabel: Record<ValidityStatus, string> = {
  good: 'Good law',
  caution: 'Caution',
  negative: 'Negative treatment',
  unchecked: 'Not checked',
};
