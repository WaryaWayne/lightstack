import { CliUsageError, RouteTreeParseError } from "./errors.js";
import {
  dirname,
  relativePath,
  resolvePath,
} from "./path-utils.js";
import { normalizeRoutePath } from "./options.js";
import type {
  LightStackOptions,
  RoutePlan,
  RoutePlanRoute,
  SearchParamVariant,
  SkippedRoute,
} from "./types.js";

export const extractTanStackRoutePaths = (source: string): Array<string> => {
  const fromFileRoutesByTo = extractInterfaceKeys(source, "FileRoutesByTo");

  if (fromFileRoutesByTo.length > 0) {
    return uniqueRoutePaths(fromFileRoutesByTo);
  }

  const fromRouteTypesTo = extractRouteTypesUnion(source, "to");

  if (fromRouteTypesTo.length > 0) {
    return uniqueRoutePaths(fromRouteTypesTo);
  }

  const fromFullPath = [
    ...source.matchAll(/\bfullPath:\s*["']([^"']+)["']/g),
  ].map((match) => match[1] ?? "");

  if (fromFullPath.length > 0) {
    return uniqueRoutePaths(fromFullPath);
  }

  throw new RouteTreeParseError({
    message:
      "Unable to read routes from routeTree.gen.ts. Expected FileRoutesByTo, FileRouteTypes.to, or fullPath entries.",
  });
};

export const discoverRoutes = (
  routePaths: ReadonlyArray<string>,
  options: Pick<
    LightStackOptions,
    | "includeApi"
    | "includeAssets"
    | "only"
    | "routeParams"
    | "searchParamVariants"
  >,
): RoutePlan => {
  const included: Array<RoutePlanRoute> = [];
  const skipped: Array<SkippedRoute> = [];
  const seenRoutePaths = new Set<string>();
  const seenIncludedPaths = new Set<string>();
  const searchParamVariants = options.searchParamVariants ?? [];
  const matchedSearchVariantIndexes = new Set<number>();

  for (const routePath of routePaths.map(normalizeRoutePath)) {
    if (seenRoutePaths.has(routePath)) {
      continue;
    }
    seenRoutePaths.add(routePath);

    const name = routeName(routePath);

    if (!options.includeApi && isApiRoute(routePath)) {
      skipped.push({
        name,
        rawPath: routePath,
        reason: "api-route",
        hint: "Pass --include-api to run Lighthouse on API routes.",
      });
      continue;
    }

    if (!options.includeAssets && isAssetRoute(routePath)) {
      skipped.push({
        name,
        rawPath: routePath,
        reason: "asset-route",
        hint: "Pass --include-assets to run Lighthouse on asset-like routes.",
      });
      continue;
    }

    const materialized = materializeRoutePath(routePath, options.routeParams);

    if (materialized._tag === "Skipped") {
      skipped.push({
        name,
        rawPath: routePath,
        reason: materialized.reason,
        missingParams: materialized.missingParams,
        hint: `Pass ${materialized.missingParams
          .map((param) => `--route-param ${param}=value`)
          .join(" ")} to run Lighthouse on this dynamic route.`,
      });
      continue;
    }

    for (const materializedPath of materialized.paths) {
      const route = {
        name: routeName(materializedPath),
        rawPath: routePath,
        path: materializedPath,
      };

      addIncludedRoute(included, seenIncludedPaths, route);

      for (const [index, variant] of searchParamVariants.entries()) {
        if (!searchVariantMatchesRoute(variant, route)) {
          continue;
        }

        matchedSearchVariantIndexes.add(index);
        addIncludedRoute(included, seenIncludedPaths, {
          name: routeVariantName(route.name, variant.query),
          rawPath: route.rawPath,
          path: appendSearchParams(route.path, variant.query),
        });
      }
    }
  }

  const unmatchedSearchVariants = searchParamVariants.filter(
    (_variant, index) => !matchedSearchVariantIndexes.has(index),
  );

  if (unmatchedSearchVariants.length > 0) {
    throw new CliUsageError({
      message: `Search-param route did not match a route: ${unmatchedSearchVariants
        .map((variant) => variant.route)
        .join(", ")}`,
      searchParamVariants: unmatchedSearchVariants,
    });
  }

  return applyOnlyFilter({ included, skipped }, options.only);
};

