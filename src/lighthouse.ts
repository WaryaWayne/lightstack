import { NodeServices } from "@effect/platform-node";
import {
  Cause,
  Console,
  Context,
  DateTime,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Schema,
  SchemaGetter,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  CliUsageError,
  CommandExecutionError,
  LighthouseCliError,
  RouteTreeNotFoundError,
  RouteTreeParseError,
} from "./errors.js";
import { buildRunManifest } from "./manifest.js";
import { joinPath, relativePath, resolvePath } from "./path-utils.js";
import {
  buildLighthouseArgs,
  classifyRouteError,
  lighthouseReportStringField,
  parseAndCleanLighthouseReport,
} from "./reports.js";
import { commandErrorText } from "./format-error.js";
import {
  discoverRoutes,
  extractRouteSourceFiles,
  extractTanStackRoutePaths,
  routeUrl,
} from "./routes.js";
import type {
  AuditableRoute,
  LightStackOptions,
  RouteResult,
} from "./types.js";

const requireFromPackage = createRequire(import.meta.url);

const LighthousePackageJsonSchema = Schema.Struct({
  bin: Schema.optional(
    Schema.Union([
      Schema.String,
      Schema.Struct({
        lighthouse: Schema.optional(Schema.String),
      }),
    ]),
  ),
});

export class LighthouseRunner extends Context.Service<
  LighthouseRunner,
  {
    readonly resolveCli: Effect.Effect<string, LighthouseCliError, FileSystem.FileSystem>;
    readonly runJson: (
      file: string,
      args: ReadonlyArray<string>,
      options: {
        readonly cwd: string;
        readonly env: Record<string, string | undefined>;
      },
    ) => Effect.Effect<
      { readonly stdout: string; readonly stderr: string },
      CommandExecutionError
    >;
  }
>()("light-stack/LighthouseRunner") {}

export const runLightStack = Effect.fn("LightStack.run")(function* (
  options: LightStackOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const lighthouse = yield* LighthouseRunner;
  const routeTreeFile = yield* findRouteTree(options);
  const routeTreeSource = yield* fs.readFileString(routeTreeFile).pipe(
    Effect.mapError(
      (cause) =>
        new RouteTreeParseError({
          message: `Unable to read ${routeTreeFile}`,
          routeTreeFile,
          cause,
        }),
    ),
  );
  const routePaths = yield* Effect.try({
    try: () => extractTanStackRoutePaths(routeTreeSource),
    catch: (cause) =>
      Schema.is(RouteTreeParseError)(cause)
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
      Schema.is(CliUsageError)(cause)
        ? cause
        : new CliUsageError({
            message: "Unable to build Lighthouse route plan",
            cause,
          }),
  });

  if (options.list || options.dryRun) {
    for (const route of plan.included) {
      yield* Console.log(route.path);
    }

    if (plan.skipped.length > 0 && options.dryRun) {
      yield* Console.log("");
      yield* Console.log("Skipped routes:");
      for (const route of plan.skipped) {
        yield* Console.log(`  ${route.rawPath} (${route.reason})`);
      }
    }

    return {
      kind: "route-plan" as const,
      baseUrl: options.baseUrl,
      dryRun: options.dryRun,
      routeCount: plan.included.length,
      routeTreeFile,
      skippedRoutes: plan.skipped,
    };
  }

  if (plan.included.length === 0) {
    return yield* new CliUsageError({
      message: "No runnable page routes found in the TanStack route tree.",
      skippedRoutes: plan.skipped,
    });
  }

  const runStartedAt = yield* DateTime.now;
  const runStartedAtIso = DateTime.formatIso(runStartedAt);
  const runId = timestampForPath(runStartedAtIso);
  const outputDir = joinPath(options.outputRoot, runId);
  const rawDir = joinPath(outputDir, "raw");
  const tempDir = joinPath(outputDir, ".tmp");
  const cliPath = yield* lighthouse.resolveCli;
  const routeSourceFiles = yield* resolveRouteSourceFiles(
    extractRouteSourceFiles(
      routeTreeSource,
      options.root,
      routeTreeFile,
    ),
    options.root,
  );

  yield* fs.makeDirectory(outputDir, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new RouteTreeParseError({
          message: `Unable to create ${outputDir}`,
          cause,
        }),
    ),
  );
  yield* fs.makeDirectory(options.raw ? rawDir : tempDir, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new RouteTreeParseError({
          message: `Unable to create ${options.raw ? rawDir : tempDir}`,
          cause,
        }),
    ),
  );
  yield* Console.error(
    `  Writing Lighthouse reports to ${relativePath(options.root, outputDir)}`,
  );
  yield* Console.error(
    `  Running Lighthouse on ${plan.included.length} route(s) from ${options.baseUrl}`,
  );

  const routes = assignReportNames(
    plan.included.map((route) => ({
      ...route,
      sourceFile: routeSourceFiles.get(route.rawPath),
    })),
  );
  const results =
    options.continueOnError === false
      ? yield* runRoutesSerial({
          cliPath,
          outputDir,
          options,
          rawDir,
          routes,
          tempDir,
        })
      : yield* Effect.forEach(
          routes,
          (route, index) =>
            runRoute({
              cliPath,
              outputDir,
              options,
              rawDir,
              route,
              routeIndex: index,
              routeTotal: routes.length,
              tempDir,
            }),
          { concurrency: options.concurrency },
        );

  if (!options.raw) {
    yield* fs.remove(tempDir, { recursive: true }).pipe(Effect.ignore);
  }

  const manifest = buildRunManifest({
    tool: "lightstack",
    lighthouseArgs: options.lighthouseArgs,
    runId,
    baseUrl: options.baseUrl,
    raw: options.raw,
    routeTreeFile: relativePath(options.root, routeTreeFile),
    startedAt: runStartedAtIso,
    finishedAt: DateTime.formatIso(yield* DateTime.now),
    outputRoot: relativePath(options.root, options.outputRoot),
    outputDir: relativePath(options.root, outputDir),
    plannedPages: plan.included.length,
    skippedRoutes: plan.skipped,
    results,
  });

  yield* writeManifest({
    outputDir,
    manifest,
  });

  const manifestFile = joinPath(outputDir, "manifest.json");

  yield* Console.error(
    `  Lighthouse manifest: ${relativePath(options.root, outputDir)}/manifest.json`,
  );
  yield* Console.error(`  Result manifest: ${pathToFileURL(manifestFile).href}`);

  return manifest;
});

