import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createConsoleBundle } from "../scripts/console-bundle.mjs";

const source = async (path) => readFile(new URL(path, import.meta.url), "utf8");

test("production console bundles internal modules into one browser module", async () => {
  const bundle = createConsoleBundle({
    apiClient: await source("../packages/api-client/index.js"),
    format: await source("../packages/shared/format.js"),
    contracts: await source("../packages/shared/contracts.js"),
    app: await source("../apps/console/app.js"),
  });

  assert.doesNotMatch(bundle, /^\s*import\s/m);
  assert.doesNotMatch(bundle, /^\s*export\s/m);
  assert.match(bundle, /class AimsCommsClient/);
  assert.doesNotMatch(bundle.slice(bundle.indexOf("class AimsCommsClient"),bundle.indexOf("const client = new AimsCommsClient")), /tokenProvider/);
  assert.match(bundle, /workspace\(conversationId\)/);
  assert.match(bundle, /recordIntelligenceCorrection\(conversationId, correction\)/);
  for (const omitted of ["queue(filters", "archives(query", "archivedConversation(conversationId", "workflowDefinitions(query", "escalations(query", "search(query", "takeover(conversationId"]) {
    assert.ok(!bundle.includes(omitted), `unused production client method should be omitted: ${omitted}`);
  }
  assert.match(bundle, /function roleAllows/);
  assert.match(bundle, /function escapeHtml/);
  assert.match(bundle, /loadBootstrap\(\);/);
});

test("production console bundler fails closed when source imports drift", () => {
  assert.throws(() => createConsoleBundle({
    apiClient: "export class AimsCommsClient {}",
    format: "export function escapeHtml() {}",
    contracts: "export function roleAllows() {}",
    app: "import { changed } from './new-module.js';\nchanged();\n",
  }), /import contract changed/);
});


test("production console bundler refuses to omit an API method used by the app", async () => {
  const apiClient = await source("../packages/api-client/index.js");
  const format = await source("../packages/shared/format.js");
  const contracts = await source("../packages/shared/contracts.js");
  const app = (await source("../apps/console/app.js")) + "\nclient.queue();\n";
  assert.throws(() => createConsoleBundle({
    apiClient,
    format,
    contracts,
    app,
  }), /app uses a client method omitted from its production bundle: queue/);
});

test("production console bundler fails closed for bracket, destructuring and alias use", async () => {
  const apiClient = await source("../packages/api-client/index.js");
  const format = await source("../packages/shared/format.js");
  const contracts = await source("../packages/shared/contracts.js");
  const app = await source("../apps/console/app.js");
  const uses = [
    "client?.queue();\n",
    "client[\"queue\"]();\n",
    "client?.['queue']();\n",
    "client?.[`queue`]();\n",
    "const { queue } = client;\nqueue();\n",
    "const { queue: queued } = client;\nqueued();\n",
    "const queued = client.queue;\nqueued();\n",
    "const queued = client[\"queue\"];\nqueued();\n",
  ];
  for (const use of uses) {
    assert.throws(
      () => createConsoleBundle({ apiClient, format, contracts, app: app + "\n" + use }),
      /app uses a client method omitted from its production bundle: queue/,
      use.trim(),
    );
  }
});

test("production console bundler still allows bracket use of a retained method", async () => {
  const apiClient = await source("../packages/api-client/index.js");
  const format = await source("../packages/shared/format.js");
  const contracts = await source("../packages/shared/contracts.js");
  const app = (await source("../apps/console/app.js")) + "\nclient[\"workspace\"](id);\n";
  assert.doesNotThrow(() => createConsoleBundle({ apiClient, format, contracts, app }));
});

test("production cookie client specialization fails closed on constructor drift", async () => {
  const apiClient = await source("../packages/api-client/index.js");
  const format = await source("../packages/shared/format.js");
  const contracts = await source("../packages/shared/contracts.js");
  const app = await source("../apps/console/app.js");
  assert.throws(() => createConsoleBundle({apiClient,format,contracts,
    app:app.replace("baseUrl: config.apiBaseUrl,", "baseUrl: config.apiBaseUrl, tokenProvider: () => 'fixture',"),
  }), /cookie client construction changed/);
  assert.throws(() => createConsoleBundle({apiClient:apiClient.replace("tokenProvider : null","tokenProvider : undefined"),format,contracts,app}),
    /cookie client source changed/);
});
