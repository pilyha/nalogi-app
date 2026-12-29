/*
 * Bank keys typed into the app: Monobank's token and the Enable Banking key.
 *
 * A Worker can't write its own secrets, so they are kept in a Durable Object,
 * encrypted with a key that comes from the Worker's secrets.  They can be replaced
 * or removed but never read back.  A key typed in the app wins over the same one
 * set as a secret (MONO_TOKEN, EB_APP_ID and EB_PRIVATE_KEY).
 */
import { ebFetch, type EbCredentials } from './eb'
import { mono } from './mono'

const MONO_TOKEN = /^[A-Za-z0-9_-]{30,80}$/
const APP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PEM = /^-----BEGIN PRIVATE KEY-----[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----$/

type BankKey = 'mono' | 'erste'

export interface KeysEnv {
  /** a long random string; a copy made with the deploy button has none and makes its own */
  APP_SECRET?: string
  APP_PASSWORD?: string
  KEYS?: { idFromName(name: string): unknown; get(id: any): { fetch(url: string, init?: RequestInit): Promise<Response> } }
  MONO_TOKEN?: string
  /** another Monobank address, for local tests */
  MONO_API?: string
  EB_APP_ID?: string
  EB_PRIVATE_KEY?: string
}

interface Storage {
  get<T>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<unknown>
  list<T>(options: { prefix: string }): Promise<Map<string, T>>
}

/** what a text must begin with to be replaced: every encrypted one begins with its own random part */
const WAS = 'X-Was'
const mark = (text: string | null | undefined) => (text ?? '').slice(0, 16)

/** Keeps texts by name; `/seed` is a random text made on first use, `/some-*` means every name that begins so. */
export class KeyStore {
  constructor(private readonly state: { storage: Storage }) {}

  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init)
    const name = new URL(request.url).pathname.slice(1)
    const { storage } = this.state
    if (name.endsWith('*')) {
      const all = await storage.list<string>({ prefix: name.slice(0, -1) })
      if (request.method !== 'DELETE') return new Response(JSON.stringify(Object.fromEntries(all)))
      for (const one of all.keys()) await storage.delete(one)
    } else if (request.method === 'PUT') {
      const text = await request.text()
      const was = request.headers.get(WAS)
      if (was !== null && was !== mark(await storage.get<string>(name))) return new Response('changed', { status: 409 })
      await storage.put(name, text)
    } else if (request.method === 'DELETE') await storage.delete(name)
    else {
      let value = await storage.get<string>(name)
      if (!value && name === 'seed') await storage.put(name, (value = base64(crypto.getRandomValues(new Uint8Array(32)))))
      return new Response(value ?? '', { status: value ? 200 : 404 })
    }
    return new Response('ok')
  }
}

// in pieces: a month of operations is too long for one call
const base64 = (bytes: Uint8Array) => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(s)
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

const ownSecret = (env: KeysEnv) => ((env.APP_SECRET ?? '').length >= 16 ? env.APP_SECRET! : null)

async function store(env: KeysEnv, name: string, init?: RequestInit): Promise<string | null> {
  if (!env.KEYS) return null
  const res = await env.KEYS.get(env.KEYS.idFromName('keys')).fetch(`https://keys/${name}`, init)
  return res.ok ? res.text() : null
}

/** What signs the sign-in cookie; null when there is nothing to sign with. */
export async function appSecret(env: KeysEnv): Promise<string | null> {
  return ownSecret(env) ?? store(env, 'seed')
}

/**
 * The encryption key.  Without APP_SECRET the random part is stored next to the
 * keys, so the password goes in too: then a new password makes them unreadable.
 */
async function cipherKey(env: KeysEnv): Promise<CryptoKey> {
  const secret = ownSecret(env) ?? `${await store(env, 'seed')} ${env.APP_PASSWORD}`
  const text = new TextEncoder()
  const base = await crypto.subtle.importKey('raw', text.encode(secret), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: text.encode('nalogi bank keys') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}

async function encrypt(key: CryptoKey, name: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const additionalData = new TextEncoder().encode(name)
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, new TextEncoder().encode(JSON.stringify(value)))
  return `${base64(iv)}.${base64(new Uint8Array(data))}`
}

async function decrypt<T>(key: CryptoKey, name: string, kept: string): Promise<T | null> {
  const [iv, data] = kept.split('.').map(fromBase64)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) }, key, data)
    return JSON.parse(new TextDecoder().decode(plain)) as T
  } catch {
    return null // the password or APP_SECRET has changed: it has to be entered again
  }
}

async function save(env: KeysEnv, name: BankKey, value: unknown): Promise<void> {
  await store(env, name, { method: 'PUT', body: await encrypt(await cipherKey(env), name, value) })
}

