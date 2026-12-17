import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { readCommsMetrics, escapeHtml, formatDateTime, titleCase } from "../packages/shared/format.js";

// This is the AIMS CommsOperationsRepository.metrics response contract, with
// deliberately non-zero values so a stale schema cannot pass by showing zeroes.
function envelope() {
  return { ok: true, metrics: {
    period: { from: "2026-10-01T00:00:00Z", to: "2026-10-03T00:00:00Z" },
    volume: { conversations: 8, messages: 12 },
    responseTime: { average_seconds: 120, measured: 4 },
    resolutionTime: { average_seconds: 900, resolved: 3 },
    failures: [{ failure_class: "recoverable", count: 2 }],
    channels: [{ channel: "email", conversations: 5 }, { channel: "form", conversations: 3 }],
    autonomyOutcomes: [
      { channel: "email", outcome: "auto_sent", reason: null, count: 3 },
      { channel: "form", outcome: "held_for_review", reason: "attachment_review", count: 2 },
    ],
    newsletterConfirmations: [{ outcome: "sent", count: 2 }, { outcome: "consent_confirmed", count: 1 }],
    newsletterRequestSignals: { accepted_pending: 2, provider_unknown: 0 },
  }, workerHealth: {
    overall: "stale", checkedAt: "2026-10-03T00:00:00Z",
    workers: [{ category: "inbound_email", key: "info", enabled: true, status: "stale" }],
  } };
}

test("AIMS metrics retain real counts, mean response time and separate subscriber outcomes", () => {
  const model = readCommsMetrics(envelope());
  assert.equal(model.conversations, 8);
  assert.equal(model.averageMinutes, 2);
  assert.equal(model.measured, 4);
  assert.equal(model.resolved, 3);
  assert.equal(model.failureCount, 2);
  assert.deepEqual(model.channels.map((row) => row.count), [5, 3]);
  assert.equal(model.autoSent, 3);
  assert.equal(model.held, 2);
  assert.equal(model.newsletter[1].outcome, "consent_confirmed");
  assert.equal(model.workerHealth.overall, "stale");
});

test("empty actual metrics are valid; absent or malformed schemas cannot masquerade as zero", () => {
  const payload = envelope();
  payload.metrics.volume.conversations = 0;
  payload.metrics.responseTime = { average_seconds: null, measured: 0 };
  payload.metrics.channels = [];
  payload.metrics.autonomyOutcomes = [];
  assert.equal(readCommsMetrics(payload).averageMinutes, null);
  assert.equal(readCommsMetrics(payload).autoSent, 0);
  for (const bad of [null, { ok: true }, { ok: true, metrics: { volume: { total: 8 } } }, { ...payload, ok: false }]) {
    assert.throws(() => readCommsMetrics(bad), /invalid metrics/);
  }
  payload.metrics.volume.conversations = -1;
  assert.throws(() => readCommsMetrics(payload), /invalid metrics/);
  const older = envelope();
  delete older.metrics.autonomyOutcomes;
  assert.equal(readCommsMetrics(older).autoSent, null);
});

