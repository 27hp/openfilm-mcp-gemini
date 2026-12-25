import en from './locales/en.mjs';
import zhCN from './locales/zh-CN.mjs';

export const SUPPORTED_LOCALES = Object.freeze(['en', 'zh-CN', 'ja', 'ko', 'es']);
export const FALLBACK_LOCALE = 'en';
const dictionaries = { en, 'zh-CN': zhCN };
const localesByLanguage = new Map(SUPPORTED_LOCALES.map((tag) => [tag.split('-')[0], tag]));

export function normalizeLocale(input) {
  if (typeof input !== 'string') return undefined;
  const tag = input.trim().replaceAll('_', '-').toLowerCase();
  return /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(tag) ? localesByLanguage.get(tag.split('-')[0]) : undefined;
}

export function t(key, params = {}, locale = FALLBACK_LOCALE) {
  const tag = normalizeLocale(locale) ?? FALLBACK_LOCALE;
  const dictionary = dictionaries[tag] ?? en;
  let message = Object.hasOwn(dictionary, key) ? dictionary[key] : Object.hasOwn(en, key) ? en[key] : key;
  const count = params.count;
  if (typeof message === 'object') {
    // A fallback sentence follows the grammar of the language it was written in.
    const plural = new Intl.PluralRules(dictionaries[tag] ? tag : FALLBACK_LOCALE).select(count);
    message = Object.hasOwn(message, plural) ? message[plural] : message.other;
  }
  return message.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (placeholder, name) => {
    if (!Object.hasOwn(params, name)) return placeholder;
    const value = params[name];
    return typeof value === 'number' ? new Intl.NumberFormat(tag).format(value) : String(value);
  });
}

export function formatBytes(bytes, locale = FALLBACK_LOCALE) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  const number = new Intl.NumberFormat(normalizeLocale(locale) ?? FALLBACK_LOCALE, { maximumFractionDigits: unit ? 1 : 0 });
  return `${number.format(bytes)} ${units[unit]}`;
}

const domAttributes = {
  'data-i18n': null,
  'data-i18n-placeholder': 'placeholder',
  'data-i18n-aria-label': 'aria-label',
  'data-i18n-title': 'title',
};
const domSelector = Object.keys(domAttributes).map((attribute) => `[${attribute}]`).join(',');

export function applyDomI18n(root, locale) {
  const elements = [...root.querySelectorAll(domSelector)];
  if (root.matches?.(domSelector)) elements.unshift(root);
  for (const element of elements) {
    for (const [source, target] of Object.entries(domAttributes)) {
      const key = element.getAttribute(source);
      if (!key) continue;
      const value = t(key, {}, locale);
      if (target) element.setAttribute(target, value);
      else element.textContent = value;
    }
  }
}
