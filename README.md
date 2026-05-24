# light-stack

Run Lighthouse across every page route in a TanStack Router generated route tree.

```sh
pnpm exec light-stack --base-url=http://127.0.0.1:3000
bunx light-stack --base-url=http://127.0.0.1:3000 --preset=desktop
npx light-stack --base-url=http://127.0.0.1:3000 --only=/,/checkout
```

By default the CLI looks for `src/routeTree.gen.ts`, reads the generated TanStack
route types, skips API routes, skips asset-like routes, and writes compact
agent-first summaries under `agent-artifacts/lighthouse`.

Primary outputs:

- `agent-artifacts/lighthouse/latest-summary.md`
- `agent-artifacts/lighthouse/latest-summary.json`
- `agent-artifacts/lighthouse/latest-code-fixes.json`
- `agent-artifacts/lighthouse/<run-id>/summary.md`
- `agent-artifacts/lighthouse/<run-id>/summary.json`
- `agent-artifacts/lighthouse/<run-id>/code-fixes.json`

The summary stays compact with route scores, a ranked cost map, run-context
metadata, and links to targeted report files. `code-fixes.json` contains only
agent-actionable code, content, and runtime fixes. Local/dev environment findings
such as HTTPS, HTTP/2, redirects, cache, and compression are hidden by default;
pass `--show-environment` to also write:

- `agent-artifacts/lighthouse/latest-environment.json`
- `agent-artifacts/lighthouse/<run-id>/environment.json`

Full Lighthouse JSON is not retained by default. Pass `--raw` to keep it under
`agent-artifacts/lighthouse/<run-id>/raw/`.

You can also wire the local repo script:

```json
{
  "scripts": {
    "lighthouse": "node scripts/lighthouse.mjs"
  }
}
```

All unrecognized arguments are passed through to Lighthouse:

```sh
pnpm exec light-stack --base-url=http://127.0.0.1:3000 --preset=desktop --throttling-method=provided
```

Dynamic TanStack routes are audited when you provide values:

```sh
pnpm exec light-stack --base-url=http://127.0.0.1:3000 --route-param orderID=ord_123
```

Repeat a route param to audit multiple dynamic path values:

```sh
pnpm exec light-stack \
  --base-url=http://127.0.0.1:3000 \
  --route-param Size=tracksuits \
  --route-param Size=sweatsuits \
  --route-param Size=t-shirts
```

Search-param URL variants are explicit and route-scoped:

```sh
pnpm exec light-stack \
  --base-url=http://127.0.0.1:3000 \
  --route-param Size=tracksuits \
  --search-param '/sizing/tracksuits?part=top' \
  --search-param '/sizing/tracksuits?part=bottom' \
  --search-param '/orders?order_id=ord_123'
```

Useful project options:

- `--route-tree <file>`: use a generated tree outside `src/routeTree.gen.ts`.
- `--output-dir <dir>`: choose the Lighthouse report root.
- `--raw`: retain full Lighthouse JSON under the run's `raw/` directory.
- `--only <list>`: audit selected route names or paths.
- `--route-param <name=value>`: add one dynamic path value; repeat for more.
- `--include-api`: include `/api` routes.
- `--include-assets`: include asset routes such as `.tsv`.
- `--search-param <route?key=value>`: add a query-string route variant.
- `--show-environment`: write the hidden environment report.
- `--dry-run`: print the route plan without launching Lighthouse.
