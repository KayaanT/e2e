import { TestError } from '@e2e-dev/core/engine';

const LOCALE_SHAPE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/;

export function requireLocale(locale: unknown): string {
  const shown = typeof locale === 'string' ? JSON.stringify(locale) : typeof locale;
  let canonical: string | undefined;
  if (typeof locale === 'string') {
    try {
      canonical = Intl.getCanonicalLocales(locale)[0];
    } catch {
      canonical = undefined;
    }
  }
  if (canonical === undefined || !LOCALE_SHAPE.test(canonical)) {
    throw new TestError(
      'INVALID_ARGUMENT',
      `context.setLocale: locale must be a BCP 47 tag of a language, an optional script, and an optional region, such as 'fr-FR' or 'zh-Hans-CN', got ${shown}`,
    );
  }
  return canonical;
}

export function previousLocale(result: Readonly<Record<string, unknown>>): string | null {
  const previous = result.previousLocale;
  return typeof previous === 'string' && previous.length > 0 ? previous : null;
}
