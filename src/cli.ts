#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/unstable/cli";
import { CliUsageError } from "./errors.js";
import { makeLightStackOptions } from "./options.js";
import { LighthouseRunnerLive, runLightStack } from "./lighthouse.js";
import type { LightStackResult } from "./types.js";

const VERSION = "0.0.1";
const repeatedFlagLimit = 1000;
const ANSI_BOLD = "\x1B[1m";
const ANSI_CYAN_BRIGHT = "\x1B[96m";
const ANSI_GREEN_BRIGHT = "\x1B[92m";
const ANSI_RESET = "\x1B[0m";
const CLI_HEADER_INDENT = "  ";
const SOCIAL_HANDLE = "@waryawayne";
const CLI_ASCII_ICON = [
  ["█    ", "████ "].join(" "),
  ["█    ", "█    "].join(" "),
  ["█    ", "████ "].join(" "),
  ["█    ", "   █ "].join(" "),
  ["█████", "████ "].join(" "),
].join("\n");

const baseUrl = Flag.string("base-url").pipe(
  Flag.withDescription("Site origin to run Lighthouse against."),
  Flag.optional,
);

const root = Flag.string("root").pipe(
  Flag.withDescription("Project root. Defaults to the current working directory."),
  Flag.optional,
);

const routeTree = Flag.string("route-tree").pipe(
  Flag.withDescription("TanStack generated route tree file."),
  Flag.optional,
);

const outputDir = Flag.string("output-dir").pipe(
  Flag.withDescription("Report root directory."),
  Flag.optional,
);

const raw = Flag.boolean("raw").pipe(
  Flag.withDescription("Keep full Lighthouse JSON under raw/."),
  Flag.optional,
);

const only = Flag.string("only").pipe(
  Flag.withDescription("Comma-separated route names or paths to run."),
  Flag.atMost(repeatedFlagLimit),
);

const routeParam = Flag.string("route-param").pipe(
  Flag.withDescription("Materialize dynamic routes. Repeat for multiple values."),
  Flag.atMost(repeatedFlagLimit),
);

const searchParam = Flag.string("search-param").pipe(
  Flag.withDescription("Add a query-string variant for a route."),
  Flag.atMost(repeatedFlagLimit),
);

const includeApi = Flag.boolean("include-api").pipe(
  Flag.withDescription("Include /api routes from the generated tree."),
  Flag.withDefault(false),
);

const includeAssets = Flag.boolean("include-assets").pipe(
  Flag.withDescription("Include asset-like routes such as .tsv or .xml."),
  Flag.withDefault(false),
);

const dryRun = Flag.boolean("dry-run").pipe(
  Flag.withDescription("Print the route plan without launching Lighthouse."),
  Flag.withDefault(false),
);

const list = Flag.boolean("list").pipe(
  Flag.withDescription("Print route paths without launching Lighthouse."),
  Flag.withDefault(false),
);

const failFast = Flag.boolean("fail-fast").pipe(
  Flag.withDescription("Stop after the first Lighthouse failure."),
  Flag.withDefault(false),
);

const concurrency = Flag.integer("concurrency").pipe(
  Flag.withDescription("Number of Lighthouse runs to launch concurrently."),
  Flag.optional,
);

const fast = Flag.boolean("fast").pipe(
  Flag.withDescription("Local triage shortcut for --concurrency=2."),
  Flag.withDefault(false),
);

const headless = Flag.boolean("headless").pipe(
  Flag.withDescription("Use Lighthouse Chrome headless flags."),
  Flag.optional,
);

interface CliRuntime {
  readonly argv: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly passthroughArgs: ReadonlyArray<string>;
}

const makeCommand = (runtime: CliRuntime) =>
  Command.make(
    "lightstack",
    {
      baseUrl,
      concurrency,
      dryRun,
      failFast,
      fast,
      headless,
      includeApi,
      includeAssets,
      list,
      only,
      outputDir,
      raw,
      root,
      routeParam,
      routeTree,
      searchParam,
    },
    Effect.fn("LightStack.Cli.run")(function* (flags) {
      yield* Console.error(formatCliHeader({ color: stderrSupportsColor() }));

      const options = makeLightStackOptions(
        {
          baseUrl: optionValue(flags.baseUrl),
          concurrency: optionValue(flags.concurrency),
          dryRun: flags.dryRun,
          failFast: flags.failFast,
          fast: flags.fast,
          headless: optionValue(flags.headless),
          includeApi: flags.includeApi,
          includeAssets: flags.includeAssets,
          lighthouseArgs: runtime.passthroughArgs,
          list: flags.list,
          only: flags.only,
          outputRoot: optionValue(flags.outputDir),
          raw: optionValue(flags.raw),
          root: optionValue(flags.root),
          routeParamValues: flags.routeParam,
          routeTree: optionValue(flags.routeTree),
          searchParamValues: flags.searchParam,
        },
        runtime.env,
        runtime.cwd,
      );
      const summary = yield* runLightStack(options);

      yield* setExitCode(errorCount(summary) > 0 ? 1 : 0);
    }),
  ).pipe(
    Command.withDescription(
      "Run Lighthouse on every page in a TanStack Start / Router project.",
    ),
    Command.withExamples([
      {
        command: "lightstack --base-url=http://127.0.0.1:3000",
        description: "Run Lighthouse on the local app pages.",
      },
      {
        command:
          "lightstack --base-url=http://127.0.0.1:3000 -- --preset=desktop",
        description: "Pass Lighthouse-specific arguments after --.",
      },
    ]),
  );

