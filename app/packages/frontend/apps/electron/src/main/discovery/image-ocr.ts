import path from 'node:path';

import type * as Tesseract from 'tesseract.js';

// TSV level-5 rows are individual words; column 10 is the recognition
// confidence and column 11 the text. Confidence alone cannot separate
// noise from real text: a rotated but legible exhibit label can score 2
// while noise fragments score 60. Noise shatters into short low-confidence
// fragments, so length carries most of the decision: long words are kept
// at any confidence, short words only when clearly read, single
// characters only when unmistakable.
function confidentWord(confidence: number, word: string) {
  const length = word.replace(/[^a-z0-9]/gi, '').length;
  // A clearly printed exhibit letter or digit — the A in EXHIBIT A —
  // reads at nearly perfect confidence while noise fragments that happen
  // to be single alphanumerics score far lower. Anything shorter than
  // two characters is kept only at that clearly-read level.
  if (length < 2) return length === 1 && confidence >= 85;
  // Noise shatters into short low-confidence fragments: in scanned noise,
  // words of five or more letters never exceed the twenties while legible
  // print reads clearly higher.
  if (length >= 5) {
    if (confidence >= 30) return true;
    // A rotated exhibit identifier reads at near-zero confidence but keeps
    // its structured shape; noise does not form long uppercase identifiers.
    return (
      length >= 6 &&
      /\d/.test(word) &&
      /^[A-Z0-9][A-Z0-9\-/.]*$/.test(word.replace(/\s/g, ''))
    );
  }
  if (length >= 3) return confidence >= 60;
  return confidence >= 80;
}
function confidentText(tsv: string) {
  if (!tsv) return '';
  const lines = new Map<string, { word: string; confidence: number }[]>();
  for (const row of tsv.split('\n')) {
    const columns = row.split('\t');
    if (columns.length < 12 || columns[0] !== '5') continue;
    const confidence = Number(columns[10]);
    const word = columns[11].trim();
    if (!word || !confidentWord(confidence, word)) continue;
    const key = columns.slice(1, 5).join('-');
    const words = lines.get(key) ?? [];
    words.push({ word, confidence });
    lines.set(key, words);
  }
  // Scattered noise survives as lone words; real print forms lines of
  // several words. Noise fragments never read above the low seventies,
  // so a lone word is kept when it is clearly read (evidence tags are
  // often a single name, number or one-word label standing alone), when
  // it is a structured identifier, or when it is a plain number — noise
  // does not form clean digit sequences.
  return [...lines.values()]
    .filter(
      words =>
        words.length > 1 ||
        words[0].confidence >= 85 ||
        /^\d[\d.,]*$/.test(words[0].word) ||
        (/\d/.test(words[0].word) &&
          /^[A-Z0-9][A-Z0-9\-/.]{5,}$/.test(words[0].word))
    )
    .map(words => words.map(item => item.word).join(' '))
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export class ImageOcr {
  private worker?: Tesseract.Worker;
  constructor(private readonly modules: NodeRequire) {}
  async read(image: Buffer, sparse: boolean, filterNoise = true) {
    const { createWorker, PSM } = this.modules(
      'tesseract.js'
    ) as typeof Tesseract;
    this.worker ??= await new Promise<Tesseract.Worker>((resolve, reject) => {
      void createWorker('eng', 1, {
        langPath: path.join(
          path.dirname(this.modules.resolve('@tesseract.js-data/eng')),
          '4.0.0_best_int'
        ),
        cacheMethod: 'none',
        errorHandler: reject,
      }).then(resolve, reject);
    });
    await this.worker.setParameters({
      tessedit_pageseg_mode: sparse ? PSM.SPARSE_TEXT : PSM.SINGLE_BLOCK,
    });
    const { data } = await this.worker.recognize(image, {}, { tsv: true });
    // Word-level confidence: a noisy scan must not gate a legible exhibit
    // identifier on the same page, and noise must never become searchable
    // text. Only clearly-read words survive. Callers matching against a
    // known transcript verify the text themselves and opt out.
    const text = filterNoise ? confidentText(data.tsv ?? '') : data.text.trim();
    return { text, confidence: data.confidence };
  }
  async close() {
    await this.worker?.terminate();
    this.worker = undefined;
  }
}
