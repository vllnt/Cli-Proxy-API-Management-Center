import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_USAGE_THRESHOLDS,
  sanitizeThresholds,
  type UsageThresholds,
} from '../flags';
import { usePopoverDismiss } from '../hooks';
import styles from '../UsageDashboard.module.scss';

interface ThresholdsPopoverProps {
  thresholds: UsageThresholds;
  onChange: (next: UsageThresholds) => void;
}

type FieldName = keyof UsageThresholds;

/** The form shows budget and share as percentages and spike as a factor. */
const toField = (name: FieldName, value: number): string =>
  String(name === 'spike' ? value : Math.round(value * 100));
const fromField = (name: FieldName, text: string): number => {
  const parsed = Number(text);
  return name === 'spike' ? parsed : parsed / 100;
};

const FIELDS: ReadonlyArray<{ name: FieldName; labelKey: string; step: number; min: number }> = [
  { name: 'budget', labelKey: 'usage_stats.settings_budget', step: 5, min: 5 },
  { name: 'share', labelKey: 'usage_stats.settings_share', step: 5, min: 5 },
  { name: 'spike', labelKey: 'usage_stats.settings_spike', step: 0.5, min: 1.1 },
];

export function ThresholdsPopover({ thresholds, onChange }: ThresholdsPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // What is typed may be half-finished; the saved thresholds only change on a valid number.
  const [drafts, setDrafts] = useState<Partial<Record<FieldName, string>>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  usePopoverDismiss(open, () => setOpen(false), rootRef, buttonRef);

  const change = (name: FieldName, text: string) => {
    setDrafts((current) => ({ ...current, [name]: text }));
    if (text.trim() === '' || Number.isNaN(Number(text))) return;
    onChange(sanitizeThresholds({ ...thresholds, [name]: fromField(name, text) }));
  };

  return (
    <div className={styles.thresholds} ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.ghostButton}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {t('usage_stats.settings_button')}
      </button>
      {open && (
        <div
          className={`${styles.popover} ${styles.popoverRight}`}
          id={panelId}
          role="group"
          aria-label={t('usage_stats.settings_title')}
        >
          <p className={styles.popoverHint}>{t('usage_stats.settings_hint')}</p>
          {FIELDS.map((field) => {
            const id = `${panelId}-${field.name}`;
            return (
              <div key={field.name} className={styles.thresholdRow}>
                <label htmlFor={id}>{t(field.labelKey)}</label>
                <input
                  id={id}
                  type="number"
                  inputMode="decimal"
                  min={field.min}
                  step={field.step}
                  value={drafts[field.name] ?? toField(field.name, thresholds[field.name])}
                  onChange={(event) => change(field.name, event.target.value)}
                  onBlur={() => setDrafts((current) => ({ ...current, [field.name]: undefined }))}
                />
              </div>
            );
          })}
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => {
              setDrafts({});
              onChange(DEFAULT_USAGE_THRESHOLDS);
            }}
          >
            {t('usage_stats.settings_reset')}
          </button>
        </div>
      )}
    </div>
  );
}
