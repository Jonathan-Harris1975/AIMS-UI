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