async function analyticsHarness(client) {
  const app = await readFile(new URL("../apps/console/app.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../apps/console/index.html", import.meta.url), "utf8");
  const templates = new Map([...html.matchAll(/<template id="([^"]+)">([\s\S]*?)<\/template>/g)].map((match) => [match[1], match[2]]));
  const helper = app.slice(app.indexOf("function staticMarkup("), app.indexOf("function emptyState("));
  const view = app.slice(app.indexOf("function intelligenceBreakerPanel()"), app.indexOf("function manualMailView()"));
  const load = app.slice(app.indexOf("async function loadMetrics()"), app.indexOf("async function updateWorkspaceStatus("));
  client.intelligenceDigest ||= async () => { throw Object.assign(new Error("Digest route missing"), { status: 404 }); };
  const state = {
    metrics: null, intelligenceMetrics: null, metricsLoading: false, metricsError: null, metricsLoadedAt: null,
    intelligenceDigest: null, intelligenceDigestUnavailable: false, intelligenceDigestError: null,
  };
  const screen = { html: "" };
  const context = {
    state, client, readCommsMetrics, escapeHtml, formatDateTime, titleCase,
    document: { getElementById: (id) => ({ innerHTML: templates.get(id) }) },
    shell: (html) => html,
    pageHeader: (title, subtitle, button) => `<h1>${title}</h1><p>${subtitle}</p>${button}`,
    summaryCard: (label, value, subtitle) => `<p>${label}: ${value} · ${subtitle}</p>`,
    channelLabel: titleCase,
    render() { screen.html = context.analyticsView(); },
  };
  vm.createContext(context);
  const submit = app.slice(app.indexOf("async function checkIntelligenceCompetence("), app.indexOf("async function checkIntelligenceBreaker("));
  context.FormData=class { constructor(form) { return new Map(Object.entries(form)); } };
  vm.runInContext(helper + view + load + submit, context);
  return { context, state, screen };
}

test("real analytics view renders AIMS data and shows loading, stale refresh and initial errors truthfully", async () => {
  let resolve;
  const harness = await analyticsHarness({ metrics: () => new Promise((done) => { resolve = done; }) });
  const pending = harness.context.loadMetrics();
  assert.match(harness.screen.html, /Loading metrics/);
  assert.doesNotMatch(harness.screen.html, /Conversation volume: 0/);
  resolve(envelope());
  await pending;
  assert.match(harness.screen.html, /Conversation volume: 8/);
  assert.match(harness.screen.html, /Average first response: 2.0m/);
  assert.match(harness.screen.html, /Sent autonomously: 3/);
  assert.match(harness.screen.html, /Attachment Review/);
  assert.match(harness.screen.html, /Consent Confirmed/);
  assert.match(harness.screen.html, /Newsletter confirmation/);
  assert.match(harness.screen.html, /Signup request counters are cumulative/);
  assert.match(harness.screen.html, /Stale/);
  assert.match(harness.screen.html, /Unavailable/);
  assert.doesNotMatch(harness.screen.html, /Median response|Failure rate/);
  harness.context.client.metrics = async () => { throw new Error("Network unavailable"); };
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /role="alert"/);
  assert.match(harness.screen.html, /Previous results are shown/);
  assert.match(harness.screen.html, /Conversation volume: 8/);
  const initial = await analyticsHarness(harness.context.client);
  await initial.context.loadMetrics();
  assert.match(initial.screen.html, /Refresh metrics to retry/);
  assert.doesNotMatch(initial.screen.html, /Conversation volume:/);
});

test("analytics view distinguishes disabled collection and every attribution state", async () => {
  const active = envelope();
  const harness = await analyticsHarness({
    metrics: async () => active,
    intelligenceDigest: async () => ({ digest: {
      enabled: true, collection: "active",
      handled: { total: 1 }, outcomes: { total: 0 },
      attribution: { pending: 1, observed: 0, expired_no_signal: 0, confounded: 0, missing: 0 },
      corrections: { total: 0 }, learnedChanges: { state: "not_active" }, cost: { state: "not_recorded" },
    }, selfModel: {
      mode: "reporting_only",
      competence: { proven: 0, insufficientData: 1, degraded: 0 },
      workers: { overall: "healthy" },
      capabilities: { capabilities: [{ configured: true }] },
      attribution: { available: true },
    }, reflectionReport: {
      generatedAt: "2026-12-15T06:00:00.000Z",
      scorecard: { passed: 7, total: 7 },
      competence: { insufficientData: 1 },
      operatorCorrections: 0,
    } }),
  });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Intelligence digest/);
  assert.match(harness.screen.html, /Pending: 1/);
  assert.match(harness.screen.html, /Observed: 0/);
  assert.match(harness.screen.html, /Expired without signal: 0/);
  assert.match(harness.screen.html, /Confounded: 0/);
  assert.match(harness.screen.html, /Missing: 0/);
  assert.match(harness.screen.html, /Configured capabilities · 1/);
  assert.match(harness.screen.html, /Attribution capture: Available/);
  assert.match(harness.screen.html, /Weekly deterministic safety replay: 7 \/ 7 passed/);
  const disabled = envelope();
  harness.context.client.metrics = async () => disabled;
  harness.context.client.intelligenceDigest = async () => ({ digest: { enabled: false } });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Capture is disabled/);
  assert.match(harness.screen.html, /Counts are unavailable, not zero/);
  harness.context.client.intelligenceDigest = async () => { throw Object.assign(new Error("Gateway unavailable"), { status: 502 }); };
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Gateway unavailable/);
  assert.doesNotMatch(harness.screen.html, /Unavailable from this AIMS backend version/);
});

test("shadow governance is read-only and distinguishes disabled, unavailable and measured counts", async () => {
  const harness = await analyticsHarness({
    metrics: async () => envelope(),
    intelligenceDigest: async () => ({ digest: { enabled: true }, shadowGovernance: {
      mode: "shadow_only", calibration: {state: "insufficient_data"}, recommendations: [], lessons: [],
      autonomy: { freezeRecommended: true, promotionEligible: false },
    } }),
  });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Learning governance/);
  assert.match(harness.screen.html, /Freeze recommended/);
  assert.match(harness.screen.html, /Parameter recommendations: 0/);
  assert.match(harness.screen.html, /no promotion is available/);
  harness.context.client.intelligenceDigest = async () => ({ digest: { enabled: false }, shadowGovernance: { mode: "disabled" } });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Learning governance.*Disabled/s);
  harness.context.client.intelligenceDigest = async () => ({ digest: {enabled: false} });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Learning governance.*Unavailable/s);
});

