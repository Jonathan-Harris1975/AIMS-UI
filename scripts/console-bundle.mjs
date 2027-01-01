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

// Fail-closed usage scan for the methods stripped from the bundle. Covered forms:
//   client.queue(...)            client?.queue(...)
//   client["queue"](...)         client?.['queue'](...)  client?.[`queue`](...)
//   const queue = client.queue   (aliasing: the client.queue site is caught)
//   const { queue } = client     const { queue: queueAlias } = client
// Not covered (do not introduce without extending this scan or switching to
// an AST check): dynamic keys such as client["qu" + "eue"] or
// client[methodName], Reflect.get(client, "queue"), or indirect access
// through another object.
function consoleAppUsesClientMethod(app, name) {
  const method = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`\\bclient\\s*\\??\\.\\s*${method}\\b`),
    new RegExp(`\\bclient\\s*\\??\\.?\\[\\s*(["'\`])${method}\\1\\s*\\]`),
    new RegExp(`\\{[^}]*\\b${method}\\b[^}]*\\}\\s*=\\s*client\\b`),
  ];
  return patterns.some((pattern) => pattern.test(app));
}

function stripUnusedConsoleClientMethods(apiClient, app) {
  let result = apiClient;
  for (const [name, declaration] of unusedConsoleClientMethods) {
    if (consoleAppUsesClientMethod(app, name)) {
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

// The production console uses its same-origin HttpOnly cookie, not the
// generic library's optional token injection. Preserve the unbundled library
// for other consumers, and fail closed if this constructor contract changes.
function specializeCookieClient(apiClient, app) {
  if ((app.match(/\bAimsCommsClient\b/g) || []).length !== 1 ||
      !app.includes("new AimsCommsClient({\n  baseUrl: config.apiBaseUrl,\n});") ||
      /\b(tokenProvider|fetchImpl)\b/.test(app)) {
    throw new Error("Console cookie client construction changed");
  }
  const replacements = [
    ["constructor({ baseUrl, fetchImpl = globalThis.fetch, tokenProvider = null } = {}) {",
      "constructor({ baseUrl } = {}) { const fetchImpl = globalThis.fetch;", 1],
    ['    this.tokenProvider = typeof tokenProvider === "function" ? tokenProvider : null;\n', "", 1],
    ["    const token = await this.tokenProvider?.();\n", "", 2],
    ['    if (token) requestHeaders.set("authorization", `Bearer ${token}`);\n', "", 1],
    ['    if (token) headers.set("authorization", `Bearer ${token}`);\n', "", 1],
  ];
  for (const [from, to, count] of replacements) {
    if (apiClient.split(from).length !== count + 1) throw new Error("Console cookie client source changed");
    apiClient = apiClient.replaceAll(from, to);
  }
  return apiClient;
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

  const productionApiClient = specializeCookieClient(stripUnusedConsoleClientMethods(apiClient, bundledApp), bundledApp);
  return [contracts, format, productionApiClient].map(stripExports).concat(bundledApp).join("\n");
}