/** What is kept under the name; null when there is nothing or it can't be read any more. */
export async function secretOf<T>(env: KeysEnv, name: string): Promise<T | null> {
  const kept = await store(env, name)
  return kept ? decrypt<T>(await cipherKey(env), name, kept) : null
}
const load = <T>(env: KeysEnv, name: BankKey) => secretOf<T>(env, name)

/** Everything kept under names that begin so. */
export async function readAll<T>(env: KeysEnv, prefix: string): Promise<T[]> {
  const kept = JSON.parse((await store(env, `${prefix}*`)) ?? '{}') as Record<string, string>
  if (!Object.keys(kept).length) return []
  const key = await cipherKey(env)
  const all = await Promise.all(Object.entries(kept).map(([name, text]) => decrypt<T>(key, name, text)))
  return all.filter((x): x is Awaited<T> & T => x !== null)
}

/** Replaces what is kept under the name.  Two requests at once don't lose each other's change. */
export async function change<T>(env: KeysEnv, name: string, edit: (old: T | null) => T): Promise<void> {
  const key = await cipherKey(env)
  for (let tries = 5; tries > 0; tries--) {
    const kept = await store(env, name)
    const body = await encrypt(key, name, edit(kept ? await decrypt<T>(key, name, kept) : null))
    if ((await store(env, name, { method: 'PUT', body, headers: { [WAS]: mark(kept) } })) !== null) return
  }
  throw new Error('the store is busy')
}

/** Removes a record, or with `*` at the end every one that begins so. */
export async function remove(env: KeysEnv, name: string): Promise<void> {
  await store(env, name, { method: 'DELETE' })
}

export async function monoToken(env: KeysEnv): Promise<string | undefined> {
  return (await load<string>(env, 'mono')) ?? env.MONO_TOKEN
}

export async function ersteKey(env: KeysEnv): Promise<EbCredentials | null> {
  const typed = await load<EbCredentials>(env, 'erste')
  if (typed) return typed
  return env.EB_APP_ID && env.EB_PRIVATE_KEY ? { appId: env.EB_APP_ID, privateKey: env.EB_PRIVATE_KEY } : null
}

export interface KeysAnswer {
  status: number
  body: unknown
}

const bad = (error: string): KeysAnswer => ({ status: 400, body: { error } })

/**
 * Answers /keys... for a signed-in device; null for any other path.
 * Says only which keys are there.  A new key is tried at the bank before it is saved.
 */
export async function keys(method: string, path: string, body: Record<string, unknown> | null, env: KeysEnv): Promise<KeysAnswer | null> {
  if (path !== '/keys' && !path.startsWith('/keys/')) return null
  if (!env.KEYS) return { status: 500, body: { error: 'KEYS_NOT_AVAILABLE' } }

  if (method === 'GET' && path === '/keys') {
    const [typedMono, typedErste] = await Promise.all([load(env, 'mono'), load(env, 'erste')])
    return {
      status: 200,
      body: {
        mono: typedMono ? 'app' : env.MONO_TOKEN ? 'cloudflare' : null,
        erste: typedErste ? 'app' : env.EB_APP_ID && env.EB_PRIVATE_KEY ? 'cloudflare' : null,
      },
    }
  }

  if (method === 'POST' && path === '/keys/mono') {
    const token = typeof body?.token === 'string' ? body.token.trim() : ''
    if (!MONO_TOKEN.test(token)) return bad('MONO_TOKEN_FORMAT')
    // Monobank answers once a minute, so the list this check brings goes to the app
    const accounts = (await mono('GET', '/mono/client-info', token, env.MONO_API))!
    if (accounts.status === 200) await save(env, 'mono', token)
    return accounts
  }

  if (method === 'POST' && path === '/keys/erste') {
    const appId = typeof body?.appId === 'string' ? body.appId.trim().toLowerCase() : ''
    const privateKey = typeof body?.privateKey === 'string' ? body.privateKey.trim() : ''
    if (!APP_ID.test(appId)) return bad('EB_APP_ID_FORMAT')
    if (privateKey.length > 10_000 || !PEM.test(privateKey)) return bad('EB_KEY_FORMAT')
    const res = await ebFetch({ appId, privateKey }, 'GET', '/application').catch(() => null)
    if (!res) return bad('EB_KEY_FORMAT')
    if (res.status === 401 || res.status === 403) return bad('EB_KEY_REFUSED')
    if (!res.ok) return { status: 502, body: { error: 'EB_ERROR', message: `Enable Banking answered ${res.status}` } }
    const app = (await res.json()) as { active?: boolean }
    if (app.active === false) return bad('EB_NOT_ACTIVE')
    await save(env, 'erste', { appId, privateKey })
    return { status: 200, body: {} }
  }

  if (method === 'POST' && path === '/keys/remove' && (body?.bank === 'mono' || body?.bank === 'erste')) {
    await store(env, body.bank, { method: 'DELETE' })
    return { status: 200, body: {} }
  }
  return { status: 404, body: { error: 'NOT_FOUND' } }
}
