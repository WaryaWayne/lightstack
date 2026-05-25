import { readFileSync } from "node:fs";
import path from "node:path";
import { Effect, FileSystem, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  buildLighthouseArgs,
  classifyRouteError,
  discoverRoutes,
  extractTanStackRoutePaths,
  formatCliHeader,
  LighthouseRunner,
  makeLightStackOptions,
  parseAndCleanLighthouseReport,
  runCliEffect,
  runLightStack,
  type LightStackOptionsInput,
} from "../src/index.js";

const routeTreeSource = readFileSync(
  new URL("../sampleRouteTree.ts", import.meta.url),
  "utf8",
);
const oldReportSource = readFileSync(
  new URL("../reports/oldReport.json", import.meta.url),
  "utf8",
);
const routePaths = extractTanStackRoutePaths(routeTreeSource);

const itEffect = <A, E>(
  name: string,
  self: () => Effect.Effect<A, E, never>,
) => {
  it(name, () => Effect.runPromise(self()));
};

const itEffectEach =
  <T>(cases: ReadonlyArray<T>) =>
  <A, E>(name: string, self: (value: T) => Effect.Effect<A, E, never>) => {
    it.each(cases)(name, (value) => Effect.runPromise(self(value)));
  };

describe("route discovery and options", () => {
  it("extracts TanStack routes and materializes route/search params", () => {
    expect(routePaths).toContain("/");
    expect(routePaths).toContain("/checkout");
    expect(routePaths).toContain("/api/checkout/session");
    expect(routePaths).toContain("/payment/success/$orderID");

    const parsed = makeLightStackOptions(
      {
        baseUrl: "http://127.0.0.1:3000/",
        concurrency: 3,
        lighthouseArgs: ["--preset=desktop", "--throttling-method=provided"],
        only: ["/,/checkout", "/orders"],
        routeParamValues: [
          "Size=tracksuits",
          "Size=sweatsuits",
          "orderID=ord_123",
        ],
        searchParamValues: [
          "/sizing/tracksuits?part=top",
          "/sizing/tracksuits?part=bottom",
          "/orders:order_id=ord_123",
        ],
      },
      {},
      process.cwd(),
    );

    expect(parsed.baseUrl).toBe("http://127.0.0.1:3000");
    expect(parsed.only).toEqual(["/", "/checkout", "/orders"]);
    expect(parsed.routeParams.get("Size")).toEqual([
      "tracksuits",
      "sweatsuits",
    ]);
    expect(parsed.routeParams.get("orderID")).toEqual(["ord_123"]);
    expect(parsed.searchParamVariants).toEqual([
      { route: "/sizing/tracksuits", query: "part=top" },
      { route: "/sizing/tracksuits", query: "part=bottom" },
      { route: "/orders", query: "order_id=ord_123" },
    ]);
    expect(parsed.lighthouseArgs).toEqual([
      "--preset=desktop",
      "--throttling-method=provided",
    ]);
    expect(parsed.concurrency).toBe(3);
    expect(path.relative(process.cwd(), parsed.outputRoot)).toBe(
      path.join(".lightstack", "lighthouse"),
    );
    expect(
      makeLightStackOptions(
        { baseUrl: "http://127.0.0.1:3000", outputRoot: "/tmp/lightstack-out" },
        {},
        "/mock-project",
      ).outputRoot,
    ).toBe("/tmp/lightstack-out");

    const allRoutes = discoverRoutes(routePaths, {
      ...parsed,
      only: [],
    });

    expect(allRoutes.included.some((route) => route.path === "/payment/success/ord_123")).toBe(true);
    expect(allRoutes.included.some((route) => route.path === "/sizing/tracksuits")).toBe(true);
    expect(allRoutes.included.some((route) => route.path === "/sizing/sweatsuits")).toBe(true);
    expect(allRoutes.included.some((route) => route.path === "/sizing/tracksuits?part=top")).toBe(true);
    expect(allRoutes.included.some((route) => route.path === "/orders?order_id=ord_123")).toBe(true);
    expect(allRoutes.included.some((route) => route.path.startsWith("/api/"))).toBe(false);
    expect(allRoutes.included.some((route) => route.path === "/google-merchant-products.tsv")).toBe(false);
  });

  itEffect("rejects the literal malformed shell continuation backslash", () =>
    expectCliRejected(["\\"]));
});

