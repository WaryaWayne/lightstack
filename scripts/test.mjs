import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Effect, Layer } from "effect";
import {
  ChildProcess,
  FileSystem,
  LighthouseCli,
  ProcessRuntime,
  Terminal,
  buildLighthouseArgs,
  buildRunReports,
  detectRunContext,
  discoverRoutes,
  extractTanStackRoutePaths,
  parseCliArgs,
  runLightStack,
  summarizeLhr,
} from "../src/index.mjs";

const routeTreeSource = readFileSync(
  new URL("../sampleRouteTree.ts", import.meta.url),
  "utf8",
);
const routePaths = extractTanStackRoutePaths(routeTreeSource);

assert.equal(routePaths.includes("/"), true);
assert.equal(routePaths.includes("/checkout"), true);
assert.equal(routePaths.includes("/api/checkout/session"), true);
assert.equal(routePaths.includes("/payment/success/$orderID"), true);

const parsed = parseCliArgs(
  [
    "--",
    "--base-url=http://127.0.0.1:3000/",
    "--only=/,/checkout",
    "--route-param",
    "Size=tracksuits",
    "--route-param",
    "Size=sweatsuits",
    "--route-param",
    "Size=t-shirts",
    "--route-param",
    "orderID=ord_123",
    "--search-param",
    "/sizing/tracksuits?part=top",
    "--search-param=/sizing/tracksuits?part=bottom",
    "--search-param",
    "/orders:order_id=ord_123",
    "--show-environment",
    "--preset=desktop",
    "--throttling-method=provided",
  ],
  {},
  process.cwd(),
);

assert.equal(parsed.baseUrl, "http://127.0.0.1:3000");
assert.equal(parsed.showEnvironment, true);
assert.deepEqual(parsed.only, ["/", "/checkout"]);
assert.deepEqual(parsed.routeParams.get("Size"), [
  "tracksuits",
  "sweatsuits",
  "t-shirts",
]);
assert.deepEqual(parsed.routeParams.get("orderID"), ["ord_123"]);
assert.deepEqual(parsed.searchParamVariants, [
  { route: "/sizing/tracksuits", query: "part=top" },
  { route: "/sizing/tracksuits", query: "part=bottom" },
  { route: "/orders", query: "order_id=ord_123" },
]);
assert.deepEqual(parsed.lighthouseArgs, [
  "--preset=desktop",
  "--throttling-method=provided",
]);

const plan = discoverRoutes(routePaths, parsed);

assert.deepEqual(
  plan.included.map((route) => route.path),
  ["/", "/checkout"],
);
assert.equal(plan.skipped.some((route) => route.rawPath.startsWith("/api/")), true);

const allRoutes = discoverRoutes(routePaths, {
  ...parsed,
  only: [],
});

assert.equal(
  allRoutes.included.some((route) => route.path === "/payment/success/ord_123"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/sizing/tracksuits"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/sizing/sweatsuits"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/sizing/t-shirts"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/sizing/tracksuits?part=top"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/sizing/tracksuits?part=bottom"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/orders?order_id=ord_123"),
  true,
);
assert.equal(
  allRoutes.included.some((route) => route.path.startsWith("/api/")),
  false,
);
assert.equal(
  allRoutes.included.some((route) => route.path === "/google-merchant-products.tsv"),
  false,
);

const lighthouseArgs = buildLighthouseArgs({
  defaultChromeFlags: "--headless=new",
  outputFile: "/tmp/home.json",
  passthroughArgs: ["--preset=desktop", "--output=html", "--output-path=/tmp/nope.html"],
  url: "http://127.0.0.1:3000/",
});

assert.deepEqual(lighthouseArgs, [
  "http://127.0.0.1:3000/",
  "--output=json",
  "--output-path=/tmp/home.json",
  "--chrome-flags=--headless=new",
  "--quiet",
  "--preset=desktop",
]);

assert.deepEqual(detectRunContext("http://localhost:3000").modeHint, "local");
assert.deepEqual(detectRunContext("http://192.168.1.8:3000").detectedFrom, "private-ip");
assert.deepEqual(detectRunContext("http://100.64.12.3:3000").detectedFrom, "tailscale-ip");
assert.deepEqual(detectRunContext("https://example.com").modeHint, "remote-or-preview");

