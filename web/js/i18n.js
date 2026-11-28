// 多语言：语言包放在工程根的 locales/ 下，按浏览器语言自动选择，也可手动切换。
// 文案一律走 key，代码里不出现硬编码文本。

const STORAGE_KEY = 'mobtex.locale';
let messages = {};
let current = '';
let fallback = {};
let fallbackLocale = 'en-US';

async function fetchLocale(locale) {
  const res = await fetch(`/locales/${locale}.json`);
  if (!res.ok) throw new Error(`locale ${locale} not found`);
  return res.json();
}

/** 取嵌套 key，例如 t('status.saved')。缺失时回退到英文，再回退到 key 本身。 */
export function t(key, vars) {
  const pick = (obj) => key.split('.').reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), obj);
  let value = pick(messages) ?? pick(fallback) ?? key;
  if (vars && typeof value === 'string') {
    for (const [k, v] of Object.entries(vars)) value = value.replaceAll(`{${k}}`, String(v));
  }
  return value;
}

export function locale() {
  return current;
}

/** 把所有带 data-i18n 的元素填上文案。 */
export function applyStatic() {
  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.dataset.i18nTitle);
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  document.title = t('app.title');
}

/** 初始化：手动指定 > 本地存储 > 浏览器语言 > 英文。 */
export async function initI18n({ force } = {}) {
  fallback = await fetchLocale(fallbackLocale).catch(() => ({}));
  const saved = force || localStorage.getItem(STORAGE_KEY);
  const browser = (navigator.language || 'en').toLowerCase();
  const guess = browser.startsWith('zh') ? 'zh-CN' : browser.startsWith('en') ? 'en-US' : fallbackLocale;
  const want = saved || guess;
  try {
    messages = await fetchLocale(want);
    current = want;
  } catch {
    messages = fallback;
    current = fallbackLocale;
  }
  localStorage.setItem(STORAGE_KEY, current);
  applyStatic();
  return current;
}

/** 切换语言并刷新静态文案。 */
export async function setLocale(locale) {
  messages = await fetchLocale(locale);
  current = locale;
  localStorage.setItem(STORAGE_KEY, locale);
  fallback = locale === fallbackLocale ? messages : fallback;
  applyStatic();
  window.dispatchEvent(new CustomEvent('locale-changed', { detail: locale }));
}

export const availableLocales = [
  { id: 'zh-CN', label: '中文' },
  { id: 'en-US', label: 'English' },
];
