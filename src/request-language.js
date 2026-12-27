import { fallbackLocale, supportedLocale } from "./i18n.js";

export const terminalLocale = supportedLocale(Intl.DateTimeFormat().resolvedOptions().locale) ?? fallbackLocale;

export function requestLocale(headers) {
  const requested = supportedLocale(headers["x-maintenance-language"]);
  if (requested) return requested;
  const saved = headers.cookie?.match(/(?:^|;\s*)maintenance_locale=([a-zA-Z0-9-]+)(?:;|$)/)?.[1];
  return supportedLocale(saved) ?? fallbackLocale;
}
