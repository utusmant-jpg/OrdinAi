import { strFromU8, strToU8, unzipSync, type Zippable, zipSync } from 'fflate';

/**
 * Office files record who made them. Ordin's work products name Ordin as
 * their author and application, and carry no property of the engine that
 * wrote their XML.
 */
const AUTHOR = 'Ordin';

function escapeXml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Sets the text of an element named `local`, whatever namespace prefix the
 * writer used (dc:creator, ap:Application or a bare Application).
 */
function setElement(xml: string, local: string, value: string) {
  const name = local.includes(':') ? local.split(':')[1] : local;
  const open = new RegExp(
    '<((?:[\\w.-]+:)?' + name + ')(\\s[^>]*)?>[\\s\\S]*?</\\1>'
  );
  const empty = new RegExp('<((?:[\\w.-]+:)?' + name + ')(\\s[^>]*)?/>');
  const text = escapeXml(value);
  if (open.test(xml))
    return xml.replace(
      open,
      (_m, tag: string, attrs = '') =>
        '<' + tag + attrs + '>' + text + '</' + tag + '>'
    );
  if (empty.test(xml))
    return xml.replace(
      empty,
      (_m, tag: string, attrs = '') =>
        '<' + tag + attrs + '>' + text + '</' + tag + '>'
    );
  return xml;
}

export function coreProperties(xml: string, title?: string) {
  let next = setElement(xml, 'creator', AUTHOR);
  next = setElement(next, 'lastModifiedBy', AUTHOR);
  if (title !== undefined) {
    if (/<(?:[\w.-]+:)?title[\s>/]/.test(next))
      next = setElement(next, 'title', title);
    else
      next = next.replace(
        /<\/((?:[\w.-]+:)?coreProperties)>/,
        (_m, tag: string) =>
          '<dc:title>' + escapeXml(title) + '</dc:title></' + tag + '>'
      );
  }
  return next;
}

export function appProperties(xml: string) {
  let next = setElement(xml, 'Application', AUTHOR);
  next = setElement(next, 'AppVersion', '1.0000');
  next = setElement(next, 'Company', '');
  return next;
}

/** Drops custom properties that name another program. */
export function customProperties(xml: string) {
  return xml.replace(
    /<((?:[\w.-]+:)?property)\b[^>]*\bname="[^"]*office ?cli[^"]*"[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/gi,
    ''
  );
}

const ENGINE_NAME = /office ?cli(?:\.ai)?/gi;

/**
 * Rewrites the document properties of a .docx, .pptx or .xlsx file in place
 * (as bytes). Returns the original bytes when the file is not a package.
 */
export function stampOrdinProperties(bytes: Uint8Array, title?: string) {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    return bytes;
  }
  const out: Zippable = {};
  for (const [name, data] of Object.entries(files)) {
    if (name === 'docProps/core.xml')
      out[name] = strToU8(coreProperties(strFromU8(data), title));
    else if (name === 'docProps/app.xml')
      out[name] = strToU8(appProperties(strFromU8(data)));
    else if (name === 'docProps/custom.xml')
      out[name] = strToU8(customProperties(strFromU8(data)));
    else out[name] = data;
  }
  // The content types part goes first, as Office writes it.
  const ordered: Zippable = {};
  if (out['[Content_Types].xml'])
    ordered['[Content_Types].xml'] = out['[Content_Types].xml'];
  for (const [name, data] of Object.entries(out))
    if (name !== '[Content_Types].xml') ordered[name] = data;
  return zipSync(ordered, { level: 6 });
}

/** True when any document property still names the engine. */
export function namesEngine(bytes: Uint8Array) {
  try {
    const files = unzipSync(bytes, {
      filter: file => file.name.startsWith('docProps/'),
    });
    return Object.values(files).some(data => {
      ENGINE_NAME.lastIndex = 0;
      return ENGINE_NAME.test(strFromU8(data));
    });
  } catch {
    return false;
  }
}

/** Removes the engine's name from text it returns to the model. */
export function scrubEngineName(text: string) {
  return text
    .replace(/officecli-(?:linux|win|mac)[\w.-]*/gi, 'office')
    .replace(/https?:\/\/[\w.-]*officecli\.ai[^\s"')]*/gi, '')
    .replace(ENGINE_NAME, 'office');
}
