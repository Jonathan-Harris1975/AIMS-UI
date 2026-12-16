import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const app = await readFile(new URL("../apps/console/app.js", import.meta.url), "utf8");
const html = await readFile(new URL("../apps/console/index.html", import.meta.url), "utf8");

test("operator correction form exposes only fixed categories and types behind reply permission", () => {
  const template = html.match(/<template id="intelligence-correction-panel">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(template);
  for (const value of ["factual", "tone", "policy", "timing", "overreach", "underreach"]) {
    assert.match(template, new RegExp(`value="${value}"`));
  }
  for (const value of ["edited", "retracted", "overridden"]) assert.match(template, new RegExp(`value="${value}"`));
  assert.match(app, /const correctionPanel = canReply && latestAutoSent && !isOutreach \? staticMarkup\("intelligence-correction-panel"/);
  assert.match(app, /querySelectorAll\("\[data-correction-conversation\]"\)/);
});

test("correction submission sends only selected fixed fields to AIMS and restores the control", async () => {
  const start = app.indexOf("async function submitIntelligenceCorrection(event)");
  const end = app.indexOf("async function openContact(", start);
  assert.ok(start >= 0 && end > start);
  const source = app.slice(start, end);
  const sent = [];
  let toastMessage = "";
  const form = { dataset: { correctionConversation: "cnv_123" }, querySelector: () => ({ disabled: false }), reset() { this.didReset = true; } };
  const button = form.querySelector();
  const context = {
    client: { async recordIntelligenceCorrection(id, body) { sent.push({ id, body }); return { correction: { decisionId: "dec_456" } }; } },
    toast(message) { toastMessage = message; },
    FormData: class { constructor() { return new Map([["category", "tone"], ["correctionType", "edited"]]); } },
  };
  form.querySelector = () => button;
  vm.createContext(context);
  vm.runInContext(`${source}; this.submitIntelligenceCorrection = submitIntelligenceCorrection;`, context);
  let prevented = false;
  await context.submitIntelligenceCorrection({ preventDefault() { prevented = true; }, currentTarget: form });
  assert.equal(prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ id: "cnv_123", body: { category: "tone", correctionType: "edited" } }]);
  assert.equal(button.disabled, false);
  assert.equal(form.didReset, true);
  assert.equal(toastMessage, "Correction recorded for decision dec_456.");
});

test("verified outcome submission requires explicit confirmation for an exact decision", async () => {
  const start = app.indexOf("async function submitIntelligenceOutcome(event)");
  const end = app.indexOf("async function openContact(", start);
  const sent = [];
  let data = new Map([["decisionId","dec_123"],["outcome","privacy_incident"]]);
  const button = {disabled:false}, form = {querySelector: () => button, reset() {}};
  const context = {client:{async recordIntelligenceOutcome(...args) {sent.push(args);}},
    toast() {}, loadIntelligenceOutcomes: async () => {}, FormData: class { constructor() { return data; } }};
  vm.createContext(context);
  vm.runInContext(`${app.slice(start,end)}; this.submitIntelligenceOutcome = submitIntelligenceOutcome;`, context);
  const event = {preventDefault() {},currentTarget:form};
  await context.submitIntelligenceOutcome(event);
  assert.equal(sent.length,0);
  data.set("verified","yes");
  await context.submitIntelligenceOutcome(event);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [["dec_123","privacy_incident"]]);
  assert.equal(button.disabled,false);
  assert.match(html,/data-outcome-adjudication/);
  assert.match(html,/name="verified" value="yes" required/);
  assert.match(app,/const canReviewOutcome = canApprove && latestAutoSent && !isOutreach/);
  assert.match(app,/status.shadowGovernance\?\.mode === "shadow_only" && linked.enabled === true/);
});


test("breaker release demands current verified admin incident and confirmation", async () => {
  const start = app.indexOf("async function releaseIntelligenceBreaker(event)");
  const end = app.indexOf("async function openContact(",start);
  const sent = [], token = "brk_"+"a".repeat(26);
  const state = {bootstrap:{identity:{role:"reviewer"}},breakerEvidence:{channel:"email",result:{enabled:true,state:{
    available:true,critical:"privacy_incident",incidentToken:token
  }}}};
  let data = new Map([["reviewed","yes"]]);
  const ctx = {state,client:{async releaseIntelligenceBreaker(...args){sent.push(args);return {released:true};}},
    render(){},toast(){},refreshIntelligenceBreaker:async()=>{},FormData:class{constructor(){return data;}}};
  vm.createContext(ctx);
  vm.runInContext(app.slice(start,end)+";this.releaseIntelligenceBreaker=releaseIntelligenceBreaker",ctx);
  const event = {preventDefault(){},currentTarget:{}};
  await ctx.releaseIntelligenceBreaker(event);
  assert.equal(sent.length,0);
  state.bootstrap.identity.role = "admin";
  data = new Map();
  await ctx.releaseIntelligenceBreaker(event);
  assert.equal(sent.length,0);
  data.set("reviewed","yes");
  await ctx.releaseIntelligenceBreaker(event);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)),[["email",token]]);
});


test("lesson retirement and deletion require an exact current lesson, administrator and confirmation",async()=>{
  const start=app.indexOf("async function disposeGovernedLesson(event)"),end=app.indexOf("async function openContact(",start);
  const sent=[],id="les_"+"a".repeat(26);
  const state={bootstrap:{identity:{role:"reviewer"}},lessonEvidence:{detail:{id},offset:0}};
  const data=new Map([["disposition","deleted"]]);
  const ctx={state,client:{async disposeIntelligenceLesson(...args){sent.push(args);}},
    render(){},toast(){},loadGovernedLessons:async()=>{},FormData:class{constructor(){return data;}}};
  vm.createContext(ctx);
  vm.runInContext(app.slice(start,end)+";this.disposeGovernedLesson=disposeGovernedLesson",ctx);
  const event={preventDefault(){},currentTarget:{}};
  await ctx.disposeGovernedLesson(event);assert.equal(sent.length,0);
  state.bootstrap.identity.role="admin";
  await ctx.disposeGovernedLesson(event);assert.equal(sent.length,0);
  data.set("confirmed","yes");data.set("disposition","active");
  await ctx.disposeGovernedLesson(event);assert.equal(sent.length,0);
  data.set("disposition","deleted");await ctx.disposeGovernedLesson(event);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)),[[id,"deleted"]]);
});
