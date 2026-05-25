import type { Schema } from "effect";

export type RouteErrorKind = "browser-tool" | "app-http" | "network" | "unknown";

export interface SearchParamVariant {
  readonly route: string;
  readonly query: string;
}

export interface LightStackOptions {
  readonly baseUrl: string;
  readonly continueOnError: boolean;
  readonly concurrency: number;
  readonly defaultChromeFlags: string | undefined;
  readonly dryRun: boolean;
  readonly env: Record<string, string | undefined>;
  readonly includeApi: boolean;
  readonly includeAssets: boolean;
  readonly list: boolean;
  readonly lighthouseArgs: ReadonlyArray<string>;
  readonly only: ReadonlyArray<string>;
  readonly outputRoot: string;
  readonly raw: boolean;
  readonly root: string;
  readonly routeParams: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly routeTree: string | undefined;
  readonly searchParamVariants: ReadonlyArray<SearchParamVariant>;
}

export interface RoutePlanRoute {
  readonly name: string;
  readonly rawPath: string;
  readonly path: string;
}

export interface AuditableRoute extends RoutePlanRoute {
  readonly reportName: string;
  readonly sourceFile?: string | undefined;
}

export interface SkippedRoute {
  readonly name: string;
  readonly rawPath: string;
  readonly path?: string | undefined;
  readonly reason: string;
  readonly hint?: string | undefined;
  readonly missingParams?: ReadonlyArray<string> | undefined;
}

export interface RoutePlan {
  readonly included: ReadonlyArray<RoutePlanRoute>;
  readonly skipped: ReadonlyArray<SkippedRoute>;
}

export type CleanedLighthouseReport = Schema.JsonObject;

export interface OkRouteResult {
  readonly status: "ok";
  readonly name: string;
  readonly rawPath: string;
  readonly path: string;
  readonly sourceFile?: string | undefined;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly reportFile: string;
  readonly rawReportFile?: string | undefined;
  readonly durationMs: number;
}

export interface ErrorRouteResult {
  readonly status: "error";
  readonly name: string;
  readonly rawPath: string;
  readonly path: string;
  readonly sourceFile?: string | undefined;
  readonly requestedUrl: string;
  readonly errorFile: string;
  readonly errorKind: RouteErrorKind;
  readonly durationMs: number;
}

export type RouteResult = OkRouteResult | ErrorRouteResult;

export interface BuildRunManifestInput {
  readonly tool: string;
  readonly runId: string;
  readonly baseUrl: string;
  readonly routeTreeFile: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outputRoot: string;
  readonly outputDir: string;
  readonly raw: boolean;
  readonly lighthouseArgs: ReadonlyArray<string>;
  readonly plannedPages: number;
  readonly skippedRoutes: ReadonlyArray<SkippedRoute>;
  readonly results: ReadonlyArray<RouteResult>;
}

export interface RunManifest {
  readonly tool: string;
  readonly runId: string;
  readonly baseUrl: string;
  readonly routeTreeFile: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly outputRoot: string;
  readonly outputDir: string;
  readonly raw: "retained" | "disabled";
  readonly lighthouseArgs: ReadonlyArray<string>;
  readonly summary: {
    readonly plannedPages: number;
    readonly auditedPages: number;
    readonly okCount: number;
    readonly errorCount: number;
    readonly skippedCount: number;
  };
  readonly routes: ReadonlyArray<RouteResult>;
  readonly skippedRoutes: ReadonlyArray<SkippedRoute>;
}

export interface DryRunResult {
  readonly kind: "route-plan";
  readonly baseUrl: string;
  readonly dryRun: boolean;
  readonly routeCount: number;
  readonly routeTreeFile: string;
  readonly skippedRoutes: ReadonlyArray<SkippedRoute>;
}

export type LightStackResult = DryRunResult | RunManifest;
