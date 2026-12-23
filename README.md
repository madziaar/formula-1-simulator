# Formula 1 Simulator

3D street racing on 7 city circuits (Monaco, Venice, Milan, Las Vegas,
Silverstone, Tokyo and Singapore), each with its own layout: a walled street
circuit with a tight hairpin, canal esses, long straights into chicanes, square
city blocks, fast sweepers, an uphill expressway and a street finale. Arcade
physics, no gears, Turbo and DRS on the straights, and keyboard, mouse or an
on-screen wheel. On phones and tablets the HUD switches to a compact touch layout:
steer buttons (or the on-screen wheel), Brake, Gas, Boost, Drift and an Auto
throttle toggle, sized for thumbs and safe-area notches. Modes: quick races
against 9 AI rivals on Easy, Normal or Hard,
time trials against your ghost lap, a 7-round Season with F1 points, and friends
rooms with a lobby and invite links. Race winnings buy constructors and upgrades
in the garage. Three.js for the 3D, plain TypeScript for the UI, and a Worker on
Freebuff Sites with D1 and Sites Realtime. The folder, worker name and storage
keys keep the `apex-gp` id.

## Run it

```sh
bun install
bun run dev   # Vite, the Worker, a local D1 and the realtime helper at http://127.0.0.1:5191
```

`vite.config.ts` starts the realtime helper (`freebuff-realtime/wrangler.jsonc`)
inside the dev server, so one process is enough. If port 5191 is taken, Vite
picks the next free one.

```sh
bun run test              # bun test tests: physics, circuits, AI, races, ghosts, relay, boards, saves, Worker
bun run typecheck
bun run bench             # 10-car physics and AI step, headless
bun run bench:difficulty  # a bot player races every circuit on every difficulty
bun run build             # dist/client and dist/worker/index.js (scripts/postbuild.mjs)
```

## Remix it: where to change things

- **Circuits**: layouts are in `src/game/circuits.ts`, drawn from the start line
  as `straight(len)` and `corner(radius, angle, name)` (degrees, positive to the
  right; a clockwise loop turns +360 in all), with `chicane(...)` for a squeeze
  between walls. Segment options set elevation (`y`), road half-width (`w`), and
  DRS, tunnel, bridge, dirt and pit zones. `src/game/circuit-plan.ts` lays a plan
  out and closes the loop by stretching the straights as little as it can; it
  throws if a plan cannot close. Named corners become the numbered corner boards,
  the minimap numbers and the HUD's next-corner cue. Names, themes, target lap
  times and the Season order are in `src/game/tracks.ts` (`TRACK_DEFINITIONS`,
  `TRACK_ORDER`; new ids also go in `TrackId` in `src/game/types.ts`).
  `tests/tracks.test.ts` checks every layout: closed, no crossings, sensible
  widths and radii, a racing line, an AI that laps it cleanly, and no two alike.
- **Racing line**: `src/game/racing-line.ts` works out each circuit's line (a
  smoothing pass, then a lap-time hill climb that opens hairpins up) and the
  corner speed limits from the same steering and grip limits the physics use.
- **Rivals**: `AI_RIVALS` in `src/game/ai.ts` (names, teams, personality and
  `baseSkill`, from aces near 1.0 to backmarkers near 0.6). `driverTraits` turns
  skill into driving: how close to the limit a driver corners, how late they
  brake, how closely they hold the line, how often they slip up and how well they
  spend Turbo. Rivals drive the player's car physics; they never get extra speed.
- **Difficulty**: in `src/game/ai.ts`, `DIFFICULTY_SKILL` scales rival skill,
  `DIFFICULTY_CAR_CLASS` sets the rivals' car class against yours (a touch below
  on Easy and Normal, level on Hard), and `RUBBER_BAND` caps how much a rival far
  ahead may ease off or far behind may push (a few percent). Where you start on
  the grid is `PLAYER_GRID_SLOT` in `src/game/race.ts`. The choice is saved in
  `profile.settings.difficulty`.
- **Name and branding**: `index.html` (title, description, `theme-color`,
  Open Graph tags), the `title-logo` lockup in `src/ui/overlays.ts`, and the
  palette at the top of `src/style.css`. The game id is `GAME_ID` in
  `src/sdk/freebuff-game-sdk.ts` and `gameId` in `src/worker/index.ts`.
- **Content**: constructors and upgrade costs in `src/game/constructors.ts`.
- **Balance**: car handling in `src/game/physics.ts`, car stats from
  `computeCarSpecs` in `src/game/constructors.ts`, race rules and start grace in
  `src/game/race.ts`. Leaderboard bounds follow each track's `targetLapMs`
  (`src/game/boards.ts`).
