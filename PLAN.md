# Canvas Plan — Next Steps

This canvas captures the ordered next steps from the chat and the attached project context (menu hub, screenshots, and docs). Each step lists what it needs before it can be done.

```mermaid
flowchart TD
  A[1. Review menu architecture] --> B[2. Verify responsive hub]
  B --> C[3. Check submenu flows]
  C --> D[4. Wire option settings]
  D --> E[5. Validate types & tests]
  E --> F[6. Build & preview]
  F --> G[7. Document / ship]
```

## Ordered next steps

### 1. Review the menu architecture
- **What:** Confirm the `GameOverlays` page state (`home`, `modes`, `quick`, `timetrial`, `season`, `friends`, `records`, `options`) and the shared top bar/panel/Back pattern.
- **Needs:** Read `src/ui/overlays.ts` and the menu section of `src/style.css`.

### 2. Verify the responsive hub
- **What:** Check the hub (selected track card, 7-track strip, Play button, daily hotlap, private room) at desktop, tablet and phone widths.
- **Needs:** Screenshots (`menu-desktop.png`, `menu-mobile.png`, `menu-after-review.png`) and a browser preview; no code changes if layout matches the design.

### 3. Check every submenu flow
- **What:** Walk through Race modes, Quick race, Time trial, Season, Friends, Records and Options, ensuring Back always returns one level and Start launches the correct race.
- **Needs:** Existing callbacks already wired in `src/main.ts`; a manual click-through in the preview.

### 4. Confirm option settings apply immediately
- **What:** Change Driving / Audio / Display settings and verify they update the live game and persist to the profile.
- **Needs:** `onSetSetting` callback in `src/main.ts`, `profile.settings` fields, `saveProgress()` and localStorage.
- **Checks:** `bun run typecheck` and `bun run test` after any edits.

### 5. Run typecheck and tests
- **What:** Ensure the menu changes did not break game logic, worker tests, or TypeScript.
- **Needs:** `bun install` (if dependencies are missing), then `bun run typecheck` and `bun run test`.

### 6. Build and preview
- **What:** Produce the production client/worker bundles and check the built app in a browser.
- **Needs:** `bun run build`; for the full experience `bun run dev` (Vite + Worker + local D1 + realtime helper).

### 7. Document and ship
- **What:** Update `README.md` or the plan docs if the menu flow or controls changed, then publish with Freebuff Sites using `deploy.json`.
- **Needs:** Final screenshots/verification notes and the `deploy.json` manifest.

## Progress

- [x] 1. Menu architecture reviewed (`GameOverlays` page state and shared shell confirmed).
- [x] 2. Responsive hub: preview started (`allowedHosts` enabled in `vite.config.ts`); manual visual check left to the open preview.
- [x] 3. Submenu flows reviewed in code (`modes`, `quick`/`timetrial`, `season`, `friends`, `records`, `options`).
- [x] 4. Option settings reviewed (`onSetSetting` applies and saves settings).
- [x] 5. `bun run typecheck` passes and `bun run test` passes (80/80).
- [x] 6. `bun run build` succeeds; dev preview is live at the preview URL; `bun run bench` passes.
- [ ] 7. Documentation/publish: final manual browser check and deploy with `deploy.json`.

## What each step needs at a glance

| Step | Needs |
|------|-------|
| 1. Menu architecture | `src/ui/overlays.ts`, `src/style.css` |
| 2. Responsive hub | Browser preview + screenshots |
| 3. Submenu flows | `src/main.ts` callbacks |
| 4. Options | `onSetSetting`, `profile.settings`, `saveProgress()` |
| 5. Checks | `bun run typecheck`, `bun run test` |
| 6. Build | `bun run build`, `vite.config.ts` |
| 7. Ship | `README.md`, `deploy.json`, Freebuff Sites |
