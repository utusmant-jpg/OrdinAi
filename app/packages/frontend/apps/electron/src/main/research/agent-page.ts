import type {
  BrowserControl,
  BrowserReading,
} from '../../shared/ordin-agent-browser';

export type PageControl = BrowserControl & { destination?: string };
export type PageSnapshot = Omit<BrowserReading, 'controls'> & {
  controls: PageControl[];
};

// Serialized into an isolated world. Never expose a general script evaluator,
// the clipboard, browser storage, field values or raw DOM to an agent.
export function inspectAgentPage(
  expected?: PageControl,
  query?: string,
  origin?: string,
  previousURL?: string
): PageSnapshot | null {
  if (
    (origin && origin !== location.origin) ||
    (previousURL && previousURL !== location.href)
  )
    return null;
  const visible = (el: Element) => {
    const style = getComputedStyle(el);
    return (
      el.getClientRects().length > 0 &&
      style.visibility === 'visible' &&
      style.opacity !== '0' &&
      !el.closest('[hidden],[inert],[aria-hidden=true]')
    );
  };
  if (
    Array.from(
      document.querySelectorAll(
        'input[type=password],input[autocomplete*=password],input[autocomplete=username],input[autocomplete=one-time-code],input[autocomplete^=cc-],input[name*=password i],input[name*=otp i]'
      )
    ).some(visible)
  )
    return null;
  const clean = (s: string) =>
    s
      .replace(/[\p{Cf}\p{Cc}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const nodes: HTMLElement[] = [];
  const controls: PageControl[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(
    'a[href],button,[role=button],input[type=search],input[name=q],input[role=searchbox],[role=search] input'
  )) {
    if (
      !visible(el) ||
      el.matches(':disabled,[aria-disabled=true]') ||
      el.closest('[contenteditable=true]')
    )
      continue;
    const input = el instanceof HTMLInputElement;
    if (input && (!['text', 'search'].includes(el.type) || el.readOnly))
      continue;
    const link = el instanceof HTMLAnchorElement;
    if (link && (el.origin !== location.origin || el.hasAttribute('download')))
      continue;
    const label = clean(
      el.getAttribute('aria-label') ||
        el.innerText ||
        el.title ||
        (input ? el.placeholder || 'Search' : '')
    ).slice(0, 160);
    if (
      !label ||
      /\b(?:password|sign ?in|log ?in|sign ?out|log ?out|authenticate|one.time code|credit card)\b/i.test(
        label
      )
    )
      continue;
    const id = nodes.push(el);
    controls.push({
      id,
      kind: link ? 'link' : input ? 'search' : 'button',
      label,
      ...(link ? { destination: el.href } : {}),
    });
    if (controls.length >= 100) break;
  }
  if (expected) {
    const found = controls[expected.id - 1],
      el = nodes[expected.id - 1];
    if (
      !found ||
      found.label !== expected.label ||
      found.kind !== expected.kind ||
      found.destination !== expected.destination
    )
      return null;
    if (el instanceof HTMLInputElement && query) {
      const form = el.form;
      if (
        form &&
        (new URL(form.action).origin !== location.origin ||
          form.querySelector('input[type=file],input[type=password]'))
      )
        return null;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )?.set;
      if (!setter) return null;
      setter.call(el, query);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (form) {
        if (
          !form.isConnected ||
          new URL(form.action).origin !== location.origin
        )
          return null;
        form.requestSubmit();
      } else {
        for (const event of ['keydown', 'keyup'])
          el.dispatchEvent(
            new KeyboardEvent(event, {
              bubbles: true,
              key: 'Enter',
              code: 'Enter',
            })
          );
      }
    } else if (found.kind === 'button' && !query) el.click();
    else return null;
    return { title: '', url: '', text: '', controls: [] };
  }
  const content =
    document.querySelector('main,[role=main],article') ?? document.body;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let text = '';
  while (walker.nextNode() && text.length < 90000) {
    const node = walker.currentNode;
    const parent = node.parentElement;
    if (
      !parent ||
      parent.closest(
        'script,style,noscript,input,textarea,select,button,form,[contenteditable],[role=textbox],[data-secret]'
      ) ||
      !visible(parent)
    )
      continue;
    const piece = clean(node.textContent ?? '');
    if (piece) text += piece + ' ';
  }
  return {
    title: clean(document.title).slice(0, 200),
    url: location.href,
    text: text.trim().slice(0, 90000),
    controls,
  };
}
