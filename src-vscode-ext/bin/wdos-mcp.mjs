#!/usr/bin/env node
// Portable entry point shared by VSIX installs and bundled source checkouts.
import { existsSync } from 'node:fs';
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('wdos MCP requires Node.js 24+.'); process.exit(1);
}
const server = new URL('../dist/server.mjs', import.meta.url);
if (!existsSync(server)) {
  console.error('Missing bundled wdos server. Run npm ci and npm run bundle in src-vscode-ext first.');
  process.exit(1);
}
if (process.argv.includes('--lsp') || process.argv.includes('--bridge')) {
  console.error('This launcher is MCP-only.'); process.exit(1);
}
process.argv.splice(2, 0, '--mcp');
await import(server.href);
