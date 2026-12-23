import { describe, expect, test } from 'bun:test'
import { DEFAULT_UPGRADES } from '../src/game/constructors'
import {
  buildReferenceGhost,
  decodeGhostLap,
  encodeGhostLap,
  GhostRecorder,
  sampleGhostAtTime,
} from '../src/game/ghost'
import { EMPTY_INPUT } from '../src/game/physics'
import { RaceSimulation } from '../src/game/race'
import { getCompiledTrack } from '../src/game/tracks'
import { RacingRelay, type RaceStartPayload, type RealtimeTransport } from '../src/net/relay'
import { byteLength, MAX_FRAME_BYTES } from '../src/net/wire'

describe('Ghost Lap Compression & Replay', () => {
  test('encodes a ghost lap compactly (under 140 bytes a second) and replays smoothly across wraparound', () => {
    const track = getCompiledTrack('monaco')
    const ref = buildReferenceGhost(track, 'dax_drift')
    const encoded = encodeGhostLap(ref)
    expect(encoded.length).toBeLessThan((ref.lapMs / 1000) * 140)

    const decoded = decodeGhostLap(encoded)
    expect(decoded).not.toBeNull()
    expect(decoded!.trackId).toBe('monaco')
    expect(decoded!.driverName).toBe('dax_drift')
    expect(decoded!.samples.length).toBe(ref.samples.length)

    // Sample midpoint & wraparound cleanly
    const pMid = sampleGhostAtTime(decoded!, ref.lapMs * 0.5, track)
    const pWrap = sampleGhostAtTime(decoded!, ref.lapMs + 150, track)
    expect(pMid).not.toBeNull()
    expect(pWrap).not.toBeNull()
    expect(Number.isFinite(pMid!.x)).toBe(true)
    expect(Number.isFinite(pWrap!.z)).toBe(true)
  })

  test('GhostRecorder records at 10 Hz and builds valid lap', () => {
    const track = getCompiledTrack('tokyo')
    const sim = new RaceSimulation({
      trackId: 'tokyo',
      mode: 'timetrial',
      playerId: 'p1',
      playerName: 'Tester',
      playerTag: 'TST',
      playerConstructor: 'papaya',
      playerUpgrades: DEFAULT_UPGRADES,
      arcadeDrs: true,
    })
    const rec = new GhostRecorder()
    for (let i = 0; i < 60 * 3; i++) {
      sim.step({ ...EMPTY_INPUT, throttle: 1 }, 1 / 60)
      rec.record(sim.playerCar, i * 16.67)
    }
    const lap = rec.finish('tokyo', 'papaya', 'Tester', 30_000)
    expect(lap).not.toBeNull()
    expect(lap!.samples.length).toBeGreaterThanOrEqual(20)
  })
})

