import { Effect, Schema } from "effect";
import { LighthouseCliError } from "./errors.js";
import type { CleanedLighthouseReport } from "./types.js";

const LighthouseReportShapeSchema = Schema.Struct({
  audits: Schema.Record(Schema.String, Schema.Json),
  categories: Schema.Record(Schema.String, Schema.Json),
});

const omittedTopLevelFields = new Set([
  "categoryGroups",
  "configSettings",
  "entities",
  "environment",
  "fullPageScreenshot",
  "i18n",
  "timing",
  "timings",
]);

const omittedLowValueFields = new Set([
  "acronym",
  "boundingRect",
  "description",
  "headings",
  "lhId",
  "manualDescription",
  "numericUnit",
  "path",
]);

const omittedFieldNames = new Set([
  ...omittedTopLevelFields,
  ...omittedLowValueFields,
]);

const omittedAuditModes = new Set(["manual", "notApplicable"]);

const omit = Symbol("light-stack/omit-json-field");

export interface ParsedLighthouseReport {
  readonly original: Schema.JsonObject;
  readonly cleaned: CleanedLighthouseReport;
}

export const parseAndCleanLighthouseReport = Effect.fn(
  "LightStack.Lighthouse.parseAndCleanReport",
)(function* (
  rawReport: string,
  routePath: string,
) {
  const parsedReport = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Json),
  )(rawReport).pipe(
    Effect.mapError(
      (cause) =>
        new LighthouseCliError({
          message: `Unable to parse Lighthouse JSON for ${routePath}`,
          route: routePath,
          cause,
        }),
    ),
  );

  if (!isJsonObject(parsedReport)) {
    return yield* new LighthouseCliError({
      message: `Invalid Lighthouse JSON shape for ${routePath}`,
      route: routePath,
      cause: "Expected the report root to be a JSON object.",
    });
  }

  yield* Schema.decodeUnknownEffect(LighthouseReportShapeSchema)(parsedReport).pipe(
    Effect.mapError(
      (cause) =>
        new LighthouseCliError({
          message: `Invalid Lighthouse JSON shape for ${routePath}`,
          route: routePath,
          cause,
        }),
    ),
  );

  return {
    original: parsedReport,
    cleaned: cleanLighthouseReport(parsedReport),
  };
});

export const cleanLighthouseReport = (
  report: Schema.JsonObject,
): CleanedLighthouseReport => {
  const cleaned: Record<string, Schema.Json> = {};

  for (const [key, value] of Object.entries(report)) {
    if (omittedTopLevelFields.has(key)) {
      continue;
    }

    const nextValue =
      key === "audits" && isJsonObject(value)
        ? cleanAudits(value)
        : key === "categories" && isJsonObject(value)
          ? cleanCategories(value)
          : cleanJsonValue(value);

    if (nextValue !== omit) {
      cleaned[key] = nextValue;
    }
  }

  return cleaned;
};

export const lighthouseReportStringField = (
  report: Schema.JsonObject,
  field: string,
): string | undefined => {
  const value = report[field];
  return typeof value === "string" ? value : undefined;
};

const cleanAudits = (audits: Schema.JsonObject): Schema.JsonObject => {
  const cleaned: Record<string, Schema.Json> = {};

  for (const [id, audit] of Object.entries(audits)) {
    if (!isJsonObject(audit) || shouldOmitAudit(audit)) {
      continue;
    }

    const cleanedAudit = cleanJsonObject(audit);

    if (Object.keys(cleanedAudit).length > 0) {
      cleaned[id] = cleanedAudit;
    }
  }

  return cleaned;
};

const shouldOmitAudit = (audit: Schema.JsonObject): boolean =>
  audit.score === 1 ||
  (typeof audit.scoreDisplayMode === "string" &&
    omittedAuditModes.has(audit.scoreDisplayMode));

const cleanCategories = (categories: Schema.JsonObject): Schema.JsonObject => {
  const cleaned: Record<string, Schema.Json> = {};

  for (const [id, category] of Object.entries(categories)) {
    cleaned[id] = isJsonObject(category)
      ? cleanCategory(category)
      : category;
  }

  return cleaned;
};

const cleanCategory = (category: Schema.JsonObject): Schema.JsonObject => {
  const cleaned: Record<string, Schema.Json> = {};

  for (const [key, value] of Object.entries(category)) {
    if (omittedFieldNames.has(key) || isBase64Image(value)) {
      continue;
    }

    const nextValue =
      key === "auditRefs" && Array.isArray(value)
        ? cleanAuditRefs(value)
        : cleanJsonValue(value);

    if (nextValue !== omit) {
      cleaned[key] = nextValue;
    }
  }

  return cleaned;
};

const cleanAuditRefs = (
  auditRefs: ReadonlyArray<Schema.Json>,
): ReadonlyArray<Schema.Json> =>
  auditRefs
    .filter(
      (auditRef) => !isJsonObject(auditRef) || auditRef.weight !== 0,
    )
    .flatMap((auditRef) => {
      const cleaned = cleanJsonValue(auditRef);
      return cleaned === omit ? [] : [cleaned];
    });

const cleanJsonValue = (
  value: Schema.Json,
): Schema.Json | typeof omit => {
  if (isBase64Image(value)) {
    return omit;
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const cleaned = cleanJsonValue(item);
      return cleaned === omit ? [] : [cleaned];
    });
  }

  if (isJsonObject(value)) {
    return cleanJsonObject(value);
  }

  return value;
};

const cleanJsonObject = (value: Schema.JsonObject): Schema.JsonObject => {
  const cleaned: Record<string, Schema.Json> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (omittedFieldNames.has(key) || isBase64Image(entry)) {
      continue;
    }

    const cleanedEntry = cleanJsonValue(entry);

    if (cleanedEntry !== omit) {
      cleaned[key] = cleanedEntry;
    }
  }

  return cleaned;
};

const isBase64Image = (value: Schema.Json): boolean =>
  typeof value === "string" && value.startsWith("data:image");

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