const resolveRouteSourceFiles = Effect.fn("LightStack.RouteTree.resolveSourceFiles")(function* (
  routeSourceFiles: ReadonlyMap<string, string>,
  root: string,
) {
  const resolved = new Map<string, string>();

  for (const [routePath, sourceFile] of routeSourceFiles) {
    resolved.set(routePath, yield* resolveRouteSourceFile(sourceFile, root));
  }

  return resolved;
});

const resolveRouteSourceFile = Effect.fn("LightStack.RouteTree.resolveSourceFile")(function* (
  sourceFile: string,
  root: string,
) {
  const fs = yield* FileSystem.FileSystem;

  if (hasSourceExtension(sourceFile)) {
    return sourceFile;
  }

  for (const extension of routeSourceExtensions) {
    const candidate = `${sourceFile}${extension}`;
    const exists = yield* fs
      .exists(resolvePath(root, candidate))
      .pipe(Effect.orElseSucceed(() => false));

    if (exists) {
      return candidate;
    }
  }

  return sourceFile;
});

const hasSourceExtension = (filePath: string): boolean =>
  routeSourceExtensions.some((extension) => filePath.endsWith(extension));

const routeSourceExtensions = [".tsx", ".ts", ".jsx", ".js"] as const;

export const findRouteTree = Effect.fn("LightStack.RouteTree.find")(function* (
  options: Pick<LightStackOptions, "root" | "routeTree">,
) {
  const fs = yield* FileSystem.FileSystem;
  const candidates =
    options.routeTree === undefined
      ? [
          joinPath(options.root, "src", "routeTree.gen.ts"),
          joinPath(options.root, "src", "routeTree.gen.tsx"),
        ]
      : [resolvePath(options.root, options.routeTree)];

  for (const candidate of candidates) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));

    if (exists) {
      return candidate;
    }
  }

  return yield* new RouteTreeNotFoundError({
    message: `Unable to find TanStack route tree. Checked: ${candidates.join(", ")}`,
    candidates,
  });
});

