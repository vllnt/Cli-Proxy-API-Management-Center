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
