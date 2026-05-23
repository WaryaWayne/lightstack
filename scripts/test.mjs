import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildLighthouseArgs,
  discoverRoutes,
  extractTanStackRoutePaths,
  parseCliArgs,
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
  passthroughArgs: ["--preset=desktop"],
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

console.log("All tests passed.");
