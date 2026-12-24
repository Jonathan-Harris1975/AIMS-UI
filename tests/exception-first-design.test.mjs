import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { escapeHtml, formatDateTime, titleCase } from "../packages/shared/format.js";

const app = readFileSync(new URL("../apps/console/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../apps/console/index.html", import.meta.url), "utf8");
const part = (a, b) => app.slice(app.indexOf(a), app.indexOf(b));
const templates = new Map([...html.matchAll(/<template id="([^"]+)">([\s\S]*?)<\/template>/g)]
  .map(([, id, contents]) => [id, contents]));
const load = row => ({ operational_status: "open", priority_label: "normal", priority_score: 0, ...row });
const document = { getElementById: id => ({ innerHTML: templates.get(id) }) };
const createViews = new Function("state", "document", "escapeHtml", "formatDateTime", "titleCase", "queueTable", "shell", "icons",
  part("function signalLamp(", "function shell(") +
  part("function pageHeader(", "function themedSelect(") +
  part("function dashboardView()", "let queuePageSequence") +
  part("function workflowRows(", "function workflowsView()") + "\nreturn {dashboardView,workflowRows}");
const render = state => createViews(state, document, escapeHtml, formatDateTime, titleCase,
  rows => rows.map(row => '<b>' + escapeHtml(row.id) + '</b>').join(""), String, { inbox: "" });

test("overview leads with live exceptions, excludes terminal records and retains incomplete-state notice", () => {
  const state = { queue: [
    load({ id: "Ordinary" }), load({ id: "Overdue", response_overdue: true }),
    load({ id: "Archived", operational_status: "archived", priority_label: "critical", response_overdue: true }),
    load({ id: "Resolved", operational_status: "resolved", priority_label: "high" }),
    load({ id: "Blocked", operational_status: "blocked" }),
  ], approvals: { total: 2 } };
  const output = render(state).dashboardView();
  assert.match(output, /Response overdue<\/span><strong>1<\/strong>/);
  assert.ok(output.indexOf("Response overdue") < output.indexOf("Open conversations"));
  assert.ok(output.indexOf("<b>Blocked</b>") < output.indexOf("<b>Overdue</b>"));
  for (const item of ["Ordinary", "Archived", "Resolved"]) assert.doesNotMatch(output, new RegExp("<b>" + item + "</b>"));
  const unavailable = render({ queue: [], error: Error("failed") }).dashboardView();
  assert.match(unavailable, /Attention status unavailable/);
  assert.match(unavailable, /Needs review<\/span><strong>Unavailable<\/strong>/);
  assert.doesNotMatch(unavailable, /No conversations need attention/);
});

test("workflow records show actionable and unknown states before collapsed completed history", () => {
  const record = (key, status) => ({ workflow_key: key, status, count: 1 });
  const rows = [record("completed job", "completed"), record("routine", "open"), record("unknown job", null),
    record("waiting", "pending"), record("failed <job>", "failed")];
  const output = render({}).workflowRows(rows);
  assert.ok(output.indexOf("Failed &lt;job&gt;") < output.indexOf("Waiting"));
  assert.ok(output.indexOf("Waiting") < output.indexOf("Routine"));
  assert.match(output, /Unknown job/i);
  const detail = output.slice(output.indexOf('<details id="completed-workflows"'));
  assert.match(detail, /^<details id="completed-workflows" class="panel evidence-history">/);
  assert.match(detail, /Completed records \(1\)/);
  assert.match(detail, /Completed job/i);
  assert.doesNotMatch(detail, /Unknown job/i);
});

test("historical reporting disclosures retain named native summaries and current health can open by default", () => {
  for (const id of ["analytics-autonomy", "analytics-volume"]) {
    const template = templates.get(id);
    assert.match(template, /^<details id="[^"]+" class="panel analytics-panel evidence-history">/);
    assert.match(template, /<summary class="panel-header">/);
  }
  assert.match(templates.get("worker-health"), /<details[^>]*data-slot-3="">/);
  assert.match(templates.get("worker-health"), /Worker health · \{\{0\}\}/);
  assert.match(app, /metrics\.workerHealth\?\.overall === "healthy" && metrics\.workerHealth\.workers\.every/);
  assert.match(app, /const evidenceOpen = sameView/);
});
