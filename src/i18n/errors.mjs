import { t } from './index.mjs';
import { currentLocale } from './node.mjs';

export class WorkbenchError extends Error {
  constructor(code, params = {}, fallbackLocale = currentLocale()) {
    super(t(code, params, fallbackLocale));
    this.name = 'WorkbenchError';
    this.code = code;
    this.params = { ...params };
  }
}

export function errorDetails(error, locale, fallback = 'OPERATION_FAILED') {
  const known = error instanceof WorkbenchError;
  const errorCode = known ? error.code : fallback;
  const errorParams = known ? error.params : {};
  const legacyMessage = !known && locale === 'zh-CN' && /^\p{Script=Han}/u.test(error?.message ?? '');
  if (legacyMessage) return { error: error.message };
  return { error: t(errorCode, errorParams, locale), errorCode, errorParams };
}
