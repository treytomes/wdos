import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export async function temporaryDirectory(prefix) {
  const root = process.env.OPENCODE_SESSION_ID ? '/tmp/opencode' : tmpdir();
  await fs.mkdir(root, { recursive: true });
  return fs.mkdtemp(join(root, prefix));
}