export const extractRouteSourceFiles = (
  source: string,
  root: string,
  routeTreeFile: string,
): Map<string, string> => {
  const routeTreeDir = dirname(routeTreeFile);
  const imports = new Map(
    [
      ...source.matchAll(
        /import\s+{\s*Route\s+as\s+([A-Za-z0-9_$]+)\s*}\s+from\s+["']([^"']+)["']/g,
      ),
    ].map((match) => [match[1] ?? "", match[2] ?? ""] as const),
  );
  const routes = new Map<string, string>();
  const routeEntries = source.matchAll(
    /["']([^"']+)["']:\s*{[\s\S]*?preLoaderRoute:\s*typeof\s+([A-Za-z0-9_$]+);/g,
  );

  for (const match of routeEntries) {
    const routePath = normalizeRoutePath(match[1] ?? "");
    const importPath = imports.get(match[2] ?? "");

    if (importPath === undefined) {
      continue;
    }

    routes.set(
      routePath,
      relativePath(root, resolvePath(routeTreeDir, importPath)),
    );
  }

  return routes;
};

export const routeUrl = (baseUrl: string, routePath: string): string => {
  const relativePathValue =
    routePath === "/" ? "" : routePath.replace(/^\//, "");
  return new URL(relativePathValue, `${baseUrl}/`).toString();
};

export const routeName = (routePath: string): string => {
  const name = routePath
    .replace(/^\//, "")
    .replace(/\/$/, "")
    .replace(/\$/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

  return name.length === 0 ? "home" : name;
};

const applyOnlyFilter = (
  plan: { readonly included: Array<RoutePlanRoute>; readonly skipped: Array<SkippedRoute> },
  only: ReadonlyArray<string>,
): RoutePlan => {
  if (only.length === 0) {
    return plan;
  }

  const selected = new Set(only);
  const included = plan.included.filter((route) => routeMatches(route, selected));
  const skippedMatches = plan.skipped.filter((route) =>
    routeMatches(route, selected),
  );
  const matchedValues = new Set(
    [...included, ...skippedMatches].flatMap((route) => [
      route.name,
      route.path,
      route.rawPath,
    ]),
  );
  const missing = [...selected].filter((value) => !matchedValues.has(value));

  if (missing.length > 0) {
    throw new CliUsageError({
      message: `Unknown route in --only: ${missing.join(", ")}`,
      selected: [...selected],
    });
  }

  if (skippedMatches.length > 0) {
    throw new CliUsageError({
      message: `Selected route cannot run without more options: ${skippedMatches
        .map((route) => `${route.rawPath} (${route.hint})`)
        .join(", ")}`,
      selected: [...selected],
    });
  }

  return {
    included,
    skipped: plan.skipped,
  };
};

const addIncludedRoute = (
  routes: Array<RoutePlanRoute>,
  seenPaths: Set<string>,
  route: RoutePlanRoute,
): void => {
  if (seenPaths.has(route.path)) {
    return;
  }

  seenPaths.add(route.path);
  routes.push(route);
};

const appendSearchParams = (routePath: string, query: string): string =>
  query.length === 0 ? routePath : `${routePath}?${query}`;

const extractInterfaceKeys = (
  source: string,
  interfaceName: string,
): Array<string> => {
  const match = source.match(
    new RegExp(
      `(?:export\\s+)?interface\\s+${interfaceName}\\s*{([\\s\\S]*?)\\n}`,
    ),
  );

  if (match === null) {
    return [];
  }

  return [...(match[1] ?? "").matchAll(/^\s*["']([^"']+)["']\s*:/gm)].map(
    (entry) => entry[1] ?? "",
  );
};

const extractRouteTypesUnion = (
  source: string,
  propertyName: string,
): Array<string> => {
  const match = source.match(
    new RegExp(`\\b${propertyName}:\\s*((?:\\n\\s*\\|\\s*["'][^"']+["'])+)\\s*;`),
  );

  if (match === null) {
    return [];
  }

  return [...(match[1] ?? "").matchAll(/["']([^"']+)["']/g)].map(
    (entry) => entry[1] ?? "",
  );
};

const expandSegmentOptions = (
  segmentOptions: ReadonlyArray<ReadonlyArray<string>>,
): Array<Array<string>> =>
  segmentOptions.reduce<Array<Array<string>>>(
    (paths, options) =>
      paths.flatMap((pathSegments) =>
        options.map((option) => [...pathSegments, option]),
      ),
    [[]],
  );

const isApiRoute = (routePath: string): boolean =>
  routePath === "/api" || routePath.startsWith("/api/");

const isAssetRoute = (routePath: string): boolean => {
  const lastSegment = routePath.split("/").at(-1) ?? "";
  return /^[^/]+\.[^/]+$/.test(lastSegment);
};

const materializeRoutePath = (
  routePath: string,
  params: ReadonlyMap<string, ReadonlyArray<string>>,
):
  | {
      readonly _tag: "Skipped";
      readonly reason: "missing-route-param";
      readonly missingParams: ReadonlyArray<string>;
    }
  | { readonly _tag: "Routes"; readonly paths: ReadonlyArray<string> } => {
  const missingParams: Array<string> = [];
  const segmentOptions = routePath.split("/").map((segment) => {
    if (!segment.startsWith("$")) {
      return [segment];
    }

    const name = segment === "$" ? "splat" : segment.slice(1);
    const values = routeParamValues(params, name);

    if (values.length === 0) {
      missingParams.push(name);
      return [segment];
    }

    if (segment === "$") {
      return values.map((value) =>
        value
          .split("/")
          .filter(Boolean)
          .map((part) => encodeURIComponent(part))
          .join("/"),
      );
    }

    return values.map((value) => encodeURIComponent(value));
  });

  if (missingParams.length > 0) {
    return {
      _tag: "Skipped",
      reason: "missing-route-param",
      missingParams,
    };
  }

  return {
    _tag: "Routes",
    paths: expandSegmentOptions(segmentOptions).map((segments) =>
      normalizeRoutePath(segments.join("/")),
    ),
  };
};

const routeMatches = (
  route: RoutePlanRoute | SkippedRoute,
  selected: ReadonlySet<string>,
): boolean =>
  selected.has(route.name) ||
  selected.has(route.rawPath) ||
  (route.path !== undefined && selected.has(route.path));

const routeParamValues = (
  params: ReadonlyMap<string, ReadonlyArray<string>>,
  name: string,
): ReadonlyArray<string> => params.get(name) ?? [];

const routeVariantName = (routeNamePrefix: string, query: string): string =>
  routeName(
    `${routeNamePrefix}-${[...new URLSearchParams(query).entries()]
      .map(([key, value]) => `${key}-${value}`)
      .join("-")}`,
  );

const searchVariantMatchesRoute = (
  variant: SearchParamVariant,
  route: RoutePlanRoute,
): boolean =>
  variant.route === route.rawPath ||
  variant.route === route.path ||
  variant.route === normalizeRoutePath(route.name);

const uniqueRoutePaths = (paths: ReadonlyArray<string>): Array<string> => [
  ...new Set(paths.map(normalizeRoutePath)),
];
