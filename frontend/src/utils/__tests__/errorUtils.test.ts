import { describe, it, expect } from 'vitest';
import { chatErrorKey } from '../errorUtils';

describe('chatErrorKey', () => {
  it.each(['errors.chat.blocked', 'errors.chat.notParticipant', 'errors.chat.messageTooLong'])('returns known key %s (string)', (k) => {
    expect(chatErrorKey(k)).toBe(k);
  });

  it.each(['errors.chat.blocked', 'errors.chat.notParticipant'])('returns known key %s (axios error)', (k) => {
    expect(chatErrorKey({ response: { data: { message: k } } })).toBe(k);
  });

  it.each([
    ['unknown key', 'errors.common.internalError'],
    ['english sentence', 'Something went wrong on the server'],
    ['fastify 400', { response: { data: { message: 'Body cannot be empty when content-type is set to application/json' } } }],
    ['undefined', undefined],
    ['null', null],
    ['empty object', {}],
    ['non-string message', { response: { data: { message: 42 } } }],
  ])('falls back to generic for %s', (_n, src) => {
    expect(chatErrorKey(src)).toBe('common.genericError');
  });
});
