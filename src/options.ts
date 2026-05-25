import {
  defaultConcurrency,
  defaultOutputRoot,
  fastConcurrency,
} from "./constants.js";
import { CliUsageError } from "./errors.js";
import { resolvePath } from "./path-utils.js";
import type { LightStackOptions, SearchParamVariant } from "./types.js";

export type Environment = Record<string, string | undefined>;

export interface LightStackOptionsInput {
  readonly baseUrl?: string | undefined;
  readonly concurrency?: number | undefined;
  readonly defaultChromeFlags?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly env?: Environment | undefined;
  readonly failFast?: boolean | undefined;
  readonly fast?: boolean | undefined;
  readonly headless?: boolean | undefined;
  readonly includeApi?: boolean | undefined;
  readonly includeAssets?: boolean | undefined;
  readonly lighthouseArgs?: ReadonlyArray<string> | undefined;
  readonly list?: boolean | undefined;
  readonly only?: ReadonlyArray<string> | undefined;
  readonly outputRoot?: string | undefined;
  readonly raw?: boolean | undefined;
  readonly root?: string | undefined;
  readonly routeParamValues?: ReadonlyArray<string> | undefined;
  readonly routeTree?: string | undefined;
  readonly searchParamValues?: ReadonlyArray<string> | undefined;
}

export const makeLightStackOptions = (
  input: LightStackOptionsInput = {},
  env: Environment = process.env,
  cwd: string = process.cwd(),
): LightStackOptions => {
  const routeParams = parseRouteParamsEnv(env.LIGHT_STACK_ROUTE_PARAMS);
  const searchParamVariants = parseSearchParamVariantsEnv(
    env.LIGHT_STACK_SEARCH_PARAMS,
  );

  for (const param of input.routeParamValues ?? []) {
    addRouteParam(routeParams, param);
  }

  for (const variant of input.searchParamValues ?? []) {
    addSearchParamVariant(searchParamVariants, variant);
  }

  const envConcurrency = parseConcurrencyEnv(env.LIGHT_STACK_CONCURRENCY);
  const concurrency =
    input.fast === true
      ? Math.max(input.concurrency ?? envConcurrency, fastConcurrency)
      : input.concurrency ?? envConcurrency;

  return normalizeOptions({
    baseUrl: input.baseUrl ?? env.LIGHT_STACK_BASE_URL,
    continueOnError: input.failFast === true ? false : true,
    concurrency,
    defaultChromeFlags: defaultChromeFlags(input, env),
    dryRun: input.dryRun ?? false,
    env: { ...(input.env ?? env) },
    includeApi: input.includeApi ?? false,
    includeAssets: input.includeAssets ?? false,
    lighthouseArgs: input.lighthouseArgs ?? [],
    list: input.list ?? false,
    only: [
      ...splitList(env.LIGHT_STACK_ONLY),
      ...(input.only ?? []).flatMap(splitList),
    ],
    outputRoot: input.outputRoot ?? env.LIGHT_STACK_OUTPUT_DIR ?? defaultOutputRoot,
    raw: input.raw ?? parseBooleanEnv(env.LIGHT_STACK_RAW),
    root: input.root ?? env.LIGHT_STACK_ROOT ?? cwd,
    routeParams,
    routeTree: input.routeTree ?? env.LIGHT_STACK_ROUTE_TREE,
    searchParamVariants,
  });
};

const normalizeOptions = (
  options: Omit<LightStackOptions, "baseUrl" | "outputRoot" | "root"> & {
    readonly baseUrl: string | undefined;
    readonly outputRoot: string;
    readonly root: string;
  },
): LightStackOptions => {
  const root = resolvePath(options.root);

  return {
    ...options,
    baseUrl: normalizeBaseUrl(options.baseUrl ?? "http://localhost:3000"),
    concurrency: normalizeConcurrency(options.concurrency),
    outputRoot: resolvePath(root, options.outputRoot),
    root,
  };
};

const addRouteParam = (
  params: Map<string, Array<string>>,
  rawValue: string,
): void => {
  const separator = rawValue.indexOf("=");

  if (separator <= 0) {
    throw new CliUsageError({
      message: `Invalid --route-param value "${rawValue}". Use name=value.`,
    });
  }

  const key = rawValue.slice(0, separator);
  const values = params.get(key) ?? [];

  values.push(rawValue.slice(separator + 1));
  params.set(key, values);
};

const addSearchParamVariant = (
  variants: Array<SearchParamVariant>,
  rawValue: string,
): void => {
  variants.push(parseSearchParamVariant(rawValue));
};

export const parseSearchParamVariant = (
  rawValue: string,
): SearchParamVariant => {
  const questionIndex = rawValue.indexOf("?");
  const colonIndex = rawValue.indexOf(":");
  const route =
    questionIndex > 0
      ? rawValue.slice(0, questionIndex)
      : colonIndex > 0
        ? rawValue.slice(0, colonIndex)
        : undefined;
  const query =
    questionIndex > 0
      ? rawValue.slice(questionIndex + 1)
      : colonIndex > 0
        ? rawValue.slice(colonIndex + 1)
        : undefined;

  if (route === undefined || query === undefined || query.length === 0) {
    throw new CliUsageError({
      message: `Invalid --search-param value "${rawValue}". Use /route?key=value or /route:key=value.`,
    });
  }

  const searchParams = new URLSearchParams(query);

  if ([...searchParams.keys()].length === 0) {
    throw new CliUsageError({
      message: `Invalid --search-param query "${query}". Use key=value.`,
    });
  }

  return {
    route: normalizeRoutePath(route),
    query: searchParams.toString(),
  };
};

export const normalizeBaseUrl = (value: string): string => {
  try {
    return new URL(value).toString().replace(/\/$/, "");
  } catch (cause) {
    throw new CliUsageError({
      message: `Invalid --base-url "${value}"`,
      cause,
    });
  }
};

export const normalizeRoutePath = (routePath: string): string => {
  const withSlash = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return withSlash === "/" ? "/" : withSlash.replace(/\/+$/, "");
};

const splitList = (value: string | undefined): Array<string> =>
  value === undefined || value.trim().length === 0
    ? []
    : value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);

const parseBooleanEnv = (value: string | undefined): boolean =>
  value === "1" || value === "true" || value === "yes";

const parseRouteParamsEnv = (
  value: string | undefined,
): Map<string, Array<string>> => {
  const params = new Map<string, Array<string>>();

  for (const param of splitList(value)) {
    addRouteParam(params, param);
  }

  return params;
};

const parseSearchParamVariantsEnv = (
  value: string | undefined,
): Array<SearchParamVariant> => {
  const variants: Array<SearchParamVariant> = [];

  for (const variant of splitList(value)) {
    addSearchParamVariant(variants, variant);
  }

  return variants;
};

const parseConcurrencyValue = (
  value: string,
  optionName: string,
): number => {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new CliUsageError({
      message: `${optionName} must be a positive integer`,
    });
  }

  return parsed;
};

const defaultChromeFlags = (
  input: LightStackOptionsInput,
  env: Environment,
): string | undefined => {
  if (input.headless !== undefined) {
    return input.headless ? "--headless" : undefined;
  }

  return input.defaultChromeFlags ?? env.LIGHT_STACK_CHROME_FLAGS ?? "--headless";
};

const parseConcurrencyEnv = (value: string | undefined): number =>
  value === undefined || value.trim().length === 0
    ? defaultConcurrency
    : parseConcurrencyValue(value, "LIGHT_STACK_CONCURRENCY");

const normalizeConcurrency = (value: number): number =>
  Number.isInteger(value) && value > 0 ? value : defaultConcurrency;