const runRoutesSerial = Effect.fn("LightStack.runRoutesSerial")(function* ({
  cliPath,
  outputDir,
  options,
  rawDir,
  routes,
  tempDir,
}: {
  readonly cliPath: string;
  readonly outputDir: string;
  readonly options: LightStackOptions;
  readonly rawDir: string;
  readonly routes: ReadonlyArray<AuditableRoute>;
  readonly tempDir: string;
}) {
  const results: Array<RouteResult> = [];

  for (const [index, route] of routes.entries()) {
    const result = yield* runRoute({
      cliPath,
      outputDir,
      options,
      rawDir,
      route,
      routeIndex: index,
      routeTotal: routes.length,
      tempDir,
    });
    results.push(result);

    if (result.status === "error") {
      break;
    }
  }

  return results;
});

const assignReportNames = (
  routes: ReadonlyArray<Omit<AuditableRoute, "reportName">>,
): ReadonlyArray<AuditableRoute> => {
  const usedNames = new Set<string>();

  return routes.map((route) => {
    let reportName = route.name;
    let suffix = 2;

    while (usedNames.has(reportName)) {
      reportName = `${route.name}-${suffix}`;
      suffix += 1;
    }

    usedNames.add(reportName);
    return {
      ...route,
      reportName,
    };
  });
};