test("shadow governance renders demotion recommendation and real counts", async () => {
  const harness = await analyticsHarness({
    metrics: async () => envelope(),
    intelligenceDigest: async () => ({ digest: { enabled: true }, shadowGovernance: {
      mode: "shadow_only", calibration: {state: "measured"}, recommendations: [{ id: "a" }, { id: "b" }], lessons: [{ id: "x" }],
      autonomy: { freezeRecommended: false, demotionRecommended: true, promotionEligible: false },
    } }),
  });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Learning governance/);
  assert.match(harness.screen.html, /Demotion recommended/);
  assert.match(harness.screen.html, /Parameter recommendations: 2/);
  assert.match(harness.screen.html, /Inactive lesson candidates: 1/);
  assert.match(harness.screen.html, /no promotion is available/);
});

test("shadow governance treats missing arrays as unavailable and exposes promotion eligibility", async () => {
  const harness = await analyticsHarness({
    metrics: async () => envelope(),
    intelligenceDigest: async () => ({ digest: { enabled: true }, shadowGovernance: {
      mode: "shadow_only", calibration: {state: "insufficient_data"}, lessons: [],
      autonomy: { freezeRecommended: false, demotionRecommended: false, promotionEligible: true },
    } }),
  });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html, /Learning governance/);
  assert.match(harness.screen.html, /No recommendation/);
  assert.match(harness.screen.html, /Parameter recommendations: Unavailable/);
  assert.match(harness.screen.html, /Inactive lesson candidates: 0/);
  assert.match(harness.screen.html, /Promotion is available/);
});


test("Competence cell view displays exact AIMS hold and distinguishes missing from zero",async()=>{
  const h=await analyticsHarness({metrics:async()=>envelope()});await h.context.loadMetrics();
  const cell={channel:"email",intent:"general_enquiry",risk:"low",policyVersion:"smart-response/v3"};
  h.state.bootstrap={identity:{role:"reviewer"}};
  h.state.competenceEvidence={cell,result:{enabled:true,cell,assessment:{state:"insufficient_data",hold:true,tier:"T1",reason:"competence_not_established",recent:{labelled:0},dataTruncated:false}}};
  h.context.render();
  assert.match(h.screen.html,/Held: T1/);assert.match(h.screen.html,/Recent labelled: 0/);
  const valid=h.state.competenceEvidence.result.assessment;
  for (const assessment of [
    {state:"unavailable",hold:true,tier:"T0",reason:"competence_evidence_truncated",recent:{labelled:0},dataTruncated:true},
    {...valid,state:"degraded",tier:"T0",reason:"recent_trusted_harm",dataTruncated:true},
    {...valid,hold:"true"},
    {...valid,dataTruncated:undefined},
    {...valid,state:"unknown_contract_state"},
    {...valid,state:"within_control_limits",hold:false,tier:null,promotionEligible:false,dataTruncated:true},
  ]) {
    h.state.competenceEvidence.result.assessment=assessment;h.context.render();
    assert.doesNotMatch(h.screen.html,/Recent labelled:|Within control limits/);
    if (assessment.tier==="T0") assert.match(h.screen.html,/Held: T0/);
  }
  h.state.competenceEvidence.result.assessment=valid;
  h.state.competenceEvidence.result.cell={...cell,policyVersion:"stale"};h.context.render();
  assert.match(h.screen.html,/Competence evidence unavailable/);assert.doesNotMatch(h.screen.html,/Recent labelled: 0/);
  h.state.competenceEvidence.result={enabled:false};h.context.render();assert.match(h.screen.html,/Competence gate disabled/);
  h.state.bootstrap.identity.role="operator";h.context.render();assert.doesNotMatch(h.screen.html,/data-competence-control/);
});

test("Competence lookup rejects blank input without clearing valid fields or consulting AIMS",async()=>{
  const calls=[];
  const h=await analyticsHarness({metrics:async()=>envelope(),intelligenceCompetenceControl:async cell=>{
    calls.push(cell);return {enabled:false};
  }});
  h.state.bootstrap={identity:{role:"reviewer"}};
  await h.context.loadMetrics();
  const cell={channel:"email",intent:"general_enquiry",risk:"low",policyVersion:"smart-response/v3"};
  const submit=currentTarget=>h.context.checkIntelligenceCompetence({currentTarget,preventDefault(){}});
  await submit({...cell,policyVersion:"   "});
  assert.equal(calls.length,0);
  assert.match(h.screen.html,/Enter all four exact cell identifiers/);
  assert.match(h.screen.html,/value="general_enquiry"/);
  await submit({...cell,policyVersion:" smart-response/v3 "});
  assert.equal(calls.length,1);
  assert.deepEqual({...calls[0]},cell);
  assert.match(h.screen.html,/Competence gate disabled/);
});

