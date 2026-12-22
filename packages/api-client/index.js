function cleanBaseUrl(value) {
  const base = String(value || "").trim();
  if (!base) throw new TypeError("AIMS API base URL is required.");
  return base.replace(/\/+$/, "");
}

function cleanPath(path) {
  const value = String(path || "").trim();
  if (!value) return "";
  return value.startsWith("/") ? value : `/${value}`;
}

export function makeUrl(baseUrl, path, query = {}) {
  const base = cleanBaseUrl(baseUrl);
  const pathname = cleanPath(path);
  const isAbsolute = /^https?:\/\//i.test(base);
  const url = new URL(`${base}${pathname}`, isAbsolute ? undefined : globalThis.location?.origin || "http://localhost");
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === "" || value === false) continue;
    url.searchParams.set(key, String(value));
  }
  return isAbsolute ? url.toString() : `${url.pathname}${url.search}`;
}

export class AimsApiError extends Error {
  constructor(message, { status = 0, code = "aims_api_error", payload = null } = {}) {
    super(message);
    this.name = "AimsApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

function newIdempotencyKey(prefix = "ui") {
  const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${id}`;
}

export class AimsCommsClient {
  constructor({ baseUrl, fetchImpl = globalThis.fetch, tokenProvider = null } = {}) {
    this.baseUrl = cleanBaseUrl(baseUrl);
    if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
    // Native browser fetch is brand-sensitive in some runtimes. Storing it directly
    // and later calling it as this.fetchImpl(...) changes its receiver to the client
    // instance and can throw "Illegal invocation". Always invoke through a closure
    // so the native function is never rebound to AimsCommsClient.
    this.fetchImpl = (...args) => fetchImpl(...args);
    this.tokenProvider = typeof tokenProvider === "function" ? tokenProvider : null;
  }

  async request(path, { method = "GET", query, body, headers = {}, signal, idempotent = false, idempotencyKey = "", cache } = {}) {
    const token = await this.tokenProvider?.();
    const requestHeaders = new Headers(headers);
    requestHeaders.set("accept", "application/json");
    if (token) requestHeaders.set("authorization", `Bearer ${token}`);
    if (body !== undefined) requestHeaders.set("content-type", "application/json");
    if (idempotencyKey && !requestHeaders.has("idempotency-key")) requestHeaders.set("idempotency-key", String(idempotencyKey));
    if (idempotent && !requestHeaders.has("idempotency-key")) {
      requestHeaders.set("idempotency-key", newIdempotencyKey());
    }
    const response = await this.fetchImpl(makeUrl(this.baseUrl, path, query), {
      method,
      credentials: "include",
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      cache,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.ok === false) {
      throw new AimsApiError(
        payload?.message || payload?.error || `AIMS request failed with status ${response.status}.`,
        { status: response.status, code: payload?.error || "aims_api_error", payload },
      );
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new AimsApiError("AIMS returned an invalid response.", { status: response.status, code: "aims_response_invalid" });
    }
    return payload;
  }

  async downloadAttachment(attachmentId) {
    const token = await this.tokenProvider?.();
    const headers = new Headers({ accept: "application/octet-stream,*/*" });
    if (token) headers.set("authorization", `Bearer ${token}`);
    const response = await this.fetchImpl(makeUrl(this.baseUrl, `/attachments/${encodeURIComponent(attachmentId)}`), {
      method: "GET",
      credentials: "include",
      headers,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new AimsApiError(
        payload?.message || payload?.error || `Attachment request failed with status ${response.status}.`,
        { status: response.status, code: payload?.error || "attachment_download_failed", payload },
      );
    }
    const disposition = response.headers.get("content-disposition") || "";
    const filenameMatch = disposition.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: filenameMatch?.[1] || `attachment-${attachmentId}`,
      contentType: response.headers.get("content-type") || "application/octet-stream",
    };
  }

  bootstrap() { return this.request("/ui/bootstrap"); }
  queue(filters = {}) { return this.request("/queue", { query: filters }); }
  queuePage(filters = {}) { return this.request("/ui/queue-page", { query: filters }); }
  operatorApprovals() { return this.request("/ui/approvals"); }
  operatorWorkflows() { return this.request("/ui/workflows"); }
  workspace(conversationId) { return this.request(`/workspace/${encodeURIComponent(conversationId)}`); }
  contact(contactId) { return this.request(`/contacts/${encodeURIComponent(contactId)}`); }
  updateContact(contactId, changes) {
    return this.request(`/contacts/${encodeURIComponent(contactId)}`, {
      method: "PATCH",
      body: changes,
      idempotent: true,
    });
  }
  deleteContact(contactId) {
    return this.request(`/contacts/${encodeURIComponent(contactId)}`, {
      method: "DELETE",
      idempotent: true,
    });
  }
  deleteConversation(conversationId) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}`, {
      method: "DELETE",
      idempotent: true,
    });
  }
  archives(query = {}) { return this.request("/archives/conversations", { query }); }
  archivedConversation(conversationId) { return this.request(`/archives/conversations/${encodeURIComponent(conversationId)}`); }
  metrics(query = {}) { return this.request("/metrics", { query }); }
  intelligenceDigest(query = {}) { return this.request("/intelligence/digest", { query }); }
  outreachReplyShadow(query = {}) { return this.request("/intelligence/outreach-reply-shadow", { query }); }
  intelligenceDecisions(conversationId) {
    return this.request(`/intelligence/conversations/${encodeURIComponent(conversationId)}/decisions`, { query: { limit: 50 } });
  }
  recordIntelligenceOutcome(decisionId, outcome) {
    return this.request(`/intelligence/decisions/${encodeURIComponent(decisionId)}/outcomes`, {
      method: "POST", body: { outcome, independentEvidenceConfirmed: true },
    });
  }
  intelligenceLessons(offset = 0) { return this.request("/intelligence/lessons", { query:{offset} }); }
  intelligenceLesson(lessonId) { return this.request(`/intelligence/lessons/${encodeURIComponent(lessonId)}`); }
  disposeIntelligenceLesson(lessonId, disposition) {
    return this.request(`/intelligence/lessons/${encodeURIComponent(lessonId)}/disposition`, {
      method:"POST", body:{disposition},
    });
  }
  intelligenceObservation(kind) {
    if (!["faq-candidates","chat-handoff-observations","outreach-delivery-evidence",
      "outreach-reply-attribution","human-touch-evidence","playbook-candidates"].includes(kind)) {
      throw new TypeError("Unknown intelligence observation.");
    }
    return this.request(`/intelligence/${kind}`);
  }
  async intelligenceCompetenceControl(cell) {
    const {channel,intent,risk,policyVersion}=cell ?? {};
    if ([channel,intent,risk,policyVersion].some(value=>typeof value!=="string" || !value.trim())) {
      throw new TypeError("Enter all four exact cell identifiers.");
    }
    const query={intent:intent.trim(),risk:risk.trim(),policyVersion:policyVersion.trim()};
    return this.request(`/intelligence/competence-control/${encodeURIComponent(channel.trim())}`,{query});
  }
  intelligenceBreaker(channel) {
    return this.request(`/intelligence/circuit-breakers/${encodeURIComponent(channel)}`);
  }
  releaseIntelligenceBreaker(channel, incidentToken) {
    return this.request(`/intelligence/circuit-breakers/${encodeURIComponent(channel)}/release`, {
      method: "POST", body: { incidentToken, reviewConfirmed: true },
    });
  }
  recordIntelligenceCorrection(conversationId, correction) {
    return this.request(`/intelligence/conversations/${encodeURIComponent(conversationId)}/corrections`, {
      method: "POST", body: correction, idempotent: true,
    });
  }
  notifications(query = {}) { return this.request("/notifications", { query }); }
  markNotification(id, status = "read") { return this.request(`/notifications/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } }); }
  quarantine(query = {}) { return this.request("/quarantine", { query }); }
  replayQuarantine(id) { return this.request(`/quarantine/${encodeURIComponent(id)}/replay`, { method: "POST", body: {}, idempotent: true }); }

  resolveQuarantine(id, reason) { return this.request(`/quarantine/${encodeURIComponent(id)}/resolve`, { method: "POST", body: { reason }, idempotent: true }); }
  dismissQuarantine(id, reason) { return this.request(`/quarantine/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: { reason }, idempotent: true }); }
  tidyQuarantine(dryRun = true) { return this.request("/maintenance/quarantine-tidy", { method: "POST", body: { dryRun }, idempotent: true }); }

  socialStatus() { return this.request("/social/status"); }
  outreachAutomationStatus() { return this.request("/outreach/automation/status", { cache: "no-store" }); }
  bookFeatureStatus() { return this.request("/outreach/book-feature/status", { cache: "no-store" }); }
  bookFeatureOverview() { return this.request("/outreach/book-feature/overview", { cache: "no-store" }); }
  setBookFeatureMode(mode, expectedVersion, reason) { return this.request("/outreach/book-feature/mode", {
    method: "PUT", body: { mode, expectedVersion, reason }, idempotent: true,
  }); }
  configureBookFeatureControlledTest(payload) { return this.request("/outreach/book-feature/controlled-test", {
    method: "PUT", body: payload, idempotent: true,
  }); }
  runBookFeatureDispatchOnce() { return this.request("/outreach/book-feature/dispatch/once", {
    method: "POST", body: {}, idempotent: true,
  }); }
  reconcileBookFeatureDelivery(outboxId, payload) { return this.request(`/outreach/book-feature/delivery/${encodeURIComponent(outboxId)}/reconcile`, {
    method: "POST", body: payload, idempotent: true,
  }); }
  providerHealth() { return this.request("/providers/health", { cache: "no-store" }); }
  chatStatus() { return this.request("/chat/status"); }
  emailStatus() { return this.request("/email/status"); }
  drainEmailPoll(limit = 25) { return this.request("/email/poll/drain", { method: "POST", body: { accountKey: "info", limit, manual: true }, idempotent: true }); }
  manualMailAccounts() { return this.request("/manual-mail/accounts"); }
  manualMailFolders(accountKey) { return this.request(`/manual-mail/${encodeURIComponent(accountKey)}/folders`); }
  manualMailMessages(accountKey, limit = 30, folder = "INBOX") { return this.request(`/manual-mail/${encodeURIComponent(accountKey)}/messages`, { query: { limit, folder } }); }
  moveManualMail(accountKey, uid, folder, destination) {
    return this.request(`/manual-mail/${encodeURIComponent(accountKey)}/messages/${encodeURIComponent(uid)}/move`, {
      method: "POST", body: { folder, destination }, idempotent: true,
    });
  }
  deleteManualMail(accountKey, uid, folder) { return this.request(`/manual-mail/${encodeURIComponent(accountKey)}/messages/${encodeURIComponent(uid)}`, { method: "DELETE", query: { folder } }); }
  sendManualMail(accountKey, message) { return this.request(`/manual-mail/${encodeURIComponent(accountKey)}/send`, { method: "POST", body: message, idempotent: true }); }
  reconcileSocialWebhooks() { return this.request("/social/webhooks/reconcile-all", { method: "POST", body: {}, idempotent: true }); }
  drainSocialPoll(limit = 5) { return this.request("/social/poll/drain", { method: "POST", body: { limit }, idempotent: true }); }
  socialAction(conversationId, action, body = {}, { idempotencyKey = "" } = {}) {
    return this.request(`/social/conversations/${encodeURIComponent(conversationId)}/actions/${encodeURIComponent(action)}`, {
      method: "POST", body, idempotent: true, idempotencyKey,
    });
  }
  requestSocialApproval(conversationId, action, body = {}) {
    return this.request(`/social/conversations/${encodeURIComponent(conversationId)}/approvals/${encodeURIComponent(action)}`, {
      method: "POST", body, idempotent: true,
    });
  }
  workflowDefinitions(query = {}) { return this.request("/workflow-definitions", { query }); }
  escalations(query = {}) { return this.request("/escalations", { query }); }
  search(query, filters = {}) { return this.request("/search", { query: { q: query, query, ...filters } }); }
  updateStatus(conversationId, status, extra = {}) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/status`, {
      method: "PATCH",
      body: { status, ...extra },
      idempotent: true,
    });
  }
  assign(conversationId, assignment) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/assignment`, {
      method: "PATCH",
      body: assignment,
      idempotent: true,
    });
  }
  addNote(conversationId, note) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/notes`, {
      method: "POST",
      body: note,
      idempotent: true,
    });
  }
  analyse(conversationId, options = {}) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/ai/analyse`, {
      method: "POST",
      body: options,
      idempotent: true,
    });
  }
  sendEmail(conversationId, message) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/email`, {
      method: "POST",
      body: message,
      idempotent: true,
    });
  }
  sendChat(conversationId, message, metadata = {}) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/chat`, {
      method: "POST",
      body: { message, ...metadata },
      idempotent: true,
    });
  }
  takeover(conversationId, mode) {
    return this.request(`/conversations/${encodeURIComponent(conversationId)}/chat/takeover`, {
      method: "POST",
      body: { mode },
      idempotent: true,
    });
  }
  decideApproval(approvalId, decision, reason = "") {
    return this.request(`/approvals/${encodeURIComponent(approvalId)}/decision`, {
      method: "POST",
      body: { decision, reason },
      idempotent: true,
    });
  }
}