const routeSummary = summarizeLhr({
  durationMs: 1234.56,
  lhr: homeLhr(),
  route: {
    name: "home",
    rawPath: "/",
    path: "/",
    sourceFile: "src/routes/index.tsx",
  },
  url: "http://127.0.0.1:3000/",
});

assert.equal(routeSummary.scores.perf, 83);
assert.equal(routeSummary.metrics.lcpMs, 3400);
assert.equal(routeSummary.metrics.transferKB, 2517);
assert.equal(routeSummary.rawOutputFile, undefined);
assert.equal(routeSummary.issues.some((issue) => issue.id === "budget.performance-score"), true);

const imageIssue = routeSummary.issues.find((issue) => issue.id === "uses-optimized-images");
const metaIssue = routeSummary.issues.find((issue) => issue.id === "meta-description");
const heuristicIssue = routeSummary.issues.find((issue) => issue.id === "insight-slow-css");
const consoleIssue = routeSummary.issues.find((issue) => issue.id === "errors-in-console");
const httpsIssue = routeSummary.issues.find((issue) => issue.id === "is-on-https");

assert.equal(imageIssue?.layer, "code");
assert.equal(imageIssue?.confidence, "high");
assert.equal(imageIssue?.evidenceStatus, "captured");
assert.equal(metaIssue?.layer, "content");
assert.equal(metaIssue?.confidence, "medium");
assert.equal(heuristicIssue?.confidence, "low");
assert.equal(consoleIssue?.layer, "runtime");
assert.equal(consoleIssue?.evidenceStatus, "missing");
assert.equal(httpsIssue?.layer, "environment");

const checkoutSummary = summarizeLhr({
  durationMs: 1000,
  lhr: checkoutLhr(),
  route: {
    name: "checkout",
    rawPath: "/checkout",
    path: "/checkout",
    sourceFile: "src/routes/checkout/index.tsx",
  },
  url: "http://127.0.0.1:3000/checkout",
});

const reports = buildRunReports({
  tool: "light-stack",
  runId: "test-run",
  baseUrl: "http://127.0.0.1:3000",
  routeTreeFile: "src/routeTree.gen.ts",
  startedAt: "2026-05-23T00:00:00.000Z",
  finishedAt: "2026-05-23T00:00:01.000Z",
  outputRoot: "agent-artifacts/lighthouse",
  outputDir: "agent-artifacts/lighthouse/test-run",
  raw: false,
  showEnvironment: false,
  lighthouseArgs: [],
  plannedPages: 2,
  skippedRoutes: [],
  results: [routeSummary, checkoutSummary],
});

assert.equal(reports.summary.raw, "disabled");
assert.equal(reports.summary.runContext.modeHint, "local");
assert.equal(reports.summary.routeSummary.pages, 2);
assert.equal(reports.summary.routeSummary.worstPerf.path, "/");
assert.equal(reports.summary.routeSummary.routesCompact[0].rawOutputFile, undefined);
assert.equal(reports.codeFixes.fixes.some((fix) => fix.layer === "environment"), false);
assert.equal(reports.codeFixes.fixes.some((fix) => fix.id === "is-on-https"), false);
assert.equal(reports.environment.findings.some((finding) => finding.id === "is-on-https"), true);
assert.equal(reports.summary.environment.hiddenByDefault, true);
assert.equal(reports.summary.environment.flag, "--show-environment");

const sortedReports = buildRunReports({
  tool: "light-stack",
  runId: "sort-run",
  baseUrl: "https://example.com",
  routeTreeFile: "src/routeTree.gen.ts",
  startedAt: "2026-05-23T00:00:00.000Z",
  finishedAt: "2026-05-23T00:00:01.000Z",
  outputRoot: "out",
  outputDir: "out/sort-run",
  raw: false,
  showEnvironment: false,
  lighthouseArgs: [],
  plannedPages: 1,
  skippedRoutes: [],
  results: [
    {
      status: "ok",
      path: "/sort",
      scores: {},
      metrics: {},
      issues: [
        findingIssue("z-fix", "z-fix:/sort"),
        findingIssue("a-fix", "a-fix:/sort"),
      ],
    },
  ],
});

assert.deepEqual(
  sortedReports.summary.costMap.map((item) => item.id),
  ["a-fix", "z-fix"],
);
assert.equal(sortedReports.summary.runContext.modeHint, "remote-or-preview");

