import { randomUUID } from 'node:crypto'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const MAX_LOGIN_RESPONSE = 4096

async function loginReceipt(response) {
  const contentType = response.headers.get('content-type') || ''
  if (!contentType.toLowerCase().startsWith('application/json') || !response.body) return null
  const declared = response.headers.get('content-length')
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_LOGIN_RESPONSE)) return null
  const reader = response.body.getReader()
  const bytes = new Uint8Array(MAX_LOGIN_RESPONSE)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (size + value.byteLength > bytes.length) return null
      bytes.set(value, size)
      size += value.byteLength
    }
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** Mirror HIVE's signed-in browser admission, without replaying an uncertain start. */
export async function deployedHiveLogin(origin, accessKey, { fetchImpl = fetch, wait = pause, now = Date.now } = {}) {
  const deadline = now() + 150_000
  const attempt = randomUUID()
  const endpoint = new URL('/api/auth/login', origin)
  let mode = 'start'
  while (now() < deadline) {
    let response
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          accept: 'application/json', origin: endpoint.origin, 'sec-fetch-site': 'same-origin',
          'user-agent': 'aims-ui-deployed-integration/1.0', 'content-type': 'application/json',
          'x-hive-login-wake': mode, 'x-hive-login-attempt': attempt,
        },
        body: JSON.stringify({ access_key: accessKey }),
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1, Math.min(12_000, deadline - now()))),
      })
    } catch {
      // A lost response is ambiguous; observe the same attempt, never start again.
    }
    if (response) {
      const status = response.status
      const body = await loginReceipt(response)
      if (status === 200 && body?.ok === true && body?.authenticated === true) return { response, body }
      if (status !== 202 || body?.ok !== false || body?.authenticated !== false
          || body?.code !== 'hive_waking' || body?.hive_state !== 'starting') {
        // Do not echo response bodies, access keys, session cookies or request headers.
        throw new Error('Guarded HIVE login returned HTTP ' + status + ' without verified readiness.')
      }
    }
    mode = 'poll'
    const remaining = deadline - now()
    if (remaining > 0) await wait(Math.min(2_000, remaining))
  }
  throw new Error('Guarded HIVE login did not establish a session within the 150-second wake window.')
}