describe("Lighthouse cleaner", () => {
  it("builds Lighthouse args without allowing passthrough to override managed outputs", () => {
    expect(
      buildLighthouseArgs({
        defaultChromeFlags: "--headless",
        outputFile: "/tmp/home.json",
        passthroughArgs: [
          "--preset=desktop",
          "--output=html",
          "--output-path=/tmp/nope.html",
        ],
        url: "http://127.0.0.1:3000/",
      }),
    ).toEqual([
      "http://127.0.0.1:3000/",
      "--output=json",
      "--output-path=/tmp/home.json",
      "--chrome-flags=--headless",
      "--quiet",
      "--preset=desktop",
    ]);
  });

  itEffect("cleans the old Lighthouse fixture to the documented reduced shape", () =>
    Effect.gen(function* () {
      const parsed = yield* parseAndCleanLighthouseReport(oldReportSource, "/");
      const cleaned = parsed.cleaned;
      const cleanedText = JSON.stringify(cleaned, null, 2);
      const audits = cleaned.audits;
      const categories = cleaned.categories;

      if (
        typeof audits !== "object" ||
        audits === null ||
        Array.isArray(audits) ||
        typeof categories !== "object" ||
        categories === null ||
        Array.isArray(categories)
      ) {
        throw new Error("Expected cleaned Lighthouse report objects");
      }

      expect(Object.keys(audits).length).toBeGreaterThan(0);
      expect(cleanedText.split("\n").length).toBeLessThan(
        oldReportSource.split("\n").length / 10,
      );
      expect(cleanedText.length).toBeLessThan(oldReportSource.length / 10);
      expect(cleanedText).not.toContain("data:image");
      expect(cleanedText).not.toContain('"scoreDisplayMode": "notApplicable"');
      expect(cleanedText).not.toContain('"scoreDisplayMode": "manual"');
      expect(cleanedText).not.toContain('"timing"');
      expect(cleanedText).not.toContain('"configSettings"');
      expect(cleanedText).not.toContain('"categoryGroups"');
      expect(cleanedText).not.toContain('"entities"');
      expect(cleanedText).not.toContain('"weight": 0');
      expect(cleanedText).not.toContain('"description"');
      expect(cleanedText).not.toContain('"manualDescription"');
      expect(audits).toHaveProperty("render-blocking-insight");
      expect(categories).toHaveProperty("performance");

      for (const audit of Object.values(audits)) {
        if (typeof audit !== "object" || audit === null || Array.isArray(audit)) {
          continue;
        }

        expect(audit.score).not.toBe(1);
        expect(audit.scoreDisplayMode).not.toBe("manual");
        expect(audit.scoreDisplayMode).not.toBe("notApplicable");
      }
    }));

  it("classifies route failures mechanically", () => {
    expect(
      classifyRouteError(
        "The service ws://127.0.0.1:60000/devtools/browser is not responding",
      ),
    ).toBe("browser-tool");
    expect(classifyRouteError("HTTP/1.1 500 Internal Server Error")).toBe(
      "app-http",
    );
    expect(classifyRouteError("Navigation failed with net::ERR_NAME_NOT_RESOLVED")).toBe(
      "network",
    );
    expect(classifyRouteError("Something unexpected happened")).toBe("unknown");
  });
});