const runRoute = Effect.fn("LightStack.Lighthouse.runRoute")(function* ({
  cliPath,
  outputDir,
  options,
  rawDir,
  route,
  routeIndex,
  routeTotal,
  tempDir,
}: {
  readonly cliPath: string;
  readonly outputDir: string;
  readonly options: LightStackOptions;
  readonly rawDir: string;
  readonly route: AuditableRoute;
  readonly routeIndex: number;
  readonly routeTotal: number;
  readonly tempDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const lighthouse = yield* LighthouseRunner;
  const url = routeUrl(options.baseUrl, route.path);
  const rawFile = joinPath(rawDir, `${route.reportName}.json`);
  const tempFile = joinPath(tempDir, `${route.reportName}.json`);
  const cleanedFile = joinPath(outputDir, `${route.reportName}.json`);
  const outputFile = options.raw ? rawFile : tempFile;
  const startedAt = yield* DateTime.now;
  const routeLabel = `${routeIndex + 1}/${routeTotal} ${route.path}`;
  const lighthouseArgs = buildLighthouseArgs({
    defaultChromeFlags: options.defaultChromeFlags,
    outputFile,
    passthroughArgs: options.lighthouseArgs,
    url,
  });

  const exit = yield* Effect.exit(
    withStderrSpinner(
      `Running Lighthouse ${routeLabel}`,
      `Finished Lighthouse ${routeLabel}`,
      lighthouse.runJson(cliPath, lighthouseArgs, {
        cwd: options.root,
        env: options.env,
      }),
      {
        enabled: options.continueOnError === false || options.concurrency === 1,
      },
    ),
  );

  if (Exit.isSuccess(exit)) {
    const rawReport = yield* fs.readFileString(outputFile).pipe(
      Effect.mapError(
        (cause) =>
          new LighthouseCliError({
            message: `Unable to read Lighthouse JSON for ${route.path}`,
            route: route.path,
            cause,
        }),
      ),
    );
    const parsedReport = yield* parseAndCleanLighthouseReport(rawReport, route.path);

    yield* writeJsonFile(cleanedFile, parsedReport.cleaned);

    if (!options.raw) {
      yield* fs.remove(outputFile).pipe(Effect.ignore);
    }

    const durationMs =
      DateTime.toEpochMillis(yield* DateTime.now) -
      DateTime.toEpochMillis(startedAt);

    return {
      name: route.name,
      rawPath: route.rawPath,
      path: route.path,
      sourceFile: route.sourceFile,
      requestedUrl:
        lighthouseReportStringField(parsedReport.original, "requestedUrl") ?? url,
      finalUrl:
        lighthouseReportStringField(parsedReport.original, "finalDisplayedUrl") ??
        lighthouseReportStringField(parsedReport.original, "finalUrl") ??
        url,
      status: "ok" as const,
      reportFile: relativePath(options.root, cleanedFile),
      ...(options.raw
        ? { rawReportFile: relativePath(options.root, rawFile) }
        : {}),
      durationMs: Math.round(durationMs),
    };
  }

  const error = Cause.squash(exit.cause);
  const errorText = commandErrorText(error);
  const errorFile = joinPath(outputDir, `${route.reportName}.error.txt`);

  yield* fs.writeFileString(errorFile, errorText).pipe(
    Effect.mapError(
      (cause) =>
        new LighthouseCliError({
          message: `Unable to write Lighthouse error for ${route.path}`,
          route: route.path,
          cause,
        }),
    ),
  );
  yield* Console.error(`  Lighthouse failed for ${url}`);

  return {
    name: route.name,
    rawPath: route.rawPath,
    path: route.path,
    sourceFile: route.sourceFile,
    requestedUrl: url,
    status: "error" as const,
    errorFile: relativePath(options.root, errorFile),
    errorKind: classifyRouteError(errorText),
    durationMs: DateTime.toEpochMillis(yield* DateTime.now) - DateTime.toEpochMillis(startedAt),
  };
});

function withStderrSpinner<A, E, R>(
  activeMessage: string,
  completedMessage: string,
  effect: Effect.Effect<A, E, R>,
  options: { readonly enabled: boolean },
): Effect.Effect<A, E, R> {
  if (options.enabled !== true || process.stderr.isTTY !== true) {
    return Console.error(formatStatusLine(activeMessage)).pipe(
      Effect.andThen(effect),
    );
  }

  return Effect.acquireUseRelease(
    startStderrSpinner(activeMessage),
    () => effect,
    stopStderrSpinner,
  ).pipe(Effect.tap(() => Console.error(formatStatusLine(completedMessage))));
}

function startStderrSpinner(message: string): Effect.Effect<Fiber.Fiber<never>> {
  return makeStderrSpinner(message).pipe(
    Effect.forkChild({ startImmediately: true }),
  );
}

function stopStderrSpinner(fiber: Fiber.Fiber<never>): Effect.Effect<void> {
  return Fiber.interrupt(fiber).pipe(Effect.andThen(clearStderrSpinner));
}

function makeStderrSpinner(message: string): Effect.Effect<never> {
  const frames = ["-", "\\", "|", "/"] as const;
  let frameIndex = 0;

  return Effect.gen(function* () {
    yield* Effect.sync(() => {
      const frame = frames[frameIndex % frames.length] ?? "-";
      frameIndex += 1;
      process.stderr.write(`\r${formatStatusLine(`${frame} ${message}`)}`);
    });
    yield* Effect.sleep("90 millis");
  }).pipe(Effect.forever);
}

const clearStderrSpinner = Effect.sync(() => {
  if (process.stderr.isTTY === true) {
    process.stderr.write("\r\x1B[2K");
  }
});

function formatStatusLine(message: string): string {
  return `  ${message}`;
}

const writeManifest = Effect.fn("LightStack.writeManifest")(function* ({
  outputDir,
  manifest,
}: {
  readonly outputDir: string;
  readonly manifest: ReturnType<typeof buildRunManifest>;
}) {
  yield* writeJsonFile(joinPath(outputDir, "manifest.json"), manifest);
});

const writeJsonFile = Effect.fn("LightStack.writeJsonFile")(function* (
  filePath: string,
  value: unknown,
) {
  const fs = yield* FileSystem.FileSystem;
  const encodedJson = yield* SchemaGetter.stringifyJson({ space: 2 }).run(
    Option.some(value),
    {},
  );
  const contents =
    Option.isSome(encodedJson) ? `${encodedJson.value}\n` : undefined;

  if (contents === undefined) {
    return yield* new LighthouseCliError({
      message: `Unable to stringify ${filePath}`,
    });
  }

  yield* fs.writeFileString(filePath, contents).pipe(
    Effect.mapError(
      (cause) =>
        new LighthouseCliError({
          message: `Unable to write ${filePath}`,
          cause,
        }),
    ),
  );
});

const resolveCli: Effect.Effect<
  string,
  LighthouseCliError,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  return yield* Effect.try({
    try: () => requireFromPackage.resolve("lighthouse/package.json"),
    catch: (cause) =>
      new LighthouseCliError({
        message:
          "Unable to resolve the Lighthouse CLI. Install this package with its dependencies.",
        cause,
      }),
  }).pipe(
    Effect.flatMap((packageJsonPath) =>
      fs.readFileString(packageJsonPath).pipe(
        Effect.mapError(
          (cause) =>
            new LighthouseCliError({
              message:
                "Unable to read the Lighthouse package metadata. Install this package with its dependencies.",
              cause,
            }),
        ),
        Effect.flatMap((packageJson) =>
          Schema.decodeUnknownEffect(Schema.UnknownFromJsonString)(
            packageJson,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new LighthouseCliError({
                  message:
                    "Unable to parse the Lighthouse package metadata. Install this package with its dependencies.",
                  cause,
                }),
            ),
            Effect.flatMap((parsedJson) =>
              Schema.decodeUnknownEffect(LighthousePackageJsonSchema)(
                parsedJson,
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new LighthouseCliError({
                      message:
                        "Invalid Lighthouse package metadata. Install this package with its dependencies.",
                      cause,
                    }),
                ),
              ),
            ),
            Effect.flatMap((parsed) => {
              const bin =
                typeof parsed.bin === "string"
                  ? parsed.bin
                  : parsed.bin?.lighthouse;

              return typeof bin === "string" && bin.length > 0
                ? Effect.succeed(resolvePath(packageJsonPath, "..", bin))
                : Effect.fail(
                    new LighthouseCliError({
                      message:
                        "The lighthouse package does not expose a CLI binary",
                    }),
                  );
            }),
          ),
        ),
      ),
    ),
  );
}).pipe(Effect.withSpan("LightStack.LighthouseCli.resolve"));

