import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { apiKeyId, isValidApiKeyName } from '@/services/api/apiKeyNames';
import { useApiKeyNamesStore, useAuthStore, useNotificationStore } from '@/stores';
import { copyToClipboard } from '@/utils/clipboard';
import { makeClientId } from '@/types/visualConfig';
import { generateSecureApiKey } from '@/utils/apiKey';
import { dialogBaseName, planNameEdit } from '@/utils/nameDraft';
import { migrateLegacyApiKeyNames } from '../../legacyApiKeyNames';
import { isValidApiKeyCharset } from '@/utils/validation';
import { ApiKeyRow } from './ApiKeyRow';
import { ApiKeyStrengthMeter } from './ApiKeyStrengthMeter';
import styles from './Blocks.module.scss';

interface ApiKeysCardEditorProps {
  value: string;
  disabled?: boolean;
  onChange: (nextValue: string) => void;
}

export const ApiKeysCardEditor = memo(function ApiKeysCardEditor(props: ApiKeysCardEditorProps) {
  const apiBase = useAuthStore((state) => state.apiBase);
  // A new server starts with a clean editor (no open dialog or half-typed key).
  return <ScopedApiKeysCardEditor key={apiBase} {...props} apiBase={apiBase} />;
});

function ScopedApiKeysCardEditor({
  value,
  disabled,
  onChange,
  apiBase,
}: ApiKeysCardEditorProps & { apiBase: string }) {
  const names = useApiKeyNamesStore((state) => state.names);
  const loadNames = useApiKeyNamesStore((state) => state.load);
  const renameKey = useApiKeyNamesStore((state) => state.rename);
  const [nameValue, setNameValue] = useState('');
  const [saving, setSaving] = useState(false);
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const apiKeys = useMemo(
    () =>
      value
        .split('\n')
        .map((key) => key.trim())
        .filter(Boolean),
    [value]
  );
  const nameIds = useMemo(() => apiKeys.map(apiKeyId), [apiKeys]);
  const [apiKeyIds, setApiKeyIds] = useState(() => apiKeys.map(() => makeClientId()));
  const renderApiKeyIds = useMemo(() => {
    if (apiKeyIds.length === apiKeys.length) return apiKeyIds;
    if (apiKeyIds.length > apiKeys.length) return apiKeyIds.slice(0, apiKeys.length);
    return [
      ...apiKeyIds,
      ...Array.from({ length: apiKeys.length - apiKeyIds.length }, () => makeClientId()),
    ];
  }, [apiKeyIds, apiKeys.length]);

  const apiKeyInputId = useId();
  const nameInputId = useId();
  const nameHintId = `${nameInputId}-hint`;
  const nameErrorId = `${nameInputId}-error`;
  const apiKeyHintId = `${apiKeyInputId}-hint`;
  const apiKeyErrorId = `${apiKeyInputId}-error`;
  const [modalOpen, setModalOpen] = useState(false);
  const [editingApiKeyId, setEditingApiKeyId] = useState<string | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [formError, setFormError] = useState('');
  const [nameError, setNameError] = useState('');
  // The key id and name the dialog showed when it opened: an empty field only clears a name
  // the user actually saw.
  const [opened, setOpened] = useState<{ id: string | null; name: string }>({ id: null, name: '' });

  const [namesLoaded, setNamesLoaded] = useState(false);
  useEffect(() => {
    loadNames()
      .then(() => setNamesLoaded(true))
      .catch(() =>
        showNotification(t('config_management.visual.api_keys.name_load_error'), 'error')
      );
  }, [loadNames, showNotification, t]);

  // Names saved by earlier versions only in this browser move to the server once.
  const migrated = useRef(false);
  useEffect(() => {
    if (!namesLoaded || migrated.current || apiKeys.length === 0) return;
    migrated.current = true;
    void migrateLegacyApiKeyNames(
      apiBase,
      apiKeys,
      useApiKeyNamesStore.getState().names,
      renameKey
    );
  }, [namesLoaded, apiBase, apiKeys, renameKey]);

  const openAddModal = () => {
    setNameValue('');
    setOpened({ id: null, name: '' });
    setEditingApiKeyId(null);
    setInputValue('');
    setFormError('');
    setNameError('');
    setModalOpen(true);
  };

  const openEditModal = (rowId: string) => {
    const editingIndex = renderApiKeyIds.findIndex((id) => id === rowId);
    const openedName = names[nameIds[editingIndex]] ?? '';
    setNameValue(openedName);
    setOpened({ id: nameIds[editingIndex] ?? null, name: openedName });
    setEditingApiKeyId(rowId);
    setInputValue(apiKeys[editingIndex] ?? '');
    setFormError('');
    setNameError('');
    setModalOpen(true);
  };

  const closeModal = () => {
    if (saving) return;
    setModalOpen(false);
    setInputValue('');
    setEditingApiKeyId(null);
    setFormError('');
    setNameError('');
  };

  const updateApiKeys = (nextKeys: string[]) => {
    onChange(nextKeys.join('\n'));
  };

  const handleDelete = (rowId: string) => {
    const index = renderApiKeyIds.findIndex((id) => id === rowId);
    if (index < 0) return;
    setApiKeyIds(renderApiKeyIds.filter((id) => id !== rowId));
    updateApiKeys(apiKeys.filter((_, i) => i !== index));
  };

  const handleSave = async () => {
    if (saving) return;
    const trimmed = inputValue.trim();
    if (!trimmed) {
      setFormError(t('config_management.visual.api_keys.error_empty'));
      return;
    }
    if (!isValidApiKeyCharset(trimmed)) {
      setFormError(t('config_management.visual.api_keys.error_invalid'));
      return;
    }
    setFormError('');

    // The server accepts a name for a key that is not in the saved configuration yet, so the
    // name is stored now, under the id of the key as it will be saved.
    const id = apiKeyId(trimmed);
    const plan = planNameEdit(
      nameValue,
      dialogBaseName(id, opened, nameValue, names),
      isValidApiKeyName
    );
    if (plan.kind === 'invalid') {
      setNameError(t('config_management.visual.api_keys.name_invalid'));
      return;
    }
    setNameError('');
    if (plan.kind === 'save') {
      setSaving(true);
      try {
        await renameKey(id, plan.name);
      } catch {
        setNameError(t('config_management.visual.api_keys.name_save_error'));
        return;
      } finally {
        setSaving(false);
      }
    }

    const editingIndex = editingApiKeyId
      ? renderApiKeyIds.findIndex((id) => id === editingApiKeyId)
      : -1;
    const nextKeys =
      editingApiKeyId === null
        ? [...apiKeys, trimmed]
        : apiKeys.map((key, idx) => (idx === editingIndex ? trimmed : key));
    // The name of a replaced key stays on the server: the configuration edit can still be
    // discarded or fail to save, and a name whose key is gone is ignored there.
    if (editingApiKeyId === null) {
      setApiKeyIds([...renderApiKeyIds, makeClientId()]);
    }
    if (nextKeys.join('\n') !== apiKeys.join('\n')) updateApiKeys(nextKeys);
    closeModal();
  };

  const handleCopy = async (apiKey: string) => {
    const copied = await copyToClipboard(apiKey);
    showNotification(
      t(copied ? 'notification.link_copied' : 'notification.copy_failed'),
      copied ? 'success' : 'error'
    );
  };

  const handleGenerate = () => {
    setInputValue(generateSecureApiKey());
    setFormError('');
  };

  return (
    <div className="form-group" style={{ marginBottom: 0 }}>
      <div className={styles.blockHeaderRow}>
        <label style={{ margin: 0 }}>{t('config_management.visual.api_keys.label')}</label>
        <Button size="sm" onClick={openAddModal} disabled={disabled}>
          {t('config_management.visual.api_keys.add')}
        </Button>
      </div>

      {apiKeys.length === 0 ? (
        <div className={styles.emptyState}>{t('config_management.visual.api_keys.empty')}</div>
      ) : (
        <div className="item-list" style={{ marginTop: 4 }}>
          {apiKeys.map((key, index) => (
            <ApiKeyRow
              key={renderApiKeyIds[index] ?? `${key}-${index}`}
              index={index}
              apiKey={key}
              name={names[nameIds[index]] ?? ''}
              disabled={disabled}
              onRename={async (name) => {
                await renameKey(nameIds[index], name);
              }}
              onCopy={() => handleCopy(key)}
              onEdit={() => openEditModal(renderApiKeyIds[index] ?? '')}
              onDelete={() => handleDelete(renderApiKeyIds[index] ?? '')}
            />
          ))}
        </div>
      )}

      <div className="hint">{t('config_management.visual.api_keys.hint')}</div>

      <Modal
        open={modalOpen}
        onClose={closeModal}
        title={
          editingApiKeyId !== null
            ? t('config_management.visual.api_keys.edit_title')
            : t('config_management.visual.api_keys.add_title')
        }
        footer={
          <>
            <Button variant="secondary" onClick={closeModal} disabled={disabled || saving}>
              {t('config_management.visual.common.cancel')}
            </Button>
            <Button onClick={handleSave} disabled={disabled} loading={saving}>
              {editingApiKeyId !== null
                ? t('config_management.visual.common.update')
                : t('config_management.visual.common.add')}
            </Button>
          </>
        }
      >
        <div className="form-group">
          <label htmlFor={nameInputId}>{t('config_management.visual.api_keys.name_label')}</label>
          <input
            id={nameInputId}
            className="input"
            value={nameValue}
            onChange={(event) => setNameValue(event.target.value)}
            placeholder={t('config_management.visual.api_keys.name_placeholder')}
            aria-describedby={nameError ? `${nameErrorId} ${nameHintId}` : nameHintId}
            aria-invalid={Boolean(nameError)}
            disabled={disabled}
          />
          <div id={nameHintId} className="hint">
            {t('config_management.visual.api_keys.name_hint')}
          </div>
          {nameError && (
            <div id={nameErrorId} className="error-box">
              {nameError}
            </div>
          )}
        </div>
        <div className="form-group">
          <label htmlFor={apiKeyInputId}>
            {t('config_management.visual.api_keys.input_label')}
          </label>
          <div className={styles.apiKeyModalInputRow}>
            <input
              id={apiKeyInputId}
              className="input"
              placeholder={t('config_management.visual.api_keys.input_placeholder')}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              disabled={disabled}
              aria-describedby={formError ? `${apiKeyErrorId} ${apiKeyHintId}` : apiKeyHintId}
              aria-invalid={Boolean(formError)}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleGenerate}
              disabled={disabled}
            >
              {t('config_management.visual.api_keys.generate')}
            </Button>
          </div>
          <ApiKeyStrengthMeter value={inputValue} />
          <div id={apiKeyHintId} className="hint">
            {t('config_management.visual.api_keys.input_hint')}
          </div>
          {formError && (
            <div id={apiKeyErrorId} className="error-box">
              {formError}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
