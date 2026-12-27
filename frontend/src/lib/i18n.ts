import { ru } from './i18n-ru';

/**
 * English strings are the translation keys. The platform language is chosen by the administrator
 * (Admin → Settings) and applies to every user.
 */
export function translate(lang: 'en' | 'ru', s: string, vars?: Record<string, any>) {
  let out = lang === 'ru' ? (ru[s] ?? s) : s;

  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));

  return out;
}
