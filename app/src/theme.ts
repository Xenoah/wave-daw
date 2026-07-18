export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'wave-daw.theme';

let preference: ThemePreference = readThemePreference();
let systemQuery: MediaQueryList | null = null;

export function normalizeTheme(value: string | null | undefined): ThemePreference | null {
  return value === 'dark' || value === 'light' || value === 'system' ? value : null;
}

function readThemePreference(): ThemePreference {
  try {
    if (typeof localStorage !== 'undefined') return normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY)) ?? 'system';
  } catch { /* storage is optional */ }
  return 'system';
}

export function resolveTheme(selected: ThemePreference, prefersDark: boolean): ResolvedTheme {
  return selected === 'system' ? (prefersDark ? 'dark' : 'light') : selected;
}

export function getThemePreference(): ThemePreference { return preference; }

function systemPrefersDark(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyTheme(selected: ThemePreference = preference): ResolvedTheme {
  const resolved = resolveTheme(selected, systemPrefersDark());
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePreference = selected;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}

export function setThemePreference(next: ThemePreference): void {
  if (!normalizeTheme(next)) return;
  const changed = preference !== next;
  preference = next;
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* storage is optional */ }
  const resolved = applyTheme(next);
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('wave-daw:theme-change', { detail: { preference: next, theme: resolved } }));
  }
}

export function initializeTheme(): void {
  applyTheme(preference);
  if (typeof matchMedia === 'undefined' || systemQuery) return;
  systemQuery = matchMedia('(prefers-color-scheme: dark)');
  systemQuery.addEventListener('change', () => {
    if (preference === 'system') applyTheme('system');
  });
}

if (typeof document !== 'undefined') initializeTheme();
