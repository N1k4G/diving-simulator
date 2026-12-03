// The grade's text (#199 slice 6b, for #159): legacy's gradeLabels and
// gradeNotes, filled in as legacy's gradeDive() fills them. The numbers keep
// legacy's decimals (its toFixed()) in the locale's digits (#169): English
// reads exactly as legacy's, German with a decimal comma, as the note's own
// "±0,5 m" and the instructor panel do, where legacy wrote "±0.03 m".
import type { GradeCategory, GradeNote } from "../core/dive-grade";
import { translate, type MessageKey, type SupportedLocale } from "./i18n/catalog";
import { formatFixed } from "./i18n/formatters";

const LABEL_KEYS: Readonly<Record<GradeCategory, MessageKey>> = {
  ascent: "debrief.grade.label.ascent",
  safetyStop: "debrief.grade.label.safetyStop",
  gasReserve: "debrief.grade.label.gasReserve",
  deco: "debrief.grade.label.deco",
  trim: "debrief.grade.label.trim",
};

export function gradeLabel(category: GradeCategory, locale: SupportedLocale): string {
  return translate(locale, LABEL_KEYS[category]);
}

export function formatGradeNote(note: GradeNote, locale: SupportedLocale): string {
  const text = translate(locale, `debrief.grade.note.${note.key}` as MessageKey);
  const fixed = (value: number, digits: number) => formatFixed(value, digits, locale);
  switch (note.key) {
    case "ascentBad":
      return text.replace("{count}", String(note.count)).replace("{peak}", fixed(note.peakMpm, 1));
    case "gasEnd":
      return text.replace("{bar}", fixed(note.bar, 0));
    case "decoNdlClose":
      return text.replace("{ndl}", fixed(note.ndlMin, 0));
    case "decoBad":
      return text.replace("{count}", String(note.count));
    case "trimReport":
      return text.replace("{stddev}", fixed(note.stddevM, 2));
    default:
      return text;
  }
}