describe("Effect runtime", () => {
  it("prints the CLI header attribution", () => {
    expect(formatCliHeader()).toContain("by @waryawayne");
    expect(formatCliHeader()).toContain("Run Lighthouse on every page.");
  });

  itEffect("writes one cleaned report per successful route plus a boring manifest", () =>
    Effect.gen(function* () {
      const run = yield* runMockLightStack({
        baseUrl: "http://127.0.0.1:3000",
        only: ["/,/checkout"],
        outputRoot: "out-default",
      });
      const runDir = `out-default/${run.manifest.runId}`;

      expect(hasReportPath(run, `${runDir}/home.json`)).toBe(true);
      expect(hasReportPath(run, `${runDir}/checkout.json`)).toBe(true);
      expect(hasReportPath(run, `${runDir}/manifest.json`)).toBe(true);
      expect(hasReportPath(run, `${runDir}/raw/home.json`)).toBe(false);
      expect(hasReportPath(run, `${runDir}/summary.json`)).toBe(false);
      expect(hasReportPath(run, `${runDir}/summary.md`)).toBe(false);
      expect(hasReportPath(run, `${runDir}/code-fixes.json`)).toBe(false);
      expect(hasReportPath(run, `${runDir}/offenders.json`)).toBe(false);
      expect(hasReportPath(run, "out-default/latest-summary.json")).toBe(false);
      expect(hasReportPath(run, "out-default/latest-code-fixes.json")).toBe(false);
      expect(hasReportPath(run, "out-default/latest-offenders.json")).toBe(false);
      expect(run.manifest.summary).toEqual({
        plannedPages: 2,
        auditedPages: 2,
        okCount: 2,
        errorCount: 0,
        skippedCount: run.manifest.skippedRoutes.length,
      });
      expect(run.manifest.routes.map((route) => route.path)).toEqual([
        "/",
        "/checkout",
      ]);
      expect(run.manifest.routes[0]).toEqual(
        expect.objectContaining({
          reportFile: `${runDir}/home.json`,
          sourceFile: "src/routes/index.tsx",
          status: "ok",
        }),
      );

      const homeReport = readJson(run, `${runDir}/home.json`);

      expect(homeReport).toHaveProperty("audits");
      expect(homeReport).toHaveProperty("categories");
      expect(homeReport.audits).not.toHaveProperty("document-title");
      expect(JSON.stringify(homeReport)).not.toContain("data:image");
    }));

  itEffect("retains raw reports only when requested", () =>
    Effect.gen(function* () {
      const run = yield* runMockLightStack({
        baseUrl: "http://127.0.0.1:3000",
        only: ["/"],
        outputRoot: "out-raw",
        raw: true,
      });
      const runDir = `out-raw/${run.manifest.runId}`;

      expect(hasReportPath(run, `${runDir}/home.json`)).toBe(true);
      expect(hasReportPath(run, `${runDir}/raw/home.json`)).toBe(true);
      expect(run.manifest.raw).toBe("retained");
      expect(run.manifest.routes[0]).toEqual(
        expect.objectContaining({
          rawReportFile: `${runDir}/raw/home.json`,
          reportFile: `${runDir}/home.json`,
        }),
      );
    }));

  itEffect("deduplicates colliding filesystem report names deterministically", () =>
    Effect.gen(function* () {
      const root = "/mock-project";
      const files = new Map([
        [
          path.join(root, "src", "routeTree.gen.ts"),
          [
            "export interface FileRoutesByTo {",
            '  "/a-b": unknown;',
            '  "/a/b": unknown;',
            "}",
          ].join("\n"),
        ],
      ]);
      const options = makeLightStackOptions(
        {
          baseUrl: "http://127.0.0.1:3000",
          outputRoot: "out-collisions",
        },
        {},
        root,
      );

      const manifest = yield* runLightStack(options).pipe(
        Effect.provide(createMockLayer({ files })),
      );
      const runDir = `out-collisions/${manifest.runId}`;

      expect(hasReportPath({ files, root }, `${runDir}/a-b.json`)).toBe(true);
      expect(hasReportPath({ files, root }, `${runDir}/a-b-2.json`)).toBe(true);
      expect(manifest.routes.map((route) => route.reportFile)).toEqual([
        `${runDir}/a-b.json`,
        `${runDir}/a-b-2.json`,
      ]);
    }));

  itEffect("runs through the Effect CLI with Lighthouse passthrough after --", () =>
    Effect.gen(function* () {
      const root = process.cwd();
      const files = mockProjectFiles(root);
      const calls: Array<ReadonlyArray<string>> = [];

      yield* runCliEffect([
        "--base-url=http://127.0.0.1:3000",
        "--output-dir=out-cli",
        "--only=/",
        "--fast",
        "--",
        "--preset=desktop",
      ]).pipe(Effect.provide(createMockLayer({ calls, files })));

      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("--preset=desktop");
      expect(calls[0]).toContain("--quiet");

      const manifestFiles = [...files.keys()].filter((filePath) =>
        filePath.endsWith("manifest.json") && filePath.includes("out-cli"),
      );

      expect(manifestFiles).toHaveLength(1);
      expect(
        [...files.keys()].some(
          (filePath) => filePath.includes("out-cli") && filePath.endsWith("home.json"),
        ),
      ).toBe(true);
    }));

  itEffect("rejects Lighthouse passthrough before --", () =>
    expectCliRejected([
      "--base-url=http://127.0.0.1:3000",
      "--output-dir=out-legacy-cli",
      "--only=/",
      "--preset=desktop",
      "--throttling-method",
      "provided",
    ]));

  itEffectEach([
    { name: "--cwd", argv: ["--cwd", process.cwd()] },
    { name: "--url-param", argv: ["--url-param", "/orders?order_id=ord_123"] },
    { name: "--query-param", argv: ["--query-param", "/orders?order_id=ord_123"] },
    { name: "--continue-on-error", argv: ["--continue-on-error"] },
    { name: "--show-environment", argv: ["--show-environment"] },
    { name: "--top", argv: ["--top=1"] },
    { name: "--headless=mode", argv: ["--headless=new"] },
    { name: "positional base URL", argv: ["http://127.0.0.1:3000"] },
  ])("rejects removed compatibility alias $name", ({ argv }) =>
    expectCliRejected(argv));

  itEffect("supports canonical headless flags through the Effect CLI", () =>
    Effect.gen(function* () {
      const root = process.cwd();
      const files = mockProjectFiles(root);
      const calls: Array<ReadonlyArray<string>> = [];

      yield* runCliEffect([
        "--base-url=http://127.0.0.1:3000",
        "--output-dir=out-headless-cli",
        "--only=/",
        "--headless",
      ]).pipe(Effect.provide(createMockLayer({ calls, files })));

      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("--chrome-flags=--headless");

      calls.length = 0;

      yield* runCliEffect([
        "--base-url=http://127.0.0.1:3000",
        "--output-dir=out-no-headless-cli",
        "--only=/",
        "--no-headless",
      ]).pipe(Effect.provide(createMockLayer({ calls, files })));

      expect(calls).toHaveLength(1);
      expect(calls[0]?.some((arg) => arg.startsWith("--chrome-flags="))).toBe(false);
    }));

  itEffect("forces fail-fast through the serial runner and writes an error file", () =>
    Effect.gen(function* () {
      const root = "/mock-project";
      const files = mockProjectFiles(root);
      const calls: Array<ReadonlyArray<string>> = [];
      const options = makeLightStackOptions(
        {
          baseUrl: "http://127.0.0.1:3000",
          concurrency: 4,
          failFast: true,
          only: ["/,/checkout"],
          outputRoot: "out-fail-fast",
        },
        {},
        root,
      );

      const manifest = yield* runLightStack(options).pipe(
        Effect.provide(
          createMockLayer({
            calls,
            failPaths: new Set(["/"]),
            files,
          }),
        ),
      );

      expect(calls).toHaveLength(1);
      expect(manifest.summary.errorCount).toBe(1);
      expect(manifest.routes).toEqual([
        expect.objectContaining({
          errorFile: `out-fail-fast/${manifest.runId}/home.error.txt`,
          errorKind: "unknown",
          path: "/",
          status: "error",
        }),
      ]);
      expect(hasReportPath({ files, root }, `out-fail-fast/${manifest.runId}/home.error.txt`)).toBe(true);
    }));

  itEffect("marks WebSocket Lighthouse failures as browser-tool errors", () =>
    Effect.gen(function* () {
      const root = "/mock-project";
      const files = mockProjectFiles(root);
      const options = makeLightStackOptions(
        {
          baseUrl: "http://127.0.0.1:3000",
          only: ["/sizing/sweatsuits"],
          outputRoot: "out-websocket-failure",
          routeParamValues: ["Size=sweatsuits"],
        },
        {},
        root,
      );

      const manifest = yield* runLightStack(options).pipe(
        Effect.provide(
          createMockLayer({
            failMessages: new Map([
              [
                "/sizing/sweatsuits",
                "The service ws://127.0.0.1:60000/devtools/browser is not responding",
              ],
            ]),
            files,
          }),
        ),
      );

      expect(manifest.routes).toEqual([
        expect.objectContaining({
          path: "/sizing/sweatsuits",
          sourceFile: "src/routes/sizing/$Size.tsx",
          errorKind: "browser-tool",
          status: "error",
        }),
      ]);
    }));
});