- **Art and sound**: there are no model or image files. Cars are built in
  `src/render/carMesh.ts`, circuits in `src/render/trackMesh.ts`, textures are
  painted on canvases in `src/render/textures.ts`, and sounds are synthesised in
  `src/audio/sound.ts`. Static meshes are merged per material
  (`src/render/merge.ts`) so a race draws in about 230 calls; keep new scenery
  static or it will not merge. Fonts are in `public/fonts/`.

## Measuring difficulty

`bun run bench:difficulty [races-per-circuit] [constructor] [upgrade-level] [smart|naive]`
races a bot player (the AI's own driving at skill 0.9, not an ace) against the
field from the usual grid slot on every circuit and difficulty, and prints win
rate, podiums, average finish and the gap from its best lap to the fastest
rival lap. `naive` makes it hold Turbo whenever it is not braking or turning
hard, as many players do. With 5 races a circuit in the stock car, Easy is won
about three races in four, Normal about one in six, and Hard almost never.

## Saves, leaderboards and accounts

The Worker (`src/worker/index.ts`) creates its D1 tables on first use:
`profiles` (one JSON save per player, personal ghost laps included),
`leaderboard`, `guest_merges`, `score_rate`, `rooms`, `feedback`,
`telemetry_events` and `bot_stats`, plus `fb_game_sessions` from
`src/worker/verify-game-token.ts`. The save is also kept in localStorage and
the two copies merge, so a stale tab never erases progress.

Boards are defined in `src/game/boards.ts`, read by both the Worker and the home
screen: best lap per circuit (`lap-<track>-v2`, from half the track's target time
to 10 minutes, with the lap's ghost), best 3-lap race per circuit
(`race-<track>-v2`), most points in one Season (`season`) and career wins
(`wins`). Each has an all-time and a weekly view. Values out of range are
refused; scores are limited to 12 posts a minute.

The circuits were redrawn in layout 2, so the lap and race boards moved to the
`-v2` keys. The first-layout boards (`lap-<track>`, `race-<track>`) stay valid
for cached clients but nothing reads them. A save from before the redraw keeps
its old bests in `legacyBestLaps` / `legacyBestRaces` and drops ghosts recorded
on the old roads (`migrateCircuitLayout` in `src/game/profile-merge.ts`, applied
in the browser and in the Worker's merge). If you redraw a circuit, bump
`CIRCUIT_LAYOUT` and the board suffix the same way.

Accounts use the `fb-game-v1` bridge in `src/sdk/freebuff-game-sdk.ts`. Inside
Freebuff Community the Worker verifies the bridge token (`POST /api/session`)
and the player is `fb:<sub>` under their Freebuff handle. Elsewhere the player
is a guest whose session is stored in localStorage; a returning guest presents
it and keeps the same id (sessions last 30 days). When a browser that played as
a guest signs in, `/api/session` merges that guest into the account
(`mergeGuestIntoAccount`): the profiles merge and the guest's board bests move
over. A guest only ever merges into one account.

Deploying to Freebuff Sites creates the D1 database declared in
`wrangler.jsonc`; the game needs no keys or secrets. `GET /api/admin/metrics`
answers only when the `ADMIN_METRICS_SECRET` secret is set and the request's
`x-admin-secret` header matches it; otherwise it returns 401.

## Multiplayer

**Friends rooms.** Race friends creates a `room-<CODE>` (the Worker accepts names
matching `ROOM_RE`), copies an invite link and opens the lobby: who is in, who is
ready, and the race the host sets up (circuit, laps, AI fill and difficulty).
Guests press Ready; the host's Start goes live once everyone is ready. The start
signal carries the circuit, laps, AI setting, difficulty, a seed and the grid
order, so every client lines up the same race. When a player crosses the line
they send their race time and best lap, so everyone's results fill in as friends
finish; Back to lobby sets up the next one. Someone who opens the link mid-race
can join it from the lobby.

**Invite links.** Inside Freebuff Community the game asks the page to copy the
link (`fb:copy-invite`) and keeps the page URL in step (`fb:sync-params`), so the
link opens the Community post with `?room=<CODE>&mode=friends&level=<track>`;
Community hands those params back to the game, which opens the lobby. On the
game's own site the same link is `https://<site>/?room=<CODE>&...`.

**Quick races** use one public room per circuit (`public-1` to `public-7`). Each
player drives their own car with local physics and broadcasts its pose about 14
times a second. The host, the player who joined first, runs the AI cars, race
clock and start lights, and sends a full keyframe every 2 s; if the host leaves,
the next player takes over from that keyframe (`src/net/relay.ts`, packets in
`src/net/wire.ts`). Bots fill the 10-car grid unless friends turn them off.

A remix should keep the ticket route `POST /api/realtime/ticket`, the room name
pattern, packets under 12 KB, and `freebuff-realtime/worker.js` as a local
helper only (never deploy it as the site's Worker).

## Deploying

Build, then publish with Freebuff Sites using `deploy.json` (the Worker at
`dist/worker/index.js`, assets in `dist/client`, realtime on).
