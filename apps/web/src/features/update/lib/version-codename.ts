/**
 * Verbal codenames per minor series — release titles and the website
 * changelog use them, and the About page shows the running build's one.
 * Patches inherit their minor's codename; tags and asset names never
 * carry it. Named when a minor series opens.
 */
const MINOR_CODENAMES: Record<string, string> = {
  "0.4": "El Alto",
  "0.5": "Lake Baikal",
  "0.6": "Cambria",
  "0.7": "Recalire",
  "0.8": "Saudade",
};

/**
 * Releases made for a day worth marking. The app shows it beside the number,
 * here and in the notes of the release (the site's entry says so by `occasion`).
 */
const OCCASIONS: Record<string, ReleaseOccasion> = { "0.7.2": "christmas" };

export type ReleaseOccasion = "christmas";

export function versionOccasion(version: string): ReleaseOccasion | null {
  return OCCASIONS[version.trim()] ?? null;
}

/** The codename for a version string, or null for pre-codename series. */
export function versionCodename(version: string): string | null {
  const match = /^(\d+\.\d+)(?:\.|$|-)/.exec(version.trim());
  return match ? (MINOR_CODENAMES[match[1]] ?? null) : null;
}