describe('Multiplayer Relay Host Election, Ticket Renewal & Host Migration', () => {
  function makeMockTransport() {
    const broadcasts: Array<{ event: string; data: unknown }> = []
    const presences: unknown[] = []
    const transport: RealtimeTransport = {
      broadcast(event, data) {
        broadcasts.push({ event, data })
        return true
      },
      presence(data) {
        presences.push(data)
        return true
      },
      close() {},
    }
    return { transport, broadcasts, presences }
  }

  test('keeps every outgoing frame <= 12 KiB and survives 5-min ticket renewal & host migration', () => {
    let clock = 10_000
    const now = () => clock
    const tA = makeMockTransport()
    const tB = makeMockTransport()

    let bMigratedToHost = false
    const relayA = new RacingRelay(
      { handle: 'alice', tag: 'ALI', constructorId: 'silver', trackId: 'monaco', mode: 'friends' },
      tA.transport,
      {},
      now,
    )
    clock += 200
    const relayB = new RacingRelay(
      { handle: 'bob', tag: 'BOB', constructorId: 'rosso', trackId: 'monaco', mode: 'friends' },
      tB.transport,
      {
        onHostMigrated: (_hostId, becameHost) => {
          bMigratedToHost = becameHost
        },
      },
      now,
    )

    relayA.receive({ type: 'ready', connectionId: 'conn-a1', userId: 'u-alice' })
    relayB.receive({ type: 'ready', connectionId: 'conn-b1', userId: 'u-bob' })

    const presA = tA.presences[tA.presences.length - 1]
    const presB = tB.presences[tB.presences.length - 1]
    expect(byteLength(presA)).toBeLessThan(950)

    const members = [
      { connectionId: 'conn-a1', userId: 'u-alice', data: presA },
      { connectionId: 'conn-b1', userId: 'u-bob', data: presB },
    ]
    relayA.receive({ type: 'presence', members })
    relayB.receive({ type: 'presence', members })

    // Deterministic host: Alice joined earlier
    expect(relayA.isHost).toBe(true)
    expect(relayB.isHost).toBe(false)

    // Run simulation and flush host keyframe + AI delta; verify frame <= 12 KiB!
    const simA = new RaceSimulation({
      trackId: 'monaco',
      mode: 'friends',
      playerId: 'u-alice',
      playerName: 'alice',
      playerTag: 'ALI',
      playerConstructor: 'silver',
      playerUpgrades: DEFAULT_UPGRADES,
      arcadeDrs: true,
      aiOnlyShowcase: true,
    })
    const simB = new RaceSimulation({
      trackId: 'monaco',
      mode: 'friends',
      playerId: 'u-bob',
      playerName: 'bob',
      playerTag: 'BOB',
      playerConstructor: 'rosso',
      playerUpgrades: DEFAULT_UPGRADES,
      arcadeDrs: true,
      aiOnlyShowcase: true,
    })
    for (let i = 0; i < 120; i++) simA.step(EMPTY_INPUT, 1 / 60)

    clock += 2500 // Trigger keyframe flush!
    expect(relayA.flush(simA)).toBe(true)
    expect(tA.broadcasts.length).toBeGreaterThan(0)
    const kfPacket = tA.broadcasts[tA.broadcasts.length - 1]
    expect(byteLength(kfPacket.data)).toBeLessThanOrEqual(MAX_FRAME_BYTES)

    // Deliver host keyframe to peer B
    relayB.receive(
      {
        type: 'broadcast',
        connectionId: 'conn-a1',
        userId: 'u-alice',
        event: kfPacket.event,
        data: kfPacket.data,
      },
      simB,
    )
    expect(relayB.cachedKeyframe).not.toBeNull()
    expect(simB.raceTimeMs).toBe(Math.round(simA.raceTimeMs))

    // Simulate 5-minute ticket renewal overlap for Alice (two connections, higher revision wins!)
    relayA.receive({ type: 'ready', connectionId: 'conn-a2', userId: 'u-alice' })
    const presA2 = tA.presences[tA.presences.length - 1]
    const overlapMembers = [
      { connectionId: 'conn-a1', userId: 'u-alice', data: presA },
      { connectionId: 'conn-a2', userId: 'u-alice', data: presA2 },
      { connectionId: 'conn-b1', userId: 'u-bob', data: presB },
    ]
    relayA.receive({ type: 'presence', members: overlapMembers })
    relayB.receive({ type: 'presence', members: overlapMembers })
    expect(relayA.activePeers.length).toBe(2) // Deduplicated!
    expect(relayA.isHost).toBe(true)
    expect(relayB.currentHostId).toBe('conn-a2')

    // Now Alice disconnects -> Seamless Host Migration to Bob!
    relayB.receive(
      {
        type: 'presence',
        members: [{ connectionId: 'conn-b1', userId: 'u-bob', data: presB }],
      },
      simB,
    )
    expect(bMigratedToHost).toBe(true)
    expect(relayB.isHost).toBe(true)
    expect(simB.raceTimeMs).toBe(Math.round(simA.raceTimeMs))
  })

  test('dynamically spawns remote human cars mid-race, syncs both directions smoothly, and handles same-userId two-tab sessions', () => {
    let clock = 20_000
    const now = () => clock
    const tHost = makeMockTransport()
    const tGuest = makeMockTransport()

    const sessionHost = 'sess-host-tab1'
    const sessionGuest = 'sess-guest-tab2'

    // Both tabs share the SAME userId (e.g. same signed-in account in two browser tabs!)
    const sharedUserId = 'fb:same_user_123'

    const simHost = new RaceSimulation({
      trackId: 'monaco',
      mode: 'friends',
      laps: 3,
      playerId: sessionHost,
      playerName: 'alice',
      playerTag: 'ALI',
      playerConstructor: 'silver',
      playerUpgrades: DEFAULT_UPGRADES,
      arcadeDrs: true,
      gridSize: 10,
      fillWithBots: true,
      playerGridSlot: 5,
    })

    const simGuest = new RaceSimulation({
      trackId: 'monaco',
      mode: 'friends',
      laps: 3,
      playerId: sessionGuest,
      playerName: 'alice_tab2',
      playerTag: 'AL2',
      playerConstructor: 'rosso',
      playerUpgrades: DEFAULT_UPGRADES,
      arcadeDrs: true,
      gridSize: 10,
      fillWithBots: true,
      playerGridSlot: 6,
    })

    // Deterministic slot-independent AI IDs must match 1:1 between Host and Guest!
    const hostAiIds = simHost.cars.filter((c) => !c.isHuman).map((c) => c.id)
    const guestAiIds = simGuest.cars.filter((c) => !c.isHuman).map((c) => c.id)
    expect(hostAiIds).toEqual(guestAiIds)

    const relayHost = new RacingRelay(
      {
        session: sessionHost,
        handle: 'alice',
        tag: 'ALI',
        constructorId: 'silver',
        trackId: 'monaco',
        mode: 'friends',
        laps: 3,
        withBots: true,
      },
      tHost.transport,
      {
        onPeersChange: (peers) => {
          const remotes = peers
            .filter((p) => p.identity.session !== sessionHost)
            .map((p) => ({
              id: p.identity.session,
              name: p.identity.handle,
              tag: p.identity.tag,
              constructorId: p.identity.constructorId,
            }))
          simHost.syncRemoteHumans(remotes, relayHost.getRemotePoses())
        },
      },
      now,
    )

    clock += 100
    const relayGuest = new RacingRelay(
      {
        session: sessionGuest,
        handle: 'alice_tab2',
        tag: 'AL2',
        constructorId: 'rosso',
        trackId: 'monaco',
        mode: 'friends',
        laps: 3,
        withBots: true,
      },
      tGuest.transport,
      {
        onPeersChange: (peers) => {
          const remotes = peers
            .filter((p) => p.identity.session !== sessionGuest)
            .map((p) => ({
              id: p.identity.session,
              name: p.identity.handle,
              tag: p.identity.tag,
              constructorId: p.identity.constructorId,
            }))
          simGuest.syncRemoteHumans(remotes, relayGuest.getRemotePoses())
        },
      },
      now,
    )

    relayHost.receive({ type: 'ready', connectionId: 'c-host', userId: sharedUserId }, simHost)
    relayGuest.receive({ type: 'ready', connectionId: 'c-guest', userId: sharedUserId }, simGuest)

    const presHost = tHost.presences[tHost.presences.length - 1]
    const presGuest = tGuest.presences[tGuest.presences.length - 1]
    expect(byteLength(presHost)).toBeLessThan(950)

    const members = [
      { connectionId: 'c-host', userId: sharedUserId, data: presHost },
      { connectionId: 'c-guest', userId: sharedUserId, data: presGuest },
    ]
    relayHost.receive({ type: 'presence', members }, simHost)
    relayGuest.receive({ type: 'presence', members }, simGuest)

    // Both peers must see 2 unique humans (dedup by userId::session!) and spawn each other's car!
    expect(relayHost.activePeers.length).toBe(2)
    expect(relayGuest.activePeers.length).toBe(2)
    expect(relayHost.isHost).toBe(true)
    expect(relayGuest.isHost).toBe(false)

    // Grid size stays 10 (trailing AI replaced cleanly by the remote human!)
    expect(simHost.cars.length).toBe(10)
    expect(simGuest.cars.length).toBe(10)
    expect(simHost.cars.some((c) => c.id === sessionGuest && c.isHuman && c.isRemote)).toBe(true)
    expect(simGuest.cars.some((c) => c.id === sessionHost && c.isHuman && c.isRemote)).toBe(true)

    // Advance Host out of countdown (past the rivals' reaction to the lights) and drive both cars forward!
    simHost.phase = 'racing'
    simGuest.phase = 'racing'
    simHost.raceTimeMs = 2_000
    simGuest.raceTimeMs = 2_000
    const driveInput = { ...EMPTY_INPUT, throttle: 1, ers: true, steer: 0.03 }
    const startHostDist = simHost.playerCar.totalDistance
    const startGuestDist = simGuest.playerCar.totalDistance

    for (let tick = 0; tick < 90; tick++) {
      clock += 16.67
      simHost.step(driveInput, 1 / 60, { skipRemotePhysics: true, isNetworkHost: true })
      simGuest.step({ ...EMPTY_INPUT, throttle: 0.85 }, 1 / 60, {
        skipRemotePhysics: true,
        isNetworkHost: false,
      })

      // Flush Host -> deliver to Guest
      const prevHostBroadcasts = tHost.broadcasts.length
      if (relayHost.flush(simHost)) {
        for (let i = prevHostBroadcasts; i < tHost.broadcasts.length; i++) {
          const b = tHost.broadcasts[i]
          expect(byteLength(b.data)).toBeLessThanOrEqual(MAX_FRAME_BYTES)
          relayGuest.receive(
            { type: 'broadcast', connectionId: 'c-host', userId: sharedUserId, event: b.event, data: b.data },
            simGuest,
          )
        }
      }

      // Flush Guest -> deliver to Host
      const prevGuestBroadcasts = tGuest.broadcasts.length
      if (relayGuest.flush(simGuest)) {
        for (let i = prevGuestBroadcasts; i < tGuest.broadcasts.length; i++) {
          const b = tGuest.broadcasts[i]
          expect(byteLength(b.data)).toBeLessThanOrEqual(MAX_FRAME_BYTES)
          relayHost.receive(
            { type: 'broadcast', connectionId: 'c-guest', userId: sharedUserId, event: b.event, data: b.data },
            simHost,
          )
        }
      }
    }

    // Both cars drove significantly forward
    expect(simHost.playerCar.totalDistance).toBeGreaterThan(startHostDist + 40)
    expect(simGuest.playerCar.totalDistance).toBeGreaterThan(startGuestDist + 30)

    // Host sees Guest's car accurately near Guest's true position!
    const guestCarOnHost = simHost.cars.find((c) => c.id === sessionGuest)!
    const errGuestOnHost = Math.hypot(
      guestCarOnHost.x - simGuest.playerCar.x,
      guestCarOnHost.z - simGuest.playerCar.z,
    )
    expect(errGuestOnHost).toBeLessThan(6.0)
    expect(Math.abs(guestCarOnHost.y - simGuest.playerCar.y)).toBeLessThan(0.5)

    // Guest sees Host's car accurately near Host's true position AND with Host's Turbo/ERS active!
    const hostCarOnGuest = simGuest.cars.find((c) => c.id === sessionHost)!
    const errHostOnGuest = Math.hypot(
      hostCarOnGuest.x - simHost.playerCar.x,
      hostCarOnGuest.z - simHost.playerCar.z,
    )
    expect(errHostOnGuest).toBeLessThan(6.0)
    expect(hostCarOnGuest.ersActive).toBe(true)

    // Guest's AI car positions match Host's authoritative AI cars cleanly (no AI physics fighting!)
    const aiMaxHost = simHost.cars.find((c) => c.id === 'ai_max')!
    const aiMaxGuest = simGuest.cars.find((c) => c.id === 'ai_max')!
    expect(Math.hypot(aiMaxHost.x - aiMaxGuest.x, aiMaxHost.z - aiMaxGuest.z)).toBeLessThan(6.0)

    // Host broadcasts synchronized race restart -> Guest receives exact payload!
    let receivedStart: RaceStartPayload | null = null
    const relayGuest2 = new RacingRelay(
      {
        session: sessionGuest,
        handle: 'alice_tab2',
        tag: 'AL2',
        constructorId: 'rosso',
        trackId: 'monaco',
        mode: 'friends',
      },
      tGuest.transport,
      {
        onStartRace: (p) => {
          receivedStart = p
        },
      },
      now,
    )
    relayGuest2.receive({ type: 'ready', connectionId: 'c-guest', userId: sharedUserId })
    const beforeStart = tHost.broadcasts.length
    expect(relayHost.broadcastRaceStart('tokyo', 'friends', 5, false, 'hard', 4242)).toBe(4242)
    const startMsg = tHost.broadcasts[beforeStart]
    relayGuest2.receive({
      type: 'broadcast',
      connectionId: 'c-host',
      userId: sharedUserId,
      event: startMsg.event,
      data: startMsg.data,
    })
    expect(receivedStart).not.toBeNull()
    expect(receivedStart!.trackId).toBe('tokyo')
    expect(receivedStart!.laps).toBe(5)
    expect(receivedStart!.withBots).toBe(false)
    // Everyone races the same field: the host's difficulty, seed and grid order travel with it.
    expect(receivedStart!.difficulty).toBe('hard')
    expect(receivedStart!.seed).toBe(4242)
    expect(receivedStart!.grid).toEqual(relayHost.activePeers.map((p) => p.identity.session))

    // Guest leaves -> Host cleans up remote human car cleanly!
    relayHost.receive(
      { type: 'presence', members: [{ connectionId: 'c-host', userId: sharedUserId, data: presHost }] },
      simHost,
    )
    expect(simHost.cars.some((c) => c.id === sessionGuest)).toBe(false)
  })

  test('friends lobby: ready-up travels in presence, only the host starts, and finishes reach everyone', () => {
    let clock = 50_000
    const now = () => clock
    const tHost = makeMockTransport()
    const tGuest = makeMockTransport()
    const finishes: Array<{ id: string; finishTimeMs: number; bestLapMs: number | null }> = []
    const starts: RaceStartPayload[] = []
    const identity = { handle: 'h', tag: 'HHH', constructorId: 'apex' as const, trackId: 'monaco' as const, mode: 'friends' as const }
    const host = new RacingRelay({ ...identity, session: 'host' }, tHost.transport, {}, now)
    clock += 1_000 // the guest joins after the host
    const guest = new RacingRelay(
      { ...identity, session: 'guest' },
      tGuest.transport,
      { onRemoteFinish: (f) => finishes.push(f), onStartRace: (p) => starts.push(p) },
      now,
    )
    host.receive({ type: 'ready', connectionId: 'c-host', userId: 'u1' })
    guest.receive({ type: 'ready', connectionId: 'c-guest', userId: 'u2' })
    guest.setStage('lobby', true)
    const guestPresence = tGuest.presences[tGuest.presences.length - 1] as { ready: boolean; stage: string }
    expect(guestPresence.ready).toBe(true)
    expect(guestPresence.stage).toBe('lobby')
    const members = [
      { connectionId: 'c-host', userId: 'u1', data: tHost.presences[tHost.presences.length - 1] },
      { connectionId: 'c-guest', userId: 'u2', data: guestPresence },
    ]
    host.receive({ type: 'presence', members })
    guest.receive({ type: 'presence', members })
    expect(host.isHost).toBe(true)
    expect(guest.activePeers.find((p) => p.identity.session === 'guest')!.identity.ready).toBe(true)

    // A start signal from someone who is not the host is ignored.
    guest.receive({
      type: 'broadcast',
      connectionId: 'c-other',
      userId: 'u3',
      event: 'race',
      data: { t: 'start', trackId: 'tokyo', mode: 'friends', laps: 3, seed: 1 },
    })
    expect(starts.length).toBe(0)

    // The host's finish reaches the guest; a forged finish for someone else does not.
    host.sendFinish(61_234.4, 59_876)
    const fin = tHost.broadcasts[tHost.broadcasts.length - 1]!
    guest.receive({ type: 'broadcast', connectionId: 'c-host', userId: 'u1', event: fin.event, data: fin.data })
    guest.receive({
      type: 'broadcast',
      connectionId: 'c-host',
      userId: 'u1',
      event: 'race',
      data: { t: 'fin', id: 'guest', ft: 1, bl: 1 },
    })
    expect(finishes).toEqual([{ id: 'host', finishTimeMs: 61_234, bestLapMs: 59_876 }])
  })

  test('friends mode without bots spawns zero AI cars and places 2 humans cleanly without overlap', () => {
    const sim = new RaceSimulation({
      trackId: 'venice',
      mode: 'friends',
      laps: 3,
      playerId: 'host-1',
      playerName: 'Host',
      playerTag: 'HST',
      playerConstructor: 'apex',
      playerUpgrades: DEFAULT_UPGRADES,
      arcadeDrs: true,
      fillWithBots: false,
      playerGridSlot: 0,
    })
    expect(sim.cars.length).toBe(1)
    expect(sim.cars[0].isHuman).toBe(true)

    const res = sim.syncRemoteHumans([
      { id: 'guest-2', name: 'Friend', tag: 'FRD', constructorId: 'papaya', gridSlot: 1 },
    ])
    expect(res.changed).toBe(true)
    expect(sim.cars.length).toBe(2)
    expect(sim.cars.every((c) => c.isHuman)).toBe(true)

    const dist = Math.hypot(sim.cars[0].x - sim.cars[1].x, sim.cars[0].z - sim.cars[1].z)
    expect(dist).toBeGreaterThan(4.0) // Distinct grid boxes, zero spawn overlap!
  })
})
