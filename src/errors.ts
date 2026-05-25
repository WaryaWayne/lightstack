import { Schema } from "effect";

export class CliUsageError extends Schema.TaggedErrorClass<CliUsageError>()(
  "CliUsageError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
    selected: Schema.optional(Schema.Array(Schema.String)),
    skippedRoutes: Schema.optional(Schema.Unknown),
    searchParamVariants: Schema.optional(Schema.Unknown),
  },
) {}

export class RouteTreeNotFoundError extends Schema.TaggedErrorClass<RouteTreeNotFoundError>()(
  "RouteTreeNotFoundError",
  {
    message: Schema.String,
    candidates: Schema.optional(Schema.Array(Schema.String)),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export class RouteTreeParseError extends Schema.TaggedErrorClass<RouteTreeParseError>()(
  "RouteTreeParseError",
  {
    message: Schema.String,
    routeTreeFile: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export class LighthouseCliError extends Schema.TaggedErrorClass<LighthouseCliError>()(
  "LighthouseCliError",
  {
    message: Schema.String,
    route: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export class CommandExecutionError extends Schema.TaggedErrorClass<CommandExecutionError>()(
  "CommandExecutionError",
  {
    message: Schema.String,
    command: Schema.String,
    args: Schema.Array(Schema.String),
    code: Schema.NullOr(Schema.Number),
    stdout: Schema.String,
    stderr: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}
