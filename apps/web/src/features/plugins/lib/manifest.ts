/**
 * Manifest validation — the single gate between a manifest.json on disk and a
 * typed `PluginManifest`. Pure; throws `PluginManifestError` with a
 * human-readable reason (surfaced in settings and at install time).
 */
import {
  AppError,
  ERR_PLUGIN_APP_UPDATE_REQUIRED,
  ERR_PLUGIN_INVALID_PACKAGE,
  HOST_CAPABILITY_CATALOG,
  normalizePluginServices,
  parsePluginNetworkAccess,
  PLUGIN_BLOCK_PLACES,
  usesSubdomainOrigins,
  isCalendarDate,
  isTimeOfDay,
} from "@read-aware/core";
import { intersects, validRange } from "semver";
import {
  MIN_SCHEDULE_MINUTES,
  PLUGIN_PERMISSIONS,
  type PluginBlockPlace,
  type PluginManifest,
  type PluginCapabilityRequirements,
  type PluginPermission,
} from "./plugin-types";
import { isPluginText } from "./contribution-input";
import { validateFontContributions, validateThemeContributions } from "./plugin-theme";

/**
 * An unusable manifest. Catalogs and permissions only ever grow, so a name
 * this host does not know means the plugin targets a newer app; every other
 * defect makes the package invalid.
 */
export class PluginManifestError extends AppError {
  constructor(
    message: string,
    code: typeof ERR_PLUGIN_INVALID_PACKAGE | typeof ERR_PLUGIN_APP_UPDATE_REQUIRED = ERR_PLUGIN_INVALID_PACKAGE,
  ) {
    super(code, message);
    this.name = "PluginManifestError";
  }
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SETTINGS_PATH_PATTERN = /^[a-z][a-zA-Z0-9-]*(?:\.(?:[a-zA-Z0-9_-]|%[0-9A-F]{2})+)*(?:\.\*)?$/;

/** Loose semver: "1", "1.2", "1.2.3" (extra labels ignored). */
function parseVersion(value: string): number[] | null {
  const core = value.trim().split(/[-+]/)[0];
  if (!core) return null;
  const parts = core.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length === 0 || parts.some((part) => Number.isNaN(part) || part < 0)) return null;
  return parts;
}

