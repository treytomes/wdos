// Preload only after an explicit trusted action. Preserve native ESM/CJS entry,
// argv, relative imports and require.main rather than importing the runner.
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('wdos test suites require external Node.js 24+');