const runCommand = Effect.fn("LightStack.ChildProcess.runJson")(function* (
  file: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly env: Record<string, string | undefined>;
  },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command = ChildProcess.make(file, args, {
    cwd: options.cwd,
    env: options.env,
    extendEnv: true,
  });

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command).pipe(
        Effect.mapError(
          (cause) =>
            new CommandExecutionError({
              message: commandFailureMessage(file, args, null),
              command: file,
              args,
              code: null,
              stdout: "",
              stderr: "",
              cause,
            }),
        ),
      );
      const stdoutFiber = yield* handle.stdout.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.mapError(
          (cause) =>
            new CommandExecutionError({
              message: commandFailureMessage(file, args, null),
              command: file,
              args,
              code: null,
              stdout: "",
              stderr: "",
              cause,
            }),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      const stderrFiber = yield* handle.stderr.pipe(
        Stream.decodeText(),
        Stream.mkString,
        Effect.mapError(
          (cause) =>
            new CommandExecutionError({
              message: commandFailureMessage(file, args, null),
              command: file,
              args,
              code: null,
              stdout: "",
              stderr: "",
              cause,
            }),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      const exitCode = yield* handle.exitCode.pipe(
        Effect.mapError(
          (cause) =>
            new CommandExecutionError({
              message: commandFailureMessage(file, args, null),
              command: file,
              args,
              code: null,
              stdout: "",
              stderr: "",
              cause,
            }),
        ),
      );
      const stdout = yield* Fiber.join(stdoutFiber);
      const stderr = yield* Fiber.join(stderrFiber);
      const code = Number(exitCode);

      if (code !== 0) {
        return yield* new CommandExecutionError({
          message: commandFailureMessage(file, args, code),
          command: file,
          args,
          code,
          stdout,
          stderr,
        });
      }

      return { stdout, stderr };
    }),
  );
});

export const LighthouseRunnerLive = Layer.succeed(
  LighthouseRunner,
  LighthouseRunner.of({
    resolveCli,
    runJson: (file, args, options) =>
      runCommand(file, args, options).pipe(Effect.provide(NodeServices.layer)),
  }),
).pipe(Layer.provide(NodeServices.layer));

const commandFailureMessage = (
  file: string,
  args: ReadonlyArray<string>,
  code: number | null,
): string => {
  const rendered = [file, ...args].join(" ");
  return `Command failed with exit code ${code ?? "unknown"}: ${rendered}`;
};

const timestampForPath = (date: string): string =>
  date.replaceAll(":", "-").replace(/\.\d{3}Z$/, "Z");
