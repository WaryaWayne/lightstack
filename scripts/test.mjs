import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildLighthouseArgs,
  buildRunSummary,
  discoverRoutes,
  extractTanStackRoutePaths,
  parseCliArgs,
  summarizeLhr,
} from "../src/index.mjs";

const routeTreeSource = readFileSync(new URL("../sampleRouteTree.ts", import.meta.url), "utf8");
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
    "--preset=desktop",
    "--throttling-method=provided",
  ],
  {},
  process.cwd(),
);

assert.equal(parsed.baseUrl, "http://127.0.0.1:3000");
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

const routeSummary = summarizeLhr({
  durationMs: 1234.56,
  lhr: {
    requestedUrl: "http://127.0.0.1:3000/",
    finalDisplayedUrl: "http://127.0.0.1:3000/",
    categories: {
      performance: { score: 0.83 },
      accessibility: { score: 0.96 },
      "best-practices": { score: 0.78 },
      seo: { score: 1 },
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
      charset: {
        id: "charset",
        title: "Charset declaration is missing or occurs too late in the HTML",
        score: 0,
        scoreDisplayMode: "binary",
      },
    },
  },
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
assert.equal(routeSummary.issues.some((issue) => issue.id === "uses-optimized-images"), true);

const checkoutSummary = summarizeLhr({
  durationMs: 1000,
  lhr: {
    requestedUrl: "http://127.0.0.1:3000/checkout",
    finalDisplayedUrl: "http://127.0.0.1:3000/checkout",
    categories: {
      performance: { score: 0.95 },
      accessibility: { score: 1 },
      "best-practices": { score: 1 },
      seo: { score: 1 },
    },
    audits: {
      charset: {
        id: "charset",
        title: "Charset declaration is missing or occurs too late in the HTML",
        score: 0,
        scoreDisplayMode: "binary",
      },
    },
  },
  route: {
    name: "checkout",
    rawPath: "/checkout",
    path: "/checkout",
    sourceFile: "src/routes/checkout/index.tsx",
  },
  url: "http://127.0.0.1:3000/checkout",
});

const runSummary = buildRunSummary({
  tool: "light-stack",
  runId: "test-run",
  baseUrl: "http://127.0.0.1:3000",
  routeTreeFile: "src/routeTree.gen.ts",
  startedAt: "2026-05-23T00:00:00.000Z",
  finishedAt: "2026-05-23T00:00:01.000Z",
  outputRoot: "agent-artifacts/lighthouse",
  outputDir: "agent-artifacts/lighthouse/test-run",
  raw: false,
  lighthouseArgs: [],
  plannedPages: 2,
  skippedRoutes: [],
  results: [routeSummary, checkoutSummary],
});

assert.equal(runSummary.raw, "disabled");
assert.equal(runSummary.summary.worstPerf, "/");
assert.equal(runSummary.priorities.length > 0, true);
assert.equal(runSummary.routes[0].rawOutputFile, undefined);
assert.deepEqual(
  runSummary.priorities.find((priority) => priority.id === "charset")?.pages,
  ["/", "/checkout"],
);

console.log("All tests passed.");
