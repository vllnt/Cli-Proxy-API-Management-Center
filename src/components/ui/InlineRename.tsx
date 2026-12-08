import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { planNameEdit } from '@/utils/nameDraft';
import { IconPencil } from './icons';
import styles from './InlineRename.module.scss';

export interface InlineRenameLabels {
  /** Accessible name of the pencil button. */
  rename: string;
  /** Accessible name of the text field. */
  field: string;
  placeholder: string;
  save: string;
  cancel: string;
  /** Shown when the typed name is not acceptable. */
  invalid: string;
  /** Shown when saving failed. */
  failed: string;
}

interface InlineRenameProps {
  /** The name the field starts with. Saving it unchanged sends nothing. */
  value: string;
  labels: InlineRenameLabels;
  /** Checks a trimmed, non-empty name. An empty name is always allowed and means "remove". */
  isValid: (name: string) => boolean;
  /** Stores the trimmed name ('' removes it). A rejection keeps the field open with `labels.failed`. */
  onSave: (name: string) => Promise<void>;
  disabled?: boolean;
  /** Added to the outer element in both states, so a caller can size the control. */
  className?: string;
  /** What is shown, next to the pencil button, until editing starts. */
  children: ReactNode;
}

/**
 * Shows `children` with a pencil button; the button swaps them for a text field with Save and
 * Cancel. Enter saves and Escape cancels, and focus goes back to the pencil afterwards.
 */
export function InlineRename({
  value,
  labels,
  isValid,
  onSave,
  disabled,
  className,
  children,
}: InlineRenameProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(false);
  const errorId = useId();

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (wasEditing.current) {
      triggerRef.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing]);

  const start = () => {
    setDraft(value);
    setError('');
    setEditing(true);
  };

  const cancel = () => {
    if (busy) return;
    setEditing(false);
  };

  const save = async () => {
    if (busy) return;
    const plan = planNameEdit(draft, value, isValid);
    if (plan.kind === 'unchanged') {
      setEditing(false);
      return;
    }
    if (plan.kind === 'invalid') {
      setError(labels.invalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave(plan.name);
      setEditing(false);
    } catch {
      setError(labels.failed);
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // Keys that belong to an input method (composition) must not save or cancel.
    // WebKit ends a composition with an Enter whose isComposing is false but keyCode is 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      void save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  if (!editing) {
    return (
      <span className={[styles.root, className].filter(Boolean).join(' ')}>
        {children}
        <button
          ref={triggerRef}
          type="button"
          className={styles.trigger}
          aria-label={labels.rename}
          title={labels.rename}
          disabled={disabled}
          onClick={start}
        >
          <IconPencil size={14} />
        </button>
      </span>
    );
  }

  return (
    <span className={[styles.editor, className].filter(Boolean).join(' ')}>
      <input
        ref={inputRef}
        className={styles.input}
        value={draft}
        placeholder={labels.placeholder}
        aria-label={labels.field}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        autoComplete="off"
        spellCheck={false}
        readOnly={busy}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <button type="button" className={styles.action} disabled={busy} onClick={() => void save()}>
        {labels.save}
      </button>
      <button type="button" className={styles.action} disabled={busy} onClick={cancel}>
        {labels.cancel}
      </button>
      {error && (
        <span id={errorId} className={styles.error} role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
