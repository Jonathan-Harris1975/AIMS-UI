import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import gateway, {
  cogniPalWebhookSignature,
  consoleTargetPath,
  createSessionToken,
  delegatedIdentitySignature,
  gatewayConfigurationStatus,
  isAllowedOrigin,
  isCogniPalIntakePath,
  mapAimsWidgetMessages,
  proxyCogniPalIntake,
  syncAimsWidgetConversation,
  requireConsoleOrigin,
  redeliverPendingVisitorMessages,
  verifySessionToken,
  verifyHiveHandoffToken,
} from "../workers/gateway/index.js";

function widgetOutboxDb(rows) {
  const writes = [];
  return {
    writes,
    prepare(sql) {
      return {
        bind(...values) {
          return {
            sql,
            values,
            async all() { return { results: rows }; },
            async run() { writes.push({ sql, values }); return { success: true }; },
          };
        },
      };
    },
    async batch(statements) {
      writes.push(...statements.map(({ sql, values }) => ({ sql, values })));
      return statements.map(() => ({ success: true }));
    },
  };
}

function readinessDb({ throwOnPrepare = false } = {}) {
  return {
    prepare() {
      if (throwOnPrepare) throw new Error("readiness must not query D1");
      return { async first() { return null; } };
    },
  };
}

function createHiveHandoffToken({ actor, role, ttlSeconds = 300, now = Date.now() }, secret) {
  const issuedAt = Math.floor(now / 1000);
  const boundedTtl = Math.min(600, Math.max(60, Number(ttlSeconds) || 300));
  const payload = { v: 1, iat: issuedAt, exp: issuedAt + boundedTtl, actor, role, aud: "aims-comms" };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

test("delegated identity signature matches AIMS Node implementation", async () => {
  const input = { method: "PATCH", path: "/comms-hub/conversations/cnv-1/status", timestamp: "1785888000000", actor: "reviewer@example.com", role: "reviewer" };
  const secret = "test-delegation-secret";
  const expected = createHmac("sha256", secret).update([input.method, input.path, input.timestamp, input.actor, input.role].join("\n")).digest("hex");
  assert.equal(await delegatedIdentitySignature(input, secret), expected);
});

test("CogniPal webhook signature covers timestamp, nonce and exact body", async () => {
  const input = { timestamp: "1785888000000", nonce: "nonce-123456", rawBody: '{"message":"hello"}' };
  const secret = "test-webhook-secret";
  const expected = createHmac("sha256", secret).update(`${input.timestamp}.${input.nonce}.${input.rawBody}`).digest("hex");
  assert.equal(await cogniPalWebhookSignature(input, secret), expected);
});

test("HMAC signing ignores incidental whitespace around configured secrets", async () => {
  const padded = "  test-webhook-secret\n";
  const trimmed = "test-webhook-secret";
  const input = { timestamp: "1785888000000", nonce: "nonce-123456", rawBody: '{"message":"hello"}' };
  const expected = createHmac("sha256", trimmed).update(`${input.timestamp}.${input.nonce}.${input.rawBody}`).digest("hex");
  assert.equal(await cogniPalWebhookSignature(input, padded), expected);

  const delegation = { method: "PATCH", path: "/comms-hub/conversations/cnv-1/status", timestamp: "1785888000000", actor: "reviewer@example.com", role: "reviewer" };
  const expectedDelegation = createHmac("sha256", trimmed).update([delegation.method, delegation.path, delegation.timestamp, delegation.actor, delegation.role].join("\n")).digest("hex");
  assert.equal(await delegatedIdentitySignature(delegation, padded), expectedDelegation);
});

test("CogniPal webhook signing uses the canonical shared secret name", async () => {
  const secret = "canonical-webhook-secret";
  let seen = null;
  await syncAimsWidgetConversation({
    sessionId: "session-123",
    visitorId: "visitor-123",
    websiteId: "jonathan-harris.online",
    after: "",
  }, { AIMS_API_BASE_URL: "https://aims.example.test", COGNIPAL_WEBHOOK_SECRET: secret }, {
    fetchImpl: async (target, init) => {
      const headers = new Headers(init.headers);
      const rawBody = String(init.body);
      const timestamp = headers.get("x-coginpal-timestamp");
      const nonce = headers.get("x-coginpal-nonce");
      const expected = createHmac("sha256", secret).update(`${timestamp}.${nonce}.${rawBody}`).digest("hex");
      seen = { signature: headers.get("x-coginpal-signature"), expected };
      return new Response(JSON.stringify({ exists: false, messages: [] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(seen.signature, `sha256=${seen.expected}`);
});

test("gateway configuration accepts the canonical webhook secret name", () => {
  assert.equal(gatewayConfigurationStatus({}).cogniPalWebhookSecret, false);
  assert.equal(gatewayConfigurationStatus({ COGNIPAL_WEBHOOK_SECRET: "canonical" }).cogniPalWebhookSecret, true);
});

test("session token is scoped and expires", async () => {
  const secret = "test-session-secret";
  const payload = { sid: "session-1", vid: "visitor-1", site: "example.test", exp: 2_000_000_000 };
  const token = await createSessionToken(payload, secret);
  assert.deepEqual(await verifySessionToken(token, secret, { now: 1_900_000_000_000 }), payload);
  assert.equal(await verifySessionToken(token, secret, { now: 2_100_000_000_000 }), null);
  assert.equal(await verifySessionToken(`${token}x`, secret, { now: 1_900_000_000_000 }), null);
});

test("origin allowlist is exact rather than suffix based", () => {
  assert.equal(isAllowedOrigin("https://jonathan-harris.online", "https://jonathan-harris.online", "https://gateway.test"), true);
  assert.equal(isAllowedOrigin("https://jonathan-harris.online.attacker.test", "https://jonathan-harris.online", "https://gateway.test"), false);
  assert.equal(isAllowedOrigin("https://attacker.test", "*", "https://gateway.test"), false);
  assert.equal(isAllowedOrigin("https://gateway.test", "", "https://gateway.test"), false);
});


test("console origin accepts same-origin GET Referer when Origin is absent", async () => {
  const request = new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
    method: "GET",
    headers: { referer: "https://chat.jonathan-harris.online/console/" },
  });
  assert.equal(
    await requireConsoleOrigin(request, { CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online" }),
    "https://chat.jonathan-harris.online",
  );
});

test("console origin accepts browser same-origin GET when Origin and Referer are absent", async () => {
  const request = new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
    method: "GET",
    headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" },
  });
  assert.equal(
    await requireConsoleOrigin(request, { CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online" }),
    "https://chat.jonathan-harris.online",
  );
});

test("console origin does not trust cross-site Sec-Fetch-Site without Origin", async () => {
  const request = new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
    method: "GET",
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" },
  });
  await assert.rejects(
    () => requireConsoleOrigin(request, { CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online" }),
    { code: "origin_denied" },
  );
});

test("console origin rejects lookalike Referer and does not use Referer fallback for mutations", async () => {
  const env = { CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online" };
  const lookalike = new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
    method: "GET",
    headers: { referer: "https://chat.jonathan-harris.online.attacker.test/console/" },
  });
  await assert.rejects(() => requireConsoleOrigin(lookalike, env), { code: "origin_denied" });

  const mutation = new Request("https://chat.jonathan-harris.online/console/api/queue", {
    method: "POST",
    headers: { referer: "https://chat.jonathan-harris.online/console/" },
  });
  await assert.rejects(() => requireConsoleOrigin(mutation, env), { code: "origin_denied" });
});

test("console proxy blocks intake and traversal paths", () => {
  assert.equal(consoleTargetPath("/console/api/queue"), "/comms-hub/queue");
  assert.equal(consoleTargetPath("/console/api/outreach/automation/status"), "/outreach/automation/status");
  assert.equal(consoleTargetPath("/console/api/outreach/book-feature/status"), "/outreach/book-feature/status");
  assert.equal(consoleTargetPath("/console/api/outreach/book-feature/overview"), "/outreach/book-feature/overview");
  assert.equal(consoleTargetPath("/console/api/outreach/book-feature/mode"), "/outreach/book-feature/mode");
  assert.equal(consoleTargetPath("/console/api/outreach/book-feature/controlled-test"), "/outreach/book-feature/controlled-test");
  assert.equal(consoleTargetPath("/console/api/outreach/book-feature/dispatch/once"), "/outreach/book-feature/dispatch/once");
  assert.equal(consoleTargetPath("/console/api/outreach/book-feature/delivery/outbox-1/reconcile"),
    "/outreach/book-feature/delivery/outbox-1/reconcile");
  assert.equal(consoleTargetPath("/console/api/intake/chat"), null);
  assert.equal(consoleTargetPath("/console/api/../intake/chat"), null);
});


test("HIVE communications handoff is short-lived and audience scoped", async () => {
  const secret = "test-hive-handoff-secret";
  const now = 1_900_000_000_000;
  const token = await createHiveHandoffToken({ actor: "hive-owner", role: "admin", ttlSeconds: 300, now }, secret);
  assert.deepEqual(await verifyHiveHandoffToken(token, secret, { now: now + 60_000 }), { actor: "hive-owner", role: "admin" });
  assert.equal(await verifyHiveHandoffToken(token, secret, { now: now + 301_000 }), null);
  assert.equal(await verifyHiveHandoffToken(`${token}x`, secret, { now: now + 60_000 }), null);
});


test("gateway configuration status uses the production DB binding name", () => {
  const fakeDb = { prepare() {} };
  const fakeAssets = { fetch() {} };
  assert.deepEqual(gatewayConfigurationStatus({
    AIMS_API_BASE_URL: "https://zeroth-kara-jonathanharris-3296ed37.koyeb.app",
    AIMS_API_KEY: "api-key",
    COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
    HIVE_COMMS_HANDOFF_SECRET: "handoff-secret",
    DB: fakeDb,
    ASSETS: fakeAssets,
  }), {
    aimsApiBaseUrl: true,
    aimsApiKey: true,
    delegationSecret: true,
    hiveHandoffSecret: true,
    chatSessionSecret: false,
    cogniPalWebhookSecret: false,
    cogniPalApiKey: false,
    consoleAllowedOrigins: false,
    widgetAllowedOrigins: false,
    widgetAllowedSiteIds: false,
    d1: true,
    assets: true,
    widgetReady: false,
    ready: false,
  });

  assert.equal(gatewayConfigurationStatus({ CHAT_DB: fakeDb }).d1, false);
});

test("CogniPal first-party intake paths are explicit POST-only gateway routes", () => {
  assert.equal(isCogniPalIntakePath("/comms-hub/intake/chat", "POST"), true);
  assert.equal(isCogniPalIntakePath("/comms-hub/intake/chat/sync", "POST"), true);
  assert.equal(isCogniPalIntakePath("/comms-hub/intake/chat", "GET"), false);
  assert.equal(isCogniPalIntakePath("/comms-hub/intake/chat/other", "POST"), false);
});

test("CogniPal intake proxy preserves the exact signed body and HMAC headers", async () => {
  const rawBody = '{"sessionId":"session-123","visitorId":"visitor-123","websiteId":"jonathan-harris.online"}';
  const request = new Request("https://chat.jonathan-harris.online/comms-hub/intake/chat/sync", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-coginpal-timestamp": "1786882265635",
      "x-coginpal-nonce": "nonce-12345678",
      "x-coginpal-signature": "sha256=abc123",
      "user-agent": "jonathan-harris-website-cognipal/1.1",
    },
    body: rawBody,
  });
  let seen = null;
  const response = await proxyCogniPalIntake(
    request,
    { AIMS_API_BASE_URL: "https://zeroth-kara-jonathanharris-3296ed37.koyeb.app" },
    new URL(request.url),
    async (target, init) => {
      seen = {
        target,
        method: init.method,
        body: new TextDecoder().decode(init.body),
        timestamp: init.headers.get("x-coginpal-timestamp"),
        nonce: init.headers.get("x-coginpal-nonce"),
        signature: init.headers.get("x-coginpal-signature"),
      };
      return new Response(JSON.stringify({ ok: true, messages: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  );
  assert.deepEqual(seen, {
    target: "https://zeroth-kara-jonathanharris-3296ed37.koyeb.app/comms-hub/intake/chat/sync",
    method: "POST",
    body: rawBody,
    timestamp: "1786882265635",
    nonce: "nonce-12345678",
    signature: "sha256=abc123",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, messages: [] });
});


test("widget transcript sync signs the AIMS first-party request and validates the response", async () => {
  const secret = "widget-sync-secret";
  let seen = null;
  const payload = await syncAimsWidgetConversation({
    sessionId: "session-123",
    visitorId: "visitor-123",
    websiteId: "jonathan-harris.online",
    after: "2026-09-18T09:59:59.000Z",
  }, { AIMS_API_BASE_URL: "https://aims.example.test", COGNIPAL_WEBHOOK_SECRET: secret }, {
    fetchImpl: async (target, init) => {
      const headers = new Headers(init.headers);
      const rawBody = String(init.body);
      const timestamp = headers.get("x-coginpal-timestamp");
      const nonce = headers.get("x-coginpal-nonce");
      const expected = createHmac("sha256", secret).update(`${timestamp}.${nonce}.${rawBody}`).digest("hex");
      seen = { target: String(target), rawBody, signature: headers.get("x-coginpal-signature"), expected };
      return new Response(JSON.stringify({
        exists: true,
        mode: "automation",
        messages: [{ id: "msg-1", direction: "outbound", sender: "AIMS", bodyText: "Hello", receivedAt: "2026-09-18T10:00:00.000Z" }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(seen.target, "https://aims.example.test/comms-hub/intake/chat/sync");
  assert.deepEqual(JSON.parse(seen.rawBody), {
    sessionId: "session-123",
    visitorId: "visitor-123",
    websiteId: "jonathan-harris.online",
    after: "2026-09-18T09:59:59.000Z",
  });
  assert.equal(seen.signature, `sha256=${seen.expected}`);
  assert.equal(payload.exists, true);
});

test("scheduled widget outbox redelivers a persisted visitor message with the original idempotency key", async () => {
  const db = widgetOutboxDb([{
    id: "visitor-message-123",
    sessionId: "session-123",
    text: "Please help",
    occurredAt: "2026-09-19T10:00:00.000Z",
    errorCode: "retry:1:aims_503",
    visitorId: "visitor-123",
    websiteId: "jonathan-harris.online",
  }]);
  let request = null;
  const result = await redeliverPendingVisitorMessages({
    DB: db,
    AIMS_API_BASE_URL: "https://aims.example.test",
    COGNIPAL_WEBHOOK_SECRET: "widget-webhook-secret",
  }, {
    fetchImpl: async (target, init) => {
      request = { target: String(target), headers: new Headers(init.headers), body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ ok: true, duplicate: false }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    },
  });

  assert.deepEqual(result, { processed: 1, accepted: 1, pending: 0 });
  assert.equal(request.target, "https://aims.example.test/comms-hub/intake/chat");
  assert.equal(request.headers.get("x-request-id"), "visitor-message-123");
  assert.equal(request.body.occurredAt, "2026-09-19T10:00:00.000Z");
  assert.equal(request.body.message.id, "visitor-message-123");
  assert.ok(db.writes.some((write) => /delivery_status = 'accepted'/.test(write.sql)));
  assert.equal(typeof gateway.scheduled, "function");
});

test("widget outbox stops retrying after its bounded delivery budget", async () => {
  const db = widgetOutboxDb([{
    id: "visitor-message-exhausted",
    sessionId: "session-123",
    text: "Please help",
    occurredAt: "2026-09-19T10:00:00.000Z",
    errorCode: "retry:5:aims_unreachable",
    visitorId: "visitor-123",
    websiteId: "jonathan-harris.online",
  }]);
  const result = await redeliverPendingVisitorMessages({
    DB: db,
    AIMS_API_BASE_URL: "https://aims.example.test",
    COGNIPAL_WEBHOOK_SECRET: "widget-webhook-secret",
  }, { fetchImpl: async () => { throw new Error("offline"); } });

  assert.deepEqual(result, { processed: 1, accepted: 0, pending: 0 });
  assert.ok(db.writes.some((write) => write.values[0] === "retry_exhausted:aims_unreachable"));
});

test("AIMS transcript maps provider ids and human replies onto the widget contract", () => {
  assert.deepEqual(mapAimsWidgetMessages([
    { id: "backend-in", providerMessageId: "visitor-1", direction: "inbound", sender: "visitor", bodyText: "Question", receivedAt: "2026-09-18T10:00:00.000Z" },
    { id: "backend-ai", providerMessageId: "reply-1", direction: "outbound", sender: "AIMS", bodyText: "Answer", receivedAt: "2026-09-18T10:00:01.000Z", metadata: { mode: "automation" } },
    { id: "backend-human", providerMessageId: "reply-2", direction: "outbound", sender: "jonathan", bodyText: "Human answer", receivedAt: "2026-09-18T10:00:02.000Z", metadata: { mode: "human" } },
  ]), [
    { id: "visitor-1", role: "visitor", text: "Question", createdAt: "2026-09-18T10:00:00.000Z", status: "delivered" },
    { id: "reply-1", role: "assistant", text: "Answer", createdAt: "2026-09-18T10:00:01.000Z", status: "delivered" },
    { id: "reply-2", role: "operator", text: "Human answer", createdAt: "2026-09-18T10:00:02.000Z", status: "delivered" },
  ]);
});

test("invalid or expired locally signed HIVE handoffs never fall through to the remote verifier", async () => {
  const originalFetch = globalThis.fetch;
  let verifierCalls = 0;
  globalThis.fetch = async () => {
    verifierCalls += 1;
    return new Response(JSON.stringify({ actor: "unexpected", role: "admin" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const secret = "test-hive-handoff-secret";
    const expired = createHiveHandoffToken({
      actor: "hive-owner",
      role: "operator",
      ttlSeconds: 300,
      now: Date.now() - 600_000,
    }, secret);
    for (const token of ["invalid-token", expired]) {
      const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/auth/handoff", {
        method: "POST",
        headers: {
          origin: "https://chat.jonathan-harris.online",
          authorization: `Bearer ${token}`,
        },
      }), {
        HIVE_COMMS_HANDOFF_SECRET: secret,
        CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
      });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), {
        error: "hive_handoff_invalid",
        message: "HIVE handoff token is invalid or expired.",
      });
    }
    assert.equal(verifierCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("HIVE handoff is exchanged for an HttpOnly host-only console cookie", async () => {
  const secret = "test-hive-handoff-secret";
  const token = await createHiveHandoffToken({ actor: "hive-owner", role: "operator", ttlSeconds: 300 }, secret);
  const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/auth/handoff", {
    method: "POST",
    headers: {
      origin: "https://chat.jonathan-harris.online",
      authorization: `Bearer ${token}`,
    },
  }), {
    HIVE_COMMS_HANDOFF_SECRET: secret,
    CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie") || "";
  assert.match(cookie, /__Host-aims_console_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal(cookie.includes("Domain="), false);
});


test("HIVE handoff remains compatible with the existing identity verifier when no shared secret is configured", async () => {
  const originalFetch = globalThis.fetch;
  const token = "legacy-handoff-token";
  let seenAuthorization = "";
  globalThis.fetch = async (target, init = {}) => {
    assert.equal(String(target), "https://hive.jonathan-harris.online/api/auth/comms-identity");
    seenAuthorization = new Headers(init.headers).get("authorization") || "";
    return new Response(JSON.stringify({ actor: "hive-owner", role: "operator" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/auth/handoff", {
      method: "POST",
      headers: {
        origin: "https://chat.jonathan-harris.online",
        authorization: `Bearer ${token}`,
      },
    }), {
      HIVE_IDENTITY_VERIFY_METHOD: "GET",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
    });
    assert.equal(response.status, 200);
    assert.equal(seenAuthorization, `Bearer ${token}`);
    assert.match(response.headers.get("set-cookie") || "", /__Host-aims_console_session=/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy identity verification receives the HttpOnly cookie token as a Bearer credential", async () => {
  const originalFetch = globalThis.fetch;
  const token = "legacy-handoff-token";
  let identityAuthorization = "";
  globalThis.fetch = async (target, init = {}) => {
    const url = String(target);
    if (url === "https://hive.jonathan-harris.online/api/auth/comms-identity") {
      identityAuthorization = new Headers(init.headers).get("authorization") || "";
      return new Response(JSON.stringify({ actor: "hive-owner", role: "operator" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    assert.equal(url, "https://zeroth-kara-jonathanharris-3296ed37.koyeb.app/comms-hub/ui/bootstrap");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
      method: "GET",
      headers: {
        referer: "https://chat.jonathan-harris.online/console/",
        cookie: `__Host-aims_console_session=${encodeURIComponent(token)}`,
      },
    }), {
      ENVIRONMENT: "production",
      AIMS_API_BASE_URL: "https://zeroth-kara-jonathanharris-3296ed37.koyeb.app",
      AIMS_API_KEY: "aims-api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      HIVE_IDENTITY_VERIFY_METHOD: "GET",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
    });
    assert.equal(response.status, 200);
    assert.equal(identityAuthorization, `Bearer ${token}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("new intelligence reads forward the exact paths and signed reviewer role through the gateway", async () => {
  const originalFetch=globalThis.fetch, forwarded=[];
  const origin="https://chat.jonathan-harris.online", upstream="https://aims.example.com";
  const env={ENVIRONMENT:"production",AIMS_API_BASE_URL:upstream,AIMS_API_KEY:"fixture-key",
    COMMS_HUB_RBAC_DELEGATION_SECRET:"fixture-secret",HIVE_IDENTITY_VERIFY_METHOD:"GET",CONSOLE_ALLOWED_ORIGINS:origin};
  globalThis.fetch=async (target,init={})=>{
    if (String(target)==="https://hive.jonathan-harris.online/api/auth/comms-identity") {
      return Response.json({actor:"reviewer-fixture",role:"reviewer"});
    }
    const headers=new Headers(init.headers), path=new URL(target).pathname;
    assert.equal(new URL(target).origin,upstream);
    assert.equal(new URL(target).search,"");
    assert.equal(init.method,"GET");
    assert.equal(headers.get("x-comms-hub-role"),"reviewer");
    assert.equal(headers.get("x-comms-hub-signature"),await delegatedIdentitySignature({
      method:"GET",path,role:"reviewer",actor:"reviewer-fixture",timestamp:headers.get("x-comms-hub-timestamp"),
    },env.COMMS_HUB_RBAC_DELEGATION_SECRET));
    forwarded.push(path);
    return Response.json({ok:true,state:"disabled"},{headers:{"cache-control":"no-store"}});
  };
  try {
    const paths=["/intelligence/outreach-reply-attribution","/intelligence/human-touch-evidence"];
    for (const path of paths) {
      const response=await gateway.fetch(new Request(`${origin}/console/api${path}`,{
        headers:{referer:`${origin}/console/`,cookie:"__Host-aims_console_session=fixture-session"},
      }),env);
      assert.equal(response.status,200);
      assert.equal(response.headers.get("cache-control"),"no-store");
    }
    assert.deepEqual(forwarded,paths.map(path=>`/comms-hub${path}`));
  } finally {
    globalThis.fetch=originalFetch;
  }
});

test("console bootstrap retries one transient upstream gateway failure", async () => {
  const originalFetch = globalThis.fetch;
  const requestIds = [];
  let attempts = 0;
  globalThis.fetch = async (_target, init = {}) => {
    attempts += 1;
    requestIds.push(new Headers(init.headers).get("x-request-id"));
    if (attempts === 1) {
      return new Response("<h1>502 Bad Gateway</h1>", {
        status: 502,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response(JSON.stringify({ ok: true, queue: [], notifications: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
      method: "GET",
      headers: { referer: "https://chat.jonathan-harris.online/console/" },
    }), {
      ENVIRONMENT: "development",
      DEV_CONSOLE_ACTOR: "operator@example.test",
      DEV_CONSOLE_ROLE: "operator",
      AIMS_API_BASE_URL: "https://aims.example.test",
      AIMS_API_KEY: "aims-api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
    });
    assert.equal(response.status, 200);
    assert.equal(attempts, 2);
    assert.ok(requestIds[0]);
    assert.equal(requestIds[0], requestIds[1]);
    assert.deepEqual(await response.json(), { ok: true, queue: [], notifications: [] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("console converts a persistent non-JSON upstream 502 into a traceable JSON error", async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    return new Response("<h1>502 Bad Gateway</h1>", {
      status: 502,
      headers: { "content-type": "text/html; charset=utf-8", "retry-after": "5" },
    });
  };
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
      method: "GET",
      headers: { referer: "https://chat.jonathan-harris.online/console/" },
    }), {
      ENVIRONMENT: "development",
      DEV_CONSOLE_ACTOR: "operator@example.test",
      DEV_CONSOLE_ROLE: "operator",
      AIMS_API_BASE_URL: "https://aims.example.test",
      AIMS_API_KEY: "aims-api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
    });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(response.headers.get("retry-after"), "5");
    assert.match(response.headers.get("content-type") || "", /application\/json/);
    assert.equal(attempts, 2);
    assert.equal(body.error, "aims_upstream_unavailable");
    assert.equal(body.message, "AIMS is temporarily unavailable. Try again shortly.");
    assert.ok(body.requestId);
    assert.equal(response.headers.get("x-request-id"), body.requestId);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gateway catches rejected asynchronous console handlers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("upstream connection reset"); };
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/api/ui/bootstrap", {
      method: "GET",
      headers: { referer: "https://chat.jonathan-harris.online/console/" },
    }), {
      ENVIRONMENT: "development",
      DEV_CONSOLE_ACTOR: "operator@example.test",
      DEV_CONSOLE_ROLE: "operator",
      AIMS_API_BASE_URL: "https://aims.example.test",
      AIMS_API_KEY: "aims-api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
    });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), {
      error: "aims_upstream_unreachable",
      message: "The AIMS gateway could not complete this request.",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("console HTML receives a restrictive CSP", async () => {
  const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/console/"), {
    ASSETS: { fetch: async () => new Response("<html></html>", { headers: { "content-type": "text/html; charset=utf-8" } }) },
  });
  const csp = response.headers.get("content-security-policy") || "";
  assert.match(csp, /script-src 'self'(?:;|$)/);
  assert.doesNotMatch(csp, /'unsafe-inline'[^;]*;?\s*script-src|script-src[^;]*'unsafe-inline'/);
  assert.match(csp, /script-src-attr 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
});

test("gateway liveness is independent of optional runtime configuration", async () => {
  const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/livez"), {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.healthy, true);
  assert.equal(body.status, "healthy");
  assert.equal(body.service, "aims-ui-gateway");
});

test("gateway health fails closed until production bindings are complete", async () => {
  const incomplete = await gateway.fetch(new Request("https://chat.jonathan-harris.online/readyz"), {});
  assert.equal(incomplete.status, 503);
  const incompleteBody = await incomplete.json();
  assert.equal(incompleteBody.ok, false);
  assert.equal(incompleteBody.ready, false);
  assert.equal(incompleteBody.status, "not_ready");
  assert.ok(incompleteBody.missing.includes("aimsApiBaseUrl"));

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (target) => {
    assert.equal(String(target), "https://aims.example.test/comms-hub/health");
    return new Response(JSON.stringify({ ok: true, service: "comms-hub" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/readyz"), {
      AIMS_API_BASE_URL: "https://aims.example.test",
      AIMS_API_KEY: "api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
      WIDGET_ALLOWED_ORIGINS: "https://jonathan-harris.online",
      WIDGET_ALLOWED_SITE_IDS: "jonathan-harris.online",
      CHAT_SESSION_SECRET: "session-secret",
      COGNIPAL_WEBHOOK_SECRET: "webhook-secret",
      DB: readinessDb({ throwOnPrepare: true }),
      ASSETS: { fetch() {} },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.configuration.ready, true);
    assert.deepEqual(body.dependencies.aims, { ok: true, status: 200 });
    assert.deepEqual(body.dependencies.widgetStorage, { ok: true, status: "configured" });
    assert.deepEqual(body.missing, []);
    assert.equal(body.configuration.widgetReady, true);
    assert.ok(body.optionalMissing.includes("cogniPalApiKey"));
    assert.equal(body.optionalMissing.includes("chatSessionSecret"), false);
    assert.equal(body.optionalMissing.includes("cogniPalWebhookSecret"), false);
    assert.equal(body.optionalMissing.includes("d1"), false);
    assert.equal(body.service, "aims-ui-gateway");
    assert.equal(typeof body.releaseSha, "string");
    assert.ok(body.releaseSha.length > 0);
    assert.equal(typeof body.releaseBranch, "string");
    assert.ok(body.releaseBranch.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gateway readiness never queries D1", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, service: "comms-hub" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/readyz"), {
      AIMS_API_BASE_URL: "https://aims.example.test",
      AIMS_API_KEY: "api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
      WIDGET_ALLOWED_ORIGINS: "https://jonathan-harris.online",
      WIDGET_ALLOWED_SITE_IDS: "jonathan-harris.online",
      CHAT_SESSION_SECRET: "session-secret",
      COGNIPAL_WEBHOOK_SECRET: "webhook-secret",
      DB: readinessDb({ throwOnPrepare: true }),
      ASSETS: { fetch() {} },
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.configuration.ready, true);
    assert.deepEqual(body.dependencies.widgetStorage, { ok: true, status: "configured" });
    assert.equal(body.missing.includes("d1Schema"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("gateway readiness fails when the configured AIMS origin is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Bad Gateway", {
    status: 502,
    headers: { "content-type": "text/plain" },
  });
  try {
    const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/readyz"), {
      AIMS_API_BASE_URL: "https://retired-aims.example.test",
      AIMS_API_KEY: "api-key",
      COMMS_HUB_RBAC_DELEGATION_SECRET: "delegation-secret",
      CONSOLE_ALLOWED_ORIGINS: "https://chat.jonathan-harris.online",
      WIDGET_ALLOWED_ORIGINS: "https://jonathan-harris.online",
      WIDGET_ALLOWED_SITE_IDS: "jonathan-harris.online",
      CHAT_SESSION_SECRET: "session-secret",
      COGNIPAL_WEBHOOK_SECRET: "webhook-secret",
      DB: readinessDb(),
      ASSETS: { fetch() {} },
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.ready, false);
    assert.equal(body.configuration.ready, true);
    assert.deepEqual(body.dependencies.aims, { ok: false, status: 502, upstreamStatus: "unavailable", upstreamDetail: "upstream_not_ready" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function widgetSessionDb() {
  const statements = [];
  const db = {
    statements,
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) {
          statement.values = values;
          return statement;
        },
        async run() {
          statements.push({ sql, values: statement.values });
          return { success: true };
        },
        async all() {
          return { results: [] };
        },
        async first() {
          return null;
        },
      };
      return statement;
    },
    async batch(prepared) {
      for (const statement of prepared) statements.push({ sql: statement.sql, values: statement.values });
      return prepared.map(() => ({ success: true }));
    },
  };
  return db;
}

test("widget session creation provisions the D1 schema before writing", async () => {
  const db = widgetSessionDb();
  const response = await gateway.fetch(new Request("https://chat.jonathan-harris.online/widget/session", {
    method: "POST",
    headers: {
      origin: "https://jonathan-harris.online",
      "content-type": "application/json",
    },
    body: JSON.stringify({ siteId: "jonathan-harris.online", pageUrl: "https://jonathan-harris.online/production-readiness-smoke" }),
  }), {
    DB: db,
    CHAT_SESSION_SECRET: "session-secret",
    WIDGET_ALLOWED_ORIGINS: "https://jonathan-harris.online",
    WIDGET_ALLOWED_SITE_IDS: "jonathan-harris.online",
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.sessionId);
  assert.ok(body.visitorId);
  assert.ok(body.token);
  assert.ok(db.statements.some(({ sql }) => /CREATE TABLE IF NOT EXISTS chat_sessions/.test(sql)));
  assert.ok(db.statements.some(({ sql }) => /CREATE TABLE IF NOT EXISTS chat_messages/.test(sql)));
  assert.ok(db.statements.some(({ sql }) => /INSERT INTO chat_sessions/.test(sql)));
});

test("selected private AIMS transport preserves console auth, raw mutation and attachment bytes", async () => {
  const origin = "https://chat.jonathan-harris.online";
  const secret = "fixture-handoff";
  const token = "q".repeat(43);
  const calls = [];
  const env = {
    ENVIRONMENT: "production",
    AIMS_SAGE_INGRESS_ENABLED: "true",
    AIMS_UI_SAGE_BINDING_TOKEN: token,
    AIMS_API_KEY: "fixture-api-key",
    HIVE_COMMS_HANDOFF_SECRET: secret,
    COMMS_HUB_RBAC_DELEGATION_SECRET: "fixture-delegation",
    CONSOLE_ALLOWED_ORIGINS: origin,
    AIMS_SAGE: { fetch: async (request) => {
      calls.push(request);
      const path = new URL(request.url).pathname.replace("/ingress/aims/ui", "");
      assert.equal(new URL(request.url).origin, "https://aims.sage.binding.internal");
      assert.equal(request.headers.get("authorization"), "Bearer fixture-api-key");
      assert.equal(request.headers.get("x-sage-aims-ui-binding-token"), token);
      assert.equal(request.headers.get("x-comms-hub-actor"), "fixture-reviewer");
      assert.equal(request.headers.get("x-comms-hub-role"), "reviewer");
      assert.equal(request.headers.get("x-comms-hub-signature"), await delegatedIdentitySignature({
        method: request.method, path, timestamp: request.headers.get("x-comms-hub-timestamp"),
        actor: "fixture-reviewer", role: "reviewer",
      }, env.COMMS_HUB_RBAC_DELEGATION_SECRET));
      if (request.method === "PATCH") {
        assert.equal(await request.text(), '{ "status": "closed" }\n');
        assert.equal(request.headers.get("idempotency-key"), "fixture-idempotency");
        assert.equal(request.headers.get("x-request-id"), "fixture-request");
        return Response.json({error: "held"}, {status: 503});
      }
      if (path.includes("/attachments/")) return new Response(Uint8Array.of(0,255,3), {headers: {"content-type":"application/octet-stream","content-disposition":"attachment; filename=fixture.bin"}});
      assert.equal(new URL(request.url).search, "?limit=10");
      return Response.json({ok:true});
    }},
  };
  const previous = globalThis.fetch;
  globalThis.fetch = async (target) => {
    // Preserve the pre-existing signed-out HIVE identity check; prohibit any direct AIMS request.
    if (String(target) === "https://hive.jonathan-harris.online/api/auth/comms-identity") return Response.json({error:"unauthorized"},{status:401});
    throw new Error("forbidden direct fetch");
  };
  const cookie = "__Host-aims_console_session=" + createHiveHandoffToken({actor:"fixture-reviewer",role:"reviewer"}, secret);
  try {
    const read = await gateway.fetch(new Request(origin+"/console/api/queue?limit=10",{headers:{referer:origin+"/console/",cookie,"x-sage-aims-ui-binding-token":"spoof"}}),env);
    assert.equal(read.status,200);
    const mutate = await gateway.fetch(new Request(origin+"/console/api/conversations/cnv-1/status",{
      method:"PATCH",headers:{origin,cookie,"content-type":"application/json",
        "idempotency-key":"fixture-idempotency","x-request-id":"fixture-request"},body:'{ "status": "closed" }\n'}),env);
    assert.equal(mutate.status,503);
    const attachment = await gateway.fetch(new Request(origin+"/console/api/attachments/fixture",{headers:{referer:origin+"/console/",cookie}}),env);
    assert.equal(attachment.status,200);
    assert.deepEqual(new Uint8Array(await attachment.arrayBuffer()),Uint8Array.of(0,255,3));
    assert.equal(calls.length,3);
    const denied = await gateway.fetch(new Request(origin+"/console/api/queue",{headers:{referer:origin+"/console/"}}),env);
    assert.equal(denied.status,401);
    assert.equal(calls.length,3);
    const missing = await gateway.fetch(new Request(origin+"/console/api/queue",{headers:{referer:origin+"/console/",cookie}}),
      {...env,AIMS_API_BASE_URL:"https://retired.example.test",AIMS_UI_SAGE_BINDING_TOKEN:undefined});
    assert.equal(missing.status,503);
    assert.equal(calls.length,3);
  } finally {globalThis.fetch=previous;}
});

test("selected private AIMS transport preserves signed public intake, widget sync and durable redelivery", async () => {
  const secret = "fixture-webhook";
  const token = "r".repeat(43);
  const seen = [];
  const db = widgetOutboxDb([{id:"fixture-message",sessionId:"fixture-session",text:"hello",
    occurredAt:"2026-09-19T10:00:00.000Z",errorCode:"retry:1:aims_503",visitorId:"fixture-visitor",websiteId:"jonathan-harris.online"}]);
  const env = { DB:db, AIMS_SAGE_INGRESS_ENABLED:"true", AIMS_UI_SAGE_BINDING_TOKEN:token,
    COGNIPAL_WEBHOOK_SECRET:secret, AIMS_SAGE:{fetch:async request=>{
      const raw = await request.text();
      const h = request.headers;
      assert.equal(h.get("x-sage-aims-ui-binding-token"),token);
      assert.equal(h.get("authorization"),null);
      assert.equal(h.get("x-coginpal-signature"),"sha256="+createHmac("sha256",secret).update(h.get("x-coginpal-timestamp")+"."+h.get("x-coginpal-nonce")+"."+raw).digest("hex"));
      seen.push({url:request.url,raw,id:h.get("x-request-id")});
      return Response.json({ok:true,exists:true,messages:[]},{status:request.url.endsWith("/sync")?200:202});
    }}};
  const raw = '{ "sessionId": "fixture-session" }\n';
  const timestamp = "1786882265635", nonce = "fixture-nonce";
  const signature = "sha256="+createHmac("sha256",secret).update(timestamp+"."+nonce+"."+raw).digest("hex");
  const request = new Request("https://chat.jonathan-harris.online/comms-hub/intake/chat/sync",{
    method:"POST",headers:{"content-type":"application/json","x-coginpal-timestamp":timestamp,"x-coginpal-nonce":nonce,
      "x-coginpal-signature":signature,"x-sage-aims-ui-binding-token":"spoof"},body:raw});
  const forbidden = async()=>{throw new Error("forbidden direct fetch");};
  const response = await proxyCogniPalIntake(request,env,new URL(request.url),forbidden);
  assert.equal(response.status,200);
  assert.equal(seen[0].raw,raw);
  await syncAimsWidgetConversation({sessionId:"fixture-session",visitorId:"fixture-visitor",websiteId:"jonathan-harris.online",after:""},env,{fetchImpl:forbidden});
  const delivery = await redeliverPendingVisitorMessages(env,{fetchImpl:forbidden});
  assert.deepEqual(delivery,{processed:1,accepted:1,pending:0});
  assert.equal(seen[2].id,"fixture-message");
  assert.equal(JSON.parse(seen[2].raw).message.id,"fixture-message");
  assert.deepEqual(seen.map(x=>x.url),[
    "https://aims.sage.binding.internal/ingress/aims/ui/comms-hub/intake/chat/sync",
    "https://aims.sage.binding.internal/ingress/aims/ui/comms-hub/intake/chat/sync",
    "https://aims.sage.binding.internal/ingress/aims/ui/comms-hub/intake/chat",
  ]);
});

test("private readiness uses only dedicated scope and never direct fallback",async()=>{
  const token="s".repeat(43);
  const seen=[];
  const env={AIMS_SAGE_INGRESS_ENABLED:"true",AIMS_UI_SAGE_BINDING_TOKEN:token,
    AIMS_API_KEY:"fixture-api",COMMS_HUB_RBAC_DELEGATION_SECRET:"delegation",
    CONSOLE_ALLOWED_ORIGINS:"https://chat.jonathan-harris.online",WIDGET_ALLOWED_ORIGINS:"https://jonathan-harris.online",WIDGET_ALLOWED_SITE_IDS:"jonathan-harris.online",
    CHAT_SESSION_SECRET:"session",COGNIPAL_WEBHOOK_SECRET:"webhook",DB:readinessDb({throwOnPrepare:true}),ASSETS:{fetch(){}},
    AIMS_SAGE:{fetch:async request=>{
      seen.push(request.url);assert.equal(request.headers.get("authorization"),null);
      assert.equal(request.headers.get("x-aims-ui-probe"),"readiness");
      assert.equal(request.headers.get("x-sage-aims-ui-binding-token"),token);
      return Response.json({ok:true,service:"comms-hub"});
    }}};
  const previous=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error("forbidden direct fetch");};
  try{
    const req=()=>new Request("https://chat.jonathan-harris.online/readyz");
    assert.equal((await gateway.fetch(req(),env)).status,200);
    assert.deepEqual(seen,["https://aims.sage.binding.internal/ingress/aims/ui/comms-hub/health"]);
    for(const changed of [{AIMS_SAGE:undefined},{AIMS_SAGE_INGRESS_ENABLED:"invalid"},{AIMS_API_KEY:token}]){
      assert.equal((await gateway.fetch(req(),{...env,AIMS_API_BASE_URL:"https://retired.example.test",...changed})).status,503);
    }
    assert.equal(seen.length,1);
    assert.equal((await gateway.fetch(req(),{...env,AIMS_SAGE:{fetch:async()=>Response.redirect("https://retired.example.test")}})).status,503);
  }finally{globalThis.fetch=previous;}
});