test("breaker status is backend-authoritative and only administrators can release an exact critical incident", async () => {
  const h = await analyticsHarness({metrics:async () => envelope()});
  await h.context.loadMetrics();
  h.state.bootstrap = {identity:{role:"reviewer"}};
  h.state.breakerEvidence = {channel:"email",result:{enabled:true,state:{
    available:true,critical:"privacy_incident",criticalCount:1,incidentToken:"brk_"+"a".repeat(26)
  }}};
  h.context.render();
  assert.match(h.screen.html,/Frozen: Privacy Incident/);
  assert.doesNotMatch(h.screen.html,/data-breaker-release/);
  h.state.bootstrap.identity.role = "admin";
  h.context.render();
  assert.match(h.screen.html,/data-breaker-release/);
  h.state.breakerEvidence.result = {enabled:false};
  h.context.render();
  assert.match(h.screen.html,/Breaker disabled/);
  assert.doesNotMatch(h.screen.html,/data-breaker-release/);
  h.state.breakerEvidence.result = {enabled:true,state:{available:false}};
  h.context.render();
  assert.match(h.screen.html,/Safety evidence unavailable/);
  assert.doesNotMatch(h.screen.html,/data-breaker-release/);
});


test("lesson controls use AIMS evidence, escape content, distinguish missing support and restrict dispositions",async()=>{
  const h=await analyticsHarness({metrics:async()=>envelope()});await h.context.loadMetrics();
  const id="les_"+"a".repeat(26);
  const lesson={id,category:"tone",scope:{channel:"email"},status:"candidate",supportCount:5};
  h.state.bootstrap={identity:{role:"reviewer"}};
  h.state.lessonEvidence={result:{enabled:true,total:1,lessons:[lesson]},detail:{...lesson,
    statement:"<script>bad</script>",supportCount:null,evidence:[{decision_id:"<untrusted>",correction_id:"cor_one"}]}};
  h.context.render();
  assert.match(h.screen.html,/Governed lessons/);
  assert.match(h.screen.html,/Support: Unavailable/);
  assert.match(h.screen.html,/&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(h.screen.html,/<script>bad/);
  assert.doesNotMatch(h.screen.html,/data-lesson-disposition/);
  h.state.bootstrap.identity.role="admin";h.context.render();
  assert.match(h.screen.html,/data-lesson-disposition/);
  h.state.lessonEvidence={result:{enabled:false}};h.context.render();
  assert.match(h.screen.html,/Lesson learning disabled/);
  assert.doesNotMatch(h.screen.html,/data-lesson-disposition/);
});

test("Outreach reply shadow is separate from outcomes and handles zero, disabled, malformed and old backends", async ()=>{
  const harness=await analyticsHarness({
    metrics:async()=>envelope(),
    outreachReplyShadow:async()=>({observations:{mode:"shadow_only",actualOutcomes:false,counts:{observed:0,unavailable:2,invalid:0,agreement:0,disagreement:0},
      byCategory:[{baseline_category:"other",model_category:null,status:"unavailable",count:2}]}}),
  });
  await harness.context.loadMetrics();
  assert.match(harness.screen.html,/Outreach reply understanding/);
  assert.match(harness.screen.html,/Observed: 0 · Unavailable: 2 · Invalid: 0 · Agreement: 0 · Disagreement: 0/);
  assert.match(harness.screen.html,/not verified prospect outcomes/);
  harness.context.client.outreachReplyShadow=async()=>({observations:{mode:"disabled",counts:null}});
  await harness.context.loadMetrics();
  assert.match(harness.screen.html,/Capture is disabled; counts are unavailable, not zero/);
  harness.context.client.outreachReplyShadow=async()=>({observations:{mode:"shadow_only",actualOutcomes:false,counts:{observed:"0",unavailable:0,invalid:0,agreement:0,disagreement:0}}});
  await harness.context.loadMetrics();
  assert.match(harness.screen.html,/No verified shadow metrics from AIMS/);
  harness.context.client.outreachReplyShadow=async()=>{throw Object.assign(new Error("Not found"),{status:404})};
  await harness.context.loadMetrics();
  assert.match(harness.screen.html,/No verified shadow metrics from AIMS/);
});
