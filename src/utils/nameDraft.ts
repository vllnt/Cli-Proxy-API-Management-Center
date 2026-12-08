export type NameEdit = { kind: 'unchanged' } | { kind: 'invalid' } | { kind: 'save'; name: string };

/**
 * What saving an edited name should do. The draft is trimmed; an empty draft removes the name
 * and is always allowed, and a draft equal to the current name needs no request.
 */
export function planNameEdit(
  draft: string,
  current: string,
  isValid: (name: string) => boolean
): NameEdit {
  const name = draft.trim();
  if (name === current.trim()) return { kind: 'unchanged' };
  if (name && !isValid(name)) return { kind: 'invalid' };
  return { kind: 'save', name };
}

/**
 * The name a dialog draft is compared with. For the key the dialog opened, that is the name it
 * showed (so a name loaded or set elsewhere meanwhile is never cleared unseen). For another key
 * (added, or its value edited) an empty draft leaves any stored name alone, and a typed name is
 * compared with the stored one.
 */
export function dialogBaseName(
  id: string,
  opened: { id: string | null; name: string },
  draft: string,
  stored: Record<string, string>
): string {
  if (id === opened.id) return opened.name;
  return draft.trim() ? (stored[id] ?? '') : '';
}
