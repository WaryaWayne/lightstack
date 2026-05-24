import { execFile } from "node:child_process";
import { readFileSync, promises as nodeFs } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Context, Data, Effect, Exit, Layer } from "effect";

const requireFromPackage = createRequire(import.meta.url);
const defaultOutputRoot = "agent-artifacts/lighthouse";
const managedVerbosityArgs = new Set(["--quiet", "--verbose"]);
const maxCommandBuffer = 1024 * 1024 * 20;

export class CliUsageError extends Data.TaggedError("CliUsageError") {}
export class RouteTreeNotFoundError extends Data.TaggedError("RouteTreeNotFoundError") {}
export class RouteTreeParseError extends Data.TaggedError("RouteTreeParseError") {}
export class FileSystemError extends Data.TaggedError("FileSystemError") {}
export class CommandExecutionError extends Data.TaggedError("CommandExecutionError") {}
export class LighthouseCliError extends Data.TaggedError("LighthouseCliError") {}

export const FileSystem = Context.Service("light-stack/FileSystem");
export const Terminal = Context.Service("light-stack/Terminal");
export const ChildProcess = Context.Service("light-stack/ChildProcess");
export const LighthouseCli = Context.Service("light-stack/LighthouseCli");
export const ProcessRuntime = Context.Service("light-stack/ProcessRuntime");

export const FileSystemLive = Layer.succeed(FileSystem, {
  access: (filePath) =>
    Effect.tryPromise({
      try: async () => {
        await nodeFs.access(filePath);
        return true;
      },
      catch: (cause) =>
        new FileSystemError({
          message: `Unable to access ${filePath}`,
          operation: "access",
          path: filePath,
          cause,
        }),
    }),
  exists: (filePath) =>
    Effect.tryPromise(async () => {
      try {
        await nodeFs.access(filePath);
        return true;
      } catch {
        return false;
      }
    }),
  mkdir: (dirPath) =>
    Effect.tryPromise({
      try: () => nodeFs.mkdir(dirPath, { recursive: true }),
      catch: (cause) =>
        new FileSystemError({
          message: `Unable to create directory ${dirPath}`,
          operation: "mkdir",
          path: dirPath,
          cause,
        }),
    }),
  removeFile: (filePath) =>
    Effect.tryPromise({
      try: () => nodeFs.rm(filePath, { force: true, recursive: true }),
      catch: (cause) =>
        new FileSystemError({
          message: `Unable to remove ${filePath}`,
          operation: "removeFile",
          path: filePath,
          cause,
        }),
    }),
  readFile: (filePath) =>
    Effect.tryPromise({
      try: () => nodeFs.readFile(filePath, "utf8"),
      catch: (cause) =>
        new FileSystemError({
          message: `Unable to read ${filePath}`,
          operation: "readFile",
          path: filePath,
          cause,
        }),
    }),
  writeFile: (filePath, contents) =>
    Effect.tryPromise({
      try: () => nodeFs.writeFile(filePath, contents),
      catch: (cause) =>
        new FileSystemError({
          message: `Unable to write ${filePath}`,
          operation: "writeFile",
          path: filePath,
          cause,
        }),
    }),
});

export const TerminalLive = Layer.succeed(Terminal, {
  error: (message) => Effect.sync(() => console.error(message)),
  log: (message) => Effect.sync(() => console.log(message)),
});

export const ChildProcessLive = Layer.succeed(ChildProcess, {
  execFile: (file, args, options = {}) =>
    Effect.tryPromise({
      try: (signal) =>
        new Promise((resolve, reject) => {
          const child = execFile(
            file,
            args,
            {
              cwd: options.cwd,
              env: options.env,
              maxBuffer: options.maxBuffer ?? maxCommandBuffer,
            },
            (error, stdout, stderr) => {
              if (error !== null) {
                reject(
                  new CommandExecutionError({
                    message: commandFailureMessage(file, args, error),
                    command: file,
                    args,
                    code: error.code ?? null,
                    signal: error.signal ?? null,
                    stdout: String(stdout ?? ""),
                    stderr: String(stderr ?? ""),
                    cause: error,
                  }),
                );
                return;
              }

              resolve({
                stdout: String(stdout ?? ""),
                stderr: String(stderr ?? ""),
              });
            },
          );

          signal.addEventListener(
            "abort",
            () => {
              child.kill("SIGTERM");
            },
            { once: true },
          );
        }),
      catch: (cause) =>
        cause?._tag === "CommandExecutionError"
          ? cause
          : new CommandExecutionError({
              message: `Command failed: ${file}`,
              command: file,
              args,
              code: null,
              signal: null,
              stdout: "",
              stderr: "",
              cause,
            }),
    }),
});

export const LighthouseCliLive = Layer.succeed(LighthouseCli, {
  resolve: Effect.fn("LightStack.LighthouseCli.resolve")(function* () {
    return yield* Effect.try({
      try: () => {
        const packageJsonPath = requireFromPackage.resolve(
          "lighthouse/package.json",
        );
        const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
        const bin =
          typeof packageJson.bin === "string"
            ? packageJson.bin
            : packageJson.bin?.lighthouse;

        if (typeof bin !== "string" || bin.length === 0) {
          throw new Error("The lighthouse package does not expose a CLI binary");
        }

        return path.resolve(path.dirname(packageJsonPath), bin);
      },
      catch: (cause) =>
        new LighthouseCliError({
          message:
            "Unable to resolve the Lighthouse CLI. Install this package with its dependencies.",
          cause,
        }),
    });
  }),
});