/** True when `version` >= `minimum` under lenient semver comparison. */
export function versionSatisfies(version: string, minimum: string): boolean {
  const current = parseVersion(version);
  const min = parseVersion(minimum);
  // Unparseable inputs never block activation — the check is advisory.
  if (!current || !min) return true;
  for (let i = 0; i < Math.max(current.length, min.length); i += 1) {
    const a = current[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

function requireString(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new PluginManifestError(`manifest.${field} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(raw: Record<string, unknown>, field: string): string | undefined {
  const value = raw[field];
  if (value == null) return undefined;
  if (typeof value !== "string") {
    throw new PluginManifestError(`manifest.${field} must be a string`);
  }
  return value.trim() || undefined;
}

function validateCapabilityRequirements(raw: unknown): PluginCapabilityRequirements {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new PluginManifestError("manifest.requires must be an object");
  }
  const record = raw as Record<string, unknown>;
  const families = Object.keys(HOST_CAPABILITY_CATALOG) as Array<keyof PluginCapabilityRequirements>;
  const unknownFamilies = Object.keys(record).filter(
    (family) => !families.includes(family as keyof PluginCapabilityRequirements),
  );
  if (unknownFamilies.length > 0) {
    throw new PluginManifestError(
      `manifest.requires has unknown families: ${unknownFamilies.join(", ")}`,
      ERR_PLUGIN_APP_UPDATE_REQUIRED,
    );
  }

  const requirements: Record<string, Record<string, string>> = {};
  for (const family of families) {
    const requested = record[family];
    if (requested == null) continue;
    if (typeof requested !== "object" || Array.isArray(requested)) {
      throw new PluginManifestError(`manifest.requires.${family} must be an object`);
    }
    const catalog = HOST_CAPABILITY_CATALOG[family] as Record<string, { version: string }>;
    const ranges: Record<string, string> = {};
    for (const [id, range] of Object.entries(requested as Record<string, unknown>)) {
      if (!(id in catalog)) {
        throw new PluginManifestError(
          `manifest.requires.${family} contains unknown capability "${id}"`,
          ERR_PLUGIN_APP_UPDATE_REQUIRED,
        );
      }
      if (typeof range !== "string" || validRange(range) === null) {
        throw new PluginManifestError(`manifest.requires.${family}.${id} must be a valid semver range`);
      }
      ranges[id] = range;
    }
    requirements[family] = ranges;
  }
  return requirements as PluginCapabilityRequirements;
}

export function validateManifest(raw: unknown): PluginManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new PluginManifestError("manifest.json must be a JSON object");
  }
  const record = raw as Record<string, unknown>;

  const id = requireString(record, "id");
  if (!ID_PATTERN.test(id)) {
    throw new PluginManifestError("manifest.id must be lowercase letters, digits, and hyphens (max 64 chars)");
  }

  const name = requireString(record, "name");
  const version = requireString(record, "version");
  if (!parseVersion(version)) {
    throw new PluginManifestError(`manifest.version "${version}" is not a version number`);
  }
  const requires = validateCapabilityRequirements(record.requires);
  const schemaVersion = record.schemaVersion;
  if (!Number.isSafeInteger(schemaVersion) || Number(schemaVersion) < 1) {
    throw new PluginManifestError("manifest.schemaVersion must be a positive integer");
  }

  let permissions: PluginPermission[] | undefined;
  const rawPermissions = record.permissions;
  if (rawPermissions != null) {
    if (!Array.isArray(rawPermissions)) {
      throw new PluginManifestError("manifest.permissions must be an array");
    }
    for (const permission of rawPermissions) {
      if (!(PLUGIN_PERMISSIONS as readonly unknown[]).includes(permission)) {
        throw new PluginManifestError(
          `unknown permission "${String(permission)}" (valid: ${PLUGIN_PERMISSIONS.join(", ")})`,
          typeof permission === "string" ? ERR_PLUGIN_APP_UPDATE_REQUIRED : ERR_PLUGIN_INVALID_PACKAGE,
        );
      }
    }
    permissions = [...new Set(rawPermissions as PluginPermission[])];
  }

  let services: PluginManifest["services"];
  if (record.services !== undefined) {
    const range = requires.services?.plugins;
    if (!range || intersects(range, ">=0.0.0 <1.8.0"))
      throw new PluginManifestError("manifest.services requires plugins >=1.8");
    try {
      services = normalizePluginServices(record.services);
    } catch {
      throw new PluginManifestError("manifest.services contains an invalid typed service contract");
    }
    const grants = new Set<string>(permissions ?? []);
    for (const grant of [...grants]) if (grant.endsWith(":write")) grants.add(grant.replace(/:write$/, ":read"));
    if (services.some((service) => service.permissions.some((permission) => !grants.has(permission))))
      throw new PluginManifestError("service permissions exceed the provider's grants");
  }

  let networkAccess: PluginManifest["networkAccess"];
  if (record.networkAccess !== undefined) {
    if (!permissions?.includes("service:network")) {
      throw new PluginManifestError("manifest.networkAccess requires service:network");
    }
    const range = requires.services?.network;
    if (!range || intersects(range, ">=0.0.0 <2.0.0")) {
      throw new PluginManifestError(
        "manifest.networkAccess requires a network capability range excluding hosts before 2.0",
      );
    }
    try {
      networkAccess = parsePluginNetworkAccess(record.networkAccess);
    } catch (error) {
      throw new PluginManifestError(
        `manifest.networkAccess: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (usesSubdomainOrigins(networkAccess) && intersects(range, ">=0.0.0 <2.3.0")) {
      throw new PluginManifestError(
        "manifest.networkAccess subdomain patterns require a network capability range excluding hosts before 2.3",
      );
    }
  }

  let settingsAccess: PluginManifest["settingsAccess"];
  if (record.settingsAccess != null) {
    if (
      typeof record.settingsAccess !== "object" ||
      record.settingsAccess === null ||
      Array.isArray(record.settingsAccess)
    ) {
      throw new PluginManifestError("manifest.settingsAccess must be an object");
    }
    const rawAccess = record.settingsAccess as Record<string, unknown>;
    const unknown = Object.keys(rawAccess).filter((key) => key !== "discover" && key !== "read" && key !== "write");
    if (unknown.length > 0) {
      throw new PluginManifestError(`manifest.settingsAccess has unknown operations: ${unknown.join(", ")}`);
    }
    settingsAccess = {};
    for (const operation of ["discover", "read", "write"] as const) {
      const paths = rawAccess[operation];
      if (paths == null) continue;
      if (
        !Array.isArray(paths) ||
        paths.some((path) => typeof path !== "string" || !SETTINGS_PATH_PATTERN.test(path))
      ) {
        throw new PluginManifestError(
          `manifest.settingsAccess.${operation} must contain exact setting paths or section.* groups`,
        );
      }
      settingsAccess[operation] = [...new Set(paths as string[])];
    }
  }

  let settings: PluginManifest["settings"];
  if (record.settings != null) {
    if (!Array.isArray(record.settings)) {
      throw new PluginManifestError("manifest.settings must be an array of fields");
    }
    const kinds = new Set([
      "text",
      "textarea",
      "number",
      "time",
      "date",
      "select",
      "toggle",
      "checkbox",
      "choice",
      "multiChoice",
      "secret",
    ]);
    // A secret field's id doubles as its ctx.secrets key.
    const SECRET_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
    // Field copy is PluginText: a plain string or a localized bundle.
    const validText = (value: unknown): boolean =>
      (typeof value === "string" && value.trim() !== "") ||
      (typeof value === "object" &&
        value !== null &&
        typeof (value as { default?: unknown }).default === "string" &&
        (value as { default: string }).default.trim() !== "");
    for (const field of record.settings as Record<string, unknown>[]) {
      if (
        typeof field !== "object" ||
        field === null ||
        !kinds.has(String(field.kind)) ||
        typeof field.id !== "string" ||
        field.id.trim() === "" ||
        !validText(field.label)
      ) {
        throw new PluginManifestError("manifest.settings entries need a valid kind, id, and label");
      }
      if (field.deviceLocal != null && typeof field.deviceLocal !== "boolean") {
        throw new PluginManifestError("manifest.settings deviceLocal must be a boolean");
      }
      if (field.kind === "time" && field.value != null && !isTimeOfDay(field.value)) {
        throw new PluginManifestError("manifest.settings time fields need a 24-hour HH:MM value");
      }
      if (field.kind === "date") {
        const { value, min, max } = field;
        if ([value, min, max].some((entry) => entry != null && !isCalendarDate(entry))) {
          throw new PluginManifestError("manifest.settings date fields need YYYY-MM-DD value, min and max");
        }
        if (isCalendarDate(min) && isCalendarDate(max) && min > max) {
          throw new PluginManifestError("manifest.settings date fields need min no later than max");
        }
      }
      if (
        (field.kind === "text" || field.kind === "textarea") &&
        field.maxLength != null &&
        (!Number.isSafeInteger(field.maxLength) || (field.maxLength as number) < 1)
      ) {
        throw new PluginManifestError("manifest.settings maxLength must be a positive integer");
      }
      if (field.kind === "multiChoice") {
        const options = field.options;
        const values = Array.isArray(options)
          ? options.map((option) => (option as { value?: unknown } | null)?.value)
          : null;
        if (!values || values.some((value) => typeof value !== "string") || new Set(values).size !== values.length) {
          throw new PluginManifestError("manifest.settings multiChoice fields need options with unique values");
        }
        if (
          field.value != null &&
          (!Array.isArray(field.value) || field.value.some((value) => !values.includes(value)))
        ) {
          throw new PluginManifestError("manifest.settings multiChoice values must name declared options");
        }
        if (
          field.minSelected != null &&
          (!Number.isSafeInteger(field.minSelected) ||
            (field.minSelected as number) < 0 ||
            (field.minSelected as number) > values.length)
        ) {
          throw new PluginManifestError("manifest.settings minSelected must be an integer from 0 to the option count");
        }
      }
      if (field.kind === "secret" && !SECRET_ID.test(String(field.id))) {
        throw new PluginManifestError(
          "manifest.settings secret ids must be lowercase letters, digits, _ or - (max 64 chars)",
        );
      }
      // A dynamic select gets its options from a settings-options
      // contribution; the declaration may then omit the static list.
      const dynamicSelect = field.kind === "select" && field.dynamicOptions === true;
      if (dynamicSelect && !Array.isArray(field.options)) field.options = [];
      if ((field.kind === "select" || field.kind === "choice") && !Array.isArray(field.options)) {
        throw new PluginManifestError(`manifest.settings ${field.kind} fields need options`);
      }
      if (field.visibleWhen != null) {
        const condition = field.visibleWhen as Record<string, unknown>;
        const equals = condition?.equals;
        const validEquals =
          typeof equals === "string" ||
          (Array.isArray(equals) && equals.length > 0 && equals.every((value) => typeof value === "string"));
        if (
          typeof condition !== "object" ||
          condition === null ||
          typeof condition.field !== "string" ||
          condition.field.trim() === "" ||
          !validEquals
        ) {
          throw new PluginManifestError("manifest.settings visibleWhen needs { field, equals: string | string[] }");
        }
      }
    }
    settings = record.settings as PluginManifest["settings"];
  }

  let schedules: PluginManifest["schedules"];
  if (record.schedules != null) {
    if (!Array.isArray(record.schedules) || record.schedules.length > 64) {
      throw new PluginManifestError("manifest.schedules must be an array of at most 64 entries");
    }
    const seen = new Set<string>();
    for (const entry of record.schedules as Record<string, unknown>[]) {
      if (
        typeof entry !== "object" ||
        entry === null ||
        typeof entry.id !== "string" ||
        !/^[a-z][a-z0-9-]{0,63}$/.test(entry.id) ||
        typeof entry.label !== "string" ||
        entry.label.trim() === "" ||
        entry.label.length > 256 ||
        (entry.mode === "deferred"
          ? entry.everyMinutes !== undefined
          : entry.mode !== undefined || typeof entry.everyMinutes !== "number" || !Number.isFinite(entry.everyMinutes))
      ) {
        throw new PluginManifestError(
          "manifest.schedules entries need an id, label, and everyMinutes or mode: deferred",
        );
      }
      if (typeof entry.everyMinutes === "number" && entry.everyMinutes < MIN_SCHEDULE_MINUTES) {
        throw new PluginManifestError(`manifest.schedules cadence floor is ${MIN_SCHEDULE_MINUTES} minutes`);
      }
      if (seen.has(entry.id)) {
        throw new PluginManifestError(`duplicate schedule id "${entry.id}"`);
      }
      seen.add(entry.id);
    }
    schedules = record.schedules as PluginManifest["schedules"];
  }

  let modelChoices: PluginManifest["modelChoices"];
  if (record.modelChoices != null) {
    if (!permissions?.includes("service:llm")) {
      throw new PluginManifestError("manifest.modelChoices requires service:llm");
    }
    const range = requires.services?.llm;
    if (!range || intersects(range, ">=0.0.0 <1.8.0")) {
      throw new PluginManifestError(
        "manifest.modelChoices requires an llm capability range excluding hosts before 1.8",
      );
    }
    if (!Array.isArray(record.modelChoices) || record.modelChoices.length > 8) {
      throw new PluginManifestError("manifest.modelChoices must be an array of at most 8 entries");
    }
    const seen = new Set<string>();
    modelChoices = (record.modelChoices as unknown[]).map((raw) => {
      const entry = raw as Record<string, unknown>;
      if (
        typeof raw !== "object" ||
        raw === null ||
        typeof entry.id !== "string" ||
        !/^[a-z][a-z0-9-]{0,63}$/.test(entry.id) ||
        (entry.role !== "fast" && entry.role !== "smart") ||
        typeof entry.label !== "string" ||
        entry.label.trim() === "" ||
        entry.label.length > 256
      ) {
        throw new PluginManifestError("manifest.modelChoices entries need an id, a role of fast or smart, and a label");
      }
      if (seen.has(entry.id)) throw new PluginManifestError(`manifest.modelChoices repeats the id "${entry.id}"`);
      seen.add(entry.id);
      return { id: entry.id, role: entry.role, label: entry.label.trim() };
    });
  }

  let syncedCollections: PluginManifest["syncedCollections"];
  if (record.syncedCollections != null) {
    const range = requires.services?.storage;
    if (!range || intersects(range, ">=0.0.0 <2.7.0")) {
      throw new PluginManifestError(
        "manifest.syncedCollections requires a storage capability range excluding hosts before 2.7",
      );
    }
    const names = record.syncedCollections;
    if (
      !Array.isArray(names) ||
      names.length > 16 ||
      names.some((name) => typeof name !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) ||
      new Set(names).size !== names.length
    ) {
      throw new PluginManifestError("manifest.syncedCollections must list at most 16 distinct collection names");
    }
    syncedCollections = [...(names as string[])];
  }

  let blocks: PluginManifest["blocks"];
  if (record.blocks != null) {
    const range = requires.contributions?.blocks;
    if (!range) throw new PluginManifestError("manifest.blocks requires a blocks capability range");
    if (!Array.isArray(record.blocks) || record.blocks.length > 32)
      throw new PluginManifestError("manifest.blocks must be an array of at most 32 entries");
    const seen = new Set<string>();
    blocks = (record.blocks as unknown[]).map((raw) => {
      const entry = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      const { id, title, icon, places } = entry;
      if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || seen.has(id))
        throw new PluginManifestError("manifest.blocks entries need an id of their own");
      seen.add(id);
      if (!isPluginText(title)) throw new PluginManifestError(`manifest.blocks "${id}" needs a title`);
      if (icon !== undefined && (typeof icon !== "string" || !icon))
        throw new PluginManifestError(`manifest.blocks "${id}" has an invalid icon`);
      if (
        !Array.isArray(places) ||
        places.length === 0 ||
        places.some((place) => !(PLUGIN_BLOCK_PLACES as readonly unknown[]).includes(place)) ||
        new Set(places).size !== places.length
      )
        throw new PluginManifestError(
          `manifest.blocks "${id}" needs distinct places of ${PLUGIN_BLOCK_PLACES.join(", ")}`,
        );
      return { id, title, ...(icon ? { icon } : {}), places: [...(places as PluginBlockPlace[])] };
    });
  }

  const translations = validateManifestTranslations(record.translations, {
    schedules: new Set(schedules?.map((entry) => entry.id)),
    modelChoices: new Set(modelChoices?.map((entry) => entry.id)),
  });

  const main = optionalString(record, "main");
  if (main && (main.includes("..") || main.startsWith("/") || main.includes("\\"))) {
    throw new PluginManifestError("manifest.main must be a plain relative file name");
  }

  // Themes and bundled fonts are the one UI contribution with visual
  // authority, so they sit behind `ui:themes` — the consent dialog must have
  // surfaced it before these declarations may exist.
  let themes: PluginManifest["themes"];
  let fonts: PluginManifest["fonts"];
  if (record.themes != null || record.fonts != null) {
    if (!permissions?.includes("ui:themes")) {
      throw new PluginManifestError('manifest.themes/manifest.fonts require the "ui:themes" permission');
    }
    try {
      fonts = record.fonts != null ? validateFontContributions(record.fonts) : undefined;
      themes =
        record.themes != null
          ? validateThemeContributions(record.themes, new Set(fonts?.map((font) => font.id) ?? []))
          : undefined;
    } catch (error) {
      throw new PluginManifestError(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    id,
    name,
    version,
    schemaVersion: Number(schemaVersion),
    description: optionalString(record, "description"),
    author: optionalString(record, "author"),
    minAppVersion: optionalString(record, "minAppVersion"),
    requires,
    permissions,
    settingsAccess,
    networkAccess,
    main,
    settings,
    schedules,
    syncedCollections,
    modelChoices,
    blocks,
    services,
    themes,
    fonts,
    translations,
  };
}

const LOCALE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/**
 * `manifest.translations`: per-locale overrides of the manifest's display
 * strings. Keys a later host may add inside an entry are dropped, the same
 * way unknown top-level fields are, so a newer manifest still installs here.
 */
function validateManifestTranslations(
  raw: unknown,
  declared: { schedules: ReadonlySet<string>; modelChoices: ReadonlySet<string> },
): PluginManifest["translations"] {
  if (raw == null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new PluginManifestError("manifest.translations must be an object keyed by locale");
  }
  const text = (value: unknown, where: string): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.trim() === "") {
      throw new PluginManifestError(`manifest.translations.${where} must be a non-empty string`);
    }
    return value.trim();
  };
  const translations: NonNullable<PluginManifest["translations"]> = {};
  for (const [locale, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!LOCALE_TAG.test(locale)) {
      throw new PluginManifestError(`manifest.translations key "${locale}" is not a BCP-47 language tag`);
    }
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new PluginManifestError(`manifest.translations.${locale} must be an object`);
    }
    const fields = entry as Record<string, unknown>;
    const name = text(fields.name, `${locale}.name`);
    const description = text(fields.description, `${locale}.description`);
    // Labels keyed by the ids the manifest declares for that field.
    const labels = (field: "schedules" | "modelChoices", noun: string): Record<string, string> | undefined => {
      const value = fields[field];
      if (value === undefined) return undefined;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new PluginManifestError(`manifest.translations.${locale}.${field} must be an object`);
      }
      const result: Record<string, string> = {};
      for (const [id, label] of Object.entries(value as Record<string, unknown>)) {
        if (!declared[field].has(id)) {
          throw new PluginManifestError(`manifest.translations.${locale}.${field} names undeclared ${noun} "${id}"`);
        }
        const resolved = text(label, `${locale}.${field}.${id}`) as string;
        if (resolved.length > 256) {
          throw new PluginManifestError(`manifest.translations.${locale}.${field}.${id} exceeds 256 characters`);
        }
        result[id] = resolved;
      }
      return result;
    };
    const schedules = labels("schedules", "schedule");
    const modelChoices = labels("modelChoices", "model choice");
    translations[locale] = {
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      ...(schedules ? { schedules } : {}),
      ...(modelChoices ? { modelChoices } : {}),
    };
  }
  return translations;
}

export function parseManifestJson(text: string): PluginManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PluginManifestError("manifest.json is not valid JSON");
  }
  return validateManifest(parsed);
}
