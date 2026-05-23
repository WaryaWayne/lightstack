import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const pageRoutes = [
  { name: 'home', path: '/' },
  { name: 'products', path: '/products' },
  { name: 'products-tracksuits', path: '/products/tracksuits' },
  { name: 'products-sweatsuits', path: '/products/sweatsuits' },
  { name: 'products-t-shirts', path: '/products/t-shirts' },
  { name: 'products-t-shirts-black', path: '/products/t-shirts/black' },
  { name: 'products-t-shirts-white', path: '/products/t-shirts/white' },
  { name: 'sizing', path: '/sizing' },
  { name: 'sizing-tracksuits', path: '/sizing/tracksuits' },
  { name: 'sizing-tracksuits-top', path: '/sizing/tracksuits?part=top' },
  {
    name: 'sizing-tracksuits-bottom',
    path: '/sizing/tracksuits?part=bottom',
  },
  { name: 'sizing-sweatsuits', path: '/sizing/sweatsuits' },
  { name: 'sizing-sweatsuits-top', path: '/sizing/sweatsuits?part=top' },
  {
    name: 'sizing-sweatsuits-bottom',
    path: '/sizing/sweatsuits?part=bottom',
  },
  { name: 'sizing-t-shirts', path: '/sizing/t-shirts' },
  { name: 'sizing-t-shirts-top', path: '/sizing/t-shirts?part=top' },
  { name: 'cart', path: '/cart' },
  { name: 'checkout', path: '/checkout' },
  { name: 'orders', path: '/orders' },
  { name: 'payment-cancelled', path: '/payment/cancelled' },
  { name: 'payment-success', path: '/payment/success' },
]

const routesForOrderId = (orderId) =>
  orderId === undefined || orderId.length === 0
    ? pageRoutes
    : [
        ...pageRoutes,
        {
          name: 'payment-success-order',
          path: `/payment/success/${encodeURIComponent(orderId)}`,
        },
        {
          name: 'orders-with-order-id',
          path: `/orders?order_id=${encodeURIComponent(orderId)}`,
        },
      ]

const parseArgs = (argv) => {
  const options = {
    baseUrl: undefined,
    chromeFlags: process.env.LIGHTHOUSE_CHROME_FLAGS ?? '--headless',
    help: false,
    orderId: process.env.LIGHTHOUSE_ORDER_ID?.trim(),
    only: undefined,
    outputRoot:
      process.env.LIGHTHOUSE_OUTPUT_DIR ?? 'agent-artifacts/lighthouse',
  }
  const positionals = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === '--') {
      continue
    }

    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }

    if (arg === '--base-url') {
      options.baseUrl = argv.at((index += 1))
      continue
    }

    if (arg.startsWith('--base-url=')) {
      options.baseUrl = arg.slice('--base-url='.length)
      continue
    }

    if (arg === '--output-dir') {
      options.outputRoot = argv.at((index += 1))
      continue
    }

    if (arg.startsWith('--output-dir=')) {
      options.outputRoot = arg.slice('--output-dir='.length)
      continue
    }

    if (arg === '--chrome-flags') {
      options.chromeFlags = argv.at((index += 1))
      continue
    }

    if (arg.startsWith('--chrome-flags=')) {
      options.chromeFlags = arg.slice('--chrome-flags='.length)
      continue
    }

    if (arg === '--order-id') {
      options.orderId = argv.at((index += 1))
      continue
    }

    if (arg.startsWith('--order-id=')) {
      options.orderId = arg.slice('--order-id='.length)
      continue
    }

    if (arg === '--only') {
      options.only = argv.at((index += 1))
      continue
    }

    if (arg.startsWith('--only=')) {
      options.only = arg.slice('--only='.length)
      continue
    }

    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    }

    positionals.push(arg)
  }

  options.baseUrl =
    options.baseUrl ?? process.env.LIGHTHOUSE_BASE_URL ?? positionals.at(0)

  return options
}

const printHelp = () => {
  console.log(`
Run Lighthouse against the public page routes and save JSON reports for agents.

Usage:
  pnpm lighthouse [base-url]
  pnpm lighthouse -- --base-url=https://2to6x.com
  LIGHTHOUSE_BASE_URL=http://localhost:3000 pnpm lighthouse

Options:
  --base-url <url>       Site origin to audit. Defaults to http://localhost:3000.
  --output-dir <dir>     Report root. Defaults to agent-artifacts/lighthouse.
  --chrome-flags <flags> Chrome flags. Defaults to --headless.
  --order-id <id>        Also audit order-specific payment and lookup URLs.
  --only <list>          Comma-separated route names or paths to audit.

Optional env:
  LIGHTHOUSE_ORDER_ID    Also audit /payment/success/:orderID and /orders?order_id=...
`)
}