function homeLhr() {
  return {
    lighthouseVersion: "13.3.0",
    requestedUrl: "http://127.0.0.1:3000/",
    finalDisplayedUrl: "http://127.0.0.1:3000/",
    fullPageScreenshot: {
      screenshot: {
        data: "data:image/jpeg;base64,too-large",
      },
    },
    audits: {
      "first-contentful-paint": {
        id: "first-contentful-paint",
        title: "First Contentful Paint",
        score: 0.83,
        scoreDisplayMode: "numeric",
        numericValue: 2200,
        displayValue: "2.2 s",
      },
      "document-title": {
        id: "document-title",
        title: "Document has a title",
        score: 1,
        scoreDisplayMode: "binary",
      },
      "manual-check": {
        id: "manual-check",
        title: "Manual check",
        scoreDisplayMode: "manual",
      },
      "uses-optimized-images": {
        id: "uses-optimized-images",
        title: "Efficiently encode images",
        score: 0,
        scoreDisplayMode: "numeric",
        description: "Removed low-value Lighthouse prose.",
        details: {
          type: "opportunity",
          items: [
            {
              url: "http://127.0.0.1:3000/assets/hero.jpg",
              wastedBytes: 1952 * 1024,
              path: "1,2,3",
              node: {
                selector: "img.hero",
                snippet: "<img class=\"hero\">",
              },
            },
          ],
        },
      },
    },
    categories: {
      performance: {
        id: "performance",
        title: "Performance",
        score: 0.83,
        auditRefs: [
          { id: "first-contentful-paint", group: "metrics", weight: 10 },
          { id: "document-title", group: "seo", weight: 0 },
          { id: "uses-optimized-images", group: "load", weight: 10 },
        ],
      },
      seo: {
        id: "seo",
        title: "SEO",
        score: 1,
        auditRefs: [{ id: "document-title", group: "seo", weight: 1 }],
      },
    },
    timing: [{ name: "lh:init", duration: 1 }],
    i18n: { rendererFormattedStrings: {} },
    configSettings: { formFactor: "mobile" },
    categoryGroups: { metrics: { title: "Metrics" } },
    environment: { benchmarkIndex: 1 },
    entities: [],
  };
}

