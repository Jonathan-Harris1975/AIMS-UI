import assert from 'node:assert/strict'
import test from 'node:test'
import { deployedHiveLogin } from '../scripts/deployed-hive-login.mjs'

const origin = 'https://fixture.invalid'
const accessKey = 'synthetic-access-key-not-secret'
const waiting = { ok: false, authenticated: false, code: 'hive_waking', hive_state: 'starting' }
const ready = { ok: true, authenticated: true }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function fixture(replies) {
  let time = 0
  const calls = []
  return {
    calls, now: () => time, wait: async ms => { time += ms },
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), ...options })
      const reply = replies.shift() ?? json(waiting, 202)
      if (reply === 'lost') throw new Error('fixture transport loss never echoed')
      return reply
    },
  }
}
const modes = calls => calls.map(c => c.headers['x-hive-login-wake'])
const attempts = calls => new Set(calls.map(c => c.headers['x-hive-login-attempt']))

test('warm login uses one keyed same-origin start with no redirect or replay', async () => {
  const response = new Response(JSON.stringify(ready), {
    headers: { 'content-type': 'application/json', 'set-cookie': 'fixture_session=synthetic' },
  })
  const f = fixture([response])
  const result = await deployedHiveLogin(origin, accessKey, f)
  assert.equal(result.response.headers.get('set-cookie'), 'fixture_session=synthetic')
  assert.deepEqual(result.body, ready)
  assert.deepEqual(modes(f.calls), ['start'])
  const call = f.calls[0]
  assert.equal(call.url, origin + '/api/auth/login')
  assert.equal(call.headers.origin, origin)
  assert.equal(call.headers['sec-fetch-site'], 'same-origin')
  assert.equal(call.redirect, 'manual')
  assert.equal(call.method, 'POST')
  assert.match(call.headers['x-hive-login-attempt'], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(JSON.parse(call.body), { access_key: accessKey })
})

test('cold and ambiguous starts only poll the same immutable attempt', async () => {
  for (const first of ['lost', json(waiting, 202)]) {
    const f = fixture([first, json(waiting, 202), json(ready)])
    await deployedHiveLogin(origin, accessKey, f)
    assert.deepEqual(modes(f.calls), ['start', 'poll', 'poll'])
    assert.equal(attempts(f.calls).size, 1)
    assert.equal(f.now(), 4_000)
  }
})

test('terminal HTTP errors and malformed successful or pending responses stop without retry or raw details', async () => {
  const privateText = 'never-log-fixture-body-or-credential'
  for (const response of [
    json({ error: privateText }, 401), json({ error: privateText }, 409), json({ error: privateText }, 429),
    json({ error: privateText }, 503), json({}, 200), json({ code: 'hive_waking' }, 202),
    new Response(privateText, { status: 302, headers: { location: 'https://fixture.invalid/foreign' } }),
    new Response(privateText, { status: 200, headers: { 'content-type': 'text/html' } }),
    new Response('x'.repeat(4097), { status: 200, headers: { 'content-type': 'application/json' } }),
  ]) {
    const f = fixture([response])
    await assert.rejects(deployedHiveLogin(origin, accessKey, f), error => {
      assert.match(error.message, /^Guarded HIVE login returned HTTP \d{3} without verified readiness\.$/)
      assert.ok(!error.message.includes(privateText) && !error.message.includes(accessKey))
      return true
    })
    assert.deepEqual(modes(f.calls), ['start'])
  }
})

test('pending admission expires at 150 seconds without repeating start', async () => {
  const f = fixture([])
  await assert.rejects(deployedHiveLogin(origin, accessKey, f), /150-second wake window/)
  assert.equal(f.now(), 150_000)
  assert.equal(f.calls.length, 75)
  assert.equal(modes(f.calls).filter(mode => mode === 'start').length, 1)
  assert.equal(attempts(f.calls).size, 1)
})

test('AIMS deployed integration uses the guarded helper and never the legacy unkeyed start', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../scripts/deployed-integration.mjs', import.meta.url), 'utf8')
  assert.match(source, /const login = await deployedHiveLogin\(hiveUiBase\.origin, hiveUiAccessKey\)/)
  assert.doesNotMatch(source, /requestJson\(new URL\('\/api\/auth\/login'/)
  assert.doesNotMatch(source, /text\.slice\(0, 300\)/)
})