export const runCliEffect = (
  argv: ReadonlyArray<string> = process.argv.slice(2),
) => {
  const runtime = makeRuntime(argv);
  const runCommand = Command.runWith(makeCommand(runtime), { version: VERSION });

  return Effect.gen(function* () {
    yield* Effect.try({
      try: () => {
        rejectUnexpectedPositionals(runtime.argv);
      },
      catch: (cause) =>
        Schema.is(CliUsageError)(cause)
          ? cause
          : new CliUsageError({
              message: "Unable to validate command-line arguments",
              cause,
            }),
    });
    yield* runCommand(runtime.argv);
  }).pipe(
    Effect.catchTag("ShowHelp", (error) =>
      error.errors.length === 0 ? Effect.void : setExitCode(1),
    ),
    Effect.catch((error: unknown) =>
      Effect.logError(error).pipe(Effect.andThen(setExitCode(1))),
    ),
  );
};

export const runCli = (
  argv: ReadonlyArray<string> = process.argv.slice(2),
): Promise<void> =>
  Effect.runPromise(
    runCliEffect(argv).pipe(
      Effect.provide([LighthouseRunnerLive, NodeServices.layer]),
    ),
  );

const makeRuntime = (argv: ReadonlyArray<string>): CliRuntime => {
  const separatorIndex = argv.indexOf("--");

  return {
    argv: separatorIndex === -1 ? argv : argv.slice(0, separatorIndex),
    cwd: process.cwd(),
    env: process.env,
    passthroughArgs:
      separatorIndex === -1 ? [] : argv.slice(separatorIndex + 1),
  };
};

const optionValue = <A>(option: Option.Option<A>): A | undefined =>
  Option.isSome(option) ? option.value : undefined;

const rejectUnexpectedPositionals = (argv: ReadonlyArray<string>): void => {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === undefined) {
      continue;
    }

    if (isValueFlag(arg) && !arg.includes("=")) {
      index += 1;
      continue;
    }

    if (!arg.startsWith("-")) {
      throw new CliUsageError({
        message: `Unexpected positional argument "${arg}". Use --base-url for the site origin.`,
      });
    }
  }
};

const valueFlagNames = new Set([
  "--base-url",
  "--concurrency",
  "--only",
  "--output-dir",
  "--root",
  "--route-param",
  "--route-tree",
  "--search-param",
]);

const isValueFlag = (arg: string): boolean => valueFlagNames.has(flagName(arg));

const flagName = (arg: string): string => {
  const equals = arg.indexOf("=");
  return equals === -1 ? arg : arg.slice(0, equals);
};

const setExitCode = (code: number): Effect.Effect<void> =>
  Effect.sync(() => {
    process.exitCode = code;
  });

const errorCount = (result: LightStackResult): number =>
  "summary" in result ? result.summary.errorCount : 0;

export function formatCliHeader(
  options: { readonly color?: boolean } = {},
): string {
  const name = "lightstack";
  const tagline = "Run Lighthouse on every page.";

  if (options.color === true) {
    return [
      "",
      indentHeaderBlock(CLI_ASCII_ICON),
      "",
      `${CLI_HEADER_INDENT}${ANSI_BOLD}${ANSI_GREEN_BRIGHT}${name}${ANSI_RESET}`,
      `${CLI_HEADER_INDENT}${ANSI_CYAN_BRIGHT}Run Lighthouse${ANSI_RESET} on every page.`,
      `${CLI_HEADER_INDENT}by ${SOCIAL_HANDLE}`,
    ].join("\n");
  }

  return [
    "",
    indentHeaderBlock(CLI_ASCII_ICON),
    "",
    `${CLI_HEADER_INDENT}${name}`,
    `${CLI_HEADER_INDENT}${tagline}`,
    `${CLI_HEADER_INDENT}by ${SOCIAL_HANDLE}`,
  ].join("\n");
}

const indentHeaderBlock = (value: string): string =>
  value
    .split("\n")
    .map((line) => `${CLI_HEADER_INDENT}${line}`)
    .join("\n");

const stderrSupportsColor = (): boolean => {
  if (process.stderr.isTTY !== true) {
    return false;
  }

  if (typeof process.stderr.hasColors === "function") {
    return process.stderr.hasColors();
  }

  return true;
};

const isMain = (): boolean => {
  const invoked = process.argv[1];

  if (invoked === undefined) {
    return false;
  }

  return import.meta.url === new URL(invoked, "file:").href;
};

const main = runCliEffect().pipe(
  Effect.provide([LighthouseRunnerLive, NodeServices.layer]),
);

if (isMain()) {
  NodeRuntime.runMain(main);
}
