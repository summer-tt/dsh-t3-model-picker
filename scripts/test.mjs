import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const scripts = fileURLToPath(new URL('.', import.meta.url))
const suites = (await readdir(scripts)).filter(name => /^verify-.*\.mjs$/.test(name))
const cli = process.env.T3_TEST_DSH_DIR
const browser = process.env.T3_TEST_CHROMIUM
const integration = 'verify-host-favorites-dsh.mjs'
const required = [
  integration,
  'verify-host-favorites.mjs',
  'verify-profile-favorites.mjs',
  'verify-session-controls.mjs',
  'verify-shortcuts.mjs',
  'verify-submission-guard.mjs',
]
const missing = required.filter(name => !suites.includes(name))
if (missing.length) throw new Error(`Missing verification scripts: ${missing.join(', ')}`)

async function verify(name) {
  const start = performance.now()
  const cwd = await mkdtemp(join(tmpdir(), 't3-picker-'))
  try {
    const env = {
      PATH: process.env.PATH, HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd, TMP: cwd, TEMP: cwd,
      DSH_HOME: join(cwd, 'dsh'), DSH_AGENTS_HOME: join(cwd, 'agents'),
      XDG_CACHE_HOME: join(cwd, 'cache'), NO_PROXY: '*', GIT_CONFIG_NOSYSTEM: '1',
    }
    if (name === integration) env.T3_TEST_DSH_DIR = resolve(cli)
    if (name === 'verify-session-controls.mjs') {
      if (process.env.T3_TEST_MAGPIE_DIR) env.T3_TEST_MAGPIE_DIR = resolve(process.env.T3_TEST_MAGPIE_DIR)
      // An explicit browser cache can contain just the headless shell.
      if (browser) env.T3_TEST_CHROMIUM = resolve(browser)
      else if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
        const cache = process.env.PLAYWRIGHT_BROWSERS_PATH
        env.PLAYWRIGHT_BROWSERS_PATH = cache === '0' ? cache : resolve(cache)
      } else {
        env.T3_TEST_CHROMIUM = (await import('playwright')).chromium.executablePath()
      }
    }
    const { stdout } = await run(process.execPath, [join(scripts, name)], { cwd, env, timeout: 120_000 })
    console.log(`PASS ${name} (${Math.round(performance.now() - start)} ms) ${stdout.trim().split('\n').at(-1)}`)
  } catch (error) {
    process.exitCode = 1
    console.error(`FAIL ${name}`, error.stdout ?? '', error.message)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

if (!cli) {
  if (process.argv.includes('--require-dsh')) throw new Error('Set T3_TEST_DSH_DIR to the @deepseek-ai/dsh package directory')
  console.log(`SKIP ${integration} (set T3_TEST_DSH_DIR to include shipped DSH services)`)
}
await Promise.all(suites.filter(name => cli || name !== integration).map(verify))
