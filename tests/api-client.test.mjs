import test from "node:test";
import assert from "node:assert/strict";
import { AimsApiError, AimsCommsClient, makeUrl } from "../packages/api-client/index.js";

test("makeUrl normalises relative paths and filters empty query values", () => {
  assert.equal(makeUrl("/console/api/", "queue", { status: "open", overdue: false, empty: "" }), "/console/api/queue?status=open");
});

test("makeUrl retains an absolute API base", () => {
  assert.equal(makeUrl("https://example.test/api", "/queue", { channel: "chat" }), "https://example.test/api/queue?channel=chat");
});

test("metrics expose the compatible AIMS intelligence summary", async () => {
  let captured;
  const client = new AimsCommsClient({
    baseUrl: "https://example.test/comms-hub",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({ ok: true, metrics: {}, intelligenceSummary: "Disabled" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    },
  });
  const result = await client.metrics({ from: "2026-12-01", to: "2026-12-14" });
  assert.equal(result.intelligenceSummary, "Disabled");
  assert.equal(captured.url, "https://example.test/comms-hub/metrics?from=2026-12-01&to=2026-12-14");
});

test("client adds one idempotency key to mutations", async () => {
  let captured;
  const client = new AimsCommsClient({
    baseUrl: "https://example.test",
    fetchImpl: async (_url, options) => {
      captured = options;
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await client.updateStatus("cnv-1", "resolved");
  assert.match(captured.headers.get("idempotency-key"), /^ui-/);
  assert.equal(captured.method, "PATCH");
});

test("manual chat replies carry operator override metadata without changing the message field", async () => {
  let captured;
  const client = new AimsCommsClient({ baseUrl: "/console/api", fetchImpl: async (_url, options) => {
    captured = options;
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  } });
  await client.sendChat("cnv-1", "Edited answer", { reasonCategory: "tone", sourceDraftId: "drf_123" });
  assert.deepEqual(JSON.parse(captured.body), { message: "Edited answer", reasonCategory: "tone", sourceDraftId: "drf_123" });
});


test("client never rebinds the supplied fetch implementation", async () => {
  const requiredThis = globalThis;
  const brandSensitiveFetch = function (_url, options) {
    assert.equal(this, undefined);
    return Promise.resolve(new Response(JSON.stringify({ ok: true, options }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
  };
  const client = new AimsCommsClient({
    baseUrl: "https://example.test",
    fetchImpl: brandSensitiveFetch,
  });
  const result = await client.bootstrap();
  assert.equal(result.ok, true);
  assert.equal(requiredThis, globalThis);
});

test("client exposes AIMS error payloads", async () => {
  const client = new AimsCommsClient({
    baseUrl: "https://example.test",
    fetchImpl: async () => new Response(JSON.stringify({ error: "permission_denied", message: "No." }), { status: 403, headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => client.queue(), (error) => {
    assert.ok(error instanceof AimsApiError);
    assert.equal(error.status, 403);
    assert.equal(error.code, "permission_denied");
    return true;
  });
});

test("client rejects false success and unusable successful HTTP responses", async () => {
  for (const payload of [{ ok: false, error: "operation_failed" }, null, [], "invalid"]) {
    const client = new AimsCommsClient({
      baseUrl: "/console/api",
      fetchImpl: async () => new Response(JSON.stringify(payload), { status: 200 }),
    });
    await assert.rejects(client.queue(), (error) => error instanceof AimsApiError && error.status === 200);
  }
  const client = new AimsCommsClient({ baseUrl: "/console/api", fetchImpl: async () => new Response("<html>Gateway error</html>") });
  await assert.rejects(client.bootstrap(), { code: "aims_response_invalid" });
});


test("client downloads binary attachments with the console handoff token", async () => {
  let captured;
  const client = new AimsCommsClient({
    baseUrl: "/console/api",
    tokenProvider: () => "handoff-token",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return new Response(new Blob(["hello"], { type: "text/plain" }), {
        status: 200,
        headers: {
          "content-type": "text/plain",
          "content-disposition": 'attachment; filename="test.txt"',
        },
      });
    },
  });
  const result = await client.downloadAttachment("att_test");
  assert.equal(captured.url, "/console/api/attachments/att_test");
  assert.equal(captured.options.headers.get("authorization"), "Bearer handoff-token");
  assert.equal(result.filename, "test.txt");
  assert.equal(await result.blob.text(), "hello");
});


test("client exposes channel health, social setup and action endpoints", async () => {
  const calls = [];
  const client = new AimsCommsClient({
    baseUrl: "https://example.test/comms-hub",
    fetchImpl: async (url, options) => {
      calls.push([String(url), options.method, options.body ? JSON.parse(options.body) : null]);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await client.socialStatus();
  await client.providerHealth();
  await client.chatStatus();
  await client.emailStatus();
  await client.drainEmailPoll(25);
  await client.reconcileSocialWebhooks();
  await client.drainSocialPoll(10);
  await client.socialAction("cnv-1", "reply", { message: "hello" });
  await client.requestSocialApproval("cnv-1", "delete", {});
  assert.match(calls[0][0], /\/social\/status$/);
  assert.match(calls[1][0], /\/providers\/health$/);
  assert.match(calls[2][0], /\/chat\/status$/);
  assert.match(calls[3][0], /\/email\/status$/);
  assert.match(calls[4][0], /\/email\/poll\/drain$/);
  assert.deepEqual(calls[4][2], { accountKey: "info", limit: 25, manual: true });
  assert.match(calls[5][0], /\/social\/webhooks\/reconcile-all$/);
  assert.deepEqual(calls[6][2], { limit: 10 });
  assert.match(calls[7][0], /\/social\/conversations\/cnv-1\/actions\/reply$/);
  assert.match(calls[8][0], /\/social\/conversations\/cnv-1\/approvals\/delete$/);
});

test("client exposes outreach status and controlled-test mutation endpoints", async () => {
  const calls = [];
  const client = new AimsCommsClient({
    baseUrl: "/console/api",
    fetchImpl: async (url, options) => {
      calls.push([String(url), options.method, options.cache]);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await client.outreachAutomationStatus();
  await client.bookFeatureStatus();
  await client.bookFeatureOverview();
  await client.setBookFeatureMode("suspended", 3, "operator stop");
  await client.configureBookFeatureControlledTest({ recipients: ["test@example.com"], perRunCap: 1, dailyCap: 1,
    reason: "controlled test", expectedVersion: 4 });
  await client.runBookFeatureDispatchOnce();
  assert.deepEqual(calls, [
    ["/console/api/outreach/automation/status", "GET", "no-store"],
    ["/console/api/outreach/book-feature/status", "GET", "no-store"],
    ["/console/api/outreach/book-feature/overview", "GET", "no-store"],
    ["/console/api/outreach/book-feature/mode", "PUT", undefined],
    ["/console/api/outreach/book-feature/controlled-test", "PUT", undefined],
    ["/console/api/outreach/book-feature/dispatch/once", "POST", undefined],
  ]);
});


test("social action can reuse the approval idempotency key for scoped execution", async () => {
  let captured;
  const client = new AimsCommsClient({
    baseUrl: "https://example.test/comms-hub",
    fetchImpl: async (_url, options) => {
      captured = options;
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await client.socialAction("cnv-1", "delete", { approvalId: "apr-1" }, { idempotencyKey: "approval-action-123" });
  assert.equal(captured.headers.get("idempotency-key"), "approval-action-123");
});

test("client exposes contact management, conversation deletion and archive endpoints", async () => {
  const calls = [];
  const client = new AimsCommsClient({
    baseUrl: "https://example.test/comms-hub",
    fetchImpl: async (url, options) => {
      calls.push([String(url), options.method, options.body ? JSON.parse(options.body) : null]);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  await client.contact("ctc_test");
  await client.updateContact("ctc_test", { displayName: "Jane" });
  await client.deleteContact("ctc_test");
  await client.deleteConversation("cnv_test");
  await client.archives({ channel: "email" });
  await client.archivedConversation("cnv_test");

  assert.match(calls[0][0], /\/contacts\/ctc_test$/);
  assert.equal(calls[1][1], "PATCH");
  assert.deepEqual(calls[1][2], { displayName: "Jane" });
  assert.equal(calls[2][1], "DELETE");
  assert.equal(calls[3][1], "DELETE");
  assert.match(calls[4][0], /\/archives\/conversations\?channel=email$/);
  assert.match(calls[5][0], /\/archives\/conversations\/cnv_test$/);
});

test('quarantine cleanup sends explicit reasons and defaults to a non-mutating preview', async () => {
  const calls = [];
  const client = new AimsCommsClient({ baseUrl: '/console/api', fetchImpl: async (url, options) => {
    calls.push({ url, ...options });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  } });
  await client.resolveQuarantine('q/1', 'Handled manually');
  await client.dismissQuarantine('q/2', 'Superseded');
  await client.tidyQuarantine();
  await client.tidyQuarantine(false);
  await client.quarantine({ status: 'history', limit: 500 });
  assert.equal(calls[0].url, '/console/api/quarantine/q%2F1/resolve');
  assert.deepEqual(JSON.parse(calls[0].body), { reason: 'Handled manually' });
  assert.equal(calls[1].url, '/console/api/quarantine/q%2F2/dismiss');
  assert.deepEqual(JSON.parse(calls[1].body), { reason: 'Superseded' });
  assert.deepEqual(JSON.parse(calls[2].body), { dryRun: true });
  assert.deepEqual(JSON.parse(calls[3].body), { dryRun: false });
  assert.equal(calls[4].url, '/console/api/quarantine?status=history&limit=500');
  for (const call of calls.slice(0, 4)) assert.ok(call.headers.has('idempotency-key'));
});

test("intelligence correction uses the conversation-scoped AIMS endpoint", async () => {
  let captured;
  const client = new AimsCommsClient({ baseUrl: "/console/api", fetchImpl: async (url, options) => {
    captured = { url, options };
    const payload = {
      ok: true,
      duplicate: false,
      correction: { id: "cor_123", decisionId: "dec_123", category: "tone", correctionType: "edited" },
    };
    return new Response(JSON.stringify(payload), { status: 201, headers: { "content-type": "application/json" } });
  } });
  const result = await client.recordIntelligenceCorrection("cnv/123", { category: "tone", correctionType: "edited" });
  assert.equal(result.correction.decisionId, "dec_123");
  assert.equal(captured.url, "/console/api/intelligence/conversations/cnv%2F123/corrections");
  assert.equal(captured.options.method, "POST");
  assert.deepEqual(JSON.parse(captured.options.body), { category: "tone", correctionType: "edited" });
  assert.match(captured.options.headers.get("idempotency-key"), /^ui-/);
});


test("operator outcome API uses an exact decision and sends only confirmed structured evidence", async () => {
  let captured;
  const client = new AimsCommsClient({ baseUrl: "/console/api", fetchImpl: async (url, options) => {
    captured = {url,options};
    return new Response(JSON.stringify({ok:true}), {headers: {"content-type":"application/json"}});
  } });
  await client.intelligenceDecisions("cnv/123");
  assert.equal(captured.url, "/console/api/intelligence/conversations/cnv%2F123/decisions?limit=50");
  await client.recordIntelligenceOutcome("dec/456", "resolved");
  assert.equal(captured.url, "/console/api/intelligence/decisions/dec%2F456/outcomes");
  assert.equal(captured.options.method, "POST");
  assert.deepEqual(JSON.parse(captured.options.body), {outcome:"resolved",independentEvidenceConfirmed:true});
});


test("Controlled observation reads use the exact allowed report with no body or query",async()=>{
  const calls=[];
  const client=new AimsCommsClient({baseUrl:"/console/api",fetchImpl:async(url,options)=>{
    calls.push([url,options]);return new Response(JSON.stringify({ok:true,state:"disabled"}),{status:200});
  }});
  for (const kind of ["faq-candidates","chat-handoff-observations","outreach-delivery-evidence",
    "outreach-reply-attribution","human-touch-evidence","playbook-candidates"]) {
    await client.intelligenceObservation(kind);
    const [url,options]=calls.at(-1);
    assert.equal(url,`/console/api/intelligence/${kind}`);
    assert.equal(options.method,"GET");
    assert.equal(options.body,undefined);
  }
  assert.throws(()=>client.intelligenceObservation("../unknown"),/Unknown intelligence observation/);
  assert.equal(calls.length,6);
});

test("Competence status reads exact cell without a write or promotion",async()=>{
  let call;
  const client=new AimsCommsClient({baseUrl:"/console/api",fetchImpl:async(url,options)=>{
    call={url,options};return new Response(JSON.stringify({ok:true,enabled:false}),{status:200});
  }});
  const result=await client.intelligenceCompetenceControl({channel:"email",intent:"general_enquiry",risk:"low",policyVersion:"smart-response/v3"});
  assert.equal(result.enabled,false);
  assert.equal(call.url,"/console/api/intelligence/competence-control/email?intent=general_enquiry&risk=low&policyVersion=smart-response%2Fv3");
  assert.equal(call.options.method,"GET");
  assert.equal(call.options.body,undefined);
});

test("Competence status rejects incomplete identifiers before the transport is called",async()=>{
  let called=0;
  const client=new AimsCommsClient({baseUrl:"/console/api",fetchImpl:async()=>{
    called++;
    return new Response(JSON.stringify({ok:true,enabled:false}),{status:200});
  }});
  const cell={channel:"email",intent:"general_enquiry",risk:"low",policyVersion:"smart-response/v3"};
  for (const bad of [undefined,null,{},...Object.keys(cell).flatMap(key=>[
    {...cell,[key]:undefined},{...cell,[key]:"   "},{...cell,[key]:12},
  ])]) {
    await assert.rejects(client.intelligenceCompetenceControl(bad),/Enter all four exact cell identifiers/);
  }
  assert.equal(called,0);
});

test("breaker reads exact channel and release submits only reviewed incident token", async () => {
  const calls = [];
  const client = new AimsCommsClient({baseUrl:"/console/api",fetchImpl:async (url, options) => {
    calls.push({url,method:options.method,body:options.body});
    return new Response(JSON.stringify({ok:true,enabled:true,state:{available:true,critical:null}}),{status:200});
  }});
  await client.intelligenceBreaker("email");
  await client.releaseIntelligenceBreaker("email","brk_123");
  assert.equal(calls[0].url,"/console/api/intelligence/circuit-breakers/email");
  assert.equal(calls[1].url,"/console/api/intelligence/circuit-breakers/email/release");
  assert.equal(calls[1].method,"POST");
  assert.deepEqual(JSON.parse(calls[1].body),{incidentToken:"brk_123",reviewConfirmed:true});
});


test("governed lesson API is read-only except an exact fixed disposition",async()=>{
  const calls=[];
  const client=new AimsCommsClient({baseUrl:"/console/api",fetchImpl:async (url,options)=>{
    calls.push({url,method:options.method,body:options.body});
    return new Response(JSON.stringify({ok:true}),{status:200});
  }});
  await client.intelligenceLessons(50);
  await client.intelligenceLesson("les_one");
  await client.disposeIntelligenceLesson("les_one","deleted");
  assert.equal(calls[0].url,"/console/api/intelligence/lessons?offset=50");
  assert.equal(calls[1].url,"/console/api/intelligence/lessons/les_one");
  assert.equal(calls[2].url,"/console/api/intelligence/lessons/les_one/disposition");
  assert.equal(calls[2].method,"POST");
  assert.deepEqual(JSON.parse(calls[2].body),{disposition:"deleted"});
});

test("Outreach shadow metrics use an authenticated read-only endpoint",async()=>{
  const calls=[];
  const client=new AimsCommsClient({baseUrl:"/console/api",fetchImpl:async (url,options)=>{
    calls.push({url,method:options.method,body:options.body});
    return new Response(JSON.stringify({ok:true,observations:{mode:"disabled"}}),{status:200});
  }});
  assert.equal((await client.outreachReplyShadow()).observations.mode,"disabled");
  assert.equal(calls[0].url,"/console/api/intelligence/outreach-reply-shadow");
  assert.equal(calls[0].method,"GET");
  assert.equal(calls[0].body,undefined);
});
