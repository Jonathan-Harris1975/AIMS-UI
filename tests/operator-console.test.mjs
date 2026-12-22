import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const app = readFileSync(new URL("../apps/console/app.js", import.meta.url), "utf8");
const section = (start, end) => app.slice(app.indexOf(start), app.indexOf(end));
const page = (ids, nextCursor = null) => ({
  ok: true, conversations: ids.map(id => ({ id })), nextCursor, observedAt: "2026-12-22T12:00:00Z",
});
function queueHarness(queuePage) {
  const state = { view: "inbox", filters: {}, search: "", queuePage: {} };
  const context = vm.createContext({ state, client: { queuePage }, inboxRouteViews: new Set(["inbox"]), render() {} });
  vm.runInContext(section("let queuePageSequence = 0;", "function queueControls()"), context);
  return { state, load: context.loadQueuePage };
}
test("server queue sends search and cursor, deduplicates overlapping pages", async () => {
  const requests = [];
  const { state, load } = queueHarness(async request => {
    requests.push(request);
    return request.cursor ? page(["b", "c"]) : page(["a", "b"], "next");
  });
  state.search = "Example";
  await load();
  await load(true);
  assert.equal(requests[0].query, "Example");
  assert.equal(requests[1].cursor, "next");
  assert.equal(state.queuePage.rows.map(row => row.id).join(","), "a,b,c");
  assert.equal(state.queuePage.cursor, null);
});
test("stale search response cannot replace newer queue results", async () => {
  let resolveFirst;
  const { state, load } = queueHarness(request => request.query === "first"
    ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve(page(["new"])));
  state.search = "first";
  const first = load();
  state.search = "second";
  await load();
  resolveFirst(page(["old"]));
  await first;
  assert.equal(state.queuePage.rows[0].id, "new");
});
test("failed queue request never claims an empty verified queue", async () => {
  const { state, load } = queueHarness(async () => { throw new Error("unavailable"); });
  await load();
  assert.equal(state.queuePage.loaded, false);
  assert.equal(state.queuePage.error, "unavailable");
  assert.equal(state.queuePage.loading, false);
});
test("approval and workflow evidence is independent and rejects malformed counts", async () => {
  const state = { view: "approvals" };
  const client = {
    operatorApprovals: async () => ({ ok: true, approvals: [], total: -1, observedAt: "now" }),
    operatorWorkflows: async () => ({ ok: true, workflows: [], observedAt: "now" }),
  };
  const context = vm.createContext({ state, client, render() {} });
  vm.runInContext(section("let operatorEvidenceRequest = 0;", "function approvalsView()"), context);
  await context.loadOperatorEvidence();
  assert.equal(state.approvals, null);
  assert.match(state.approvalsError, /invalid/);
  assert.equal(state.workflows.ok, true);
  client.operatorApprovals = async () => ({ ok: true, approvals: [{ id: "one" }], total: 3, observedAt: "now" });
  await context.loadOperatorEvidence();
  assert.equal(state.approvals.total, 3);
  assert.equal(state.approvalsError, null);
});
