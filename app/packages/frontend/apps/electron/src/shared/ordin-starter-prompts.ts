/**
 * Canonical starter workflow prompts. Shared by the renderer's workflow
 * gallery and the companion server so phones see the same starter prompts
 * the desktop shows.
 */
export const STARTER_PROMPTS: Record<string, string> = {
  Proofread:
    'Proofread the following text for clarity, grammar, and consistency.',
  'Compare Documents':
    'Compare the two documents and identify the changes that affect their meaning.',
  'Extract Key Terms':
    'Extract the key terms, obligations, and dates from the following document.',
  'Draft from Template':
    'Use the following template and facts to prepare a first draft.',
  'Discovery chronology':
    'Build a dated chronology of the supplied criminal discovery. Give a source and page for each entry, distinguish allegations from observations and flag conflicts or missing exhibits.',
  'Compare witness accounts':
    'Compare the witness accounts in the supplied material. Group them by event, identify who said what and when, and cite the supplied page or timestamp where available. Separate direct observations from secondhand statements. Flag inconsistencies and questions that the record leaves open.',
  'Identify evidence gaps':
    'Review the supplied discovery for references to missing materials. List each referenced item, where it was mentioned, what is currently available, and a concrete follow-up. Distinguish a missing exhibit from an item whose existence is uncertain. Use only references present in the material.',
  'Build an exhibit index':
    'Build an exhibit index from the supplied material with columns for exhibit identifier, description, source location, and related event. Keep identifiers exactly as recorded. Mark missing page numbers or timestamps as unknown and flag possible duplicates for review.',
  'Charging document review':
    'List each count, cited statute and alleged act. Identify the court. Separate alleged facts from missing facts and verify the governing elements.',
  'Suppression hearing preparation':
    "Organize the record of the challenged search, seizure or statement. Identify factual disputes, testimony and exhibits with source pages. Separate each party's arguments and verify governing authority.",
  'Plea agreement review':
    'Extract plea terms, remaining counts, obligations, waivers and contingencies. Cite pages and distinguish recommendations from binding commitments.',
  'Sentencing memorandum outline':
    'Identify the jurisdiction, posture, disputed facts and requested outcome. Outline a sentencing memorandum separating verified facts, advocacy, missing exhibits and authorities requiring verification.',
  'Criminal appeal issue review':
    'Organize issues by ruling, objection, preservation and record citation. Identify missing transcripts. Verify the applicable appellate rules before stating a deadline or standard of review.',
};

/** Expands a quick-action label to its starter prompt, or the label itself. */
export function starterPrompt(label: string): string {
  return Object.hasOwn(STARTER_PROMPTS, label) ? STARTER_PROMPTS[label] : label;
}