export const ProcessRuntimeLive = Layer.succeed(ProcessRuntime, {
  cwd: () => process.cwd(),
  env: () => process.env,
  execPath: () => process.execPath,
  setExitCode: (code) => Effect.sync(() => {
    process.exitCode = code;
  }),
});

export const LiveLayer = Layer.mergeAll(
  FileSystemLive,
  TerminalLive,
  ChildProcessLive,
  LighthouseCliLive,
  ProcessRuntimeLive,
);

export const parseCliArgs = (argv, env = process.env, cwd = process.cwd()) => {
  const options = {
    baseUrl: env.LIGHT_STACK_BASE_URL ?? env.LIGHTHOUSE_BASE_URL,
    continueOnError: true,
    defaultChromeFlags:
      env.LIGHT_STACK_CHROME_FLAGS ?? env.LIGHTHOUSE_CHROME_FLAGS ?? "--headless",
    dryRun: false,
    help: false,
    includeApi: false,
    includeAssets: false,
    list: false,
    only: splitList(env.LIGHT_STACK_ONLY),
    outputRoot:
      env.LIGHT_STACK_OUTPUT_DIR ?? env.LIGHTHOUSE_OUTPUT_DIR ?? defaultOutputRoot,
    raw: parseBooleanEnv(env.LIGHT_STACK_RAW),
    routeParams: parseRouteParamsEnv(env.LIGHT_STACK_ROUTE_PARAMS),
    searchParamVariants: parseSearchParamVariantsEnv(
      env.LIGHT_STACK_SEARCH_PARAMS,
    ),
    routeTree: env.LIGHT_STACK_ROUTE_TREE,
    root: env.LIGHT_STACK_ROOT ?? cwd,
    version: false,
  };
  const lighthouseArgs = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--" && index === 0) {
      continue;
    }

    if (arg === "--") {
      lighthouseArgs.push(...argv.slice(index + 1));
      break;
    }

    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }

    if (arg === "--version") {
      options.version = true;
      continue;
    }

    if (arg === "--base-url") {
      options.baseUrl = requireArgValue(argv, (index += 1), arg);
      continue;
    }

    if (arg.startsWith("--base-url=")) {
      options.baseUrl = arg.slice("--base-url=".length);
      continue;
    }

    if (arg === "--root" || arg === "--cwd") {
      options.root = requireArgValue(argv, (index += 1), arg);
      continue;
    }

    if (arg.startsWith("--root=")) {
      options.root = arg.slice("--root=".length);
      continue;
    }

    if (arg.startsWith("--cwd=")) {
      options.root = arg.slice("--cwd=".length);
      continue;
    }

    if (arg === "--route-tree") {
      options.routeTree = requireArgValue(argv, (index += 1), arg);
      continue;
    }

    if (arg.startsWith("--route-tree=")) {
      options.routeTree = arg.slice("--route-tree=".length);
      continue;
    }

    if (arg === "--output-dir") {
      options.outputRoot = requireArgValue(argv, (index += 1), arg);
      continue;
    }

    if (arg.startsWith("--output-dir=")) {
      options.outputRoot = arg.slice("--output-dir=".length);
      continue;
    }

    if (arg === "--raw") {
      options.raw = true;
      continue;
    }

    if (arg === "--no-raw") {
      options.raw = false;
      continue;
    }

    if (arg === "--only") {
      options.only.push(...splitList(requireArgValue(argv, (index += 1), arg)));
      continue;
    }

    if (arg.startsWith("--only=")) {
      options.only.push(...splitList(arg.slice("--only=".length)));
      continue;
    }

    if (arg === "--route-param") {
      addRouteParam(options.routeParams, requireArgValue(argv, (index += 1), arg));
      continue;
    }

    if (arg.startsWith("--route-param=")) {
      addRouteParam(options.routeParams, arg.slice("--route-param=".length));
      continue;
    }

    if (
      arg === "--search-param" ||
      arg === "--url-param" ||
      arg === "--query-param"
    ) {
      addSearchParamVariant(
        options.searchParamVariants,
        requireArgValue(argv, (index += 1), arg),
      );
      continue;
    }

    if (
      arg.startsWith("--search-param=") ||
      arg.startsWith("--url-param=") ||
      arg.startsWith("--query-param=")
    ) {
      addSearchParamVariant(options.searchParamVariants, arg.slice(arg.indexOf("=") + 1));
      continue;
    }

    if (arg === "--include-api") {
      options.includeApi = true;
      continue;
    }

    if (arg === "--include-assets") {
      options.includeAssets = true;
      continue;
    }

    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }

    if (arg === "--list") {
      options.list = true;
      continue;
    }

    if (arg === "--fail-fast") {
      options.continueOnError = false;
      continue;
    }

    if (arg === "--continue-on-error") {
      options.continueOnError = true;
      continue;
    }

    if (arg === "--headless") {
      options.defaultChromeFlags = "--headless";
      continue;
    }

    if (arg.startsWith("--headless=")) {
      options.defaultChromeFlags = `--headless=${arg.slice("--headless=".length)}`;
      continue;
    }

    if (arg === "--no-headless") {
      options.defaultChromeFlags = undefined;
      continue;
    }

    if (
      options.baseUrl === undefined &&
      index === 0 &&
      !arg.startsWith("-") &&
      URL.canParse(arg)
    ) {
      options.baseUrl = arg;
      continue;
    }

    lighthouseArgs.push(arg);
  }

  return {
    ...options,
    baseUrl: normalizeBaseUrl(options.baseUrl ?? "http://localhost:3000"),
    lighthouseArgs,
    outputRoot: path.resolve(options.root, options.outputRoot),
    root: path.resolve(options.root),
  };
};

