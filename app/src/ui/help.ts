import { getLanguage, localizeElement, setLanguage, t, type Language, type TranslationKey } from '../i18n';
import {
  getThemePreference, setThemePreference, type ThemePreference,
} from '../theme';
import { btn, el, modal } from './widgets';

function translatedOption(value: string, key: TranslationKey): HTMLOptionElement {
  const option = localizeElement(el('option') as HTMLOptionElement, key);
  option.value = value;
  return option;
}

function section(body: HTMLElement, titleKey: TranslationKey, textKeys: TranslationKey[], list = false): void {
  const sectionEl = el('section', 'help-section');
  sectionEl.append(localizeElement(el('h2'), titleKey));
  if (list) {
    const ul = el('ul');
    for (const key of textKeys) ul.append(localizeElement(el('li'), key));
    sectionEl.append(ul);
  } else {
    for (const key of textKeys) sectionEl.append(localizeElement(el('p'), key));
  }
  body.append(sectionEl);
}

export function showHelp(): void {
  modal(t('help.title'), (body, close) => {
    body.closest('.modal')?.classList.add('help-modal');
    body.classList.add('help-content');
    section(body, 'help.introTitle', ['help.intro']);
    section(body, 'help.shortcutsTitle', [
      'help.shortcut.play', 'help.shortcut.save', 'help.shortcut.undo',
      'help.shortcut.delete', 'help.shortcut.home', 'help.shortcut.move',
      'help.shortcut.notes', 'help.shortcut.keyboard',
    ], true);
    section(body, 'help.bridgeTitle', ['help.bridge', 'help.vstChain', 'help.lnaTrouble']);
    section(body, 'help.limitsTitle', [
      'help.limit.chain', 'help.limit.automation', 'help.limit.ara', 'help.limit.browser',
    ], true);
    const closeButton = localizeElement(btn(t('help.close'), close, 'help-close'), 'help.close');
    body.append(closeButton);
  });
}

/** Creates the toolbar preferences without coupling App to storage or modal details. */
export function createPreferencesControls(): HTMLElement {
  const controls = el('div', 'preferences-controls');

  const languageSelect = el('select', 'compact-select') as HTMLSelectElement;
  languageSelect.setAttribute('aria-label', t('settings.language'));
  languageSelect.title = t('settings.language');
  languageSelect.append(
    translatedOption('ja', 'settings.japanese'),
    translatedOption('en', 'settings.english'),
  );
  languageSelect.value = getLanguage();
  languageSelect.addEventListener('change', () => setLanguage(languageSelect.value as Language));

  const themeSelect = el('select', 'compact-select') as HTMLSelectElement;
  themeSelect.setAttribute('aria-label', t('settings.theme'));
  themeSelect.title = t('settings.theme');
  themeSelect.append(
    translatedOption('system', 'settings.system'),
    translatedOption('dark', 'settings.dark'),
    translatedOption('light', 'settings.light'),
  );
  themeSelect.value = getThemePreference();
  themeSelect.addEventListener('change', () => setThemePreference(themeSelect.value as ThemePreference));

  const helpButton = localizeElement(btn(t('settings.help'), showHelp), 'settings.help');
  controls.append(languageSelect, themeSelect, helpButton);

  window.addEventListener('wave-daw:language-change', () => {
    languageSelect.value = getLanguage();
    languageSelect.setAttribute('aria-label', t('settings.language'));
    languageSelect.title = t('settings.language');
    themeSelect.setAttribute('aria-label', t('settings.theme'));
    themeSelect.title = t('settings.theme');
  });
  return controls;
}
