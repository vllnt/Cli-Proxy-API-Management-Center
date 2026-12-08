import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { InlineRename } from '@/components/ui/InlineRename';
import { ApiKeyRow } from '@/features/config/components/blocks/ApiKeyRow';
import i18n from '@/i18n';
import { apiKeyId, isValidApiKeyName } from '@/services/api/apiKeyNames';
import { maskApiKey } from '@/utils/format';
import { planNameEdit } from '@/utils/nameDraft';

const KEY_A = 'fixture-key-alpha';
const KEY_B = 'fixture-key-beta';

const render = (element: ReturnType<typeof createElement>, language = 'en') =>
  renderToStaticMarkup(
    createElement(I18nextProvider, { i18n: i18n.cloneInstance({ lng: language }) }, element)
  );

const row = (index: number, apiKey: string, name: string, language = 'en') =>
  render(
    createElement(ApiKeyRow, {
      index,
      apiKey,
      name,
      onRename: async () => {},
      onCopy: () => {},
      onEdit: () => {},
      onDelete: () => {},
    }),
    language
  );

describe('API key row', () => {
  test('a key with a server name shows it as the title, with the masked key as subtitle', () => {
    const markup = row(0, KEY_A, 'build box');
    expect(markup).toMatch(/<div class="item-title"><span[^>]*>build box<button/);
    expect(markup).toContain(`<div class="item-subtitle">${maskApiKey(KEY_A)}</div>`);
    expect(markup).not.toContain('API Key<');
  });

  test('a key without a name keeps the generic title', () => {
    const markup = row(1, KEY_B, '');
    expect(markup).toMatch(/<div class="item-title"><span[^>]*>API Key<button/);
    expect(markup).toContain(`<div class="item-subtitle">${maskApiKey(KEY_B)}</div>`);
    expect(markup).toContain('<div class="pill">#2</div>');
  });

  test('the rename control names its row, and the raw key is never in the markup', () => {
    const markup = row(0, KEY_A, 'build box');
    expect(markup).toContain(`aria-label="Rename API key #1 (${maskApiKey(KEY_A)})"`);
    expect(markup).not.toContain(KEY_A);
    expect(markup).not.toContain(apiKeyId(KEY_A));
    expect(markup).not.toContain('<input');
  });

  test('keeps Copy, Edit and Delete', () => {
    const markup = row(0, KEY_A, 'build box');
    for (const action of ['Copy', 'Edit', 'Delete']) expect(markup).toContain(`<span>${action}</span>`);
  });

  test('the rename control is labelled in every language', () => {
    for (const language of ['en', 'zh-CN', 'zh-TW', 'ru']) {
      const label = i18n
        .cloneInstance({ lng: language })
        .t('config_management.visual.api_keys.rename_aria', { index: 1, key: maskApiKey(KEY_A) });
      expect(label).toContain(maskApiKey(KEY_A));
      expect(row(0, KEY_A, '', language)).toContain(`aria-label="${label}"`);
    }
  });
});

describe('InlineRename', () => {
  const labels = {
    rename: 'Rename thing',
    field: 'Name of thing',
    placeholder: 'Name',
    save: 'Save',
    cancel: 'Cancel',
    invalid: 'Not valid',
    failed: 'Failed',
  };

  test('starts as the current display with a labelled pencil button and no text field', () => {
    const markup = render(
      createElement(
        InlineRename,
        { value: 'thing', labels, isValid: isValidApiKeyName, onSave: async () => {} },
        'thing display'
      )
    );
    expect(markup).toContain('thing display');
    expect(markup).toContain('<button');
    expect(markup).toContain('aria-label="Rename thing"');
    expect(markup).toContain('type="button"');
    expect(markup).not.toContain('<input');
  });

  test('can be disabled', () => {
    const markup = render(
      createElement(
        InlineRename,
        {
          value: '',
          labels,
          isValid: isValidApiKeyName,
          onSave: async () => {},
          disabled: true,
        },
        'x'
      )
    );
    expect(markup).toMatch(/<button[^>]*disabled=""/);
  });
});

describe('planNameEdit', () => {
  const ok = () => true;

  test('an unchanged name needs no request, whitespace aside', () => {
    expect(planNameEdit('build box', 'build box', ok)).toEqual({ kind: 'unchanged' });
    expect(planNameEdit('  build box ', 'build box', ok)).toEqual({ kind: 'unchanged' });
    expect(planNameEdit('', '', ok)).toEqual({ kind: 'unchanged' });
    expect(planNameEdit('   ', '', ok)).toEqual({ kind: 'unchanged' });
  });

  test('a changed name is saved trimmed', () => {
    expect(planNameEdit('  renamed ', 'build box', ok)).toEqual({ kind: 'save', name: 'renamed' });
    expect(planNameEdit('first', '', ok)).toEqual({ kind: 'save', name: 'first' });
  });

  test('an empty draft removes an existing name and is never checked for validity', () => {
    const never = () => {
      throw new Error('must not be called for an empty name');
    };
    expect(planNameEdit('  ', 'build box', never)).toEqual({ kind: 'save', name: '' });
  });

  test('an unacceptable name is reported, not saved', () => {
    expect(planNameEdit('a'.repeat(65), '', isValidApiKeyName)).toEqual({ kind: 'invalid' });
    expect(planNameEdit('two\nlines', 'x', isValidApiKeyName)).toEqual({ kind: 'invalid' });
  });
});

describe('locale text for server-side names', () => {
  const locales = ['en', 'zh-CN', 'zh-TW', 'ru'];
  const read = (language: string) =>
    JSON.parse(
      readFileSync(join(import.meta.dir, '..', 'src', 'i18n', 'locales', `${language}.json`), 'utf8')
    ) as {
      config_management: { visual: { api_keys: Record<string, string> } };
      usage_stats: Record<string, string>;
    };

  const API_KEYS = [
    'name_hint',
    'name_save_error',
    'name_invalid',
    'name_load_error',
    'rename_aria',
    'rename_field',
    'rename_placeholder',
  ];
  const USAGE = [
    'rename_key',
    'rename_field',
    'rename_placeholder',
    'rename_invalid',
    'rename_failed',
  ];

  test('every new key exists in all four locales', () => {
    for (const language of locales) {
      const file = read(language);
      for (const key of API_KEYS) {
        expect(file.config_management.visual.api_keys[key], `${language} api_keys.${key}`).toBeTruthy();
      }
      for (const key of USAGE) {
        expect(file.usage_stats[key], `${language} usage_stats.${key}`).toBeTruthy();
      }
    }
  });

  test('placeholders are kept in the translated rename texts', () => {
    for (const language of locales) {
      const file = read(language);
      const api = file.config_management.visual.api_keys;
      expect(api.rename_aria).toContain('{{index}}');
      expect(api.rename_aria).toContain('{{key}}');
      expect(api.rename_field).toContain('{{key}}');
      expect(file.usage_stats.rename_key).toContain('{{key}}');
      expect(file.usage_stats.rename_field).toContain('{{key}}');
    }
  });

  test('no locale still says the names live only in the browser', () => {
    const stale = {
      en: /this browser only|browser storage/i,
      'zh-CN': /当前浏览器|浏览器存储/,
      'zh-TW': /目前瀏覽器|瀏覽器儲存/,
      ru: /только в этом браузере|хранилище браузера/i,
    } as const;
    for (const language of locales) {
      const api = read(language).config_management.visual.api_keys;
      expect(api.name_hint).not.toMatch(stale[language as keyof typeof stale]);
      expect(api.name_save_error).not.toMatch(stale[language as keyof typeof stale]);
    }
  });
});