export const printHelp = () => `Run Lighthouse against every page route in a TanStack route tree.

Usage:
  pnpm exec light-stack --base-url=http://127.0.0.1:3000
  bunx light-stack --base-url=https://example.com --preset=desktop
  npx light-stack --base-url=http://localhost:3000 --only=/,/checkout

Project options:
  --base-url <url>         Site origin to audit. Defaults to http://localhost:3000.
  --root <dir>             Project root. Defaults to the current working directory.
  --route-tree <file>      TanStack generated tree. Defaults to src/routeTree.gen.ts.
  --output-dir <dir>       Report root. Defaults to agent-artifacts/lighthouse.
  --raw                    Keep full Lighthouse JSON under raw/.
  --only <list>            Comma-separated route names or paths to audit.
  --route-param k=v        Materialize dynamic routes. Repeat for multiple values.
  --search-param r?k=v     Add a query-string variant for a route.
  --include-api            Include /api routes from the generated tree.
  --include-assets         Include asset-like routes such as .tsv or .xml.
  --dry-run                Print the route plan without launching Lighthouse.
  --list                   Print route paths without launching Lighthouse.
  --fail-fast              Stop after the first Lighthouse failure.
  --headless[=mode]        Shorthand for Lighthouse --chrome-flags=--headless[=mode].
  --no-headless            Do not add default Chrome headless flags.

Everything else is passed through to Lighthouse. Use -- before Lighthouse args
when you want to make that boundary explicit.
`;

export const findRouteTree = Effect.fn("LightStack.RouteTree.find")(function* (
  options,
) {
  const fs = yield* FileSystem;
  const candidates =
    options.routeTree === undefined
      ? [
          path.join(options.root, "src", "routeTree.gen.ts"),
          path.join(options.root, "src", "routeTree.gen.tsx"),
        ]
      : [path.resolve(options.root, options.routeTree)];

  for (const candidate of candidates) {
    if (yield* fs.exists(candidate)) {
      return candidate;
    }
  }

  return yield* new RouteTreeNotFoundError({
    message: `Unable to find TanStack route tree. Checked: ${candidates.join(", ")}`,
    candidates,
  });
});

export const extractTanStackRoutePaths = (source) => {
  const fromFileRoutesByTo = extractInterfaceKeys(source, "FileRoutesByTo");

  if (fromFileRoutesByTo.length > 0) {
    return uniqueRoutePaths(fromFileRoutesByTo);
  }

  const fromRouteTypesTo = extractRouteTypesUnion(source, "to");

  if (fromRouteTypesTo.length > 0) {
    return uniqueRoutePaths(fromRouteTypesTo);
  }

  const fromFullPath = [...source.matchAll(/\bfullPath:\s*["']([^"']+)["']/g)].map(
    (match) => match[1],
  );

  if (fromFullPath.length > 0) {
    return uniqueRoutePaths(fromFullPath);
  }

  throw new RouteTreeParseError({
    message:
      "Unable to read routes from routeTree.gen.ts. Expected FileRoutesByTo, FileRouteTypes.to, or fullPath entries.",
  });
};

