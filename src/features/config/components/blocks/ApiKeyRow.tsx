import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { InlineRename } from '@/components/ui/InlineRename';
import { isValidApiKeyName } from '@/services/api/apiKeyNames';
import { maskApiKey } from '@/utils/format';

interface ApiKeyRowProps {
  /** Position in the list, from 0. */
  index: number;
  apiKey: string;
  /** The key's name on the server; empty when it has none. */
  name: string;
  disabled?: boolean;
  /** Stores a new name for this key ('' removes it). */
  onRename: (name: string) => Promise<void>;
  onCopy: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

/** One client API key: its name (else a generic title), the masked key and its actions. */
export function ApiKeyRow({
  index,
  apiKey,
  name,
  disabled,
  onRename,
  onCopy,
  onEdit,
  onDelete,
}: ApiKeyRowProps) {
  const { t } = useTranslation();
  const masked = maskApiKey(apiKey);
  const position = { index: index + 1, key: masked };
  return (
    <div className="item-row">
      <div className="item-meta">
        <div className="pill">#{index + 1}</div>
        <div className="item-title">
          <InlineRename
            value={name}
            disabled={disabled}
            isValid={isValidApiKeyName}
            onSave={onRename}
            labels={{
              rename: t('config_management.visual.api_keys.rename_aria', position),
              field: t('config_management.visual.api_keys.rename_field', position),
              placeholder: t('config_management.visual.api_keys.rename_placeholder'),
              save: t('common.save'),
              cancel: t('common.cancel'),
              invalid: t('config_management.visual.api_keys.name_invalid'),
              failed: t('config_management.visual.api_keys.name_save_error'),
            }}
          >
            {name || t('config_management.visual.api_keys.input_label')}
          </InlineRename>
        </div>
        <div className="item-subtitle">{masked}</div>
      </div>
      <div className="item-actions">
        <Button variant="secondary" size="sm" onClick={onCopy} disabled={disabled}>
          {t('common.copy')}
        </Button>
        <Button variant="secondary" size="sm" onClick={onEdit} disabled={disabled}>
          {t('config_management.visual.common.edit')}
        </Button>
        <Button variant="danger" size="sm" onClick={onDelete} disabled={disabled}>
          {t('config_management.visual.common.delete')}
        </Button>
      </div>
    </div>
  );
}
