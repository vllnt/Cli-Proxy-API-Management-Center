import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronDown } from '@/components/ui/icons';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { usePopoverDismiss } from '../hooks';
import styles from '../UsageDashboard.module.scss';

export interface MultiSelectOption {
  value: string;
  label: string;
}

interface MultiSelectProps {
  label: string;
  options: readonly MultiSelectOption[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  /**
   * How a selected value that the options do not list is shown (it came from a shared link).
   * The value itself stays the filter; only its label changes. Defaults to the value.
   */
  unknownLabel?: (value: string) => string;
}

/** Options past this count get a search box. */
const SEARCH_FROM = 8;

const sameText = (value: string) => value;

export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  unknownLabel = sameText,
}: MultiSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  usePopoverDismiss(open, () => setOpen(false), rootRef, buttonRef);

  // A value from a shared link stays listed even when the gateway has not reported it.
  const all = useMemo(() => {
    const known = new Set(options.map((option) => option.value));
    return [
      ...options,
      ...selected
        .filter((value) => !known.has(value))
        .map((value) => ({ value, label: unknownLabel(value) })),
    ];
  }, [options, selected, unknownLabel]);
  const shown = query.trim()
    ? all.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()))
    : all;

  const summary =
    selected.length === 0
      ? t('usage_stats.filter_all')
      : selected.length === 1
        ? (all.find((option) => option.value === selected[0])?.label ?? unknownLabel(selected[0]))
        : t('usage_stats.filter_selected', { count: selected.length });

  const toggle = (value: string, checked: boolean) =>
    onChange(checked ? [...selected, value] : selected.filter((item) => item !== value));

  return (
    <div className={styles.filterField} ref={rootRef}>
      <span className={styles.filterLabel}>{label}</span>
      <button
        ref={buttonRef}
        type="button"
        className={`${styles.filterButton} ${selected.length > 0 ? styles.filterButtonActive : ''}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={`${label}: ${summary}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={styles.filterButtonText}>{summary}</span>
        <IconChevronDown size={14} />
      </button>
      {open && (
        <div className={styles.popover} id={panelId} role="group" aria-label={label}>
          {all.length >= SEARCH_FROM && (
            <input
              type="search"
              className={styles.popoverSearch}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('usage_stats.filter_search')}
              aria-label={`${label}: ${t('usage_stats.filter_search')}`}
            />
          )}
          {all.length === 0 ? (
            <p className={styles.popoverEmpty}>{t('usage_stats.filter_empty')}</p>
          ) : (
            <ul className={styles.optionList}>
              {shown.map((option) => (
                <li key={option.value}>
                  <SelectionCheckbox
                    checked={selected.includes(option.value)}
                    onChange={(checked) => toggle(option.value, checked)}
                    label={option.label}
                    className={styles.option}
                  />
                </li>
              ))}
            </ul>
          )}
          {selected.length > 0 && (
            <button type="button" className={styles.linkButton} onClick={() => onChange([])}>
              {t('usage_stats.filter_clear')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