function checkoutLhr() {
  return {
    lighthouseVersion: "13.3.0",
    requestedUrl: "http://127.0.0.1:3000/checkout",
    finalDisplayedUrl: "http://127.0.0.1:3000/checkout",
    audits: {
      "first-contentful-paint": {
        id: "first-contentful-paint",
        title: "First Contentful Paint",
        score: 0.95,
        scoreDisplayMode: "numeric",
        numericValue: 1200,
      },
    },
    categories: {
      performance: {
        id: "performance",
        score: 0.95,
        auditRefs: [{ id: "first-contentful-paint", weight: 10 }],
      },
    },
  };
}

function runMockLightStack(input: LightStackOptionsInput) {
  const root = "/mock-project";
  const files = mockProjectFiles(root);
  const options = makeLightStackOptions(input, {}, root);

  return Effect.gen(function* () {
    const manifest = yield* runLightStack(options).pipe(
      Effect.provide(createMockLayer({ files })),
    );

    return { files, root, manifest };
  });
}

function mockProjectFiles(root: string): Map<string, string> {
  return new Map([
    [path.join(root, "src", "routeTree.gen.ts"), routeTreeSource],
    [path.join(root, "src", "routes", "index.tsx"), ""],
    [path.join(root, "src", "routes", "checkout", "index.tsx"), ""],
    [path.join(root, "src", "routes", "sizing", "$Size.tsx"), ""],
  ]);
}