export const discoverRoutes = (routePaths, options) => {
  const included = [];
  const skipped = [];
  const seenRoutePaths = new Set();
  const seenIncludedPaths = new Set();
  const searchParamVariants = options.searchParamVariants ?? [];
  const matchedSearchVariantIndexes = new Set();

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
        hint: "Pass --include-api to audit API routes.",
      });
      continue;
    }

    if (!options.includeAssets && isAssetRoute(routePath)) {
      skipped.push({
        name,
        rawPath: routePath,
        reason: "asset-route",
        hint: "Pass --include-assets to audit asset-like routes.",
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
          .join(" ")} to audit this dynamic route.`,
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

export const runLightStack = Effect.fn("LightStack.run")(function* (options) {
  const fs = yield* FileSystem;
  const terminal = yield* Terminal;
  const runtime = yield* ProcessRuntime;
  const lighthouseCli = yield* LighthouseCli;
  const routeTreeFile = yield* findRouteTree(options);
  const routeTreeSource = yield* fs.readFile(routeTreeFile);
  const routePaths = yield* Effect.try({
    try: () => extractTanStackRoutePaths(routeTreeSource),
    catch: (cause) =>
      cause?._tag === "RouteTreeParseError"
        ? cause
        : new RouteTreeParseError({
            message: `Unable to parse routes from ${routeTreeFile}`,
            routeTreeFile,
            cause,
          }),
  });
  const plan = yield* Effect.try({
    try: () => discoverRoutes(routePaths, options),
    catch: (cause) =>
      cause?._tag === "CliUsageError"
        ? cause
        : new CliUsageError({
            message: "Unable to build Lighthouse route plan",
            cause,
          }),
  });

  if (options.list || options.dryRun) {
    for (const route of plan.included) {
      yield* terminal.log(route.path);
    }

    if (plan.skipped.length > 0 && options.dryRun) {
      yield* terminal.log("");
      yield* terminal.log("Skipped routes:");
      for (const route of plan.skipped) {
        yield* terminal.log(`  ${route.rawPath} (${route.reason})`);
      }
    }

    return {
      baseUrl: options.baseUrl,
      dryRun: options.dryRun,
      routeCount: plan.included.length,
      routeTreeFile,
      skippedRoutes: plan.skipped,
    };
  }

  if (plan.included.length === 0) {
    return yield* new CliUsageError({
      message: "No auditable routes found in the TanStack route tree.",
      skippedRoutes: plan.skipped,
    });
  }

  const runStartedAt = new Date();
  const runId = timestampForPath(runStartedAt);
  const outputDir = path.join(options.outputRoot, runId);
  const rawDir = path.join(outputDir, "raw");
  const tempDir = path.join(outputDir, ".tmp");
  const cliPath = yield* lighthouseCli.resolve();
  const routeSourceFiles = extractRouteSourceFiles(
    routeTreeSource,
    options.root,
    path.dirname(routeTreeFile),
  );

  yield* fs.mkdir(outputDir);
  yield* fs.mkdir(options.raw ? rawDir : tempDir);
  yield* terminal.log(`Writing Lighthouse summaries to ${path.relative(options.root, outputDir)}`);
  yield* terminal.log(
    `Auditing ${plan.included.length} route(s) from ${options.baseUrl}`,
  );

  const results = [];

  for (const route of plan.included) {
    const result = yield* runRoute({
      cliPath,
      outputDir,
      options,
      rawDir,
      route: {
        ...route,
        sourceFile: routeSourceFiles.get(route.rawPath),
      },
      tempDir,
      runtime,
    });
    results.push(result);

    if (result.status === "error" && !options.continueOnError) {
      break;
    }
  }

  if (!options.raw) {
    yield* fs.removeFile(tempDir);
  }

  const summary = buildRunSummary({
    tool: "light-stack",
    lighthouseArgs: options.lighthouseArgs,
    runId,
    baseUrl: options.baseUrl,
    raw: options.raw,
    routeTreeFile: path.relative(options.root, routeTreeFile),
    startedAt: runStartedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    outputRoot: path.relative(options.root, options.outputRoot),
    outputDir: path.relative(options.root, outputDir),
    plannedPages: plan.included.length,
    skippedRoutes: plan.skipped,
    results,
  });

  yield* fs.writeFile(
    path.join(outputDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  yield* fs.writeFile(
    path.join(outputDir, "summary.md"),
    summaryMarkdown(summary),
  );
  yield* fs.writeFile(
    path.join(options.outputRoot, "latest-summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  yield* fs.writeFile(
    path.join(options.outputRoot, "latest-summary.md"),
    summaryMarkdown(summary),
  );
  yield* terminal.log(
    `Lighthouse summary: ${path.relative(options.root, outputDir)}/summary.md`,
  );

  return summary;
});

export const runCliEffect = (argv = process.argv.slice(2)) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal;
    const runtime = yield* ProcessRuntime;
    const options = yield* Effect.try({
      try: () => parseCliArgs(argv, runtime.env(), runtime.cwd()),
      catch: (cause) =>
        cause?._tag === "CliUsageError"
          ? cause
          : new CliUsageError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
    });

    if (options.help) {
      yield* terminal.log(printHelp());
      return 0;
    }

    if (options.version) {
      yield* terminal.log(readPackageVersion());
      return 0;
    }

    const summary = yield* runLightStack(options);
    return (summary.summary?.errorCount ?? 0) > 0 ? 1 : 0;
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const terminal = yield* Terminal;
        yield* terminal.error(formatError(error));
        return 1;
      }),
    ),
  );

export const runCli = (argv = process.argv.slice(2)) =>
  Effect.runPromise(runCliEffect(argv).pipe(Effect.provide(LiveLayer)))
    .then((exitCode) => {
      process.exitCode = exitCode;
      return exitCode;
    })
    .catch((error) => {
      console.error(formatError(error));
      process.exitCode = 1;
      return 1;
    });

const runRoute = Effect.fn("LightStack.Lighthouse.runRoute")(function* ({
  cliPath,
  outputDir,
  options,
  rawDir,
  route,
  tempDir,
  runtime,
}) {
  const fs = yield* FileSystem;
  const childProcess = yield* ChildProcess;
  const terminal = yield* Terminal;
  const url = routeUrl(options.baseUrl, route.path);
  const rawFile = path.join(rawDir, `${route.name}.json`);
  const tempFile = path.join(tempDir, `${route.name}.json`);
  const outputFile = options.raw ? rawFile : tempFile;
  const startedAt = Date.now();
  const lighthouseArgs = buildLighthouseArgs({
    defaultChromeFlags: options.defaultChromeFlags,
    outputFile,
    passthroughArgs: options.lighthouseArgs,
    url,
  });

  yield* terminal.log(`Running Lighthouse: ${url}`);

  const exit = yield* Effect.exit(
    childProcess.execFile(runtime.execPath(), [cliPath, ...lighthouseArgs], {
      cwd: options.root,
      env: runtime.env(),
      maxBuffer: maxCommandBuffer,
    }),
  );

  if (Exit.isSuccess(exit)) {
    const rawReport = yield* fs.readFile(outputFile);
    const lhr = yield* Effect.try({
      try: () => JSON.parse(rawReport),
      catch: (cause) =>
        new LighthouseCliError({
          message: `Unable to parse Lighthouse JSON for ${route.path}`,
          route: route.path,
          cause,
        }),
    });
    const routeSummary = summarizeLhr({
      durationMs: Date.now() - startedAt,
      lhr,
      outputFile: options.raw
        ? path.relative(options.outputRoot, outputFile)
        : undefined,
      route,
      url,
    });

    if (!options.raw) {
      yield* fs.removeFile(outputFile);
    }

    return {
      status: "ok",
      ...routeSummary,
    };
  }

  const error = firstFailure(exit);
  const errorFile = path.join(outputDir, `${route.name}.error.txt`);

  yield* fs.writeFile(errorFile, commandErrorText(error));
  yield* terminal.error(`Lighthouse failed for ${url}`);

  return {
    name: route.name,
    rawPath: route.rawPath,
    path: route.path,
    url,
    status: "error",
    errorFile: path.relative(options.outputRoot, errorFile),
    durationMs: Date.now() - startedAt,
  };
});

export const buildLighthouseArgs = ({
  defaultChromeFlags,
  outputFile,
  passthroughArgs,
  url,
}) => {
  const safePassthroughArgs = stripManagedLighthouseOutputArgs(passthroughArgs);
  const args = [url];

  args.push("--output=json");
  args.push(`--output-path=${outputFile}`);

  if (
    defaultChromeFlags !== undefined &&
    !hasOption(safePassthroughArgs, new Set(["--chrome-flags"]), "--chrome-flags")
  ) {
    args.push(`--chrome-flags=${defaultChromeFlags}`);
  }

  if (
    !hasAnyOption(safePassthroughArgs, managedVerbosityArgs) &&
    !safePassthroughArgs.includes("--quiet")
  ) {
    args.push("--quiet");
  }

  args.push(...safePassthroughArgs);
  return args;
};

export const summarizeLhr = ({ durationMs, lhr, outputFile, route, url }) => {
  const audits = lhr.audits ?? {};
  const metrics = {
    lcpMs: integerMetric(audits["largest-contentful-paint"]?.numericValue),
    tbtMs: integerMetric(audits["total-blocking-time"]?.numericValue),
    cls: decimalMetric(audits["cumulative-layout-shift"]?.numericValue, 3),
    transferKB: integerMetric(bytesToKB(audits["total-byte-weight"]?.numericValue)),
    redirectMs: integerMetric(audits.redirects?.numericValue),
  };
  const routeSummary = {
    name: route.name,
    rawPath: route.rawPath,
    path: route.path,
    sourceFile: route.sourceFile,
    requestedUrl: lhr.requestedUrl ?? url,
    finalUrl: lhr.finalDisplayedUrl ?? lhr.finalUrl ?? url,
    status: "ok",
    scores: {
      perf: categoryScore(lhr.categories?.performance),
      a11y: categoryScore(lhr.categories?.accessibility),
      bp: categoryScore(lhr.categories?.["best-practices"]),
      seo: categoryScore(lhr.categories?.seo),
    },
    metrics,
    durationMs: integerMetric(durationMs),
    rawOutputFile: outputFile,
  };

  return {
    ...routeSummary,
    issues: routeIssues(lhr, routeSummary),
  };
};

export const buildRunSummary = ({
  baseUrl,
  finishedAt,
  lighthouseArgs,
  outputDir,
  outputRoot,
  plannedPages,
  raw,
  results,
  routeTreeFile,
  runId,
  skippedRoutes,
  startedAt,
  tool,
}) => {
  const routes = results.filter((result) => result.status === "ok");
  const errors = results.filter((result) => result.status === "error");
  const priorities = groupPriorities(routes.flatMap((route) => route.issues));
  const worstPerfRoute = routes
    .filter((route) => typeof route.scores.perf === "number")
    .sort((left, right) => left.scores.perf - right.scores.perf)
    .at(0);

  return {
    tool,
    runId,
    baseUrl,
    routeTreeFile,
    startedAt,
    finishedAt,
    outputRoot,
    outputDir,
    raw: raw ? "retained" : "disabled",
    lighthouseArgs,
    summary: {
      plannedPages,
      auditedPages: results.length,
      okCount: routes.length,
      errorCount: errors.length,
      skippedCount: skippedRoutes.length,
      worstPerf: worstPerfRoute?.path,
      priorityCount: priorities.length,
    },
    priorities,
    routes: routes.map((route) => omitUndefined({
      path: route.path,
      rawPath: route.rawPath,
      sourceFile: route.sourceFile,
      requestedUrl: route.requestedUrl,
      finalUrl: route.finalUrl,
      scores: route.scores,
      metrics: route.metrics,
      durationMs: route.durationMs,
      rawOutputFile: route.rawOutputFile,
    })),
    errors,
    skippedRoutes,
  };
};

export const summaryMarkdown = (summary) => {
  const lines = [
    `# Lighthouse Summary ${summary.runId}`,
    "",
    `Base URL: ${summary.baseUrl}`,
    `Pages: ${summary.summary.okCount}/${summary.summary.plannedPages} ok, ${summary.summary.errorCount} errors, ${summary.summary.skippedCount} skipped`,
    `Raw Lighthouse JSON: ${summary.raw}`,
  ];

  if (summary.summary.worstPerf !== undefined) {
    lines.push(`Worst performance route: ${summary.summary.worstPerf}`);
  }

  lines.push("", "## Priorities");

  if (summary.priorities.length === 0) {
    lines.push("", "No budget-relevant or failing audits found.");
  } else {
    for (const priority of summary.priorities.slice(0, 20)) {
      lines.push(
        "",
        `### ${priority.severity.toUpperCase()} ${priority.id}`,
        "",
        priority.title,
        "",
        `Classification: ${priority.classification}`,
        `Fingerprint: ${priority.fingerprint}`,
        `Pages: ${priority.pages.join(", ")}`,
      );

      if (priority.evidence.length > 0) {
        lines.push("Evidence:");
        for (const item of priority.evidence) {
          lines.push(`- ${item}`);
        }
      }

      lines.push(`Fix: ${priority.fix}`);
    }
  }

  lines.push("", "## Routes", "", "| Route | Perf | A11y | BP | SEO | LCP | TBT | KB |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");

  for (const route of summary.routes) {
    lines.push(
      `| ${route.path} | ${displayValue(route.scores.perf)} | ${displayValue(route.scores.a11y)} | ${displayValue(route.scores.bp)} | ${displayValue(route.scores.seo)} | ${displayValue(route.metrics.lcpMs)} | ${displayValue(route.metrics.tbtMs)} | ${displayValue(route.metrics.transferKB)} |`,
    );
  }

  if (summary.errors.length > 0) {
    lines.push("", "## Errors");
    for (const error of summary.errors) {
      lines.push(`- ${error.path}: ${error.errorFile ?? "Lighthouse failed"}`);
    }
  }

  return `${lines.join("\n")}\n`;
};

