import { describe, expect, it } from 'vitest';
import {
  chooseLanguage, getLanguage, normalizeLanguage, setLanguage, t,
} from '../src/i18n';
import { normalizeTheme, resolveTheme } from '../src/theme';

describe('language preferences', () => {
  it('prefers a saved language over browser languages', () => {
    expect(chooseLanguage('en', ['ja-JP'])).toBe('en');
    expect(chooseLanguage('ja', ['en-US'])).toBe('ja');
  });

  it('detects supported browser language tags and falls back to English', () => {
    expect(chooseLanguage(null, ['fr-FR', 'ja-JP'])).toBe('ja');
    expect(chooseLanguage(null, ['de-DE'])).toBe('en');
    expect(normalizeLanguage('JA_jp')).toBe('ja');
  });

  it('switches dictionaries and interpolates values', () => {
    setLanguage('ja');
    expect(getLanguage()).toBe('ja');
    expect(t('toast.saved', { name: 'Demo' })).toContain('Demo');
    expect(t('app.mixer')).toBe('ミキサー');

    setLanguage('en');
    expect(t('toast.saved', { name: 'Demo' })).toBe('Saved: Demo');
  });
});

describe('theme preferences', () => {
  it('validates stored theme values', () => {
    expect(normalizeTheme('dark')).toBe('dark');
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('system')).toBe('system');
    expect(normalizeTheme('sepia')).toBeNull();
  });

  it('resolves system appearance without changing explicit choices', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });
});
