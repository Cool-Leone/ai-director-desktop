/**
 * Shared Playwright loader for browser tests.
 *
 * The open-source source archive intentionally does not hard-code a
 * machine-specific Playwright installation path. Install Playwright in this
 * project before running browser tests:
 *
 *   npm install --save-dev playwright
 *
 * If Playwright lives somewhere else, point this module at it:
 *
 *   PLAYWRIGHT_MODULE_PATH=/path/to/node_modules/playwright
 *
 * Tests use Playwright's `chromium` driver to control Microsoft Edge.
 * See docs/browser-testing.md for details.
 */
const { createRequire } = require('node:module');

const localRequire = createRequire(__filename);

function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_MODULE_PATH) candidates.push(process.env.PLAYWRIGHT_MODULE_PATH);
  candidates.push('playwright');

  let lastError;
  for (const candidate of candidates) {
    try {
      return localRequire(candidate);
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(
    'Playwright is required for browser tests. Run "npm install --save-dev playwright" '
    + 'or set PLAYWRIGHT_MODULE_PATH to an existing Playwright package. '
    + `Last error: ${lastError && lastError.message}`
  );
}

module.exports = loadPlaywright();
