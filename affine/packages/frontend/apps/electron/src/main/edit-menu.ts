import {
  type ContextMenuParams,
  Menu,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';

/**
 * The right-click menu for text: Cut, Copy, Paste and Select all, with
 * spelling suggestions for a misspelled word in an editable field.
 */
export function editMenuTemplate(
  params: Pick<
    ContextMenuParams,
    | 'isEditable'
    | 'selectionText'
    | 'editFlags'
    | 'dictionarySuggestions'
    | 'misspelledWord'
  >,
  replaceMisspelling: (word: string) => void
): MenuItemConstructorOptions[] {
  const selected = params.selectionText.trim().length > 0;
  if (!params.isEditable && !selected) return [];
  const spelling: MenuItemConstructorOptions[] =
    params.isEditable && params.misspelledWord
      ? [
          ...params.dictionarySuggestions.slice(0, 5).map(word => ({
            label: word,
            click: () => replaceMisspelling(word),
          })),
          ...(params.dictionarySuggestions.length
            ? []
            : [{ label: 'No spelling suggestions', enabled: false }]),
          { type: 'separator' as const },
        ]
      : [];
  if (!params.isEditable)
    return [
      { role: 'copy', enabled: params.editFlags.canCopy },
      { type: 'separator' },
      { role: 'selectAll' },
    ];
  return [
    ...spelling,
    { role: 'cut', enabled: params.editFlags.canCut },
    { role: 'copy', enabled: params.editFlags.canCopy },
    { role: 'paste', enabled: params.editFlags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', enabled: params.editFlags.canSelectAll },
  ];
}

export function attachEditMenu(contents: WebContents) {
  contents.on('context-menu', (_event, params) => {
    const template = editMenuTemplate(params, word =>
      contents.replaceMisspelling(word)
    );
    if (template.length) Menu.buildFromTemplate(template).popup();
  });
}