const applyOnlyFilter = (plan, only) => {
  if (only.length === 0) {
    return plan;
  }

  const selected = new Set(only);
  const included = plan.included.filter((route) => routeMatches(route, selected));
  const skippedMatches = plan.skipped.filter((route) => routeMatches(route, selected));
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
      message: `Selected route is not auditable without more options: ${skippedMatches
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

const addIncludedRoute = (routes, seenPaths, route) => {
  if (seenPaths.has(route.path)) {
    return;
  }

  seenPaths.add(route.path);
  routes.push(route);
};

const addRouteParam = (params, rawValue) => {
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

const addSearchParamVariant = (variants, rawValue) => {
  variants.push(parseSearchParamVariant(rawValue));
};

const appendSearchParams = (routePath, query) =>
  query.length === 0 ? routePath : `${routePath}?${query}`;

const budgetIssue = ({
  actual,
  classification = "actionable",
  fix,
  id,
  limit,
  route,
  severity,
  title,
  unit,
  direction = "max",
}) =>
  actual === undefined ||
  (direction === "max" ? actual <= limit : actual >= limit)
    ? undefined
    : {
        id,
        title,
        severity,
        classification,
        fingerprint: `${id}:${route.path}`,
        pages: [route.path],
        evidence: [
          direction === "max"
            ? `${metricLabel(actual, unit)} over ${metricLabel(limit, unit)}`
            : `${metricLabel(actual, unit)} below ${metricLabel(limit, unit)}`,
        ],
        fix,
      };

const bytesToKB = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value / 1024 : undefined;

const categoryScore = (category) =>
  typeof category?.score === "number" ? Math.round(category.score * 100) : undefined;

const commandErrorText = (error) => {
  if (error?._tag === "CommandExecutionError") {
    return [
      error.message,
      error.stdout === "" ? undefined : error.stdout,
      error.stderr === "" ? undefined : error.stderr,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  return formatError(error);
};

const commandFailureMessage = (file, args, error) => {
  const rendered = [file, ...args].join(" ");
  const status =
    error.signal === null || error.signal === undefined
      ? `exit code ${error.code ?? "unknown"}`
      : `signal ${error.signal}`;

  return `Command failed with ${status}: ${rendered}`;
};

const extractInterfaceKeys = (source, interfaceName) => {
  const match = source.match(
    new RegExp(`(?:export\\s+)?interface\\s+${interfaceName}\\s*{([\\s\\S]*?)\\n}`),
  );

  if (match === null) {
    return [];
  }

  return [...match[1].matchAll(/^\s*["']([^"']+)["']\s*:/gm)].map(
    (entry) => entry[1],
  );
};

const extractRouteSourceFiles = (source, root, routeTreeDir) => {
  const imports = new Map(
    [...source.matchAll(/import\s+{\s*Route\s+as\s+([A-Za-z0-9_$]+)\s*}\s+from\s+["']([^"']+)["']/g)].map(
      (match) => [match[1], match[2]],
    ),
  );
  const routes = new Map();
  const routeEntries = source.matchAll(
    /["']([^"']+)["']:\s*{[\s\S]*?preLoaderRoute:\s*typeof\s+([A-Za-z0-9_$]+);/g,
  );

  for (const match of routeEntries) {
    const routePath = normalizeRoutePath(match[1]);
    const importPath = imports.get(match[2]);

    if (importPath === undefined) {
      continue;
    }

    routes.set(
      routePath,
      path.relative(root, path.resolve(routeTreeDir, importPath)),
    );
  }

  return routes;
};

const extractRouteTypesUnion = (source, propertyName) => {
  const match = source.match(
    new RegExp(`\\b${propertyName}:\\s*((?:\\n\\s*\\|\\s*["'][^"']+["'])+)\\s*;`),
  );

  if (match === null) {
    return [];
  }

  return [...match[1].matchAll(/["']([^"']+)["']/g)].map((entry) => entry[1]);
};

const expandSegmentOptions = (segmentOptions) =>
  segmentOptions.reduce(
    (paths, options) =>
      paths.flatMap((pathSegments) =>
        options.map((option) => [...pathSegments, option]),
      ),
    [[]],
  );

const firstFailure = (exit) => {
  const failure = exit.cause?.failures?.[0];
  return failure?.error ?? failure ?? exit.cause ?? exit;
};

const displayValue = (value) => value ?? "-";

const evidenceFromAudit = (audit) => {
  const items = Array.isArray(audit.details?.items) ? audit.details.items : [];
  const evidence = [];

  for (const item of items) {
    const rendered = evidenceString(item);

    if (rendered !== undefined && !evidence.includes(rendered)) {
      evidence.push(rendered);
    }

    if (evidence.length >= 3) {
      break;
    }
  }

  if (evidence.length === 0 && audit.displayValue !== undefined) {
    evidence.push(truncateText(String(audit.displayValue)));
  }

  return evidence;
};

const evidenceKey = (audit) => {
  const item = Array.isArray(audit.details?.items) ? audit.details.items[0] : undefined;

  if (item === undefined) {
    return undefined;
  }

  return item.url ?? item.request?.url ?? item.source?.url ?? item.node?.selector ?? item.node?.snippet;
};

const evidenceString = (item) => {
  const asset = item.url ?? item.request?.url ?? item.source?.url;
  const node = item.node?.selector ?? item.node?.snippet;
  const wastedBytes = bytesToKB(item.wastedBytes ?? item.totalBytes ?? item.transferSize);
  const wastedMs = item.wastedMs;
  const parts = [
    asset,
    node,
    wastedBytes === undefined ? undefined : `${Math.round(wastedBytes)}KB`,
    typeof wastedMs === "number" ? `${Math.round(wastedMs)}ms` : undefined,
  ].filter(Boolean);

  return parts.length === 0 ? undefined : truncateText(parts.join(" "));
};

const groupPriorities = (issues) => {
  const grouped = new Map();

  for (const issue of issues) {
    const existing = grouped.get(issue.fingerprint);

    if (existing === undefined) {
      grouped.set(issue.fingerprint, {
        id: issue.id,
        title: issue.title,
        severity: issue.severity,
        classification: issue.classification,
        fingerprint: issue.fingerprint,
        pages: [...issue.pages],
        evidence: [...issue.evidence],
        fix: issue.fix,
      });
      continue;
    }

    existing.severity = higherSeverity(existing.severity, issue.severity);
    existing.pages = [...new Set([...existing.pages, ...issue.pages])];
    existing.evidence = [...new Set([...existing.evidence, ...issue.evidence])].slice(0, 3);
  }

  return [...grouped.values()].sort(
    (left, right) =>
      severityRank(right.severity) - severityRank(left.severity) ||
      right.pages.length - left.pages.length ||
      left.id.localeCompare(right.id),
  );
};

const formatError = (error) => {
  if (error?._tag === "CliUsageError") {
    return `light-stack: ${error.message}`;
  }

  if (error?._tag === "RouteTreeNotFoundError") {
    return `light-stack: ${error.message}`;
  }

  if (error?._tag === "RouteTreeParseError") {
    return `light-stack: ${error.message}`;
  }

  if (error?._tag === "FileSystemError") {
    return `light-stack: ${error.message}`;
  }

  if (error?._tag === "LighthouseCliError") {
    return `light-stack: ${error.message}`;
  }

  if (error?._tag === "CommandExecutionError") {
    return commandErrorText(error);
  }

  return error instanceof Error ? error.stack ?? error.message : String(error);
};

const hasAnyOption = (args, names) =>
  [...names].some((name) => hasOption(args, names, name));

const hasOption = (args, _knownNames, name) =>
  args.some((arg) => arg === name || arg.startsWith(`${name}=`));

const higherSeverity = (left, right) =>
  severityRank(left) >= severityRank(right) ? left : right;

const integerMetric = (value) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;

const isApiRoute = (routePath) =>
  routePath === "/api" || routePath.startsWith("/api/");

const isAssetRoute = (routePath) => {
  const lastSegment = routePath.split("/").at(-1) ?? "";
  return /^[^/]+\.[^/]+$/.test(lastSegment);
};

const materializeRoutePath = (routePath, params) => {
  const missingParams = [];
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

const metricLabel = (value, unit) => `${Math.round(value)}${unit}`;

const decimalMetric = (value, digits) =>
  typeof value === "number" && Number.isFinite(value)
    ? Number(value.toFixed(digits))
    : undefined;

const omitUndefined = (value) =>
  Object.fromEntries(
    Object.entries(value).filter((entry) => entry[1] !== undefined),
  );

const parseSearchParamVariant = (rawValue) => {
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

const normalizeBaseUrl = (value) => {
  try {
    return new URL(value).toString().replace(/\/$/, "");
  } catch (cause) {
    throw new CliUsageError({
      message: `Invalid --base-url "${value}"`,
      cause,
    });
  }
};

const normalizeRoutePath = (routePath) => {
  const withSlash = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return withSlash === "/" ? "/" : withSlash.replace(/\/+$/, "");
};

const parseRouteParamsEnv = (value) => {
  const params = new Map();

  for (const param of splitList(value)) {
    addRouteParam(params, param);
  }

  return params;
};

const parseBooleanEnv = (value) =>
  value === "1" || value === "true" || value === "yes";

const parseSearchParamVariantsEnv = (value) => {
  const variants = [];

  for (const variant of splitList(value)) {
    addSearchParamVariant(variants, variant);
  }

  return variants;
};

const readPackageVersion = () => {
  try {
    const packageJsonPath = new URL("../package.json", import.meta.url);
    return JSON.parse(readFileSync(packageJsonPath, "utf8")).version;
  } catch {
    return "unknown";
  }
};

const requireArgValue = (argv, index, optionName) => {
  const value = argv[index];

  if (value === undefined || value === "--") {
    throw new CliUsageError({
      message: `${optionName} requires a value`,
    });
  }

  return value;
};

const routeIssues = (lhr, route) => {
  const audits = lhr.audits ?? {};
  const issues = [
    budgetIssue({
      actual: route.scores.perf,
      fix: "Improve the route until the Lighthouse performance score is at least 90.",
      id: "budget.performance-score",
      limit: 90,
      route,
      direction: "min",
      severity: route.scores.perf < 70 ? "high" : "medium",
      title: "Performance score is below budget",
      unit: "",
    }),
    budgetIssue({
      actual: route.metrics.lcpMs,
      fix: "Reduce render-blocking work, optimize the LCP element, or preload the critical asset.",
      id: "budget.lcp",
      limit: 2500,
      route,
      severity: route.metrics.lcpMs > 4000 ? "high" : "medium",
      title: "Largest Contentful Paint is over budget",
      unit: "ms",
    }),
    budgetIssue({
      actual: route.metrics.tbtMs,
      fix: "Reduce long main-thread tasks and defer non-critical JavaScript.",
      id: "budget.tbt",
      limit: 200,
      route,
      severity: route.metrics.tbtMs > 600 ? "high" : "medium",
      title: "Total Blocking Time is over budget",
      unit: "ms",
    }),
    budgetIssue({
      actual: route.metrics.transferKB,
      fix: "Reduce transferred bytes with smaller assets, compression, lazy loading, or code splitting.",
      id: "budget.transfer",
      limit: 500,
      route,
      severity: route.metrics.transferKB > 1500 ? "high" : "medium",
      title: "Transferred bytes are over budget",
      unit: "KB",
    }),
  ].filter(Boolean);

  for (const [auditId, audit] of Object.entries(audits)) {
    const issue = routeIssueFromAudit(route, auditId, audit);

    if (issue !== undefined) {
      issues.push(issue);
    }
  }

  return issues;
};

const routeIssueFromAudit = (route, auditId, audit) => {
  const savingsKB = integerMetric(bytesToKB(audit.details?.overallSavingsBytes ?? audit.overallSavingsBytes));
  const savingsMs = integerMetric(audit.details?.overallSavingsMs ?? audit.overallSavingsMs);
  const hasSavings =
    (savingsKB !== undefined && savingsKB > 100) ||
    (savingsMs !== undefined && savingsMs > 100);
  const isFailingScore =
    typeof audit.score === "number" &&
    audit.score < 1 &&
    !["informative", "manual", "notApplicable"].includes(audit.scoreDisplayMode);

  if (!hasSavings && !isFailingScore) {
    return undefined;
  }

  const key = evidenceKey(audit);
  const evidence = evidenceFromAudit(audit);

  if (savingsKB !== undefined && savingsKB > 100) {
    evidence.unshift(`Potential savings ${savingsKB}KB`);
  }

  if (savingsMs !== undefined && savingsMs > 100) {
    evidence.unshift(`Potential savings ${savingsMs}ms`);
  }

  return {
    id: auditId,
    title: audit.title ?? auditId,
    severity: auditSeverity({ audit, savingsKB, savingsMs }),
    classification: auditClassification(auditId),
    fingerprint: `${auditId}:${key === undefined ? "global" : stableEvidenceKey(key)}`,
    pages: [route.path],
    evidence: [...new Set(evidence)].slice(0, 3),
    fix: suggestedFix(auditId),
  };
};

const routeMatches = (route, selected) =>
  selected.has(route.name) ||
  selected.has(route.path) ||
  selected.has(route.rawPath);

const routeName = (routePath) => {
  const name = routePath
    .replace(/^\//, "")
    .replace(/\/$/, "")
    .replace(/\$/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

  return name.length === 0 ? "home" : name;
};

const routeParamValues = (params, name) => {
  const values = params.get(name);

  if (values === undefined) {
    return [];
  }

  return Array.isArray(values) ? values : [values];
};

const routeVariantName = (routeNamePrefix, query) =>
  routeName(
    `${routeNamePrefix}-${[...new URLSearchParams(query).entries()]
      .map(([key, value]) => `${key}-${value}`)
      .join("-")}`,
  );

const routeUrl = (baseUrl, routePath) => {
  const relativePath = routePath === "/" ? "" : routePath.replace(/^\//, "");
  return new URL(relativePath, `${baseUrl}/`).toString();
};

const searchVariantMatchesRoute = (variant, route) =>
  variant.route === route.rawPath ||
  variant.route === route.path ||
  variant.route === normalizeRoutePath(route.name);

const auditClassification = (auditId) =>
  auditId === "errors-in-console" || auditId === "network-requests"
    ? "needs-human-review"
    : "actionable";

const auditSeverity = ({ audit, savingsKB, savingsMs }) => {
  if ((savingsKB ?? 0) > 500 || (savingsMs ?? 0) > 1000) {
    return "high";
  }

  if (audit.score === 0 || (savingsKB ?? 0) > 100 || (savingsMs ?? 0) > 100) {
    return "medium";
  }

  return "low";
};

const severityRank = (severity) =>
  severity === "high" ? 3 : severity === "medium" ? 2 : severity === "low" ? 1 : 0;

const stableEvidenceKey = (value) => {
  try {
    const url = new URL(value);
    return `${url.pathname}${url.search}`;
  } catch {
    return truncateText(String(value), 80);
  }
};

const stripManagedLighthouseOutputArgs = (args) => {
  const filtered = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const isManaged =
      arg === "--output" ||
      arg === "--output-path" ||
      arg.startsWith("--output=") ||
      arg.startsWith("--output-path=");

    if (!isManaged) {
      filtered.push(arg);
      continue;
    }

    if (arg === "--output" || arg === "--output-path") {
      index += 1;
    }
  }

  return filtered;
};

const suggestedFix = (auditId) => {
  if (auditId.includes("image")) {
    return "Optimize image format, dimensions, compression, and loading priority.";
  }

  if (auditId.includes("javascript") || auditId.includes("mainthread")) {
    return "Reduce, split, defer, or lazy-load non-critical JavaScript.";
  }

  if (auditId.includes("render-blocking")) {
    return "Inline critical CSS or defer non-critical blocking resources.";
  }

  if (auditId.includes("unused")) {
    return "Remove unused code or load it only on routes that need it.";
  }

  return "Review this Lighthouse audit and apply the smallest route-specific fix.";
};

const splitList = (value) =>
  value === undefined || value.trim().length === 0
    ? []
    : value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);

const timestampForPath = (date) =>
  date.toISOString().replaceAll(":", "-").replace(/\.\d{3}Z$/, "Z");

const truncateText = (value, maxLength = 160) =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;

const uniqueRoutePaths = (paths) => [...new Set(paths.map(normalizeRoutePath))];
