'use strict';
async function confirmPublisher(vscode, plan, mode) {
  if (mode === 'dry-run') {
    const answer = await vscode.window.showWarningMessage(
      `Dry-run ${plan.repository}/${plan.slug}: the configured trusted publisher will query GitHub and clone/stage a fresh repository. We pass --dry-run; the generic publisher does not commit/push in that mode. Review runner code—it is not sandboxed. Continue?`,
      { modal: true }, 'Run Publisher Dry-run');
    return answer === 'Run Publisher Dry-run';
  }
  if (mode !== 'live') throw new Error('Unknown publisher confirmation mode');
  const answer = await vscode.window.showWarningMessage(
    `Commit and push the reviewed frozen build to ${plan.repository}/${plan.slug}? The generic publisher may add root .nojekyll, rechecks the managed app destination and Pages branch, and never force-pushes. Cancellation/failure after issue cannot roll back remote changes.`,
    { modal: true }, 'Commit and Push');
  return answer === 'Commit and Push';
}
module.exports = { confirmPublisher };