const normalizeBaseUrl = (value) => {
  const baseUrl = value ?? 'http://localhost:3000'
  const parsedUrl = new URL(baseUrl)

  return parsedUrl.toString().replace(/\/$/, '')
}

const routeUrl = (baseUrl, routePath) => {
  const relativePath = routePath === '/' ? '' : routePath.replace(/^\//, '')

  return new URL(relativePath, `${baseUrl}/`).toString()
}

const routeMatches = (route, selected) =>
  selected.has(route.name) || selected.has(route.path)

const selectedRoutes = (allRoutes, only) => {
  if (only === undefined || only.trim().length === 0) {
    return allRoutes
  }

  const selected = new Set(
    only
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  )
  const matches = allRoutes.filter((route) => routeMatches(route, selected))

  if (matches.length !== selected.size) {
    const matched = new Set(
      matches.flatMap((route) => [route.name, route.path]),
    )
    const missing = [...selected].filter((value) => !matched.has(value))

    throw new Error(`Unknown route in --only: ${missing.join(', ')}`)
  }

  return matches
}

const timestampForPath = (date) =>
  date
    .toISOString()
    .replaceAll(':', '-')
    .replace(/\.\d{3}Z$/, 'Z')

const run = async () => {
  const options = parseArgs(process.argv.slice(2))

  if (options.help) {
    printHelp()
    return
  }

  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const runStartedAt = new Date()
  const runId = timestampForPath(runStartedAt)
  const outputRoot = path.resolve(options.outputRoot)
  const outputDir = path.join(outputRoot, runId)
  const lighthouseBin = path.resolve(
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'lighthouse.cmd' : 'lighthouse',
  )
  const auditRoutes = selectedRoutes(
    routesForOrderId(options.orderId?.trim()),
    options.only,
  )

  await mkdir(outputDir, { recursive: true })

  const results = []

  console.log(`Writing Lighthouse JSON to ${path.relative('.', outputDir)}`)
  console.log(`Auditing ${auditRoutes.length} route(s) from ${baseUrl}`)

  for (const route of auditRoutes) {
    const url = routeUrl(baseUrl, route.path)
    const outputFile = path.join(outputDir, `${route.name}.json`)
    const startedAt = Date.now()

    console.log(`Running Lighthouse: ${url}`)

    try {
      await execFileAsync(
        lighthouseBin,
        [
          url,
          '--output=json',
          `--output-path=${outputFile}`,
          `--chrome-flags=${options.chromeFlags}`,
          '--quiet',
        ],
        { maxBuffer: 1024 * 1024 * 20 },
      )

      results.push({
        name: route.name,
        path: route.path,
        url,
        status: 'ok',
        outputFile: path.relative(outputRoot, outputFile),
        durationMs: Date.now() - startedAt,
      })
    } catch (error) {
      const errorFile = path.join(outputDir, `${route.name}.error.txt`)
      const stderr = error.stderr === undefined ? '' : String(error.stderr)
      const stdout = error.stdout === undefined ? '' : String(error.stdout)
      const message =
        error.message === undefined ? String(error) : error.message

      await writeFile(
        errorFile,
        [message, stdout, stderr].filter(Boolean).join('\n\n'),
      )

      results.push({
        name: route.name,
        path: route.path,
        url,
        status: 'error',
        errorFile: path.relative(outputRoot, errorFile),
        durationMs: Date.now() - startedAt,
      })

      console.error(`Lighthouse failed for ${url}`)
    }
  }

  const manifest = {
    tool: 'lighthouse',
    runId,
    baseUrl,
    startedAt: runStartedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    outputRoot: path.relative('.', outputRoot),
    outputDir: path.relative('.', outputDir),
    chromeFlags: options.chromeFlags,
    routeCount: auditRoutes.length,
    okCount: results.filter((result) => result.status === 'ok').length,
    errorCount: results.filter((result) => result.status === 'error').length,
    results,
  }

  await writeFile(
    path.join(outputDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  await writeFile(
    path.join(outputRoot, 'latest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )

  console.log(
    `Lighthouse manifest: ${path.relative('.', outputDir)}/manifest.json`,
  )

  if (manifest.errorCount > 0) {
    process.exitCode = 1
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