const defaultRun = await runMockLightStack([
  "--base-url=http://127.0.0.1:3000",
  "--output-dir=out-default",
  "--only=/,/checkout",
]);
assertReportFile(defaultRun, "out-default/latest-summary.json");
assertReportFile(defaultRun, "out-default/latest-summary.md");
assertReportFile(defaultRun, "out-default/latest-code-fixes.json");
assertReportFile(defaultRun, `out-default/${defaultRun.summary.runId}/summary.json`);
assertReportFile(defaultRun, `out-default/${defaultRun.summary.runId}/summary.md`);
assertReportFile(defaultRun, `out-default/${defaultRun.summary.runId}/code-fixes.json`);
assertNoReportFile(defaultRun, "out-default/latest-environment.json");
assertNoReportFile(defaultRun, "out-default/latest-full.json");
assert.equal(hasReportPath(defaultRun, `out-default/${defaultRun.summary.runId}/raw/home.json`), false);
assert.equal(defaultRun.summary.routeSummary.pages, 2);
assert.deepEqual(
  defaultRun.summary.routeSummary.routesCompact.map((route) => route.path),
  ["/", "/checkout"],
);
const defaultCodeFixes = readJsonReport(
  defaultRun,
  "out-default/latest-code-fixes.json",
);
const defaultSummary = readJsonReport(defaultRun, "out-default/latest-summary.json");
assert.equal(defaultCodeFixes.fixes.some((fix) => fix.layer === "environment"), false);
assert.equal("codeFixes" in defaultSummary, false);
assert.equal("environmentFindings" in defaultSummary, false);

const rawRun = await runMockLightStack([
  "--base-url=http://127.0.0.1:3000",
  "--output-dir=out-raw",
  "--raw",
  "--only=/",
]);
assertReportFile(rawRun, `out-raw/${rawRun.summary.runId}/raw/home.json`);
assert.equal(rawRun.summary.raw, "retained");

const environmentRun = await runMockLightStack([
  "--base-url=http://127.0.0.1:3000",
  "--output-dir=out-env",
  "--show-environment",
  "--only=/",
]);
assertReportFile(environmentRun, "out-env/latest-environment.json");
assertReportFile(environmentRun, `out-env/${environmentRun.summary.runId}/environment.json`);
assert.equal(
  readJsonReport(environmentRun, "out-env/latest-environment.json").findings.some(
    (finding) => finding.id === "is-on-https",
  ),
  true,
);

const onlyRun = await runMockLightStack([
  "--base-url=http://127.0.0.1:3000",
  "--output-dir=out-only",
  "--only=/checkout",
]);
assert.deepEqual(
  onlyRun.summary.routeSummary.routesCompact.map((route) => route.path),
  ["/checkout"],
);

console.log("All tests passed.");

function homeLhr() {
  return {
    requestedUrl: "http://127.0.0.1:3000/",
    finalDisplayedUrl: "http://127.0.0.1:3000/",
    categories: {
      performance: { score: 0.83 },
      accessibility: { score: 0.96 },
      "best-practices": { score: 0.78 },
      seo: { score: 0.92 },
    },
    audits: {
      "largest-contentful-paint": { numericValue: 3400.4 },
      "total-blocking-time": { numericValue: 151.2 },
      "cumulative-layout-shift": { numericValue: 0.01234 },
      "total-byte-weight": { numericValue: 2517 * 1024 },
      "uses-optimized-images": {
        id: "uses-optimized-images",
        title: "Efficiently encode images",
        score: 0,
        scoreDisplayMode: "numeric",
        details: {
          overallSavingsBytes: 1952 * 1024,
          items: [
            {
              url: "http://127.0.0.1:3000/assets/hero.jpg",
              wastedBytes: 1952 * 1024,
            },
          ],
        },
      },
      "meta-description": {
        id: "meta-description",
        title: "Document does not have a meta description",
        score: 0,
        scoreDisplayMode: "binary",
      },
      "errors-in-console": {
        id: "errors-in-console",
        title: "Browser errors were logged to the console",
        score: 0,
        scoreDisplayMode: "binary",
      },
      "insight-slow-css": {
        id: "insight-slow-css",
        title: "CSS insight",
        score: 0.5,
        scoreDisplayMode: "numeric",
        details: { type: "debugdata" },
      },
      "is-on-https": {
        id: "is-on-https",
        title: "Does not use HTTPS",
        score: 0,
        scoreDisplayMode: "binary",
      },
    },
  };
}

