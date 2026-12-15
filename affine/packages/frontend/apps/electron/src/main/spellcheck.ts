import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import type { Session } from 'electron';

/**
 * On Linux Chromium downloads spell-check dictionaries from Google the first
 * time a text field asks for one. Ordin ships the English dictionary and
 * places it where Chromium looks first, and sends any other download to an
 * address on this computer that answers nothing, so launching Ordin makes no
 * unrequested call. Windows and macOS use the system spell checker.
 */
export const noDictionaryDownloads = 'http://127.0.0.1:9/';
const bundled = 'en-US-10-1.bdic';

export function provideDictionaries(
  session: Pick<
    Session,
    'storagePath' | 'setSpellCheckerDictionaryDownloadURL'
  >,
  source = path.join(__dirname, 'dictionaries')
) {
  session.setSpellCheckerDictionaryDownloadURL(noDictionaryDownloads);
  if (!session.storagePath) return false;
  try {
    const target = path.join(session.storagePath, 'Dictionaries');
    if (existsSync(path.join(target, bundled))) return true;
    mkdirSync(target, { recursive: true });
    copyFileSync(path.join(source, bundled), path.join(target, bundled));
    return true;
  } catch {
    // Spell check is a convenience: without the file it simply stays off.
    return false;
  }
}
