import { describe, expect, it } from "vitest";

import baselineFixture from "../fixtures/traces/baseline-v1.json";
import { formatGradeNote } from "../../src/app/debrief-grade";
import {
  diveStateFromLegacyCheckpoint,
  type LegacyProfileSample,
  type LegacyTissueCheckpoint,
} from "../../src/app/legacy-dive-adapter";
import { gradeDive } from "../../src/core/dive-grade";
import { siteGameplay } from "../../src/sites/site-resources";
import constantsSource from "../../src/constants.js?raw";

// gradeDive() (#199 slice 6b) against the legacy client: every checkpoint of
// every recorded dive carries legacy's own grade (state.grade: the five
// scores, their English notes, overall and stars, as the post-dive screen
// would show them at that moment). The model's state at the checkpoint, built
// by the adapter with the profile so far, must grade the same, to the word.

interface Checkpoint extends LegacyTissueCheckpoint {
  checkpointId: string;
  state: LegacyTissueCheckpoint["state"] & {
    diveSite: string;
    grade: { scores: number[]; notes: string[]; overall: number; stars: number };
  };
  profile: LegacyProfileSample[];
}

const scenarios = baselineFixture.scenarios as unknown as { scenarioId: string; checkpoints: Checkpoint[] }[];

const cases = scenarios.flatMap((scenario) =>
  scenario.checkpoints.map((recorded, index) => ({
    name: `${scenario.scenarioId}/${recorded.checkpointId}`,
    recorded,
    earlierProfile: scenario.checkpoints.slice(0, index).flatMap((earlier) => earlier.profile),
  })),
);

describe("gradeDive against the recorded legacy dives", () => {
  it.each(cases)("grades $name as legacy does", ({ recorded, earlierProfile }) => {
    const state = diveStateFromLegacyCheckpoint(recorded, 7, earlierProfile);
    const grade = gradeDive(state, { overheadSite: siteGameplay(recorded.state.diveSite)?.hasOverhead ?? false });
    const legacy = recorded.state.grade;
    expect(grade.scores.map((entry) => entry.score)).toEqual(legacy.scores);
    expect(grade.scores.map((entry) => formatGradeNote(entry.note, "en"))).toEqual(legacy.notes);
    expect(grade.overall).toBe(legacy.overall);
    expect(grade.stars).toBe(legacy.stars);
  });

  it("has recorded grades that exercise more than a clean dive", () => {
    // Guards the comparison against a fixture whose grades are all alike:
    // the recorded dives reach a skipped safety stop, fast ascents, a broken
    // ceiling and the reserve third, and both gas-reserve rules.
    const notes = new Set(cases.flatMap(({ recorded }) => recorded.state.grade.notes.map((note) => note.split(" ")[0])));
    const scores = cases.map(({ recorded }) => recorded.state.grade.scores);
    expect(scores.some((s) => s[0]! < 100)).toBe(true);
    expect(scores.some((s) => s[1]! < 100)).toBe(true);
    expect(scores.some((s) => s[2]! < 100)).toBe(true);
    expect(scores.some((s) => s[3]! < 100)).toBe(true);
    expect([...notes].some((word) => word === "Surfaced")).toBe(true);
    expect([...notes].some((word) => word === "Rule-of-thirds" || word === "Dropped")).toBe(true);
  });
});

// #169's departure: legacy fills its German notes with toFixed() too
// ("Spitze 12.7 m/min", "±0.03 m"); the migration writes the locale's digits.
// At every recorded checkpoint whose notes carry a decimal, legacy's German
// note, built from its own template (src/constants.js 962, 973) as
// gradeDive() fills it (src/physics.js 744, 857), differs from the
// migration's, and the migration's matches an independent reference: the
// same template filled through Intl's de-DE digits.
const legacyStrings = new Function(`${constantsSource}
return STRINGS;`)() as Record<"en" | "de", { gradeNotes: Record<string, string> }>;

const deDigits = (value: number, digits: number) =>
  new Intl.NumberFormat("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

describe("gradeDive's German notes against legacy's (#169 departure)", () => {
  const decimalCases = cases.flatMap(({ name, recorded, earlierProfile }) => {
    const state = diveStateFromLegacyCheckpoint(recorded, 7, earlierProfile);
    const grade = gradeDive(state, { overheadSite: siteGameplay(recorded.state.diveSite)?.hasOverhead ?? false });
    return grade.scores
      .map((entry) => entry.note)
      .filter((note) => note.key === "ascentBad" || note.key === "trimReport")
      .map((note) => ({ name: `${name} ${note.key}`, note }));
  });

  it.each(decimalCases)("$name departs from legacy's toFixed() and reads in German digits", ({ note }) => {
    const template = legacyStrings.de.gradeNotes[note.key]!;
    const [legacyNote, reference] =
      note.key === "ascentBad"
        ? [1, 2].map((pass) => template.replace("{count}", String(note.count))
          .replace("{peak}", pass === 1 ? note.peakMpm.toFixed(1) : deDigits(note.peakMpm, 1)))
        : note.key === "trimReport"
          ? [1, 2].map((pass) => template.replace("{stddev}", pass === 1 ? note.stddevM.toFixed(2) : deDigits(note.stddevM, 2)))
          : [];
    const migration = formatGradeNote(note, "de");
    expect(migration).toBe(reference);
    expect(migration).not.toBe(legacyNote);
  });

  it("reaches both notes at the named checkpoints", () => {
    const names = decimalCases.map(({ name }) => name);
    expect(names).toContain("air-18m-30min/surfaced trimReport");
    expect(names).toContain("buoyancy-ccr-inflate-12m/rising-8s ascentBad");
    expect(names).toContain("barotrauma-runaway-ascent-30m/barotrauma ascentBad");
  });
});
