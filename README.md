# Landmine Duel

1v1 turn-based landmine game (hot-seat, one screen) built with three.js on your `Map.glb`, `Landmine.glb` and `ThePlayer_1.glb`.

Players take turns walking onto landmines that all look the same. A dud clicks and passes the turn. A live mine ends the game for whoever stepped on it. The player not on turn spectates.

Controls: W/A/S/D walk, mouse look (click the view or drag), C crouch, M mute.

## Play on GitHub Pages
`index.html` at the repo root is the complete, self-contained game (assets and code embedded).
Settings -> Pages -> Deploy from a branch -> your branch, `/ (root)`. Open `https://<user>.github.io/<repo>/`.

## Build from source
```
npm install
npm test        # pure rules tests (mine placement, turn logic)
npm run build   # writes index.html and dist/
```
Pinned: three 0.160.0, esbuild 0.28.2.

## Layout
- `src/rules.js` pure rules: non-overlapping mine placement, live-mine pick, turn engine
- `src/main.js` scene, input, avatars, mines, explosion, HUD
- `src/template.html` page and styles
- `assets/` the three GLB files
- `test/rules.test.mjs` node tests

Tuning (speeds, mine gap, trigger size) lives in the `CFG` block at the top of `src/main.js`.
