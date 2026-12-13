/**
 * The app's config, as the Node tools and the pacing checks read it: the name
 * and version in `package.json`, which the boot header prints.
 *
 * It is the same file the page fetches (`src/config.js`), so a tool, a check and
 * the console all say what the package says.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bannerLine, readAppConfig } from '../src/config.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The app's name and version, from `package.json`. */
export const APP_CONFIG = readAppConfig(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')));

/** The boot header's line, as the console shows it. */
export const APP_BANNER = bannerLine(APP_CONFIG);

/**
 * A transcript without the header the prompt prints first, and the `restarts:`
 * lines wdos prints where cog-lisp's break loop would open.
 *
 * @param {string} text what a prompt printed
 * @returns {string} it, without the header or the `restarts:` lines
 */
export function stripHeader(text) {
  const header = APP_BANNER.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return text.replace(new RegExp(`^${header}\\n`, 'u'), '').replace(/^restarts:.*\n/gmu, '');
}