function checkoutLhr() {
  return {
    requestedUrl: "http://127.0.0.1:3000/checkout",
    finalDisplayedUrl: "http://127.0.0.1:3000/checkout",
    categories: {
      performance: { score: 0.95 },
      accessibility: { score: 1 },
      "best-practices": { score: 1 },
      seo: { score: 1 },
    },
    audits: {
      "largest-contentful-paint": { numericValue: 1200 },
      "total-blocking-time": { numericValue: 30 },
      "total-byte-weight": { numericValue: 120 * 1024 },
      charset: {
        id: "charset",
        title: "Charset declaration is missing or occurs too late in the HTML",
        score: 0,
        scoreDisplayMode: "binary",
      },
    },
  };
}

function findingIssue(id, fingerprint) {
  return {
    id,
    layer: "code",
    severity: "medium",
    confidence: "medium",
    evidenceStatus: "missing",
    fingerprint,
    pages: ["/sort"],
    evidence: [],
    savingsKB: 0,
    savingsMs: 0,
    fix: `Fix ${id}.`,
  };
}

async function runMockLightStack(argv) {
  const root = "/mock-project";
  const files = new Map([
    [path.join(root, "src", "routeTree.gen.ts"), routeTreeSource],
  ]);
  const options = parseCliArgs(argv, {}, root);
  const layer = createMockLayer({ files, root });
  const summary = await Effect.runPromise(runLightStack(options).pipe(Effect.provide(layer)));

  return { files, root, summary };
}

function createMockLayer({ files, root }) {
  return Layer.mergeAll(
    Layer.succeed(FileSystem, {
      access: (filePath) => Effect.sync(() => files.has(filePath)),
      exists: (filePath) => Effect.sync(() => files.has(filePath)),
      mkdir: () => Effect.void,
      removeFile: (filePath) =>
        Effect.sync(() => {
          files.delete(filePath);
          for (const key of [...files.keys()]) {
            if (key.startsWith(`${filePath}/`)) {
              files.delete(key);
            }
          }
        }),
      readFile: (filePath) =>
        Effect.sync(() => {
          const contents = files.get(filePath);

          if (contents === undefined) {
            throw new Error(`Missing fixture file: ${filePath}`);
          }

          return contents;
        }),
      writeFile: (filePath, contents) =>
        Effect.sync(() => {
          files.set(filePath, contents);
        }),
    }),
    Layer.succeed(Terminal, {
      error: () => Effect.void,
      log: () => Effect.void,
    }),
    Layer.succeed(ChildProcess, {
      execFile: (_file, args) =>
        Effect.sync(() => {
          const url = args.find((arg) => URL.canParse(arg));
          const outputArg = args.find((arg) => arg.startsWith("--output-path="));

          if (url === undefined || outputArg === undefined) {
            throw new Error("Mock Lighthouse call missed URL or output path");
          }

          const urlPath = new URL(url).pathname;
          const lhr = urlPath === "/checkout" ? checkoutLhr() : homeLhr();

          files.set(outputArg.slice("--output-path=".length), JSON.stringify(lhr));
          return { stdout: "", stderr: "" };
        }),
    }),
    Layer.succeed(LighthouseCli, {
      resolve: () => Effect.succeed("/fake/lighthouse.mjs"),
    }),
    Layer.succeed(ProcessRuntime, {
      cwd: () => root,
      env: () => ({}),
      execPath: () => "/usr/bin/node",
      setExitCode: () => Effect.void,
    }),
  );
}

function assertReportFile(run, relativePath) {
  assert.equal(
    hasReportPath(run, relativePath),
    true,
    `Expected report file ${relativePath}`,
  );
}

function assertNoReportFile(run, relativePath) {
  assert.equal(
    hasReportPath(run, relativePath),
    false,
    `Expected no report file ${relativePath}`,
  );
}

function hasReportPath(run, relativePath) {
  return run.files.has(path.join(run.root, relativePath));
}

function readJsonReport(run, relativePath) {
  return JSON.parse(run.files.get(path.join(run.root, relativePath)));
}