function createMockLayer({
  calls = [],
  failMessages = new Map(),
  failPaths = new Set(),
  files,
}: {
  readonly calls?: Array<ReadonlyArray<string>>;
  readonly failMessages?: ReadonlyMap<string, string>;
  readonly failPaths?: ReadonlySet<string>;
  readonly files: Map<string, string>;
}) {
  return Layer.mergeAll(
    FileSystem.layerNoop({
      exists: (filePath) => Effect.succeed(files.has(filePath)),
      makeDirectory: () => Effect.void,
      remove: (filePath) =>
        Effect.sync(() => {
          files.delete(filePath);
          for (const key of [...files.keys()]) {
            if (key.startsWith(`${filePath}/`)) {
              files.delete(key);
            }
          }
        }),
      readFileString: (filePath) =>
        Effect.sync(() => {
          const contents = files.get(filePath);

          if (contents === undefined) {
            throw new Error(`Missing fixture file: ${filePath}`);
          }

          return contents;
        }),
      writeFileString: (filePath, contents) =>
        Effect.sync(() => {
          files.set(filePath, contents);
        }),
    }),
    Layer.succeed(
      LighthouseRunner,
      LighthouseRunner.of({
        resolveCli: Effect.succeed("/fake/lighthouse.mjs"),
        runJson: (_file, args) =>
          Effect.sync(() => {
            calls.push(args);
            const url = args.find((arg) => URL.canParse(arg));
            const outputArg = args.find((arg) => arg.startsWith("--output-path="));

            if (url === undefined || outputArg === undefined) {
              throw new Error("Mock Lighthouse call missed URL or output path");
            }

            const urlPath = new URL(url).pathname;
            const failMessage = failMessages.get(urlPath);

            if (failMessage !== undefined) {
              throw new Error(failMessage);
            }

            if (failPaths.has(urlPath)) {
              throw new Error(`Mock Lighthouse failed for ${urlPath}`);
            }

            const lhr = urlPath === "/checkout" ? checkoutLhr() : homeLhr();

            files.set(outputArg.slice("--output-path=".length), JSON.stringify(lhr));
            return { stdout: "", stderr: "" };
          }),
      }),
    ),
  );
}

function expectCliRejected(argv: ReadonlyArray<string>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previousExitCode = process.exitCode;
      process.exitCode = undefined;
      return previousExitCode;
    }),
    () =>
      Effect.gen(function* () {
        const root = process.cwd();
        const files = mockProjectFiles(root);
        const calls: Array<ReadonlyArray<string>> = [];

        yield* runCliEffect(argv).pipe(
          Effect.provide(createMockLayer({ calls, files })),
        );

        expect(calls).toHaveLength(0);
        expect(process.exitCode).toBe(1);
      }),
    (previousExitCode) =>
      Effect.sync(() => {
        process.exitCode = previousExitCode;
      }),
  );
}

function hasReportPath(
  run: { readonly files: Map<string, string>; readonly root: string },
  relativePath: string,
) {
  return run.files.has(path.join(run.root, relativePath));
}

function readJson(
  run: { readonly files: Map<string, string>; readonly root: string },
  relativePath: string,
) {
  return JSON.parse(must(run.files.get(path.join(run.root, relativePath))));
}

function must<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error("Expected fixture value");
  }

  return value;
}
