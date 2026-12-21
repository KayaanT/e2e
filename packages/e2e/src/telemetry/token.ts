const PLAIN_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const ERROR_CODE = /^[A-Z][A-Z0-9_]{2,63}$/u;

export function plainToken(value: string): string {
  return PLAIN_TOKEN.test(value) ? value : 'other';
}

export function errorCodeToken(code: string): string {
  return ERROR_CODE.test(code) ? code : 'OTHER';
}
