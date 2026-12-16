const CONSOLE_IMPORTS = [
  'import { AimsCommsClient, AimsApiError } from "../../packages/api-client/index.js";',
  'import { escapeHtml, formatDateTime, formatRelativeTime, secondsToAge, titleCase, readCommsMetrics } from "../../packages/shared/format.js";',
  'import { roleAllows } from "../../packages/shared/contracts.js";',
];

const unusedConsoleClientMethods = Object.freeze([
  ["queue", "  queue(filters = {}) { return this.request(\"/queue\", { query: filters }); }\n"],
  ["archives", "  archives(query = {}) { return this.request(\"/archives/conversations\", { query }); }\n"],
  ["archivedConversation", "  archivedConversation(conversationId) { return this.request(`/archives/conversations/${encodeURIComponent(conversationId)}`); }\n"],
  ["workflowDefinitions", "  workflowDefinitions(query = {}) { return this.request(\"/workflow-definitions\", { query }); }\n"],
  ["escalations", "  escalations(query = {}) { return this.request(\"/escalations\", { query }); }\n"],
  ["search", "  search(query, filters = {}) { return this.request(\"/search\", { query: { q: query, query, ...filters } }); }\n"],
  ["takeover",
    "  takeover(conversationId, mode) {\n"
  + "    return this.request(`/conversations/${encodeURIComponent(conversationId)}/chat/takeover`, {\n"
  + "      method: \"POST\",\n"
  + "      body: { mode },\n"
  + "      idempotent: true,\n"
  + "    });\n"
  + "  }\n"],
]);

function stripUnusedConsoleClientMethods(apiClient, app) {
  let result = apiClient;
  for (const [name, declaration] of unusedConsoleClientMethods) {
    if (app.includes(`client.${name}`) || app.includes(`client?.${name}`)) {
      throw new Error(`Console app uses a client method omitted from its production bundle: ${name}`);
    }
    const first = result.indexOf(declaration);
    if (first === -1 || result.indexOf(declaration, first + declaration.length) !== -1) {
      throw new Error(`Console API client method contract changed: ${name}`);
    }
    result = result.slice(0, first) + result.slice(first + declaration.length);
  }
  return result;
}

function stripExports(source) {
  return source
    .replace(/^export\s+async\s+function\s+/gm, "async function ")
    .replace(/^export\s+function\s+/gm, "function ")
    .replace(/^export\s+class\s+/gm, "class ")
    .replace(/^export\s+const\s+/gm, "const ");
}

export function createConsoleBundle({ apiClient, format, contracts, app }) {
  let bundledApp = app;
  for (const statement of CONSOLE_IMPORTS) {
    if (!bundledApp.includes(statement)) {
      throw new Error(`Console bundle import contract changed: ${statement}`);
    }
    bundledApp = bundledApp.replace(`${statement}\n`, "");
  }

  if (/^\s*import\s/m.test(bundledApp)) {
    throw new Error("Console app contains an unexpected import; update the production bundler deliberately.");
  }

  const productionApiClient = stripUnusedConsoleClientMethods(apiClient, bundledApp);
  return [contracts, format, productionApiClient].map(stripExports).concat(bundledApp).join("\n");
}
