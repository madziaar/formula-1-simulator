import { Database } from 'bun:sqlite'
import type {
  D1Database,
  D1PreparedStatement,
  DurableObjectId,
} from '@cloudflare/workers-types'
import type { WorkerEnv } from '../src/worker/index'
import {
  FREEBUFF_GAME_TOKEN_ISSUER,
  FREEBUFF_GAME_TOKEN_TYP,
  type PublicRsaJwk,
} from '../src/worker/verify-game-token'

/** Minimal SQLite-backed D1Database adapter for deterministic in-process Worker tests. */
export function createTestD1(): D1Database {
  const sqlite = new Database(':memory:')
  const makePrepared = (sql: string, bindings: unknown[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return makePrepared(sql, values)
    },
    async first<T = Record<string, unknown>>() {
      const stmt = sqlite.query(sql)
      return (stmt.get(...(bindings as never[])) as T | null) ?? null
    },
    async all<T = Record<string, unknown>>() {
      const stmt = sqlite.query(sql)
      const results = stmt.all(...(bindings as never[])) as T[]
      return { results, success: true, meta: { duration: 0, changes: 0, last_row_id: 0, rows_read: results.length, rows_written: 0, size_after: 0, changed_db: false } }
    },
    async run() {
      const stmt = sqlite.query(sql)
      const res = stmt.run(...(bindings as never[]))
      return {
        results: [],
        success: true,
        meta: {
          duration: 0,
          changes: res.changes,
          last_row_id: Number(res.lastInsertRowid),
          rows_read: 0,
          rows_written: res.changes,
          size_after: 0,
          changed_db: res.changes > 0,
        },
      }
    },
    async raw() {
      return []
    },
  } as unknown as D1PreparedStatement)

  return {
    prepare(sql: string) {
      return makePrepared(sql)
    },
    async batch(stmts: D1PreparedStatement[]) {
      const out = []
      for (const s of stmts) out.push(await s.run())
      return out
    },
    async exec(sql: string) {
      sqlite.exec(sql)
      return { count: 1, duration: 0 }
    },
    async dump() {
      return new ArrayBuffer(0)
    },
  } as unknown as D1Database
}

export function createTestEnv(): WorkerEnv {
  return {
    DB: createTestD1(),
    APP_ORIGIN: 'http://127.0.0.1:5191',
    ASSETS: {
      async fetch() {
        return new Response('<html><body>Formula 1 Simulator</body></html>', {
          headers: {
            'Content-Type': 'text/html',
            'X-Frame-Options': 'SAMEORIGIN', // Verify worker strips X-Frame-Options!
          },
        })
      },
    },
    REALTIME: {
      idFromName(name: string) {
        return name as unknown as DurableObjectId
      },
      get() {
        return {
          async fetch(req: Request) {
            const body = (await req.json()) as { room: string }
            return Response.json({
              websocketUrl: `wss://realtime.example/.well-known/freebuff/realtime?room=${body.room}&ticket=t123`,
            })
          },
        }
      },
    },
  }
}

/** A throwaway RS256 key standing in for Freebuff's, to sign fb-game+jwt test tokens. */
export async function createBridgeSigner() {
  const toB64Url = (bytes: Uint8Array) => {
    let s = ''
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as PublicRsaJwk
  const jwks = { keys: [{ kty: 'RSA', kid: 'test-k1', use: 'sig', alg: 'RS256', n: pub.n, e: pub.e } as PublicRsaJwk] }
  const encode = (obj: unknown) => toB64Url(new TextEncoder().encode(JSON.stringify(obj)))
  async function sign(claims: { aud: string; sub: string; handle: string; name: string }): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000)
    const head = encode({ alg: 'RS256', typ: FREEBUFF_GAME_TOKEN_TYP, kid: 'test-k1' })
    const body = encode({
      iss: FREEBUFF_GAME_TOKEN_ISSUER,
      postId: '88888888-8888-4888-8888-888888888888',
      iat: nowSec - 10,
      exp: nowSec + 890,
      ...claims,
    })
    const input = new TextEncoder().encode(`${head}.${body}`)
    const buf = new Uint8Array(new ArrayBuffer(input.byteLength))
    buf.set(input)
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, buf)
    return `${head}.${body}.${toB64Url(new Uint8Array(sig))}`
  }
  return { jwks, sign }
}
