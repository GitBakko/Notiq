import i18n from 'i18next';

/**
 * Extracts and translates the error message from an Axios error response.
 * If the backend sends an i18n key (e.g. 'errors.notes.notFound'),
 * it returns the translated string. Falls back to the provided key.
 */
export function getApiErrorMessage(
  error: unknown,
  fallbackKey = 'common.somethingWentWrong'
): string {
  const axiosErr = error as { response?: { data?: { message?: string } } };
  const message = axiosErr?.response?.data?.message;
  if (!message) return i18n.t(fallbackKey);
  return i18n.t(message);
}

const KNOWN_CHAT_ERRORS = new Set(['errors.chat.blocked', 'errors.chat.notParticipant', 'errors.chat.messageTooLong']);

/**
 * Chat errors: returns the server's i18n key only when it is a known one, otherwise the
 * generic key. Accepts a WS error message (string) or an Axios error. Never a raw server string.
 */
export function chatErrorKey(source: unknown): string {
  const message = typeof source === 'string'
    ? source
    : (source as { response?: { data?: { message?: unknown } } } | null)?.response?.data?.message;
  return typeof message === 'string' && KNOWN_CHAT_ERRORS.has(message) ? message : 'common.genericError';
}
