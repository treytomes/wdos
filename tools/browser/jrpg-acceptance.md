# Small JRPG demo — actual-app acceptance

Use a fresh built app session with layers 0/1/2 unused:

```lisp
(run-file "/usr/examples/jrpg-scene.lisp")
```

This card is **not a claim of physical acceptance**. Automated compiled-worker,
native-renderer and recording-audio regressions cover the implementation; the
observations below must be made in the actual app. Do not launch a personal Tauri
profile automatically. In a browser, Enable sound requires a genuine click.

## Quick card

- [ ] Loading shows changing library/asset stages. Escape cancels early and
  later loading at stage boundaries; a second run works with no old graphics.
- [ ] F1 and Help → Controls open the same readable dialog. Arrow keys do not
  move the slime while it is open. Escape closes Help, not the demo.
- [ ] Arrows and held arrows move smoothly. Face:L/R/U/D follows direction.
  Water, trees, boundaries and the signpost refuse movement and briefly flash
  the slime; they do not change its position.
- [ ] “Space: touch sign” appears only when standing in reach. The slime can
  stand behind the board, cannot cross its post, and can walk around it.
  Space opens the sign dialog; closing it restores the same scene.
- [ ] Camera follows in pixels, clamps at map edges, and pins oversized
  viewports to zero. Resize leaves the menu and status bar clean.
- [ ] View Pause/Grid and P/G work. Menus/dialogs/pause stop animation and
  movement; water changes without a brown seam when running.
- [ ] F2 and File → Restart reset player/camera/animation/pause immediately
  without the loading log; grid and sound preferences remain unchanged.
- [ ] If sound is enabled, steps/bumps/sign/UI actions are quiet and distinct.
  View Sound effects/M mutes. Recovery and Exit stop the demo's sound, and
  skipped sounds do not replay later.
- [ ] Escape closes a menu/dialog first, then exits. File → Exit works with
  keyboard and mouse. Host+C interruption followed by Continue/Abort behaves
  correctly; Abort releases the scene and restores the prompt.

## Record only what was observed

App/build:  
OS/engine:  
Input device/layout:  
Audio route (if tested):  
Passed items / exceptions:  

Automated commands:

```sh
npm run paces -- --module graphics --check "JRPG finishing"
npm run paces -- --module graphics --check "JRPG loading"
npm run paces -- --module graphics --check "JRPG sounds"
npm run paces -- --module graphics --check jrpg-scene
npm run typecheck
```
