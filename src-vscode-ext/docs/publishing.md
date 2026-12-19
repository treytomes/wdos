# Explicit publisher dry-run and live confirmation

Publishing is separate from packaging, preview and benchmarks. The publisher
commands require explicit configuration and the last accepted matching package
build. **No repository, deployment, network call, commit or push is inferred.**
No publisher is added to the companion project by default.

After selecting/reviewing your actual destination, configure:

```json
{
  "publishers": [{
    "name": "My reviewed deployment",
    "runner": "publish-app.mjs",
    "package": "My application",
    "repository": "YOUR-OWNER/YOUR-SITE",
    "appName": "My application",
    "wait": false,
    "timeoutMs": 900000
  }]
}
```

Replace the placeholder repository yourself. `package` names a `packages` entry;
`repository` is explicit OWNER/REPO, not a URL or local Git remote. `appName`
uses the generic publisher's safe lowercase ASCII URL component. The runner is
a canonical workspace-relative standalone `.mjs` implementing lisp-wdos's
existing `publish-app.mjs` CLI contract. It is **trusted host code, not sandboxed**:
review its code/hash; arbitrary replacements could have different effects.
The extension captures runner bytes and invokes static-site mode only, never
automatic source rebuilding or a shell command.

## Two explicit actions

**Run Configured Publisher Dry-run (Uses GitHub)** first verifies the complete
accepted shipping inventory and makes a frozen local site/runner snapshot.
Missing/extra/hidden/symlink files, unexpected directories and changed hashes
refuse. Original source/output is unchanged. Preparation runs no code/network.
It then shows the target/receipt and requests modal network consent. Only
**Run Publisher Dry-run** issues the runner with explicit `--repo` and `--dry-run`.
The generic publisher queries GitHub, clones/stages a fresh repository but does
not commit/push. This is not offline packaging or a remote snapshot/lock.
Cancel/refused dialog issues no runner; the prepared receipt remains.

**Publish Reviewed Package** requires a successful dry-run for the same frozen
plan/build/configuration, completed within15 minutes. A separate **Commit and
Push** modal names OWNER/REPO/app-path and the possible root `.nojekyll` change.
Public options cannot supply confirmation. A fresh one-use internal grant and
reverified site/runner hashes gate issue. Every live attempt, including failure,
requires a new explicit dry-run before another attempt; no automatic retry occurs.
The existing generic publisher retains its configured branch-based Pages-from-`/`,
managed destination, homepage/other-app, outside-path and normal non-force
push/concurrent-update checks. Live makes a new clone and rechecks remote state.

**Cancel Publisher** terminates the process tree, escalates after500ms and
bounds cleanup at1500ms. An issued commit/push may already have completed, even
after timeout/failure: **there is no rollback**. Output/status is retained;
successful process exit is not automatically called a deployment. Review the
publisher's commit/Pages evidence independently. Its original prepared clones
remain governed by that script's inspection/cleanup policy.

## Bounds and validation

Frozen sites:32MiB/2048 files/16 levels; runner:4MiB. Storage admits64 plans within
128MiB, reserving site/runner/output space before preparation and checking output
space before execution. A plan retains at most16 executions, each with4MiB
combined stdout/stderr. Verification uses one temporary extra site copy.
Node runs with256MiB JS heap and an explicit1..900-second outer deadline;
`wait` is live-only. Failed plans/receipts are not silently deleted. Archive/
remove explicitly when admission refuses. No crash, hostile-concurrency,
arbitrary-Git-hook or licensing guarantee is made.

`npm run test:publisher` exercises actual VS Code config/build/local preparation.
VS Code1.90 extension-test mode **refuses modal dialogs**: the test verifies
target-bearing refusal issues no runner, never bypasses confirmation.
Unit tests use isolated synthetic runners for approval/Cancel, one-use grants,
argv, tampering and uncertain live cancellation. The original generic publisher's
seven offline tests retain destination/branch/normal-push safety with injected
command doubles. These checks make **no real GitHub requests, commits, pushes
or publications**. Actual modal approval/authenticated deployment/platform
variants remain explicit user operations, not automated certification.
