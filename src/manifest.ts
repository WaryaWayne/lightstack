import type {
  BuildRunManifestInput,
  ErrorRouteResult,
  OkRouteResult,
  RunManifest,
} from "./types.js";

export const buildRunManifest = (
  input: BuildRunManifestInput,
): RunManifest => {
  const okRoutes = input.results.filter(isOkRouteResult);
  const errorRoutes = input.results.filter(isErrorRouteResult);

  return {
    tool: input.tool,
    runId: input.runId,
    baseUrl: input.baseUrl,
    routeTreeFile: input.routeTreeFile,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    outputRoot: input.outputRoot,
    outputDir: input.outputDir,
    raw: input.raw ? "retained" : "disabled",
    lighthouseArgs: input.lighthouseArgs,
    summary: {
      plannedPages: input.plannedPages,
      auditedPages: input.results.length,
      okCount: okRoutes.length,
      errorCount: errorRoutes.length,
      skippedCount: input.skippedRoutes.length,
    },
    routes: input.results,
    skippedRoutes: input.skippedRoutes,
  };
};

const isOkRouteResult = (result: {
  readonly status: string;
}): result is OkRouteResult => result.status === "ok";

const isErrorRouteResult = (result: {
  readonly status: string;
}): result is ErrorRouteResult => result.status === "error";
