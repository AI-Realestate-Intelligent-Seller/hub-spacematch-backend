// Languages a Hub member can choose to be spoken to in (Settings › Profile, onboarding). Kohda answers in these.
// Same list as the frontend's lib/languages.ts. Codes are ISO 639-1.
export const LANGUAGE_CODES = ["en", "es", "pl", "zh", "ko", "ur", "hi", "ar", "tl", "ru", "uk", "vi", "fr", "pt", "gu", "it", "el", "ja", "de"] as const;
export type LanguageCode = (typeof LANGUAGE_CODES)[number];
export const DEFAULT_LANGUAGES: LanguageCode[] = ["en"];

/** Known codes only, no repeats, first choice first; nothing chosen → English. */
export function cleanLanguages(codes: readonly string[] | null | undefined): LanguageCode[] {
  const known = new Set<string>(LANGUAGE_CODES);
  const out = [...new Set((codes ?? []).map(c => c.trim().toLowerCase()).filter(c => known.has(c)))] as LanguageCode[];
  return out.length ? out : [...DEFAULT_LANGUAGES];
}
