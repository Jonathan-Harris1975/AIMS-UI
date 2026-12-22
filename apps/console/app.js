import { AimsCommsClient, AimsApiError } from "../../packages/api-client/index.js";
import { escapeHtml, formatDateTime, formatRelativeTime, secondsToAge, titleCase, readCommsMetrics } from "../../packages/shared/format.js";
import { roleAllows } from "../../packages/shared/contracts.js";

const root = document.querySelector("#app");
const query = new URLSearchParams(location.search);
const supplied = globalThis.AIMS_UI_CONFIG || {};
const config = Object.freeze({
  apiBaseUrl: String(supplied.apiBaseUrl || "/console/api").replace(/\/+$/, ""),
  embedded: query.get("embed") === "1",
  productName: String(supplied.productName || "AIMS Comms Hub"),
  hiveHomeUrl: String(supplied.hiveHomeUrl || "https://hive.jonathan-harris.online").replace(/\/+$/, ""),
});

function hiveParentOrigin() {
  try { return new URL(config.hiveHomeUrl).origin; } catch { return "https://hive.jonathan-harris.online"; }
}

function notifyHiveParent(message) {
  if (!config.embedded || window.parent === window) return;
  window.parent.postMessage(message, hiveParentOrigin());
}

async function acceptHiveHandoff() {
  const fragment = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
  const params = new URLSearchParams(fragment);
  const token = params.get("handoff");
  if (!token) return false;
  history.replaceState(null, "", `${location.pathname}${location.search}#dashboard`);
  const response = await fetch(`${config.apiBaseUrl}/auth/handoff`, {
    method: "POST",
    credentials: "include",
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = String(payload?.message || "The HIVE handoff could not establish an operator session.");
    const error = new Error(detail);
    error.code = String(payload?.error || "hive_handoff_failed");
    throw error;
  }
  return true;
}

try {
  await acceptHiveHandoff();
} catch (error) {
  const code = String(error?.code || "hive_handoff_failed");
  const message = String(error?.message || "AIMS Comms Hub could not establish the secure HIVE handoff.");
  notifyHiveParent({ type: "aims-comms-error", code, detail: message });
  throw error;
}

const client = new AimsCommsClient({
  baseUrl: config.apiBaseUrl,
});

const COMMS_AUDIO_PREFS_KEY = "aims-comms-audio-preferences-v1";
const COMMS_AUDIO_SOUNDS = {
  new_message: "/console/audio/comms/comms_1_new_message.mp3",
  review_required: "/console/audio/comms/comms_2_review_required.mp3",
  urgent: "/console/audio/comms/comms_3_urgent.mp3",
  resolved: "/console/audio/comms/comms_4_resolved.mp3",
};
const COMMS_AUDIO_DEFAULTS = { enabled: true, new_message: false, review_required: true, urgent: true, resolved: false, volume: 0.65 };
function commsAudioPreferences() {
  try { return { ...COMMS_AUDIO_DEFAULTS, ...JSON.parse(localStorage.getItem(COMMS_AUDIO_PREFS_KEY) || "{}") }; }
  catch { return { ...COMMS_AUDIO_DEFAULTS }; }
}
function saveCommsAudioPreferences(patch) {
  const next = { ...commsAudioPreferences(), ...patch };
  try { localStorage.setItem(COMMS_AUDIO_PREFS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
const sessionNotificationIds = new Set();
function storedIds(key) {
  try { const ids = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : []; }
  catch { return []; }
}
function dispatchCommsNotification(notification) {
  const meta = notification?.metadata || {};
  const kind = String(notification?.type || meta.category || "").toLowerCase();
  const severity = String(notification?.severity || "info").toLowerCase();
  const event = kind.includes("urgent") || severity === "critical" ? "urgent"
    : kind.includes("resolved") || kind.includes("confirmation") ? "resolved"
    : kind.includes("review") ? "review_required"
    : kind.includes("message") && meta.requires_action === true ? "new_message"
    : meta.requires_action === true ? "review_required" : null;
  if (!event || (event === "new_message" && meta.requires_action !== true)) return;
  const id = String(notification.id || "");
  if (!id) return;
  const seen = storedIds("aims-comms-notification-seen-v1");
  const acknowledged = storedIds("aims-comms-notification-ack-v1");
  if (sessionNotificationIds.has(id) || seen.includes(id) || acknowledged.includes(id)) return;
  sessionNotificationIds.add(id);
  if (sessionNotificationIds.size > 500) sessionNotificationIds.delete(sessionNotificationIds.values().next().value);
  try { localStorage.setItem("aims-comms-notification-seen-v1", JSON.stringify([...seen, id].slice(-200))); } catch {}
  const prefs = commsAudioPreferences();
  if (prefs.enabled && prefs[event]) {
    try { const audio = new Audio(COMMS_AUDIO_SOUNDS[event]); audio.volume = prefs.volume; void audio.play().catch(() => undefined); } catch {}
  }
  notifyHiveParent({ type: "aims-comms-notification", id, category: event });
}
function acknowledgeCommsNotification(id) {
  try {
    const current = storedIds("aims-comms-notification-ack-v1");
    localStorage.setItem("aims-comms-notification-ack-v1", JSON.stringify([...new Set([...current, id])].slice(-200)));
  } catch {}
}

let displayDensity = "compact";
try { if (localStorage.getItem("aims-density") === "comfortable") displayDensity = "comfortable"; } catch {}

const state = {
  view: "dashboard",
  bootstrap: null,
  queue: [],
  queueLoadedAt: null,
  queuePage: { rows: [], cursor: null, observedAt: null, loading: false, error: null, loaded: false },
  savedFilter: null,
  approvals: null,
  approvalsError: null,
  workflows: null,
  workflowsError: null,
  filterDisclosureOpen: false,
  notifications: [],
  workspace: null,
  selectedConversationId: "",
  selectedContactId: "",
  contactProfile: null,
  contactBusy: false,
  filters: { status: "", channel: "", priority: "", ownerId: "", ownerMode: "", tag: "", overdue: false, aiStatus: "" },
  workspaceContextTab: "details",
  search: "",
  loading: false,
  error: null,
  toast: null,
  sidebarOpen: false,
  notificationOpen: false,
  quarantine: [],
  quarantineStatus: "active",
  quarantineRequest: 0,
  quarantineLoading: false,
  quarantineError: null,
  quarantineBusy: new Set(),
  metrics: null,
  metricsLoading: false,
  metricsError: null,
  metricsLoadedAt: null,
  intelligenceDigest: null,
  intelligenceState: null,
  outcomeEvidence: null,
  breakerEvidence: null,
  competenceEvidence: null,
  observationEvidence: null,
  lessonEvidence: null,
  intelligenceDigestUnavailable: false,
  intelligenceDigestError: null,
  socialStatus: null,
  providerHealth: null,
  monitoringUnavailable: false,
  chatStatus: null,
  emailStatus: null,
  socialBusy: false,
  manualMail: { accounts: [], accountKey: "admin", folders: [], folder: "INBOX", messages: [], selectedUid: null, loading: false },
  outreach: null,
  outreachTab: "guest",
  outreachLoading: false,
  outreachError: null,
};

function updateCommsNotifications(next) {
  next = [...new Map((Array.isArray(next) ? next : []).filter(item => item?.id).map(item => [item.id, item])).values()];
  if (state.bootstrap) {
    const prior = new Set(state.notifications.map(({ id }) => id));
    next.filter(({ id }) => !prior.has(id)).forEach(dispatchCommsNotification);
  }
  state.notifications = next;
}

const icons = Object.fromEntries([...document.querySelector("#console-icons").content.querySelectorAll("svg[data-icon]")]
  .map(icon => [icon.dataset.icon, icon.outerHTML]));

const navItems = [
  ["dashboard", "Overview", icons.dashboard],
  ["inbox", "Unified inbox", icons.inbox],
  ["mail", "Mail", icons.mail],
  ["contacts", "Contacts", icons.contacts],
  ["approvals", "Approvals", icons.approval],
  ["workflows", "Workflows", icons.workflow],
  ["quarantine", "Quarantine", icons.quarantine],
  ["outreach", "Outreach", icons.outreach],
  ["analytics", "Analytics", icons.analytics],
  ["intelligence", "Intelligence", icons.intelligence],
  ["settings", "Settings", icons.settings],
];

const inboxSubItems = [
  ["inbox", "All conversations", icons.allConversations],
  ["dms", "DMs", icons.dm],
  ["comments", "Comments", icons.comment],
];
const navGroupHeaders = { inbox: "Communications", approvals: "Operations", outreach: "Campaigns", analytics: "Evidence and configuration" };
const inboxRouteViews = new Set(inboxSubItems.map(([key]) => key));
const routableViews = new Set([...navItems.map(([key]) => key), ...inboxRouteViews]);

let queueReturn = null;

function workspaceInboxView() {
  if (queueReturn) return queueReturn.view;
  const workspace = state.workspace?.workspace || state.workspace || {};
  const conversation = workspace?.conversation || {};
  const socialThread = conversation?.socialThread || null;
  if (socialThread?.thread_type === "dm") return "dms";
  if (socialThread?.thread_type === "comment") return "comments";
  return "inbox";
}

function activeInboxSubView() {
  if (state.view === "workspace") return workspaceInboxView();
  return inboxRouteViews.has(state.view) ? state.view : "";
}

function isInboxFamilyView() {
  return state.view === "workspace" || inboxRouteViews.has(state.view);
}

function allowedChannelsForView(view = state.view) {
  if (view === "dms") return ["facebook", "instagram"];
  if (view === "comments") return ["facebook", "instagram", "youtube"];
  return null;
}

function normaliseFiltersForView() {
  const allowed = allowedChannelsForView();
  if (allowed && state.filters.channel && !allowed.includes(state.filters.channel)) state.filters.channel = "";
}

function socialInteractionType(row) {
  return String(row?.interaction_type || row?.social_thread_type || row?.thread_type || "").trim().toLowerCase();
}

function isSocialChannel(channel) {
  return ["facebook", "instagram", "youtube"].includes(String(channel || "").toLowerCase());
}

function queueRows({ interactionType = "", socialOnly = false } = {}) {
  if (inboxRouteViews.has(state.view)) return state.queuePage.rows;
  const term = state.search.trim().toLowerCase();
  return state.queue.filter((row) => {
    if (!state.filters.status && row.operational_status === "archived") return false;
    if (state.filters.status && row.operational_status !== state.filters.status) return false;
    if (state.filters.channel && row.channel !== state.filters.channel) return false;
    if (state.filters.priority && row.priority_label !== state.filters.priority) return false;
    if (state.filters.ownerId && row.owner_id !== state.filters.ownerId) return false;
    if (state.filters.ownerMode && row.owner_type !== state.filters.ownerMode) return false;
    if (state.filters.overdue && !row.response_overdue) return false;
    if (state.filters.aiStatus && row.ai_status !== state.filters.aiStatus && row.latest_ai_status !== state.filters.aiStatus) return false;
    if (socialOnly && !isSocialChannel(row.channel)) return false;
    if (interactionType && socialInteractionType(row) !== interactionType) return false;
    if (!term) return true;
    return [row.display_name, row.primary_email, row.subject, row.summary_text, row.intent, row.channel, row.social_platform, row.email_account_key, socialInteractionType(row)]
      .some((value) => String(value || "").toLowerCase().includes(term));
  });
}

function toast(message, tone = "success") {
  state.toast = { message, tone };
  render();
  setTimeout(() => {
    if (state.toast?.message === message) {
      state.toast = null;
      render();
    }
  }, 3200);
}

function channelLabel(channel) {
  const labels = { chat: "Chat", email: "Email", instagram: "Instagram", facebook: "Facebook", youtube: "YouTube", form: "Form" };
  return labels[channel] || titleCase(channel);
}

function interactionLabel(row) {
  const type = socialInteractionType(row);
  if (type === "dm") return "DM";
  if (type === "comment") return "Comment";
  return channelLabel(row.channel);
}

function auditDetails(event) {
  if (event?.details && typeof event.details === "object") return event.details;
  try { return JSON.parse(event?.details_json || "{}"); } catch { return {}; }
}

function approvalMetadata(approval) {
  if (approval?.metadata && typeof approval.metadata === "object") return approval.metadata;
  try { return JSON.parse(approval?.metadata_json || "{}"); } catch { return {}; }
}

function signalLamp(tone) {
  const safeTone = ["red", "amber", "green", "info", "neutral", "orange", "purple", "low"].includes(tone) ? tone : "neutral";
  const active = ["red", "orange"].includes(safeTone) ? "red" : ["green", "low"].includes(safeTone) ? "green" : "amber";
  const lenses = ["red", "amber", "green"].map((lens) =>
    `<span data-lens="${lens}" data-active="${lens === active}"></span>`).join("");
  return `<span class="signal-lamp signal-${safeTone}" aria-hidden="true">${lenses}</span>`;
}

function notificationSignal(severity) {
  if (severity === "critical") return { tone: "red", label: "Critical" };
  if (severity === "warning") return { tone: "amber", label: "Warning" };
  if (severity === "info" || !severity) return { tone: "info", label: "Information" };
  return { tone: "neutral", label: "Unknown severity" };
}

function statusSignal(status) {
  const value = String(status || "unknown").trim().toLowerCase();
  if (["quarantined", "blocked", "failed", "error", "critical"].includes(value)) return "red";
  if (["pending", "escalated", "replay_pending", "warning", "overdue"].includes(value)) return "amber";
  if (["auto-sent", "auto_sent", "resolved", "completed", "closed", "sent"].includes(value)) return "green";
  if (value === "snoozed") return "purple";
  if (["open", "checking", "queued", "in_progress", "human", "assigned", "info"].includes(value)) return "info";
  return "neutral";
}

function prioritySignal(priority) {
  const value = String(priority || "unknown").trim().toLowerCase();
  if (value === "critical" || value === "urgent") return "red";
  if (value === "high") return "orange";
  if (value === "medium") return "amber";
  if (value === "normal") return "info";
  if (value === "low") return "low";
  return "neutral";
}

function labelledSignal(tone, label, kind) {
  const accessible = escapeHtml(label);
  return `<span class="indicator-status indicator-${kind}" title="${accessible}">
    ${signalLamp(tone)}<span class="sr-only">${accessible}</span></span>`;
}

function statusPill(status, label) {
  const value = status || "unknown";
  const tone = statusSignal(value);
  const signal = labelledSignal(tone, label || `Status: ${titleCase(value)}`, "state");
  return ["amber", "red"].includes(tone)
    ? `${signal}<span class="indicator-caption" aria-hidden="true">${escapeHtml(titleCase(value))}</span>`
    : signal;
}

function priorityPill(priority) {
  const value = priority || "unknown";
  return labelledSignal(prioritySignal(value), `Priority: ${titleCase(value)}`, "priority");
}

function staticMarkup(id, ...values) {
  return document.getElementById(id).innerHTML.replace(/data-slot-(\d+)=""|\{\{(\d+)\}\}/g, (_, attr, value) => values[Number(attr ?? value)] ?? "");
}

function emptyState(title, copy) {
  return `<div class="empty-state"><div class="empty-mark">${icons.inbox}</div><h3>${escapeHtml(title)}</h3><p>${escapeHtml(copy)}</p></div>`;
}

function shell(content) {
  const identity = state.bootstrap?.identity || { actor: "Unknown", role: "read_only" };
  const unread = state.notifications.filter((item) => item.status !== "read").length;
  return staticMarkup("console-shell",
    state.sidebarOpen ? "sidebar-open" : "",
    config.embedded ? "embedded" : "",
    displayDensity,
    state.sidebarOpen ? 'role="dialog" aria-modal="true"' : "",
    staticMarkup("shell-brand", icons.close),
    navItems.map(([key, label, icon]) => (navGroupHeaders[key] ? `<p class="nav-group-heading">${navGroupHeaders[key]}</p>` : "") + (key === "inbox" ? `
<div class="nav-group ${isInboxFamilyView() ? "open" : ""}">
<button class="nav-item ${isInboxFamilyView() ? "active" : ""}" data-view="inbox"
                aria-expanded="${isInboxFamilyView() ? "true" : "false"}"
                ${state.view === "inbox" ? 'aria-current="page"' : ""}>
                ${icon}<span>${escapeHtml(label)}</span><span class="nav-group-chevron">${icons.chevronDown}</span>
</button>
<div class="nav-submenu" aria-label="Unified inbox sections">
                ${inboxSubItems.slice(1).map(([subKey, subLabel, subIcon]) => `
<button class="nav-subitem ${activeInboxSubView() === subKey ? "active" : ""}" data-view="${subKey}" ${activeInboxSubView() === subKey ? 'aria-current="page"' : ""}>
                    ${subIcon}<span>${escapeHtml(subLabel)}</span>
</button>
                `).join("")}
</div>
</div>
          ` : `
<button class="nav-item ${state.view === key ? "active" : ""}" data-view="${key}" ${state.view === key ? 'aria-current="page"' : ""}>
              ${icon}<span>${escapeHtml(label)}</span>
              ${key === "approvals" && state.approvals?.total ? `<b>${state.approvals.total}</b>` : ""}
</button>
          `)).join(""),
    staticMarkup("sidebar-identity",
          escapeHtml(config.hiveHomeUrl),
          icons.home,
          state.error ? "Refresh needs attention" : state.bootstrap ? "Session active" : "Checking session",
          signalLamp(state.error ? "amber" : state.bootstrap ? "green" : "neutral"),
          state.error ? "Refresh needs attention" : state.bootstrap ? "Active" : "Checking",
          escapeHtml(String(identity.actor || "U").charAt(0).toUpperCase()),
          escapeHtml(identity.actor || "Unknown"),
          escapeHtml(titleCase(identity.role || "read_only"))),
    state.sidebarOpen ? "inert" : "",
    config.embedded ? `
<nav class="embedded-nav" aria-label="Communications sections">
<div class="embedded-nav-scroll">
            ${navItems.map(([key, label, icon]) => `
<button
                class="embedded-nav-item ${key === "inbox" ? (isInboxFamilyView() ? "active" : "") : (state.view === key ? "active" : "")}"
                data-view="${key}" aria-label="${escapeHtml(label)}"
                ${(key === "inbox" ? state.view === "inbox" : state.view === key) ? 'aria-current="page"' : ""}>
                ${icon}<span>${escapeHtml(label)}</span>
                ${key === "approvals" && state.approvals?.total ? `<b>${state.approvals.total}</b>` : ""}
</button>
            `).join("")}
</div>
<button class="embedded-notification-button" data-action="toggle-notifications" aria-label="Notifications" aria-expanded="${state.notificationOpen}" aria-controls="notification-panel">
            ${icons.bell}<span ${unread ? "" : "hidden"}>${unread || ""}</span>
</button>
</nav>
        ${isInboxFamilyView() ? `
<nav class="embedded-inbox-subnav" aria-label="Unified inbox sections">
<div class="embedded-inbox-subnav-scroll">
              ${inboxSubItems.map(([subKey, subLabel, subIcon]) => `
<button class="embedded-inbox-subnav-item ${activeInboxSubView() === subKey ? "active" : ""}"
                  data-view="${subKey}" aria-label="${escapeHtml(subLabel)}" ${activeInboxSubView() === subKey ? 'aria-current="page"' : ""}>
                  ${subIcon}<span>${escapeHtml(subLabel)}</span>
</button>
              `).join("")}
</div>
</nav>
        ` : ""}
        ` : `
${staticMarkup("console-topbar", state.sidebarOpen, icons.menu, escapeHtml(config.productName),
      escapeHtml(titleCase(state.view)), staticMarkup("shell-search", icons.search, escapeHtml(state.search)),
      state.notificationOpen, icons.bell, unread ? "" : "hidden", unread || "")}
        `,
    state.error && state.bootstrap ? staticMarkup("shell-snapshot-warning", escapeHtml(state.error.message || "Check the live gateway.")) : "",
    content,
    notificationPanel(),
    state.toast ? staticMarkup("shell-toast", escapeHtml(state.toast.tone), state.toast.tone === "error" ? "alert" : "status",
        state.toast.tone === "error" ? "assertive" : "polite", escapeHtml(state.toast.message)) : "");
}

function notificationRows() {
  return state.notifications.length ? [...state.notifications].sort((a, b) => {
          const rank = (item) => item.severity === "critical" ? 0 : item.severity === "warning" ? 1 : 2;
          return Number(a.status === "read") - Number(b.status === "read") || rank(a) - rank(b);
        }).map((item) => `
${staticMarkup("notice-row",
          escapeHtml(item.severity || "info"),
          notificationSignal(item.severity).label,
          escapeHtml(item.id),
          escapeHtml(item.conversation_id || ""),
          signalLamp(notificationSignal(item.severity).tone),
          escapeHtml(item.title || titleCase(item.type)),
          escapeHtml(item.body_text || ""),
          escapeHtml(formatRelativeTime(item.created_at)))}
        `).join("") : emptyState("No notifications", "The signal shelf is clear.");
}

function notificationPanel() {
  if (!state.notificationOpen) return "";
  return `
${staticMarkup("notification-panel-template",
          state.notifications.length,
          icons.close,
          notificationRows())}
  `;
}

function pageHeader(title, copy, actions = "") {
  return `<section class="page-header"><div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(copy)}</p></div><div class="page-actions">${actions}</div></section>`;
}

function summaryCards() {
  const rows = state.queue;
  const queueScope = state.error ? "Last loaded snapshot; refresh failed" : "In the loaded queue";
  const open = rows.filter((row) => ["open", "pending", "escalated"].includes(row.operational_status)).length;
  const approvals = state.approvals?.total ?? "Unavailable";
  const overdue = rows.filter((row) => row.response_overdue).length;
  const automated = rows.filter((row) => row.owner_type === "automation").length;
  const automationRate = rows.length ? Math.round((automated / rows.length) * 100) : 0;
  return `
    <div class="summary-grid">
      ${summaryCard("Open conversations", open, queueScope, "blue")}
      ${summaryCard("Needs review", approvals, "Verified pending approval records", "purple")}
      ${summaryCard("Response overdue", overdue, overdue ? "Loaded conversations need attention" : "No loaded overdue targets", overdue ? "red" : "green")}
      ${summaryCard("Automation assigned", `${automationRate}%`, `${automated} of ${rows.length || 0} loaded conversations`, "cyan")}
    </div>
  `;
}

function summaryCard(label, value, foot, tone) {
  return `<article class="summary-card tone-${tone}">
    <div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(foot)}</small></div>

  </article>`;
}

function themedSelect({
  id = "",
  name = "",
  value = "",
  options = [],
  ariaLabel = "Select",
  dataFilter = "",
  disabled = false,
  className = "",
} = {}) {
  const selected = options.find((option) => String(option.value) === String(value));
  const label = selected?.label || (value ? titleCase(value) : options[0]?.label || "Select");
  const selectId = id ? ` id="${escapeHtml(id)}"` : "";
  const selectName = name ? ` name="${escapeHtml(name)}"` : "";
  const filterAttr = dataFilter ? ` data-filter="${escapeHtml(dataFilter)}"` : "";
  return `<div class="themed-select ${escapeHtml(className)} ${disabled ? "disabled" : ""}" data-themed-select>
    <select class="themed-select-proxy"${selectId}${selectName}${filterAttr} aria-label="${escapeHtml(ariaLabel)}" ${disabled ? "disabled" : ""} tabindex="-1">
      ${options.map((option) => `<option value="${escapeHtml(option.value)}" ${String(option.value) === String(value) ? "selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}
    </select>
    <button class="themed-select-trigger" type="button" data-themed-select-trigger aria-haspopup="listbox"
      aria-expanded="false" ${disabled ? "disabled" : ""}>
      <span>${escapeHtml(label)}</span><b aria-hidden="true">${icons.chevronDown}</b>
    </button>
    <div class="themed-select-menu" role="listbox" aria-label="${escapeHtml(ariaLabel)}">
      ${options.map((option) => `<button type="button"
        class="themed-select-option ${String(option.value) === String(value) ? "selected" : ""}"
        data-themed-select-value="${escapeHtml(option.value)}" role="option"
        aria-selected="${String(option.value) === String(value)}">${escapeHtml(option.label)}</button>`).join("")}
    </div>
  </div>`;
}

function filterBar(compact = false, allowedChannels = null) {
  const optionSet = (values, blank) => [{ value: "", label: blank }, ...values.map((value) => ({ value, label: titleCase(value) }))];
  return `
    <details class="filter-disclosure" ${state.filterDisclosureOpen ? "open" : ""}>
      <summary>Filters${Object.values(state.filters).filter(Boolean).length ? ` (${Object.values(state.filters).filter(Boolean).length})` : ""}</summary>
      <div class="filter-bar ${compact ? "compact" : ""}">
      ${themedSelect({
        value: state.filters.status,
        dataFilter: "status",
        ariaLabel: "Filter by status",
        options: optionSet(
          ["open", "pending", "snoozed", "resolved", "blocked", "quarantined", "archived", "escalated"],
          "All statuses",
        ),
      })}
      ${themedSelect({
        value: state.filters.channel,
        dataFilter: "channel",
        ariaLabel: "Filter by channel",
        options: optionSet(
          allowedChannels || ["chat", "email", "instagram", "facebook", "youtube", "form"],
          "All channels",
        ),
      })}
      ${themedSelect({ value: state.filters.priority, dataFilter: "priority", ariaLabel: "Filter by priority", options: optionSet(["critical", "high", "medium", "normal", "low"], "All priorities") })}
      <label class="check-filter"><input type="checkbox" data-filter="overdue" ${state.filters.overdue ? "checked" : ""}><span>Overdue only</span></label>
      <button class="text-button" data-action="clear-filters">Clear filters</button>
      </div>
    </details>
  `;
}

function quickFilterBar() {

  const active = (key) => {
    if (key === "all") return !Object.values(state.filters).some(Boolean);
    if (key === "overdue") return state.filters.overdue;
    if (key === "open") return state.filters.status === "open";
    if (key === "high") return state.filters.priority === "high";
    if (key === "mine") return state.filters.ownerMode === "person";
    return false;
  };
  return `<div class="quick-filters" aria-label="Quick inbox filters">
    <span>Quick filters</span>
    ${[
      ["all", "All"],
      ["overdue", "Overdue"],
      ["open", "Open"],
      ["high", "High priority"],
      ["mine", "Human assigned"],
    ].map(([key, label]) => `<button type="button" class="quick-filter ${active(key) ? "active" : ""}"
      data-quick-filter="${key}" aria-pressed="${active(key)}">${label}</button>`).join("")}
  </div>`;
}

function queueTable(rows = queueRows(), limit = 50, compact = false) {
  const visible = rows.slice(0, limit);
  if (!visible.length) return emptyState("No matching conversations", "Change filters or search terms.");
  return `
    <div class="queue-wrap">
      <table class="queue-table ${compact ? "queue-table-compact" : ""}">
${staticMarkup("queue-table-head")}
        <tbody>
          ${visible.map((row) => staticMarkup("queue-table-row",
            escapeHtml(row.id),
            escapeHtml(row.display_name || row.primary_email || "Unknown contact"),
            escapeHtml(row.channel),
            escapeHtml(channelLabel(row.channel).charAt(0)),
            escapeHtml(row.subject || row.summary_text || "Conversation"),
            escapeHtml(row.summary_text || ""),
            row.last_auto_sent_at ? ` · Sent automatically ${escapeHtml(formatRelativeTime(row.last_auto_sent_at))}` : "",
            escapeHtml(channelLabel(row.channel)),
            interactionLabel(row) === channelLabel(row.channel) ? "—" : `<span class="interaction-label">${escapeHtml(interactionLabel(row))}</span>`,
            priorityPill(row.priority_label),
            statusPill(row.operational_status),
            row.response_overdue ? "overdue" : "",
            escapeHtml(secondsToAge(row.age_seconds)),
            row.owner_type === "person" ? "<i>H</i>Human assigned"
              : row.owner_type === "automation" ? "<i>A</i>Automated"
                : row.owner_id ? `<i>${escapeHtml(row.owner_id.charAt(0).toUpperCase())}</i>Assigned` : "Unassigned",
            escapeHtml(row.risk_level || "unknown"),
            escapeHtml(titleCase(row.intent || "Unanalysed")),
            icons.arrow,
          )).join("")}
        </tbody>
      </table>
      <div class="queue-cards" aria-label="Conversations">
        ${visible.map((row) => staticMarkup("queue-card",
          escapeHtml(row.id),
          escapeHtml(row.channel),
          escapeHtml(channelLabel(row.channel).charAt(0)),
          escapeHtml(row.display_name || row.primary_email || "Unknown contact"),
          escapeHtml(row.subject || row.summary_text || "Conversation"),
          priorityPill(row.priority_label),
          statusPill(row.operational_status),
          escapeHtml(channelLabel(row.channel)),
          interactionLabel(row) !== channelLabel(row.channel)
            ? `<span class="interaction-label">${escapeHtml(interactionLabel(row))}</span>` : "",
          row.last_auto_sent_at ? statusPill("auto-sent", "Delivery: Auto-sent") : "",
          escapeHtml(row.response_due_at ? formatDateTime(row.response_due_at) : secondsToAge(row.age_seconds)),
          row.response_overdue ? " <em>Overdue</em>" : "",
          row.owner_type === "person" ? "Human assigned"
            : row.owner_type === "automation" ? "Automated" : row.owner_id ? "Assigned" : "Unassigned",
          escapeHtml(titleCase(row.intent || "Unanalysed")),
        )).join("")}
      </div>
    </div>
  `;
}

function dashboardView() {
  const urgent = state.queue
    .filter((row) => row.response_overdue
      || ["critical", "high"].includes(String(row.priority_label || "").toLowerCase())
      || ["blocked", "quarantined", "escalated"].includes(String(row.operational_status || "").toLowerCase()))
    .sort((a, b) => Number(b.response_overdue) - Number(a.response_overdue)
      || Number(b.priority_score || 0) - Number(a.priority_score || 0))
    .slice(0, 5);
  const socialPoll = state.socialStatus?.monitoring;
  const emailAccount = Object.values(state.emailStatus?.accounts || {})[0] || {};
  const chat = state.chatStatus;
  return shell(`
    ${pageHeader(
      "Overview",
      "Review exceptions and automated activity.",
      `<button class="button secondary" data-action="refresh">Refresh data</button>
<button class="button primary" data-view="inbox">Open inbox</button>`,
    )}
${staticMarkup("dashboard-health",
      state.monitoringUnavailable || state.error ? "Incomplete snapshot" : "Configuration snapshot",
      signalLamp(state.monitoringUnavailable || state.error ? "amber" : "neutral"),
      state.monitoringUnavailable ? "Some monitoring is unavailable · " : "",
      !socialPoll ? "Unknown" : socialPoll.pollWorkerEnabled ? "Enabled" : "Off",
      !state.emailStatus ? "Unknown" : emailAccount.workerRunning ? "Polling" : emailAccount.workerStarted ? "Scheduled" : "Off",
      !chat ? "Unknown" : chat.enabled ? "Enabled" : "Off")}
    ${summaryCards()}
<div class="dashboard-grid">
${staticMarkup("dashboard-attention", urgent.length ? queueTable(urgent, 5, true) : state.error ? emptyState(
          "Attention status unavailable",
          "Refresh failed. Current exceptions are unknown.",
        ) : emptyState(
          "No conversations need attention",
          "No exceptions in the loaded queue.",
        ))}
<section class="panel"><header class="panel-header"><div><strong>Performance</strong><span>Reporting-window metrics</span></div>
<button class="text-button" data-view="analytics">Open Analytics</button></header></section>
</div>
  `);
}

let queuePageSequence = 0;
let queueSearchTimer;
const emptyQueuePage = () => ({ rows: [], cursor: null, observedAt: null, loading: false, error: null, loaded: false });
async function loadQueuePage(append = false) {
  if (!inboxRouteViews.has(state.view)) return;
  if (append && (!state.queuePage.cursor || state.queuePage.loading)) return;
  const request = ++queuePageSequence;
  const view = state.view;
  const cursor = append ? state.queuePage.cursor : null;
  if (!append) state.queuePage = emptyQueuePage();
  state.queuePage.loading = true;
  state.queuePage.error = null;
  render();
  try {
    const result = await client.queuePage({ ...state.filters, query: state.search.trim(),
      interactionType: view === "dms" ? "dm" : view === "comments" ? "comment" : "",
      cursor, limit: 50 });
    if (request !== queuePageSequence || state.view !== view) return;
    if (result.ok !== true || !Array.isArray(result.conversations) ||
      !(result.nextCursor === null || typeof result.nextCursor === "string") || !result.observedAt ||
      result.conversations.some(row => typeof row?.id !== "string")) throw new Error("Queue page evidence is invalid.");
    state.queuePage.rows = [...new Map([...state.queuePage.rows, ...result.conversations].map(row => [row.id, row])).values()];
    state.queuePage.cursor = result.nextCursor;
    state.queuePage.observedAt = result.observedAt;
    state.queuePage.loaded = true;
  } catch (error) {
    if (request === queuePageSequence && state.view === view) state.queuePage.error = error.message || "Queue unavailable.";
  } finally {
    if (request === queuePageSequence && state.view === view) { state.queuePage.loading = false; render(); }
  }
}
function queueControls() {
  const page = state.queuePage;
  return `<div class="queue-page-controls">
    <label>Search conversations <input id="queue-search" type="search" maxlength="200" value="${escapeHtml(state.search)}" placeholder="Contact, subject or channel"></label>
    <button type="button" class="button secondary compact" data-action="save-filter">Save filter for session</button>
    ${state.savedFilter ? '<button type="button" class="button secondary compact" data-action="restore-filter">Restore saved filter</button>' : ""}
    <p role="status">${page.loading ? "Loading queue…" : page.error ? "Queue results unavailable or incomplete."
      : page.loaded ? `${page.rows.length} loaded · ${page.cursor ? "More results available" : "End of results"}
        · observed ${escapeHtml(formatDateTime(page.observedAt))}` : "Queue not loaded"}</p>
    ${page.error ? `<p role="alert">${escapeHtml(page.error)} <button type="button" class="button secondary compact" data-action="refresh-queue">Retry from first page</button></p>` : ""}
  </div>`;
}
function pagedQueue(rows) {
  const page = state.queuePage;
  return `${page.loaded ? queueTable(rows, rows.length) : ""}
    ${page.cursor && !page.error ? `<button type="button" class="button secondary queue-next" data-action="next-queue" ${page.loading ? "disabled" : ""}>Load next 50</button>` : ""}
    <p class="muted">Live priority order; changes between pages can move records. Refresh to recheck the first page.</p>`;
}

function inboxView() {
  return shell(`
    ${pageHeader(
      "Unified inbox",
      "Review communications exceptions.",
      `<button class="button secondary" data-action="refresh-queue">Refresh queue</button>`,
    )}
    <section class="panel inbox-panel">
      <header class="panel-header stacked">
        <div>
          <strong>${state.queuePage.loaded ? queueRows().length + " loaded conversations" : "Conversations"}</strong>
          <span>Server-filtered live queue</span>
        </div>
        ${queueControls()}${quickFilterBar()}${filterBar()}${document.getElementById("comms-indicator-key").innerHTML}
      </header>
      ${pagedQueue(queueRows())}
    </section>
  `);
}

function socialPlatformSummary(rows) {
  const counts = { facebook: 0, instagram: 0, youtube: 0 };
  for (const row of rows) if (row.channel in counts) counts[row.channel] += 1;
  return `<div class="social-platform-summary">
    ${Object.entries(counts).map(([platform, count]) => `<span class="channel-label channel-label-${platform}">
      ${escapeHtml(channelLabel(platform))} <b>${count}</b>
    </span>`).join("")}
  </div>`;
}

function socialGroupView(type) {
  const isDm = type === "dm";
  const allowedChannels = isDm ? ["facebook", "instagram"] : ["facebook", "instagram", "youtube"];
  const rows = queueRows({ interactionType: type, socialOnly: true });
  const title = isDm ? "DMs" : "Comments";
  const copy = isDm
    ? "Private Facebook and Instagram conversations grouped in one operator queue."
    : "Facebook, Instagram and YouTube comments grouped separately from private messages.";
  return shell(`
    ${pageHeader(title, copy, `<button class="button secondary" data-action="refresh-queue">Refresh ${isDm ? "DMs" : "comments"}</button>`)}
    <section class="panel inbox-panel social-group-panel">
      <header class="panel-header stacked">
        <div>
          <strong>${state.queuePage.loaded ? rows.length + " loaded " : ""}${isDm ? "DM conversations" : "comment threads"}</strong>
          <span>${isDm
            ? "YouTube does not expose a private DM lane here."
            : "Public interaction work stays out of the private-message queue."}</span>
          ${state.queuePage.loaded ? socialPlatformSummary(rows) : ""}
        </div>
        ${queueControls()}${quickFilterBar()}${filterBar(false, allowedChannels)}
      </header>
      ${pagedQueue(rows)}
    </section>
  `);
}

function dmsView() { return socialGroupView("dm"); }
function commentsView() { return socialGroupView("comment"); }

let operatorEvidenceRequest = 0;
async function loadOperatorEvidence() {
  const request = ++operatorEvidenceRequest;
  state.approvals = null; state.workflows = null;
  state.approvalsError = null; state.workflowsError = null;
  await Promise.all([
    client.operatorApprovals().then(data => {
      if (request !== operatorEvidenceRequest) return;
      if (data.ok !== true || !Array.isArray(data.approvals) ||
        !Number.isSafeInteger(data.total) || data.total < data.approvals.length || !data.observedAt) throw new Error("Approval evidence invalid.");
      state.approvals = data;
    }).catch(error => { if (request === operatorEvidenceRequest) state.approvalsError = error.message || "Approval evidence unavailable."; }),
    client.operatorWorkflows().then(data => {
      if (request !== operatorEvidenceRequest) return;
      if (data.ok !== true || !Array.isArray(data.workflows) || !data.observedAt) throw new Error("Workflow evidence invalid.");
      state.workflows = data;
    }).catch(error => { if (request === operatorEvidenceRequest) state.workflowsError = error.message || "Workflow evidence unavailable."; }),
  ]);
  if (request === operatorEvidenceRequest && ["dashboard", "approvals", "workflows"].includes(state.view)) render();
}
function approvalsView() {
  const evidence = state.approvals;
  return shell(`
    ${pageHeader("Approvals", "Unexpired pending approval records from AIMS. Decisions remain in verified conversation context.",
      '<button class="button secondary" data-action="refresh-operator-evidence">Refresh approvals</button>')}
    ${state.approvalsError ? `<p role="alert">${escapeHtml(state.approvalsError)} No decision state inferred.</p>`
      : !evidence ? '<p role="status">Checking pending approvals…</p>'
      : `<p role="status">${evidence.approvals.length} of ${evidence.total} pending records · ${escapeHtml(formatDateTime(evidence.observedAt))}</p>
      ${evidence.total > evidence.approvals.length ? '<p>Showing the oldest 200; refresh after reviewing records.</p>' : ""}
      <div class="cards-list">${evidence.approvals.length ? evidence.approvals.map(item => `<article class="approval-card">
        <div class="approval-icon">${icons.approval}</div>
        <div class="approval-copy"><span class="risk-label">${escapeHtml(titleCase(item.risk_level || "unknown"))} risk</span>
          <h3>${escapeHtml(item.subject || "Conversation")}</h3>
          <p>${escapeHtml(titleCase(item.action_type))} · ${escapeHtml(titleCase(item.target_type))}</p>
          <small>${escapeHtml(item.display_name || "Unknown contact")} · Requested ${escapeHtml(formatDateTime(item.requested_at))}
          · Expires ${escapeHtml(item.expires_at ? formatDateTime(item.expires_at) : "No expiry")}</small></div>
        <div class="approval-actions"><button class="button secondary" data-conversation-id="${escapeHtml(item.conversation_id)}">Review context</button></div></article>`).join("")
        : emptyState("No pending approvals", "No unexpired pending records at the time of observation.")}</div>`}
  `);
}

function contactsView() {
  const contacts = [...new Map(state.queue
    .filter((row) => row.contact_id && !(row.display_name === "Deleted contact" && !row.primary_email))
    .map((row) => [row.contact_id, row])).values()];
  const role = state.bootstrap?.identity?.role || "read_only";
  const canEdit = roleAllows(role, "identity");
  const canDelete = roleAllows(role, "retention");
  const profile = state.contactProfile?.profile || state.contactProfile || null;
  const contact = profile?.contact || null;
  const editor = contact ? `
    ${staticMarkup("contact-editor",
      profile.conversations?.length || 0, profile.conversations?.length === 1 ? "" : "s", icons.close,
      escapeHtml(contact.display_name || ""), escapeHtml(contact.primary_email || ""), escapeHtml(contact.phone || ""),
      canEdit ? "" : "disabled",
      canDelete ? `<button class="button danger" type="button" data-action="delete-contact" ${state.contactBusy ? "disabled" : ""}>Delete contact</button>` : "",
      canEdit ? `<button class="button primary" type="submit" ${state.contactBusy ? "disabled" : ""}>Save changes</button>` : "")}
  ` : state.contactBusy ? `<section class="panel contact-editor" role="status" aria-live="polite" aria-busy="true"><p class="muted">Loading contact…</p></section>` : "";
  return shell(`
    ${pageHeader("Contacts", "Edit contact details without breaking the conversation history anchored to each record.")}
    ${editor}
    <section class="panel contacts-panel">
      <div class="contact-grid">
        ${contacts.map((row) => `<article class="contact-card">
          <div class="avatar large">${escapeHtml((row.display_name || "U").charAt(0))}</div>
          <div>
            <strong>${escapeHtml(row.display_name || "Unknown contact")}</strong>
            <span>${escapeHtml(row.primary_email || `${channelLabel(row.channel)} identity`)}</span>
            <small>
              ${escapeHtml(channelLabel(row.channel))} · ${escapeHtml(titleCase(row.intent || "unclassified"))}
            </small>
          </div>
          <div class="contact-card-actions">
            <button class="button secondary compact" type="button"
              data-contact-id="${escapeHtml(row.contact_id)}">Manage</button>
            <button class="icon-button" type="button" data-conversation-id="${escapeHtml(row.id)}"
              aria-label="Open latest conversation">${icons.arrow}</button>
          </div>
        </article>`).join("") || emptyState("No contacts", "Contacts will appear after the first accepted conversation.")}
      </div>
    </section>
  `);
}

function workflowsView() {
  const evidence = state.workflows;
  return shell(`
    ${pageHeader("Workflows", "Recorded AIMS workflow run states, not conversation assignment counts.",
      '<button class="button secondary" data-action="refresh-operator-evidence">Refresh workflows</button>')}
    ${state.workflowsError ? `<p role="alert">${escapeHtml(state.workflowsError)} Workflow evidence unavailable.</p>`
      : !evidence ? '<p role="status">Checking recorded workflows…</p>' : `<p class="muted">Observed ${escapeHtml(formatDateTime(evidence.observedAt))}</p>
      <div class="workflow-grid">${evidence.workflows.map(row => `<article class="workflow-card">
      <h3>${escapeHtml(titleCase(row.workflow_key))}</h3><p>${statusPill(row.status)} · ${escapeHtml(row.count)} recorded runs</p>
      <small>Last updated ${escapeHtml(formatDateTime(row.last_updated_at))}
      · Next recorded action ${escapeHtml(formatDateTime(row.next_action_at))}</small></article>`).join("")
      || emptyState("No workflow runs recorded", "No execution records returned by AIMS.")}</div>`}
  `);
}

function quarantineSummary(item) {
  if (item.error_code === "reply_evidence_reference_invalid") return "The reply cited a source outside the approved evidence. Review or regenerate the draft.";
  if (/OpenRouter 402|more credits|openrouter_credits/i.test(item.error_message || "")) return "AI generation failed because available OpenRouter credit could not cover the request at the time.";
  return String(item.error_message || "Processing failed. Open technical details for more information.").slice(0, 180);
}

function quarantineView() {
  const authorised = roleAllows(state.bootstrap?.identity?.role, "quarantine");
  return shell(`
    ${pageHeader("Quarantine", "Review failures, retry eligible actions, or close obsolete items with a recorded reason.",
      `<button class="button secondary" data-action="load-quarantine">Refresh</button>
       ${authorised ? `<button class="button secondary" data-action="tidy-quarantine" ${state.quarantineBusy.has("tidy") ? "disabled" : ""}>Review and tidy</button>` : ""}`)}
    <section class="panel">
      <div class="quarantine-filters">
        <button class="button ${state.quarantineStatus === "active" ? "primary" : "secondary"}" data-quarantine-status="active">Active</button>
        <button class="button ${state.quarantineStatus === "history" ? "primary" : "secondary"}" data-quarantine-status="history">History</button>
        <small>Up to 500 records; history follows retention.</small>
      </div>
      ${state.quarantineLoading ? '<p role="status" aria-busy="true">Loading quarantine…</p>'
        : state.quarantineError ? `<p role="alert">${escapeHtml(state.quarantineError)} Current quarantine status is unknown.</p>`
        : state.quarantine.length ? `<div class="quarantine-list">
        ${state.quarantine.map((item) => {
          const busy = state.quarantineBusy.has(item.id);
          const active = ["quarantined", "replay_pending"].includes(item.status);
          return `<article>
          <div>
            ${statusPill(item.status, `Quarantine status: ${titleCase(item.status || "unknown")}`)}
            <span class="channel-label">${escapeHtml(titleCase(item.failure_class || "unknown"))}</span>
            <h3>${escapeHtml(item.action_type || item.source_type)}</h3>
            <p>${escapeHtml(quarantineSummary(item))}</p>
            <small>${escapeHtml(formatDateTime(item.created_at))} · ${Number(item.attempts || 0)} attempts · ${escapeHtml(titleCase(item.action_status || item.status))}</small>
            ${active && item.replayBlockReason ? `<p>${escapeHtml(item.replayBlockReason)}</p>` : ""}
            <details><summary>Technical details</summary><pre>${escapeHtml(item.error_message || "")}</pre></details>
            ${!active && item.metadata?.resolutionReason ? `<p>${escapeHtml(item.metadata.resolutionReason)}</p>` : ""}
          </div>
          <div>
            ${item.conversation_id ? `<button class="button secondary" data-conversation-id="${escapeHtml(item.conversation_id)}">Context</button>` : ""}
            ${authorised && active ? `
              <button class="button primary" data-replay-id="${escapeHtml(item.id)}" ${busy || item.replayAllowed !== true ? "disabled" : ""}>Retry action</button>
              <button class="button secondary" data-resolve-quarantine-id="${escapeHtml(item.id)}" ${busy || item.canResolve !== true ? "disabled" : ""}>Resolve</button>
              <button class="button secondary" data-dismiss-quarantine-id="${escapeHtml(item.id)}" ${busy || item.canResolve !== true ? "disabled" : ""}>Dismiss</button>` : ""}
          </div>
        </article>`;
        }).join("")}
      </div>` : emptyState(state.quarantineStatus === "history" ? "No history" : "Quarantine is clear", "No matching classified failures.")}
    </section>
  `);
}

function intelligenceBreakerPanel() {
  const role = state.bootstrap?.identity?.role;
  if (role !== "admin" && role !== "reviewer") return "";
  const evidence = state.breakerEvidence || {};
  const channels = ["chat","email","form","facebook","instagram","youtube","linkedin","x","threads","tiktok"];
  const options = channels.map(channel => `<option value="${channel}" ${channel === evidence.channel ? "selected" : ""}>${escapeHtml(channelLabel(channel))}</option>`).join("");
  const report = evidence.result;
  const critical = report?.state?.critical;
  const canRelease = role === "admin" && !evidence.loading && report?.enabled === true
    && report.state?.available === true && ["wrong_autonomous_action","privacy_incident","policy_breach"].includes(critical)
    && /^brk_[0-9a-hjkmnp-tv-z]{26}$/.test(report.state.incidentToken);
  const text = evidence.loading ? "Checking AIMS…" : evidence.error || (!report ? "Check a channel for current safety status."
    : report.enabled === false ? "Breaker disabled." : report.enabled !== true || report.state?.available !== true || !("critical" in report.state) ? "Safety evidence unavailable."
    : critical ? `Frozen: ${titleCase(critical)} · ${report.state.criticalCount ?? "Unavailable"} critical facts.`
    : "No current breaker hold. Existing policy remains authoritative.");
  return staticMarkup("intelligence-breaker", options, evidence.loading ? "disabled" : "", escapeHtml(evidence.channel ? `${channelLabel(evidence.channel)}: ${text}` : text),
    canRelease ? staticMarkup("intelligence-breaker-release") : "");
}

function intelligenceCompetencePanel() {
  if (!["admin","reviewer"].includes(state.bootstrap?.identity?.role)) return "";
  const evidence=state.competenceEvidence || {}, cell=evidence.cell || {}, result=evidence.result, assessment=result?.assessment;
  const exact=result?.enabled===true && assessment && ["channel","intent","risk","policyVersion"].every(key=>result.cell?.[key]===cell[key]);
  let message=evidence.loading ? "Checking AIMS…" : evidence.error || "Enter the exact cell identifiers.";
  if (!evidence.loading && result) {
    const held=exact && assessment.hold===true && (
      (assessment.tier==="T0" && ["unavailable","degraded"].includes(assessment.state))
      || (assessment.tier==="T1" && assessment.state==="insufficient_data"));
    const inLimits=exact && assessment.hold===false && assessment.tier===null && assessment.state==="within_control_limits"
      && assessment.promotionEligible===false && assessment.dataTruncated===false;
    if (result.enabled===false) message="Competence gate disabled.";
    else if (held) message=`Held: ${assessment.tier} · ${titleCase(assessment.reason || "Evidence unavailable")}`;
    else if (inLimits) message="Within control limits; existing policy remains authoritative. No promotion.";
    else message="Competence evidence unavailable.";
    if ((held || inLimits) && assessment.state!=="unavailable" && assessment.dataTruncated===false
        && Number.isSafeInteger(assessment.recent?.labelled) && assessment.recent.labelled>=0) message+=` · Recent labelled: ${assessment.recent.labelled}`;
  }
  return staticMarkup("intelligence-competence-control",...["channel","intent","risk","policyVersion"].map(key=>escapeHtml(cell[key] || "")),
    evidence.loading?"disabled":"",escapeHtml(message));
}

const intelligenceObservationLabels={
  "faq-candidates":"FAQ candidates","chat-handoff-observations":"CogniPal handoffs","outreach-delivery-evidence":"Outreach delivery",
  "outreach-reply-attribution":"Outreach reply attribution","human-touch-evidence":"Recorded operator corrections",
  "playbook-candidates":"Shadow playbooks",
};
const replyAttributionLabels={
  bookFeatureControlledPitch:"Book Feature pitch",guestArticleControlledPitch:"Guest Article pitch",guestArticleFollowUp:"Guest Article follow-up",
};
const evidenceCount=value=>Number.isSafeInteger(value) && value>=0;

function recordedCorrectionSummary(report,unavailable) {
  if (report?.ok!==true || report.scope!=="recorded_corrections_after_autonomous_send"
    || report.followUpDays!==14 || report.humanTouchRate!==null || report.humanTouchCoverage!=="not_established"
    || report.controlledTrafficExcluded!==false) return unavailable;
  if (report.state==="truncated") return "Cohort exceeds the read limit. Overall human-touch rate unavailable.";
  const [from,to,until]=["from","to","observedUntil"].map(key=>Date.parse(report.period?.[key]));
  if (to-from!==28*86400000 || until-to!==14*86400000) return unavailable;
  const [candidates,decisions,total,corrected]=[report.candidateDecisions,report.eligibleDecisions,report.eligibleConversations,report.conversationsWithRecordedCorrection];
  if (![candidates,decisions,total,corrected].every(evidenceCount) || candidates<decisions || decisions<total || total<corrected) return unavailable;
  let note="Overall human-touch rate unavailable; controlled traffic is not excluded.";
  const fields=["conversationsWithVerifiedOwnerAction","conversationsWithObservedTouch","observedHumanTouchLowerBound","verifiedOwnerActionCoverage"];
  if (fields.some(key=>Object.hasOwn(report,key))) {
    const [owner,observed,share,coverage]=fields.map(key=>report[key]);
    if (coverage!=="forward_only_incomplete" || !evidenceCount(owner) || !evidenceCount(observed)
      || observed<owner || observed<corrected || observed>total || observed-corrected>owner || share!==(total?observed/total:null)) return unavailable;
    if (total) note=`Verified owner action: ${owner}; observed union: ${observed} of ${total} (forward-only, incomplete). ${note}`;
  }
  if (report.state==="no_eligible_cohort" && total===0 && report.recordedCorrectionShare===null) return `No eligible cohort. ${note}`;
  if (report.state!=="observed_correction_lower_bound" || !total || report.recordedCorrectionShare!==corrected/total) return unavailable;
  return `${corrected} of ${total} eligible conversations had a recorded correction within 14 days. ${note}`;
}

function replyAttributionSummary(report,window,unavailable) {
  if (report.ok!==true || report.state!=="observation" || report.outcomeLabels!==false) return unavailable;
  const lines=Object.entries(replyAttributionLabels).map(([key,label])=>{
    const {state,events,matched}=report.scopes?.[key] || {};
    let detail=unavailable;
    if (state==="no_retained_evidence" && events===0 && matched===null) detail="No retained evidence.";
    if (evidenceCount(events) && events>0 && evidenceCount(matched) && matched<=events
      && (state==="observed" && matched>0 || state==="no_exact_attribution" && matched===0)) detail=`${matched} of ${events} records matched exactly.`;
    return `${label}: ${detail}`;
  });
  return `Reply attribution${window}. ${lines.join(" ")} These are not outcome labels.`;
}

function observationSummary(kind, report) {
  const unavailable="Evidence unavailable.";
  if (kind==="playbook-candidates" && (report?.ok!==true || report.liveAction!==false || report.promotionEligible!==false)) return unavailable;
  if (report?.state==="disabled") return "Observation disabled.";
  if (report?.state==="unavailable") return unavailable;
  if (kind==="human-touch-evidence") return recordedCorrectionSummary(report,unavailable);
  const {from,to}=report?.period || {};
  const validDate=value=>typeof value==="string" && /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(value) && Number.isFinite(Date.parse(value));
  if (!validDate(from) || !validDate(to) || Date.parse(to)-Date.parse(from)!==28*86400000) return unavailable;
  const window=` (${from.slice(0,10)} to ${to.slice(0,10)} UTC, end exclusive)`;
  if (kind==="outreach-reply-attribution") return replyAttributionSummary(report,window,unavailable);
  const bands={"5_to_9":"5–9","10_or_more":"10+"};
  if (kind==="playbook-candidates") {
    const rows=report.playbooks, seen=new Set(), lines=[];
    if (!Array.isArray(rows) || rows.length>2) return unavailable;
    if (report.state==="no_candidate_above_privacy_floor" && !rows.length) return `No playbook candidate met the privacy threshold${window}.`;
    if (report.state!=="observed" || !rows.length) return unavailable;
    for (const row of rows) {
      const label=row?.id==="general-enquiry/v1" && row.intent==="general_enquiry" && row.topic==="general_enquiries"?"General enquiries"
        :row?.id==="routine-support/v1" && row.intent==="support_request" && row.topic==="common_support_questions"?"Routine support":null;
      const {id,state,evidenceBand,evidenceSource}=row || {};
      if (!label || seen.has(id) || state!=="shadow_candidate" || evidenceSource!=="adjudicated_training_cohort"
        || !Object.hasOwn(bands,evidenceBand)) return unavailable;
      seen.add(id);lines.push(`${label}: ${bands[evidenceBand]}`);
    }
    return `${lines.join(". ")}${window}. Adjudicated training evidence only; no live action or promotion.`;
  }
  if (kind==="outreach-delivery-evidence") {
    if (report.state!=="observation") return unavailable;
    const keys=["providerDelivered","mailboxCorrelatedDelivered","providerBounced","providerFailed",
      "providerAcceptedOnly","reconciliationRequired","conflictingEvidence"];
    const labels=["provider delivered","mailbox-correlated delivery","bounced","failed","accepted only","needs reconciliation","conflicting evidence"];

    const settlement=({state,outboxRows,controlled,realTraffic}={})=>{
      if (realTraffic!=="not_evidenced_by_current_routes" || !evidenceCount(outboxRows)) return unavailable;
      if (state==="no_outbox_evidence" && outboxRows===0 && controlled===null) return "No retained outbox evidence.";
      if (state==="no_confirmed_controlled_handoff" && outboxRows>0 && controlled===null) return "No confirmed controlled handoff.";
      const handoffs=controlled?.authorisedHandoffs;
      const counts=keys.map(key=>controlled?.[key]);
      if (state!=="controlled_evidence" || !evidenceCount(handoffs) || handoffs<1 || handoffs>outboxRows
          || !counts.every(evidenceCount) || counts.reduce((a,b)=>a+b,0)!==handoffs) return unavailable;
      return `${handoffs} authorised controlled handoffs: ${counts.map((n,i)=>`${labels[i]} ${n}`).join(", ")}.`;
    };
    return `Controlled evidence${window}. Book Feature: ${settlement(report.campaigns?.book_feature || undefined)} `
      + `Guest Article: ${settlement(report.campaigns?.guest_article || undefined)} Production traffic not verified; complaints and deferrals not captured.`;
  }
  const faq=kind==="faq-candidates";
  const labels=faq?{general_enquiries:"General enquiries",common_support_questions:"Common support questions"}
    :{explicit:"Requested by visitor",proactive:"Suggested by CogniPal"};
  const rows=faq?report.candidates:report.cohorts;
  if (!Array.isArray(rows) || rows.length>2) return unavailable;
  const state=faq?"no_candidate_above_privacy_floor":"no_cohort_above_privacy_floor";
  if (report.state===state && !rows.length) return `No ${faq?"candidate":"cohort"} met the privacy threshold${window}.`;
  if (report.state!=="observed" || !rows.length) return unavailable;
  const seen=new Set(), lines=[];
  for (const row of rows) {
    const code=faq?row?.topic:row?.kind, band=faq?row?.supportBand:row?.requestBand;
    if (!Object.hasOwn(labels,code) || seen.has(code) || !Object.hasOwn(bands,band)) return unavailable;
    seen.add(code);
    let text=`${labels[code]}: ${bands[band]}`;
    if (!faq) {
      const takeover=row.staffTakeoverBand;
      if (takeover!==null && !Object.hasOwn(bands,takeover)) return unavailable;
      text+=` requests; staff takeovers ${takeover===null?"below privacy threshold":bands[takeover]}`;
    }
    lines.push(text);
  }
  return `${lines.join(". ")}${window}.${faq?" Candidates are not published.":" Staff takeover does not prove a reply or resolution."}`;
}

function intelligenceObservationsPanel() {
  if (!["admin","reviewer"].includes(state.bootstrap?.identity?.role)) return "";
  const observation=state.observationEvidence;
  const options=Object.entries(intelligenceObservationLabels).map(([key,label])=>`<option value="${key}" ${observation?.kind===key?"selected":""}>${label}</option>`).join("");
  const label=Object.hasOwn(intelligenceObservationLabels,observation?.kind)?intelligenceObservationLabels[observation.kind]:null;
  const message=observation?.loading?"Reading AIMS…":label && observation.message?`${label}: ${observation.message}`:"Choose one report to read.";
  return staticMarkup("intelligence-observations",options,observation?.loading?"disabled":"",escapeHtml(message));
}

function intelligenceLessonsPanel() {
  const role = state.bootstrap?.identity?.role;
  if (role !== "admin" && role !== "reviewer") return "";
  const e = state.lessonEvidence || {}, result = e.result, detail = e.detail;
  const validId = id => /^les_[0-9a-hjkmnp-tv-z]{26}$/.test(id);
  const rows = result?.enabled === true && Array.isArray(result.lessons) ? result.lessons.filter(row => row && validId(row.id)) : [];
  const message = e.loading ? "Loading AIMS evidence…" : e.error || (!result ? "Load current lessons to inspect their evidence." :
    result.enabled === false ? "Lesson learning disabled." : result.enabled === true ? `${result.total ?? "Unavailable"} current and retired lessons.` : "Lesson status unavailable.");
  const options = rows.map(row => `<option value="${row.id}" ${detail?.id === row.id ? "selected" : ""}>${escapeHtml(
    [channelLabel(row.scope?.channel),titleCase(row.category || ""),titleCase(row.status || "")].join(" · "))}</option>`).join("");
  const next = Number.isSafeInteger(result?.nextOffset) ? `<button class="button secondary" data-lessons-next="${result.nextOffset}">Next page</button>` : "";
  const list = e.loading ? "" : options ? staticMarkup("intelligence-lesson-select",options,"",next) : "";
  const references = Array.isArray(detail?.evidence) ? detail.evidence.map(row =>
    `<li>${escapeHtml(row.decision_id)} · ${escapeHtml(row.correction_id)}</li>`).join("") : "";
  const inspected = !e.loading && detail && validId(detail.id) ? staticMarkup("intelligence-lesson-detail",
    escapeHtml(titleCase(detail.category || "")),escapeHtml(titleCase(detail.status || "")),
    escapeHtml(detail.supportCount ?? "Unavailable"),escapeHtml(detail.statement || ""),
    references ? `<ul>${references}</ul>${detail.evidenceTruncated ? "<p>Limited to 20 references.</p>" : ""}` : "No current evidence references.",
    role === "admin" ? staticMarkup("intelligence-lesson-disposition") : "") : "";
  return staticMarkup("intelligence-lessons",e.loading ? "disabled" : "",escapeHtml(message),list,inspected);
}

function outreachReplyShadowPanel() {
  const report = state.outreachReplyShadow;
  if (report?.mode === "disabled") return staticMarkup("outreach-reply-shadow","Disabled","Capture is disabled; counts are unavailable, not zero.","");
  const fields = ["observed","unavailable","invalid","agreement","disagreement"];
  const isCount = value => Number.isSafeInteger(value) && value >= 0;
  if (report?.mode !== "shadow_only" || report.actualOutcomes !== false || !fields.every(key => isCount(report.counts?.[key]))) {
    return staticMarkup("outreach-reply-shadow","Unavailable","No verified shadow metrics from AIMS.","");
  }
  const c = report.counts;
  const text = `Observed: ${c.observed} · Unavailable: ${c.unavailable} · Invalid: ${c.invalid} · Agreement: ${c.agreement} · Disagreement: ${c.disagreement}`;
  const rows = Array.isArray(report.byCategory) ? report.byCategory.slice(0,20).filter(row => isCount(row?.count)) : [];
  const items = rows.map(row => `<li>${escapeHtml(titleCase(row.baseline_category || "Unknown"))} →
    ${escapeHtml(titleCase(row.model_category || row.status || "Unavailable"))}: ${row.count}</li>`).join("");
  const detail = items ? `<ul>${items}</ul>${report.byCategory.length > 20 ? "<p>First 20 combinations.</p>" : ""}` : "";
  return staticMarkup("outreach-reply-shadow","Shadow only",escapeHtml(text),`<p>Calibration is not established. These are observations, not verified prospect outcomes.</p>${detail}`);
}

function analyticsView() {
  const metrics = state.metrics;
  const header = pageHeader(
    "Analytics",
    "Response, resolution, automation and failures",
    `<button class="button secondary" data-action="load-metrics" ${state.metricsLoading ? "disabled" : ""}>Refresh metrics</button>`,
  );
  const notice = state.metricsLoading ? staticMarkup("analytics-loading")
    : state.metricsError ? staticMarkup(metrics ? "analytics-previous-error" : "analytics-initial-error",
      escapeHtml(state.metricsError)) : "";
  if (!metrics) return shell(`${header}${notice || staticMarkup("analytics-not-loaded")}`);
  const maximum = Math.max(1, ...metrics.channels.map((row) => row.count));
  const countList = (rows, label) => rows === null ? '<p>Not available from this backend version.</p>'
    : rows.length ? `<ul>${rows.map((row) => `<li>${escapeHtml(label(row))}: <strong>${row.count}</strong></li>`).join("")}</ul>`
      : '<p>No recorded outcomes in this reporting window.</p>';
  return shell(`
    ${header}${notice}
    ${staticMarkup("analytics-period", escapeHtml(formatDateTime(metrics.period?.from)),
      escapeHtml(formatDateTime(metrics.period?.to)), escapeHtml(formatDateTime(state.metricsLoadedAt)))}
    ${staticMarkup("metric-grid",
      summaryCard("Conversation volume", metrics.conversations, "Window", "blue"),
      summaryCard("Average first response", metrics.averageMinutes === null ? "–" : `${metrics.averageMinutes.toFixed(1)}m`, `${metrics.measured} measured`, "cyan"),
      summaryCard("Resolved conversations", metrics.resolved, "Created this window", "green"),
      summaryCard("Quarantine events", metrics.failureCount, "This window", "red"),
      summaryCard("Sent autonomously", metrics.autoSent ?? "–", "Decision outcomes", "green"),
      summaryCard("Held for review", metrics.held ?? "–", "Pending and undecided excluded", "blue"))}
    ${staticMarkup("analytics-volume", metrics.channels.map(({ channel, count }) => `<div>
      <span>${escapeHtml(channelLabel(channel))}</span><div><i style="width:${Math.round((count / maximum) * 100)}%"></i></div><b>${count}</b>
    </div>`).join("") || '<p>No conversations in this reporting window.</p>')}
    ${staticMarkup("analytics-autonomy", countList(metrics.autonomy,
      (row) => `${channelLabel(row.channel)} · ${titleCase(row.outcome)}${row.reason ? ` · ${titleCase(row.reason)}` : ""}`))}
    ${staticMarkup("newsletter-panel", staticMarkup("newsletter-header"),
      countList(metrics.newsletter, (row) => titleCase(row.outcome)), staticMarkup("newsletter-note"),
      metrics.newsletterRequests
        ? countList(Object.entries(metrics.newsletterRequests).map(([outcome, count]) => ({ outcome, count })), (row) => titleCase(row.outcome))
        : '<p>Request counters unavailable.</p>')}
    ${staticMarkup("worker-health", escapeHtml(titleCase(metrics.workerHealth?.overall || "unknown")),
      escapeHtml(formatDateTime(metrics.workerHealth?.checkedAt)),
      (metrics.workerHealth?.workers || []).map((worker) => `<li>${escapeHtml(titleCase(worker.category))} (${escapeHtml(worker.key)}): ${escapeHtml(titleCase(worker.status))}</li>`).join(""))}
  `);
}

function intelligenceView() {
  const digest = state.intelligenceDigest;
  const m = state.intelligenceState || {}, r = m.reflectionReport || {}, shadow = m.shadowGovernance;
  const autonomy = shadow?.autonomy || {};
  const recommendation = autonomy.freezeRecommended === true ? "Freeze recommended"
    : autonomy.demotionRecommended === true ? "Demotion recommended"
    : "No recommendation";
  const promotion = autonomy.promotionEligible === true ? "Promotion is available."
    : "Existing policy remains authoritative; no promotion is available.";
  const exact = shadow?.calibration?.exact;
  const scoreText = value => Number.isFinite(value) ? value.toFixed(3) : "Unavailable";
  const exactSummary = exact?.global?.raw ? `Holdout: ${exact.global.holdoutCount ?? "Unavailable"} · Brier: ${scoreText(exact.global.raw.brier)}`
    + ` · ECE: ${scoreText(exact.global.raw.expectedCalibrationError)}` : "Exact calibration unavailable.";
  const lessonCount = !Array.isArray(shadow?.lessons) ? "Unavailable" : shadow.governedLessons
    ? shadow.lessons.filter(lesson => lesson?.status === "candidate").length + (shadow.governedLessons.truncated ? "+" : "") : shadow.lessons.length;
  const shadowPanel = shadow?.mode === "shadow_only" ? staticMarkup("intelligence-shadow",
    escapeHtml(titleCase(shadow.calibration?.state || "unavailable")),
    escapeHtml(Array.isArray(shadow.recommendations) ? shadow.recommendations.length : "Unavailable"),
    escapeHtml(lessonCount),
    escapeHtml(recommendation),
    escapeHtml(promotion), escapeHtml(exactSummary))
    : staticMarkup("intelligence-shadow-inactive", shadow?.mode === "disabled" ? "Disabled" : "Unavailable");
  const selfModelPanel = staticMarkup("intelligence-self-model", ...[
    m.competence?.proven, m.competence?.insufficientData, m.competence?.degraded,
    m.capabilities?.capabilities?.filter((x) => x.configured).length,
    m.attribution?.available ? "Available" : m.attribution?.status,
    r.scorecard?.passed, r.scorecard?.total,
  ].map((v) => escapeHtml(v ?? "Unavailable")));
  const digestMessage = state.intelligenceDigestError ? escapeHtml(state.intelligenceDigestError)
    : staticMarkup(state.intelligenceDigestUnavailable ? "digest-unavailable" : `digest-${!digest ? "not-loaded" : digest.enabled ? "observe-only" : "disabled"}`);
  const digestTemplate = digest?.enabled ? "intelligence-digest" : "intelligence-digest-empty";
  const digestValues = digest?.enabled ? [
    digest.handled?.total, digest.outcomes?.total, digest.attribution?.pending, digest.attribution?.observed,
    digest.attribution?.expired_no_signal, digest.attribution?.confounded, digest.attribution?.missing,
    digest.corrections?.total, digest.learnedChanges?.state, digest.cost?.state,
  ].map((v, i) => i > 7 ? escapeHtml(v || "Unavailable") : Number.isSafeInteger(v) && v >= 0 ? v : "Unavailable") : [];
  return shell(`
    ${pageHeader("Intelligence", "Learning evidence, competence and governed safety controls.",
      `<button class="button secondary" data-action="load-metrics" ${state.metricsLoading ? "disabled" : ""}>Refresh evidence</button>`)}
    ${state.metricsLoading ? '<p role="status">Loading evidence…</p>' : ""}
    ${state.metricsError ? `<p role="alert">${escapeHtml(state.metricsError)}</p>` : ""}
    ${staticMarkup(digestTemplate, digestMessage, ...digestValues)}
    ${selfModelPanel}${shadowPanel}${intelligenceBreakerPanel()}${intelligenceCompetencePanel()}
    ${intelligenceObservationsPanel()}${intelligenceLessonsPanel()}${outreachReplyShadowPanel()}
  `);
}

function manualMailView() {
  const mail = state.manualMail;
  const account = mail.accounts.find((item) => item.key === mail.accountKey);
  const selected = mail.messages.find((item) => String(item.uid) === String(mail.selectedUid));
  const folderOptions = mail.folders.map((item) => `<option value="${escapeHtml(item.name)}" ${item.name === mail.folder ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("");
  const moveOptions = mail.folders.filter((item) => item.name !== mail.folder).map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</option>`).join("");
  const accountButtons = mail.accounts.map((item) => `
    <button class="button ${item.key === mail.accountKey ? "primary" : "secondary"}"
      data-mail-account="${escapeHtml(item.key)}" ${item.enabled ? "" : "disabled"}>
      ${escapeHtml(item.address)}
    </button>`).join("");
  const rows = mail.messages.map((item) => `<button type="button" class="manual-mail-row ${String(item.uid) === String(mail.selectedUid) ? "active" : ""}" data-mail-uid="${escapeHtml(item.uid)}">
    <strong>${escapeHtml(item.from?.name || item.from?.address || "Unknown sender")}</strong>
    <span>${escapeHtml(item.subject || "(No subject)")}</span>
    <time>${escapeHtml(formatRelativeTime(item.receivedAt))}</time>
  </button>`).join("");
  return shell(`
    ${pageHeader(
      "Mail",
      "Read and send manual email. These mailboxes remain outside AIMS automation.",
      `<button class="button primary" data-action="compose-mail" ${account?.enabled ? "" : "disabled"}>Compose</button>`,
    )}
    ${staticMarkup("manual-mail-toolbar",
          accountButtons || '<span class="muted">No manual mailboxes are configured.</span>',
          folderOptions,
          account?.enabled ? "" : "disabled")}
    <section class="manual-mail-layout">
      <div class="panel manual-mail-list">
        <header><strong>${escapeHtml(account?.address || "Mailbox")}</strong><span>${mail.messages.length} recent</span></header>
        ${mail.loading ? '<div class="loading-state" aria-busy="true">Loading mail…</div>'
          : (rows || emptyState("No recent mail", "This mailbox has no recent messages."))}
      </div>
      <div class="panel manual-mail-reader">${selected ? `
        ${staticMarkup("mail-reader",
          escapeHtml(selected.subject || "(No subject)"),
          escapeHtml(selected.from?.name || selected.from?.address || "Unknown sender"),
          escapeHtml(selected.from?.address || ""),
          escapeHtml(formatDateTime(selected.receivedAt)),
          moveOptions,
          escapeHtml(selected.text || "(No plain-text content)"))}
      ` : emptyState("Select a message", "Choose an email to read it here.")}</div>
    </section>
    ${staticMarkup("mail-compose", escapeHtml(account?.address || ""), icons.close)}
  `);
}

function settingsView() {
  const identity = state.bootstrap?.identity || {};
  const social = state.socialStatus?.monitoring || {};
  const socialLoaded = state.socialStatus?.monitoring != null;
  const channels = social.channels || {};
  const email = state.emailStatus || {};
  const emailLoaded = state.emailStatus !== null;
  const chatLoaded = state.chatStatus !== null;
  const emailAccount = Object.values(email.accounts || {})[0] || {};
  const emailPollState = emailAccount.pollState || {};
  const chat = state.chatStatus || {};
  const canManageSocial = roleAllows(identity.role || "read_only", "social_setup");
  const canManageEmail = roleAllows(identity.role || "read_only", "workflow");
  const emailPollDisabled = state.socialBusy || !email.enabled || !emailAccount.workerStarted;
  const emailPollActions = canManageEmail ? `
<div class="button-row">
<button class="button secondary" data-action="poll-email" ${emailPollDisabled ? "disabled" : ""}>Poll info inbox now</button>
</div>
<p class="muted">Info@ only; respects business hours, lease and UID cursor.</p>` : "";
  const socialSetup = staticMarkup("settings-social",
    labelledSignal(!socialLoaded ? "neutral" : social.monitorOnly ? "amber" : "green",
      !socialLoaded ? "Social configuration unknown" : social.monitorOnly ? "Monitoring only" : "Outbound enabled", "state"),
    !socialLoaded ? "Poll worker unknown" : social.pollWorkerEnabled ? "Poll worker enabled" : "Poll worker disabled",
    ["facebook", "instagram", "youtube"].map(platform => {
      const cap = channels[platform] || {};
      return staticMarkup("settings-social-platform",
        escapeHtml(channelLabel(platform)),
        !socialLoaded ? "Unknown" : cap.enabled ? "Configured" : "Disabled",
        !socialLoaded ? "Capabilities unavailable" : cap.directMessages ? "DMs + comments" : "Comments only");
    }).join(""),
    canManageSocial ? staticMarkup("settings-social-actions", state.socialBusy ? "disabled aria-busy=\"true\"" : "")
      + (state.socialBusy ? '<p class="async-status" role="status" aria-live="polite">Updating social provider status…</p>' : "") : "");
  return shell(`
    ${pageHeader(
      "Settings",
      "Identity and channels.",
      `<button class="button secondary" data-action="load-social-status">Refresh</button>`,
    )}
<div class="settings-grid">
<details class="settings-disclosure"><summary>Connection and identity</summary>
${staticMarkup("settings-connection",
          escapeHtml(config.apiBaseUrl),
          escapeHtml(state.bootstrap?.apiVersion || "Unknown"))}
${staticMarkup("settings-identity",
          escapeHtml(identity.actor || "Unknown"),
          escapeHtml(titleCase(identity.role || "read_only")),
          escapeHtml(identity.strategy || "Unknown"))}
</details>
<details class="settings-disclosure"><summary>Display and notifications</summary>
${staticMarkup("settings-display", displayDensity === "comfortable" ? "checked" : "")}
${document.getElementById("audio-settings").innerHTML}
</details>
${staticMarkup("settings-email",
          !emailLoaded ? "Unknown" : email.enabled ? "Enabled" : "Disabled",
          escapeHtml(!emailLoaded ? "Unknown" : emailAccount.address || "Not configured"),
          !emailLoaded ? "Unknown" : emailAccount.workerRunning ? "Polling" : emailAccount.workerStarted ? "Scheduled" : "Off",
          escapeHtml(!emailLoaded ? "Unknown" : emailPollState.lastSuccessAt ? formatDateTime(emailPollState.lastSuccessAt) : "None"),
          !chatLoaded ? "Unknown" : chat.enabled ? `Enabled · ${escapeHtml(chat.transport || "unknown")}` : "Disabled",
          !chatLoaded ? "Unknown" : chat.aiWorkflowEnabled ? "Enabled" : "Disabled",
          emailPollActions)}
${socialSetup}
<details class="settings-disclosure"><summary>Technical information</summary>
${staticMarkup("settings-responsive",
          escapeHtml(state.bootstrap?.responsiveContract?.minimumWidth || 320),
          escapeHtml(state.bootstrap?.responsiveContract?.pagination || "cursor"),
          escapeHtml((state.bootstrap?.responsiveContract?.actions || []).join(", ")))}
${document.getElementById("security-boundary").innerHTML}
</details>
</div>
  `);
}

function workspaceView() {
  if (state.loading && !state.workspace) {
    return shell(`${pageHeader("Conversation", "Loading the verified thread and operational context.")}
      <div class="workspace-skeleton" role="status" aria-live="polite" aria-busy="true">
        <span class="sr-only">Loading conversation</span><i></i><i></i><i></i>
      </div>`);
  }
  if (!state.workspace) {
    return shell(`${pageHeader("Conversation unavailable", "The requested workspace could not be loaded.")}
      ${emptyState("No conversation selected", "Return to the unified inbox and choose a conversation.")}`);
  }
  const workspace = state.workspace.workspace || state.workspace;
  const conversation = workspace.conversation || {};
  const contact = conversation.contact || {};
  const operations = workspace.operations || {};
  const aiState = workspace.ai?.state || workspace.ai?.summary || {};
  const drafts = workspace.ai?.drafts || [];
  const approvals = workspace.ai?.approvals || [];
  const pendingApproval = approvals.find((approval) => approval.status === "pending") || null;
  const latestAutoSent = (workspace.audit || []).find((event) => event.action === "autonomous_reply_sent") || null;
  const latestAutoSentDetails = auditDetails(latestAutoSent);
  const executableModerationApprovals = approvals.filter((approval) => approval.target_type === "moderation_action" && approval.status === "approved");
  const attachments = conversation.attachments || workspace.attachments || [];
  const socialThread = conversation.socialThread || null;
  const socialCapabilities = socialThread ? (state.socialStatus?.monitoring?.channels?.[socialThread.platform] || {}) : null;
  const socialMonitorOnly = state.socialStatus?.monitoring?.monitorOnly === true;
  const role = state.bootstrap?.identity?.role || "read_only";
  const canReply = roleAllows(role, "reply");
  const canApprove = roleAllows(role, "approve");
  const currentStatus = operations.operational_status || conversation.status || "open";
  const actor = state.bootstrap?.identity?.actor || "Jonathan";
  const assignedToMe = operations.owner_type === "person";
  const isOutreach = conversation.channel === "email" && conversation.workflow?.startsWith("outreach_"); // TODO: replace with explicit conversation.type === "outreach" when backend supports it
  const correctionPanel = canReply && latestAutoSent && !isOutreach ? staticMarkup("intelligence-correction-panel", escapeHtml(conversation.id)) : "";
  const outcomeData = state.outcomeEvidence?.conversationId === conversation.id ? state.outcomeEvidence : null;
  const canReviewOutcome = canApprove && latestAutoSent && !isOutreach;
  const outcomeOptions = (outcomeData?.decisions || []).filter(d => d.action_class === "autonomous" && /^dec_[0-9a-hjkmnp-tv-z]{26}$/.test(d.decision_id))
    .map(d => `<option value="${escapeHtml(d.decision_id)}">${escapeHtml(formatDateTime(d.occurred_at))} · `
      + `${escapeHtml(titleCase(d.attribution_status))} · ${escapeHtml(d.decision_id.slice(-6))}</option>`).join("");
  const outcomePanel = canReviewOutcome ? staticMarkup("intelligence-outcome-panel",
    outcomeData?.loading ? "disabled" : "",
    escapeHtml(outcomeData?.message || "Load linked decisions and verify that outcome capture is available."),
    outcomeOptions && outcomeData?.enabled ? staticMarkup("intelligence-outcome-form", outcomeOptions) : "") : "";
  const turn = workspace.outreachReply?.messageId;
  const replyDisabled = (socialThread && socialMonitorOnly) || (isOutreach && !turn);
  const replyStatus = isOutreach && !turn ? staticMarkup("outreach-reply-unavailable") : socialThread && socialMonitorOnly
    ? "Monitoring-only mode is active; outbound social actions are locked."
    : conversation.channel === "email"
      && ["admin", "newsletter"].includes(String(workspace.emailThread?.account_key || "").toLowerCase())
      ? `Manual reply from ${escapeHtml(String(workspace.emailThread?.account_key || ""))}@jonathan-harris.online. `
        + "Initial-response timing policy still applies."
      : `Sent through ${escapeHtml(channelLabel(conversation.channel))}; AIMS applies provider and approval rules.`;
  const replyLabel = socialThread?.thread_type === "dm" ? "Send DM" : "Send reply";
  const autoSentConfidence = latestAutoSentDetails.confidence !== undefined
    ? `${Math.round(Number(latestAutoSentDetails.confidence || 0) * 100)}%`
    : "Verified by policy";
  const autoSentGrounding = Number(latestAutoSentDetails.evidenceCount || 0) > 0
    ? "Evidence-backed"
    : "Deterministic / conversational";
  const autoSentReasons = (latestAutoSentDetails.responseReasons || [])
    .slice(0, 3)
    .map((reason) => titleCase(String(reason).replaceAll(":", " ").replaceAll("_", " ")))
    .join(" · ") || "Safe grounded response";
  return shell(`
    <section class="workspace-header">
      <button class="back-button" data-view="${workspaceInboxView()}">‹ <span>${workspaceInboxView() === "dms" ? "DMs" : workspaceInboxView() === "comments" ? "Comments" : "Inbox"}</span></button>
      <div>
        <nav class="workspace-breadcrumb" aria-label="Breadcrumb">
          <button type="button" data-view="inbox">Unified inbox</button><span>/</span>
          ${workspaceInboxView() !== "inbox"
            ? `<button type="button" data-view="${workspaceInboxView()}">
                ${workspaceInboxView() === "dms" ? "DMs" : "Comments"}
              </button><span>/</span>`
            : ""}
          <strong>${escapeHtml(conversation.subject || "Conversation")}</strong>
        </nav>
        <div class="workspace-title">
          <h1>${escapeHtml(conversation.subject || "Conversation")}</h1>
          ${statusPill(operations.operational_status || conversation.status)}
        </div>
        <p>${escapeHtml(contact.display_name || contact.primary_email || "Unknown contact")}
          · ${escapeHtml(channelLabel(conversation.channel))}
          · Updated ${escapeHtml(formatRelativeTime(conversation.last_message_at))}</p>
      </div>
      <div class="workspace-actions">
        ${canReply ? `<button class="button secondary" data-action="analyse">Run AI analysis</button>` : ""}
        ${currentStatus === "archived"
          ? `<span class="archive-state">Archived</span>`
          : themedSelect({
            id: "workspace-status",
            value: currentStatus,
            ariaLabel: "Conversation status",
            disabled: !roleAllows(role, "status"),
            className: "workspace-status-select",
            options: ["open", "pending", "snoozed", "resolved", "blocked", "quarantined", "escalated"]
              .map((status) => ({ value: status, label: titleCase(status) })),
          })}
        ${(currentStatus === "resolved" && roleAllows(role, "status")) || roleAllows(role, "retention") ? `<details class="action-overflow">
          <summary class="icon-button" aria-label="More conversation actions">${icons.more}</summary>
          <div class="action-overflow-menu">
            ${currentStatus === "resolved" && roleAllows(role, "status")
              ? `<button class="button secondary archive-button" type="button" data-action="archive-conversation">Archive completed</button>`
              : ""}
            ${roleAllows(role, "retention") ? `<button class="button danger" type="button" data-action="delete-conversation">Delete conversation</button>` : ""}
          </div>
        </details>` : ""}
      </div>
    </section>
    <div class="workspace-grid">
      <section class="panel thread-panel">
        <header class="panel-header">
          <div><strong>Conversation</strong><span>${conversation.messages?.length || 0} messages</span></div>
          <span class="channel-label channel-label-${escapeHtml(conversation.channel)}">
            ${escapeHtml(channelLabel(conversation.channel))}
          </span>
        </header>
        <div class="message-thread">
          ${(conversation.messages || []).map((message) => `${staticMarkup("workspace-message",
          message.direction === "outbound" ? "outbound" : "inbound",
          escapeHtml((message.sender || (message.direction === "outbound" ? "A" : "V")).charAt(0).toUpperCase()),
          escapeHtml(message.sender || (
                  message.direction === "outbound" ? "AIMS" : contact.display_name || "Visitor"
                )),
          escapeHtml(formatDateTime(message.received_at || message.created_at)),
          escapeHtml(message.body_text || ""))}`).join("") || emptyState("No messages", "The conversation record contains no message bodies.")}
        </div>
        ${correctionPanel}
        ${outcomePanel}
        ${canReply ? `
          ${staticMarkup("reply-composer", replyDisabled ? "disabled" : "",
            socialThread?.thread_type === "comment" && socialCapabilities?.privateCommentReplies
              ? `<label class="reply-mode"><span>Reply mode</span>${themedSelect({
                name: "replyMode",
                value: "public",
                ariaLabel: "Reply mode",
                disabled: socialMonitorOnly,
                options: [
                  { value: "public", label: "Public comment" },
                  { value: "private", label: "Private reply" },
                ],
              })}</label>`
              : turn ? staticMarkup("outreach-reply-pin", escapeHtml(turn)) : "", replyStatus, replyLabel)}
        ` : `<div class="read-only-banner">Read-only role. Reply and mutation controls are disabled.</div>`}
      </section>
      <nav class="workspace-context-tabs" aria-label="Conversation context">
        ${[
          ["details", "Details"],
          ["ai", "AI"],
          ...(socialThread ? [["actions", "Actions"]] : []),
          ["notes", "Notes"],
        ].map(([key, label]) => `<button type="button" data-workspace-context="${key}"
          class="${state.workspaceContextTab === key ? "active" : ""}"
          aria-pressed="${state.workspaceContextTab === key}">${label}</button>`).join("")}
      </nav>
      <aside class="workspace-aside">
        ${staticMarkup("workspace-contact",
          state.workspaceContextTab === "details" ? "context-active" : "",
          escapeHtml((contact.display_name || "U").charAt(0).toUpperCase()),
          escapeHtml(contact.display_name || "Unknown contact"),
          escapeHtml(contact.primary_email || "No email recorded"),
          escapeHtml(contact.phone || conversation.provider || ""),
          assignedToMe ? "Assigned to me" : "Automated",
          escapeHtml(operations.response_due_at ? formatDateTime(operations.response_due_at) : "Not set"),
          escapeHtml(titleCase(conversation.workflow || "unassigned")),
          roleAllows(role, "assign") ? staticMarkup("workspace-handling", assignedToMe ? "" : "active", !assignedToMe, assignedToMe ? "active" : "", assignedToMe,
            assignedToMe ? `${escapeHtml(actor)} is handling this conversation. AIMS autonomous replies are paused.`
              : "AIMS can analyse and reply under the active automation policies.") : "")}
        ${socialThread ? `<section class="panel detail-card social-control-card ${state.workspaceContextTab === "actions" ? "context-active" : ""}" data-context-section="actions">
          <header>
            <strong>${socialThread.thread_type === "dm" ? "DM controls" : "Comment controls"}</strong>
            <span class="channel-label channel-label-${escapeHtml(socialThread.platform)}">
              ${escapeHtml(channelLabel(socialThread.platform))}
            </span>
          </header>
          <dl>
            <div>
              <dt>Interaction</dt>
              <dd>${escapeHtml(socialThread.thread_type === "dm" ? "Direct message" : "Comment")}</dd>
            </div>
            <div>
              <dt>Provider status</dt>
              <dd>${escapeHtml(titleCase(socialThread.provider_status || "unknown"))}</dd>
            </div>
            <div><dt>Account</dt><dd>${escapeHtml(socialThread.account_id || "Unknown")}</dd></div>
          </dl>
          ${socialMonitorOnly
            ? `<p class="social-lock-note">Monitoring-only mode is active. Provider mutations remain locked until
                the live intake canaries are accepted.</p>`
            : canReply ? `<div class="social-action-grid">
            ${socialThread.thread_type === "dm" && socialCapabilities?.markRead ? `<button class="button secondary compact" data-social-action="read">Mark read</button>` : ""}
            ${socialThread.thread_type === "dm" && socialCapabilities?.conversationStatus
              ? `<button class="button secondary compact" data-social-action="status"
                  data-social-status="archived">Archive provider thread</button>`
              : ""}
            ${socialThread.thread_type === "comment" && socialCapabilities?.hideComments
              ? `<button class="button secondary compact" data-social-approval="hide">Request hide</button>
                 <button class="button secondary compact" data-social-approval="unhide">Request unhide</button>`
              : ""}
            ${socialThread.thread_type === "comment" && socialCapabilities?.moderation
              ? `<button class="button secondary compact" data-social-approval="moderate"
                  data-moderation-status="heldForReview">Request hold</button>
                 <button class="button secondary compact" data-social-approval="moderate"
                  data-moderation-status="rejected">Request reject</button>`
              : ""}
            ${socialThread.thread_type === "comment" && socialCapabilities?.deleteComments ? `<button class="button danger compact" data-social-approval="delete">Request delete</button>` : ""}
          </div>` : ""}
          ${!socialMonitorOnly && executableModerationApprovals.length ? `<div class="approved-action-list">
            <strong>Approved actions ready</strong>
            ${executableModerationApprovals.map((approval) => `<button class="button primary compact"
              data-social-approved-id="${escapeHtml(approval.id)}">
              Execute ${escapeHtml(titleCase(approval.action_type || "action"))}
            </button>`).join("")}
          </div>` : ""}
        </section>` : ""}
        <section class="panel detail-card ai-card ${state.workspaceContextTab === "ai" ? "context-active" : ""}" data-context-section="ai">
          <header><strong>AIMS analysis</strong><span class="ai-state risk-${escapeHtml(aiState.risk_level || "unknown")}">${escapeHtml(titleCase(aiState.risk_level || "Unanalysed"))}</span></header>
          <p class="ai-summary">${escapeHtml(aiState.summary_text || "No current summary has been returned.")}</p>
          <dl>
            <div><dt>Intent</dt><dd>${escapeHtml(titleCase(aiState.intent || "Unknown"))}</dd></div>
            <div>
              <dt>Priority</dt>
              <dd>${escapeHtml(titleCase(aiState.priority_label || "Unknown"))}${aiState.priority_score !== undefined
                ? ` (${escapeHtml(aiState.priority_score)})`
                : ""}</dd>
            </div>
            <div><dt>Sentiment</dt><dd>${escapeHtml(titleCase(aiState.sentiment || "Unknown"))}</dd></div>
            <div><dt>Next action</dt><dd>${escapeHtml(aiState.next_action || "Not set")}</dd></div>
          </dl>
          ${drafts.length ? `<div class="draft-box"><strong>Latest draft</strong><p>${escapeHtml(drafts[0].body_text || drafts[0].content || "")}</p>
            ${canReply ? staticMarkup("workspace-draft-button") : ""}</div>` : ""}
          ${latestAutoSent ? `${staticMarkup("workspace-auto-sent",
          escapeHtml(channelLabel(latestAutoSentDetails.channel || conversation.channel)),
          escapeHtml(autoSentConfidence),
          escapeHtml(autoSentGrounding),
          escapeHtml(latestAutoSentDetails.model || "Deterministic"),
          escapeHtml(autoSentReasons),
          escapeHtml(formatDateTime(latestAutoSent.occurred_at || latestAutoSent.created_at)))}` : ""}
          ${pendingApproval ? `<div class="approval-box">
            <strong>Approval required</strong>
            <p>${escapeHtml(pendingApproval.rationale
              || `Review ${titleCase(pendingApproval.action_type || "action")} scope and evidence.`)}</p>
            ${canApprove ? `<div>
              <button class="button secondary" data-approval-id="${escapeHtml(pendingApproval.id)}"
                data-decision="reject">Reject</button>
              <button class="button primary" data-approval-id="${escapeHtml(pendingApproval.id)}"
                data-decision="approve">Approve</button>
            </div>` : ""}
          </div>` : ""}
        </section>
        ${attachments.length ? `<section class="panel detail-card attachment-card ${state.workspaceContextTab === "details" ? "context-active" : ""}" data-context-section="details">
          <header><strong>Attachments</strong><span>${attachments.length}</span></header>
          <div class="attachment-list">
            ${attachments.map((attachment) => {
              const status = String(attachment.status || "reference_only");
              const stored = status === "stored";
              return `${staticMarkup("workspace-attachment",
          icons.download,
          escapeHtml(attachment.filename || "Attachment"),
          escapeHtml(stored ? "Stored securely in Comms Hub" : status === "quarantined" ? "Quarantined" : status === "ingest_failed" ? "Storage failed" : "Processing"),
          stored
                  ? `<button class="button secondary compact" type="button"
                      data-attachment-id="${escapeHtml(attachment.id)}">Open</button>`
                  : `<span class="attachment-status">
                      ${escapeHtml(titleCase(status.replaceAll("_", " ")))}
                    </span>`)}`;
            }).join("")}
          </div>
        </section>` : ""}
        <section class="panel detail-card ${state.workspaceContextTab === "notes" ? "context-active" : ""}" data-context-section="notes">
          <header><strong>Private notes</strong><span>${workspace.notes?.length || 0}</span></header>
          <div class="notes-list">
            ${(workspace.notes || []).slice(0, 4).map((note) => `<article>
              <strong>${escapeHtml(note.author || note.created_by || "Operator")}</strong>
              <p>${escapeHtml(note.body_text || "")}</p>
              <small>${escapeHtml(formatRelativeTime(note.created_at))}</small>
            </article>`).join("") || `<p class="muted">No private notes.</p>`}
          </div>
          ${roleAllows(role, "note") ? staticMarkup("note-composer") : ""}
        </section>
      </aside>
    </div>
  `);
}

async function downloadAttachment(attachmentId, button) {
  if (!attachmentId || button?.disabled) return;
  const original = button?.textContent || "Open";
  if (button) {
    button.disabled = true;
    button.textContent = "Opening…";
  }
  try {
    const result = await client.downloadAttachment(attachmentId);
    const objectUrl = URL.createObjectURL(result.blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = result.filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    toast(`Opened ${result.filename}`);
  } catch (error) {
    toast(error?.message || "Attachment could not be opened.", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}

function errorView() {
  return shell(`
    ${pageHeader("Connection not ready", "The live AIMS gateway could not be loaded.")}
    ${staticMarkup("connection-error", escapeHtml(state.error?.message || "AIMS gateway could not be reached."))}
  `);
}

function outreachView() {
  const guest = state.outreach?.guest?.data?.automation || null;
  const bookStatus = state.outreach?.bookStatus?.data || null;
  const overview = state.outreach?.bookOverview?.data || null;
  const show = (value) => value === null || value === undefined || value === "" ? "Unavailable" : String(value);
  const campaigns = Array.isArray(overview?.campaigns) ? overview.campaigns : null;
  const occurrences = Array.isArray(overview?.occurrences) ? overview.occurrences : null;
  const card = (title, value, note) => `<article class="summary-card"><span>${escapeHtml(title)}</span>`
    + `<strong>${escapeHtml(value)}</strong><small>${escapeHtml(note)}</small></article>`;
  const field = (label, value) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
  const campaignTable = campaigns?.length ? `<div class="table-wrap"><table>
    ${staticMarkup("outreach-campaign-table-head")}<tbody>
    ${campaigns.map((row) => `<tr><td>${escapeHtml(show(row.iso_week))}</td>`
      + `<td>${escapeHtml(show(row.title))}</td><td>${escapeHtml(show(row.state))}</td>`
      + `<td>${escapeHtml(row.updated_at ? formatDateTime(row.updated_at) : "Unavailable")}</td></tr>`).join("")}
    </tbody></table></div>` : emptyState("No Book Feature campaigns recorded", "No campaign records have been returned by AIMS.");
  const occurrenceList = occurrences?.length ? `<ul>${occurrences.map((row) => `<li>`
    + `<strong>${escapeHtml(show(row.local_date))}</strong> · ${escapeHtml(show(row.status))}`
    + `${row.error_code ? ` · ${escapeHtml(row.error_code)}` : ""}</li>`).join("")}</ul>`
    : staticMarkup("outreach-occurrences-empty");
  const recentOutbox = overview?.outbox?.recent;
  const guestOutbox = overview?.guestArticleControlled?.recent;
  const outboxTable = (rows, campaign, caption, canFlag) => !Array.isArray(rows)
    ? staticMarkup("outreach-delivery-unavailable")
    : rows.length ? `<div class="table-wrap"><table><caption>${escapeHtml(caption)}</caption>
    ${staticMarkup("outreach-outbox-table-head")}<tbody>
    ${rows.map((row) => {
    const action = canFlag && row.status === "accepted"
      ? `<button class="button secondary" data-action="book-feature-reconcile" data-outbox-id="${escapeHtml(row.id)}">Flag unknown</button>`
      : ["accepted", "unknown"].includes(row.status) ? "Await verified provider evidence" : "—";
    return `<tr><td><code>${escapeHtml(String(row.id || "").slice(0, 12))}</code></td>`
      + `<td>${escapeHtml(show(row.status))}`
      + `${row.last_error_code ? `<small> · ${escapeHtml(row.last_error_code)}</small>` : ""}</td>`
      + `<td>${escapeHtml(show(row.attempt_count))} / ${escapeHtml(show(row.max_attempts))}</td>`
      + `<td>${escapeHtml(row.updated_at ? formatDateTime(row.updated_at) : "Unavailable")}</td><td>${action}</td></tr>`;
  }).join("")}
    </tbody></table></div>` : emptyState("No delivery evidence recorded", `No ${campaign} outbox records have been returned by AIMS.`);
  return shell(`
    ${pageHeader("Outreach operations", "Authenticated controls and evidence for Guest Article and Book Feature campaigns.",
      `<button class="button secondary" data-action="refresh-outreach" ${state.outreachLoading ? "disabled" : ""}>${state.outreachLoading ? "Refreshing…" : "Refresh"}</button>`)}
    ${state.outreachError ? `<div class="snapshot-warning" role="alert">${escapeHtml(state.outreachError)}</div>` : ""}
    <div class="summary-grid outreach-summary">
      ${card("Guest Article", guest ? guest.sendEnabled ? "Sending configured on" : "Sending off" : "Unavailable",
    guest ? `Automation ${guest.enabled ? "enabled" : "disabled"}` : "Status unavailable")}
      ${card("Book Feature", 
        bookStatus?.mode ? String(bookStatus.mode).replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : "Unavailable",
        bookStatus ? bookStatus.dispatchEnabled === true
    ? "Dispatch enabled" : bookStatus.dispatchEnabled === false ? "No dispatch authorised" : "Dispatch status unavailable" : "Status unavailable")}
    </div>
    <section class="panel outreach-panel">
      ${staticMarkup("outreach-shared-heading")}
      ${bookStatus ? `<p>Scheduler owner: ${escapeHtml(show(bookStatus.schedulerOwner))} · Pilot authorised: `
    + `${bookStatus.pilotAuthorised === true ? "Yes" : bookStatus.pilotAuthorised === false ? "No" : "Unavailable"}`
    + ` · Configuration version: ${escapeHtml(show(bookStatus.configurationVersion))}</p>
      <dl class="outreach-status-grid">
        ${field("Kill switch", bookStatus.killSwitch === true ? "Engaged" : bookStatus.killSwitch === false ? "Released" : "Unavailable")}
        ${field("Test recipients", show(bookStatus.testRecipientsConfigured))}
        ${field("Per-run cap", show(bookStatus.perRunCap))}
        ${field("Daily cap", show(bookStatus.dailyCap))}
      </dl>
      ${staticMarkup("outreach-mode-controls", bookStatus.dispatchEnabled ? "" : "disabled")}`
    : `<p role="status">Book Feature status unavailable: ${escapeHtml(state.outreach?.bookStatus?.error || "refresh to retry")}</p>`}
    </section>
    <div class="quick-filters" aria-label="Outreach campaigns">
      ${[["guest", "Guest Article"], ["book", "Book Feature"]].map(([key, label]) => `<button class="quick-filter ${state.outreachTab === key ? "active" : ""}" data-outreach-tab="${key}"
        aria-pressed="${state.outreachTab === key}">${label}</button>`).join("")}
    </div>
    <section class="panel outreach-panel" ${state.outreachTab !== "guest" ? "hidden" : ""}>
      ${staticMarkup("outreach-guest-heading")}
      ${guest ? `<dl class="outreach-status-grid">
        ${field("Initial sending", guest.sendEnabled ? "Enabled in configuration" : "Disabled")}
        ${field("Automatic follow-up", guest.followUpEnabled ? "Enabled in configuration" : "Disabled")}
        ${field("Maximum follow-ups", show(guest.maxFollowUps))}
        ${field("Daily send cap", show(guest.maxSendsPerDay))}
        ${field("Schedule", `${(guest.schedule?.days || []).join(", ")} · ${show(guest.schedule?.time)} ${show(guest.schedule?.timezone)}`)}
        ${field("Article auto-send", guest.articleAutoSendEnabled ? "Enabled in configuration" : "Disabled")}
      </dl>` : `<p role="status">Guest Article status unavailable: ${escapeHtml(state.outreach?.guest?.error || "refresh to retry")}</p>`}
      ${outboxTable(guestOutbox, "Guest Article", "Recent Guest Article delivery evidence", false)}
    </section>
    <section class="panel outreach-panel" ${state.outreachTab !== "book" ? "hidden" : ""}>
      ${staticMarkup("outreach-book-heading")}
      ${campaigns ? campaignTable : `<p role="status">Campaign history unavailable: ${escapeHtml(state.outreach?.bookOverview?.error || "refresh to retry")}</p>`}
      ${occurrences ? `<details class="outreach-occurrences">`
    + `<summary>Recent scheduled occurrences (${occurrences.length})</summary>${occurrenceList}</details>` : ""}
      ${outboxTable(recentOutbox, "Book Feature", "Recent Book Feature delivery evidence", true)}
      ${staticMarkup("outreach-delivery-note")}
    </section>
    <section class="panel outreach-panel" ${state.outreachTab !== "book" ? "hidden" : ""}>${staticMarkup("outreach-measurements-heading")}
      <dl class="outreach-status-grid">
        ${field("Candidate references", show(overview?.evidence?.candidateReferences))}
        ${field("Qualified opportunities", show(overview?.opportunities?.qualified))}
        ${field("Delivered", show(overview?.delivered))}
        ${field("Responses", show(overview?.responses))}
        ${field("Measured cost (USD)", show(overview?.actualCostUsd))}
        ${field("Unreported cost items", show(overview?.cost?.unknownItems))}
        ${field("Unknown delivery", show(overview?.outbox?.unknown))}
        ${field("Queued", show(overview?.outbox?.queued))}
        ${field("Attribution", show(overview?.attribution))}
      </dl>
    </section>
    ${state.outreach?.loadedAt ? `<p class="muted">Last checked ${escapeHtml(formatDateTime(state.outreach.loadedAt))}.</p>` : ""}
  `);
}

let renderedView = null;
let renderedEntity = null;
function render() {
  const entity = state.view === "workspace" ? state.selectedConversationId : state.view === "contacts" ? state.selectedContactId : null;
  const sameView = renderedView === state.view;
  const sameEntity = sameView && renderedEntity === entity;
  // An open composer is a live form. Never replace its DOM for a background render.
  if (sameView && state.view === "mail" && root.querySelector("#manual-mail-dialog")?.open) return;
  const drafts = sameEntity ? [...root.querySelectorAll("#reply-form textarea, #reply-form select, #reply-form input, #note-form textarea, #contact-edit-form input")]
    .map(control => ({ form: control.form?.id, name: control.name, value: control.value })) : [];
  // Only a non-empty draft belongs to the previously displayed inbound turn.
  const pinnedTurn = drafts.some(draft => draft.form === "reply-form" && draft.name === "message" && draft.value.trim())
    ? root.querySelector("#outreach-reply-turn")?.value : null;
  const active = sameEntity && root.contains(document.activeElement) ? document.activeElement : null;
  const focusId = active?.id;
  const focusForm = active?.form?.id;
  const focusName = active?.name;
  const selection = active && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  renderedEntity = entity;
  const priorScroll = sameView ? window.scrollY : 0;
  const noticeScroll = root.querySelector(".notification-list")?.scrollTop || 0;
  const legendOpen = sameView && root.querySelector(".comms-indicator-key")?.open;
  renderedView = state.view;
  normaliseFiltersForView();
  // The boot class centres a single loading card; it must not wrap the full shell,
  // including when bootstrap fails before the first successful render.
  root.className = "";
  if (state.error && !state.bootstrap) {
    root.innerHTML = errorView();
    bindEvents();
    return;
  }
  document.body.classList.toggle("aims-nav-open", state.sidebarOpen);
  document.title = `${state.view === "dms" ? "DMs" : titleCase(state.view)} · AIMS Comms Hub`;
  const views = {
    dashboard: dashboardView,
    inbox: inboxView,
    dms: dmsView,
    comments: commentsView,
    workspace: workspaceView,
    approvals: approvalsView,
    contacts: contactsView,
    workflows: workflowsView,
    quarantine: quarantineView,
    analytics: analyticsView,
    intelligence: intelligenceView,
    mail: manualMailView,
    settings: settingsView,
    outreach: outreachView,
  };
  root.innerHTML = (views[state.view] || dashboardView)();
  bindEvents();
  for (const draft of drafts) {
    const control = document.getElementById(draft.form)?.elements.namedItem(draft.name);
    if (control && "value" in control) control.value = draft.value;
  }
  const turnControl = pinnedTurn && root.querySelector("#outreach-reply-turn");
  if (turnControl) turnControl.value = pinnedTurn;
  const restoredFocus = focusId ? document.getElementById(focusId) : focusForm && focusName ? document.getElementById(focusForm)?.elements.namedItem(focusName) : null;
  if (restoredFocus && typeof restoredFocus.focus === "function") {
    restoredFocus.focus({ preventScroll: true });
    if (selection && typeof restoredFocus.setSelectionRange === "function") restoredFocus.setSelectionRange(...selection);
  }
  if (sameView) window.scrollTo({ top: priorScroll, behavior: "instant" });
  const noticeList = root.querySelector(".notification-list");
  if (noticeList) noticeList.scrollTop = noticeScroll;
  const key = root.querySelector(".comms-indicator-key");
  if (key && legendOpen) key.open = true;
}

function bindEvents() {
  root.querySelector("[data-density-toggle]")?.addEventListener("change", event => {
    displayDensity = event.target.checked ? "comfortable" : "compact";
    try { localStorage.setItem("aims-density", displayDensity); } catch {}
    root.querySelector(".layout").dataset.density = displayDensity;
  });
  root.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.view)));
  root.querySelectorAll("[data-conversation-id]:not([data-notification-id])").forEach((element) => element.addEventListener("click", (event) => {
    const id = event.currentTarget.dataset.conversationId;
    if (id) { event.stopPropagation(); openConversation(id); }
  }));
  root.querySelectorAll("tr[data-conversation-id]").forEach((row) => row.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openConversation(row.dataset.conversationId); }
  }));
  root.querySelector(".filter-disclosure")?.addEventListener("toggle", (event) => {
    state.filterDisclosureOpen = event.currentTarget.open;
  });
  root.querySelectorAll("[data-filter]").forEach((control) => control.addEventListener("change", () => {
    const key = control.dataset.filter;
    state.filters[key] = control.type === "checkbox" ? control.checked : control.value;
    void loadQueuePage();
  }));
  const onQueueSearch = event => {
    state.search = event.target.value.slice(0, 200);
    if (!inboxRouteViews.has(state.view)) { navigate("inbox"); return; }
    clearTimeout(queueSearchTimer);
    ++queuePageSequence;
    state.queuePage.cursor = null;
    queueSearchTimer = setTimeout(() => void loadQueuePage(), 250);
  };
  root.querySelector("#global-search")?.addEventListener("input", onQueueSearch);
  root.querySelector("#queue-search")?.addEventListener("input", onQueueSearch);
  root.querySelector('[data-action="next-queue"]')?.addEventListener("click", () => loadQueuePage(true));
  root.querySelectorAll('[data-action="refresh-queue"]').forEach(button => button.addEventListener("click", () => loadQueuePage()));
  root.querySelector('[data-action="save-filter"]')?.addEventListener("click", () => {
    state.savedFilter = { filters: { ...state.filters }, search: state.search, view: state.view }; render();
  });
  root.querySelector('[data-action="restore-filter"]')?.addEventListener("click", () => {
    if (!state.savedFilter) return;
    state.filters = { ...state.savedFilter.filters }; state.search = state.savedFilter.search;
    navigate(state.savedFilter.view);
  });
  root.querySelectorAll('[data-action="refresh-operator-evidence"]').forEach(button => button.addEventListener("click", () => { void loadOperatorEvidence(); render(); }));
  root.querySelectorAll("[data-outreach-tab]").forEach(button => button.addEventListener("click", () => { state.outreachTab = button.dataset.outreachTab; render(); }));
  root.querySelector('[data-action="clear-filters"]')?.addEventListener("click", () => {
    state.filters = {
      status: "",
      channel: "",
      priority: "",
      ownerId: "",
      ownerMode: "",
      tag: "",
      overdue: false,
      aiStatus: "",
    };
    state.search = "";
    void loadQueuePage();
  });
  root.querySelectorAll("[data-quick-filter]").forEach((button) => button.addEventListener("click", () => {
    const key = button.dataset.quickFilter;
    state.filters = { status: "", channel: "", priority: "", ownerId: "", ownerMode: "", tag: "", overdue: false, aiStatus: "" };
    if (key === "overdue") state.filters.overdue = true;
    if (key === "open") state.filters.status = "open";
    if (key === "high") state.filters.priority = "high";
    if (key === "mine") state.filters.ownerMode = "person";
    void loadQueuePage();
  }));
  root.querySelectorAll("[data-workspace-context]").forEach((button) => button.addEventListener("click", () => {
    state.workspaceContextTab = button.dataset.workspaceContext || "details";
    render();
  }));
  root.querySelectorAll('[data-action="refresh"]').forEach((button) => button.addEventListener("click", loadBootstrap));
  root.querySelector('[data-action="refresh-outreach"]')?.addEventListener("click", () => loadOutreach());
  root.querySelector('[data-action="book-feature-assessment"]')?.addEventListener("click", () => changeBookFeatureMode("assessment"));
  root.querySelector('[data-action="book-feature-suspend"]')?.addEventListener("click", () => changeBookFeatureMode("suspended"));
  root.querySelector('[data-action="book-feature-controlled-test"]')?.addEventListener("click", configureBookFeatureTest);
  root.querySelector('[data-action="book-feature-dispatch-once"]')?.addEventListener("click", dispatchBookFeatureOnce);
  root.querySelectorAll('[data-action="book-feature-reconcile"]').forEach((button) => button.addEventListener("click", () => reconcileBookFeatureDelivery(button.dataset.outboxId)));
  root.querySelector('[data-action="open-sidebar"]')?.addEventListener("click", openSidebar);
  root.querySelectorAll('[data-action="close-sidebar"]').forEach((button) => button.addEventListener("click", closeSidebar));
  root.querySelectorAll('[data-action="toggle-notifications"]').forEach((button) => button.addEventListener("click", () => toggleNotifications(button)));
  const prefs = commsAudioPreferences();
  root.querySelectorAll("[data-comms-audio]").forEach(control => {
    const key = control.dataset.commsAudio;
    if (key === "volume") {
      control.value = prefs.volume;
      control.nextElementSibling.textContent = `${Math.round(prefs.volume * 100)}%`;
    } else control.checked = !!prefs[key];
  });
  root.querySelectorAll("[data-comms-audio]").forEach((control) => control.addEventListener("change", () => {
    const key = control.dataset.commsAudio;
    const value = control.type === "checkbox" ? control.checked : Number(control.value);
    saveCommsAudioPreferences({ [key]: value });
    if (key === "volume") control.parentElement.querySelector("span").textContent = `${Math.round(value * 100)}%`;
  }));
  root.querySelector('[data-action="test-comms-sound"]')?.addEventListener("click", async () => {
    const status = root.querySelector(".comms-audio-status");
    try { const audio = new Audio(COMMS_AUDIO_SOUNDS.review_required); audio.volume = commsAudioPreferences().volume; await audio.play(); status.textContent = "Review sound played."; }
    catch { status.textContent = "Audio could not play. Interact with the page and check browser audio settings, then test again."; }
  });

  root.querySelectorAll("[data-contact-id]").forEach((button) => button.addEventListener("click", () => openContact(button.dataset.contactId)));
  root.querySelector('[data-action="close-contact"]')?.addEventListener("click", closeContact);
  root.querySelector("#contact-edit-form")?.addEventListener("submit", submitContactEdit);
  root.querySelector('[data-action="delete-contact"]')?.addEventListener("click", deleteContact);
  bindThemedSelects();
  root.querySelector("#workspace-status")?.addEventListener("change", updateWorkspaceStatus);
  root.querySelectorAll("[data-handling-mode]").forEach((button) => button.addEventListener("click", () => changeHandlingMode(button.dataset.handlingMode)));
  root.querySelector('[data-action="archive-conversation"]')?.addEventListener("click", archiveConversation);
  root.querySelector('[data-action="delete-conversation"]')?.addEventListener("click", deleteConversation);
  root.querySelector("#note-form")?.addEventListener("submit", submitNote);
  root.querySelector("#reply-form")?.addEventListener("submit", submitReply);
  root.querySelector("[data-load-outcomes]")?.addEventListener("click", loadIntelligenceOutcomes);
  root.querySelector("[data-outcome-adjudication]")?.addEventListener("submit", submitIntelligenceOutcome);
  root.querySelectorAll("[data-correction-conversation]").forEach((form) => form.addEventListener("submit", submitIntelligenceCorrection));
  root.querySelector('[data-action="analyse"]')?.addEventListener("click", analyseConversation);
  root.querySelectorAll("[data-approval-id]").forEach((button) => button.addEventListener("click", () => decideApproval(button.dataset.approvalId, button.dataset.decision)));
  root.querySelectorAll("[data-attachment-id]").forEach((button) => button.addEventListener("click", () => downloadAttachment(button.dataset.attachmentId, button)));
  root.querySelector('[data-action="load-quarantine"]')?.addEventListener("click", loadQuarantine);
  root.querySelector('[data-action="tidy-quarantine"]')?.addEventListener("click", tidyQuarantine);
  root.querySelectorAll("[data-quarantine-status]").forEach((button) => button.addEventListener("click", () => {
    state.quarantineStatus = button.dataset.quarantineStatus;
    void loadQuarantine();
  }));
  root.querySelectorAll("[data-resolve-quarantine-id]").forEach((button) => button.addEventListener("click", () => closeQuarantine(button.dataset.resolveQuarantineId, "resolve")));
  root.querySelectorAll("[data-dismiss-quarantine-id]").forEach((button) => button.addEventListener("click", () => closeQuarantine(button.dataset.dismissQuarantineId, "dismiss")));
  root.querySelectorAll("[data-replay-id]").forEach((button) => button.addEventListener("click", () => replayQuarantine(button.dataset.replayId)));
  root.querySelector("[data-load-lessons]")?.addEventListener("click", () => loadGovernedLessons());
  root.querySelector("[data-lessons-next]")?.addEventListener("click", event => loadGovernedLessons(Number(event.currentTarget.dataset.lessonsNext)));
  root.querySelector("[data-inspect-lesson]")?.addEventListener("submit", inspectGovernedLesson);
  root.querySelector("[data-lesson-disposition]")?.addEventListener("submit", disposeGovernedLesson);
  root.querySelector("[data-breaker-status]")?.addEventListener("submit", checkIntelligenceBreaker);
  root.querySelector("[data-breaker-status] select")?.addEventListener("change", event => {
    state.breakerEvidence = {channel:event.currentTarget.value};
    render();
  });
  root.querySelector("[data-breaker-release]")?.addEventListener("submit", releaseIntelligenceBreaker);
  root.querySelector("[data-competence-control]")?.addEventListener("submit", checkIntelligenceCompetence);
  root.querySelector("[data-intelligence-observation]")?.addEventListener("submit", readIntelligenceObservation);
  root.querySelector('[data-action="load-metrics"]')?.addEventListener("click", loadMetrics);
  root.querySelector('[data-action="load-social-status"]')?.addEventListener("click", loadSocialStatus);
  root.querySelector('[data-action="reconcile-social"]')?.addEventListener("click", reconcileSocial);
  root.querySelector('[data-action="poll-social"]')?.addEventListener("click", pollSocial);
  root.querySelector('[data-action="poll-email"]')?.addEventListener("click", pollEmail);
  root.querySelectorAll("[data-social-action]").forEach((button) => button.addEventListener("click", () => runSocialAction(button)));
  root.querySelectorAll("[data-social-approval]").forEach((button) => button.addEventListener("click", () => requestSocialModeration(button)));
  root.querySelectorAll("[data-social-approved-id]").forEach((button) => button.addEventListener("click", () => executeApprovedSocialModeration(button)));
  root.querySelectorAll("[data-mail-account]").forEach((button) => button.addEventListener("click", () => selectManualMailbox(button.dataset.mailAccount)));
  root.querySelectorAll("[data-mail-uid]").forEach((button) => button.addEventListener("click", () => { state.manualMail.selectedUid = button.dataset.mailUid; render(); }));
  root.querySelector('[data-action="refresh-mail"]')?.addEventListener("click", loadManualMail);
  root.querySelector("[data-mail-folder]")?.addEventListener("change", (event) => selectManualMailFolder(event.target.value));
  root.querySelector("[data-mail-move]")?.addEventListener("change", (event) => { if (event.target.value) moveSelectedManualMail(event.target.value); });
  root.querySelector('[data-action="delete-mail"]')?.addEventListener("click", deleteSelectedManualMail);
  root.querySelector('[data-action="compose-mail"]')?.addEventListener("click", () => openManualMailComposer());
  root.querySelector('[data-action="reply-mail"]')?.addEventListener("click", () => openManualMailComposer(true));
  root.querySelectorAll('[data-action="close-mail-dialog"]').forEach((button) => button.addEventListener("click", () => {
    if (!root.querySelector('#manual-mail-form [type="submit"]')?.disabled) root.querySelector("#manual-mail-dialog")?.close();
  }));
  root.querySelector("#manual-mail-form")?.addEventListener("submit", submitManualMail);
  root.querySelector("#manual-mail-dialog")?.addEventListener("close", render);
  root.querySelector("#manual-mail-dialog")?.addEventListener("cancel", event => { if (event.currentTarget.querySelector('[type="submit"]')?.disabled) event.preventDefault(); });
}

function bindThemedSelects() {
  const closeAll = (except = null) => {
    root.querySelectorAll("[data-themed-select].open").forEach((element) => {
      if (element === except) return;
      element.classList.remove("open");
      element.querySelector("[data-themed-select-trigger]")?.setAttribute("aria-expanded", "false");
    });
  };
  root.querySelectorAll("[data-themed-select]").forEach((element) => {
    const trigger = element.querySelector("[data-themed-select-trigger]");
    const proxy = element.querySelector(".themed-select-proxy");
    const menu = element.querySelector(".themed-select-menu");
    const options = [...element.querySelectorAll("[data-themed-select-value]")];
    if (!trigger || !proxy || !menu || proxy.disabled) return;

    const open = ({ focusOption = false } = {}) => {
      closeAll(element);
      element.classList.add("open");
      trigger.setAttribute("aria-expanded", "true");
      if (focusOption) (options.find((item) => item.classList.contains("selected")) || options[0])?.focus();
    };
    const close = ({ restoreFocus = false } = {}) => {
      element.classList.remove("open");
      trigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) trigger.focus();
    };
    const choose = (option) => {
      proxy.value = option.dataset.themedSelectValue || "";
      trigger.querySelector("span").textContent = option.textContent.trim();
      options.forEach((item) => {
        const selected = item === option;
        item.classList.toggle("selected", selected);
        item.setAttribute("aria-selected", String(selected));
      });
      close();
      proxy.dispatchEvent(new Event("change", { bubbles: true }));
    };

    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      element.classList.contains("open") ? close() : open();
    });
    trigger.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      event.preventDefault();
      open({ focusOption: true });
    });
    options.forEach((option) => option.addEventListener("click", (event) => {
      event.stopPropagation();
      choose(option);
    }));
    menu.addEventListener("keydown", (event) => {
      const currentIndex = options.indexOf(document.activeElement);
      if (event.key === "Escape") {
        event.preventDefault();
        close({ restoreFocus: true });
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const last = Math.max(options.length - 1, 0);
        const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? last : event.key === "ArrowDown" ? Math.min(currentIndex + 1, last) : Math.max(currentIndex - 1, 0);
        options[nextIndex]?.focus();
      }
    });
  });
  root.onclick = (event) => {
    if (event.target.closest?.("#use-draft")) draft();
    if (!event.target.closest?.("[data-themed-select]")) closeAll();
  };
}


function focusAfterRender(selector) {
  requestAnimationFrame(() => root.querySelector(selector)?.focus());
}

function openSidebar() {
  state.notificationOpen = false;
  state.sidebarOpen = true;
  render();
  focusAfterRender('[data-action="close-sidebar"]');
}

function closeSidebar() {
  state.sidebarOpen = false;
  render();
  focusAfterRender('[data-action="open-sidebar"]');
}

function toggleNotifications(sourceButton = null) {
  const opening = !state.notificationOpen;
  const returnSelector = sourceButton?.classList?.contains("embedded-notification-button") || config.embedded
    ? ".embedded-notification-button"
    : ".notification-button";
  state.notificationOpen = opening;
  render();
  focusAfterRender(opening ? '#notification-panel [data-action="toggle-notifications"]' : returnSelector);
}

function navigate(view) {
  const returning = state.view === "workspace" && queueReturn?.view === view ? queueReturn : null;
  if (state.view === "workspace" && view !== "workspace" && (!queueReturn || queueReturn.view !== view)) queueReturn = null;
  if (returning) state.filters = returning.filters;
  if (state.view === "workspace" && view !== "workspace") { ++conversationRequest; state.loading = false; }
  if (state.view === "contacts" && view !== "contacts") { ++contactRequest; state.contactBusy = false; }
  if (state.view === "mail" && view !== "mail") { ++mailRequest; state.manualMail.loading = false; }
  state.view = view;
  state.sidebarOpen = false;
  state.notificationOpen = false;
  clearTimeout(queueSearchTimer);
  if (!returning) ++queuePageSequence;
  if (inboxRouteViews.has(view) && !returning) { normaliseFiltersForView(); void loadQueuePage(); }
  else if (["approvals", "workflows"].includes(view)) { void loadOperatorEvidence(); render(); }
  else if (view === "mail") loadManualMail();
  else if (view === "outreach") loadOutreach();
  else if (view === "quarantine") loadQuarantine();
  else if (["analytics", "intelligence"].includes(view) && !state.metrics) loadMetrics();
  else if (view === "settings") { state.providerHealth = null; loadSocialStatus({ keepView: true }); }
  else render();
  history.replaceState(null, "", `${location.pathname}${location.search}#${view}`);
  if (returning) {
    requestAnimationFrame(() => {
      if (state.view !== view) return;
      const row = Array.from(root.querySelectorAll("[data-conversation-id]"))
        .find(element => element.dataset.conversationId === returning.id && element.getClientRects().length);
      (row || root.querySelector("#aims-main-content"))?.focus({ preventScroll: true });
      window.scrollTo({ top: returning.scroll, behavior: "instant" });
    });
  } else focusAfterRender("#aims-main-content");
}

let conversationRequest = 0;
let contactRequest = 0;
let mailRequest = 0;
async function openConversation(conversationId) {
  if (inboxRouteViews.has(state.view)) {
    ++queuePageSequence;
    clearTimeout(queueSearchTimer);
    state.queuePage.loading = false;
    queueReturn = { view: state.view, filters: { ...state.filters }, scroll: window.scrollY, id: conversationId };
  } else if (state.view === "workspace" && queueReturn) {
    queueReturn.id = conversationId;
  }
  const request = ++conversationRequest;
  const current = () => request === conversationRequest && state.view === "workspace" && state.selectedConversationId === conversationId;
  state.selectedConversationId = conversationId;
  state.workspaceContextTab = "details";
  state.view = "workspace";
  state.workspace = null;
  state.outcomeEvidence = null;
  state.loading = true;
  state.notificationOpen = false;
  render();
  try {
    const workspace = await client.workspace(conversationId);
    if (!current()) return;
    state.workspace = workspace;
    state.error = null;
  } catch (error) {
    if (current()) toast(error.message || "Conversation could not be loaded.", "error");
  } finally {
    if (request === conversationRequest) {
      state.loading = false;
      if (current()) render();
    }
  }
}

async function submitIntelligenceCorrection(event) {
  event.preventDefault();
  const form = event.currentTarget, submit = form.querySelector("button");
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const id = form.dataset.correctionConversation;
    const { correction } = await client.recordIntelligenceCorrection(id, Object.fromEntries(new FormData(form)));
    toast(`Correction recorded for decision ${correction.decisionId}.`);
    form.reset();
  } catch (error) {
    toast(error.message || "Correction could not be recorded.", "error");
  } finally { submit.disabled = false; }
}

async function loadIntelligenceOutcomes() {
  const conversationId = state.selectedConversationId, request = conversationRequest;
  if (!conversationId || state.outcomeEvidence?.loading) return;
  const current = () => currentConversation(conversationId) && request === conversationRequest;
  state.outcomeEvidence = { conversationId, loading: true };
  render();
  try {
    const [status, linked] = await Promise.all([client.intelligenceDigest(), client.intelligenceDecisions(conversationId)]);
    if (!current()) return;
    const enabled = status.shadowGovernance?.mode === "shadow_only" && linked.enabled === true;
    const decisions = Array.isArray(linked.decisions) ? linked.decisions.filter(d => d.action_class === "autonomous") : [];
    state.outcomeEvidence = { conversationId, enabled, decisions: enabled ? decisions : [],
      message: !enabled ? "Outcome capture is disabled or unavailable." : decisions.length ? "Choose the exact decision you independently verified." : "No linked autonomous decisions." };
  } catch (error) {
    if (current()) state.outcomeEvidence = { conversationId, enabled: false, message: error.message || "Outcome capture is unavailable." };
  } finally {
    if (current()) render();
  }
}

async function submitIntelligenceOutcome(event) {
  event.preventDefault();
  const form = event.currentTarget, submit = form.querySelector("button");
  if (submit.disabled) return;
  const data = new FormData(form);
  if (data.get("verified") !== "yes" || !data.get("decisionId") || !data.get("outcome")) return;
  submit.disabled = true;
  try {
    await client.recordIntelligenceOutcome(data.get("decisionId"), data.get("outcome"));
    toast("Verified outcome recorded.");
    form.reset();
    await loadIntelligenceOutcomes();
  } catch (error) {
    toast(error.message || "Outcome could not be recorded.", "error");
  } finally { submit.disabled = false; }
}

async function checkIntelligenceCompetence(event) {
  event.preventDefault();
  if (!["admin","reviewer"].includes(state.bootstrap?.identity?.role) || state.competenceEvidence?.loading) return;
  const data=new FormData(event.currentTarget);
  const cell=Object.fromEntries(["channel","intent","risk","policyVersion"].map(key=>[key,String(data.get(key) || "").trim()]));
  if (Object.values(cell).some(value=>!value)) {
    state.competenceEvidence={cell,error:"Enter all four exact cell identifiers."};
    render();
    return;
  }
  const e={cell,loading:true};state.competenceEvidence=e;render();
  try {e.result=await client.intelligenceCompetenceControl(cell);}
  catch(error){e.error=error?.status===404?"Unavailable from this AIMS backend version.":error.message || "Competence evidence unavailable.";}
  finally {e.loading=false;if(state.competenceEvidence===e)render();}
}

async function readIntelligenceObservation(event) {
  event.preventDefault();
  if (!["admin","reviewer"].includes(state.bootstrap?.identity?.role) || state.observationEvidence?.loading) return;
  const kind=new FormData(event.currentTarget).get("kind");
  if (!Object.hasOwn(intelligenceObservationLabels,kind)) return;
  const observation={kind,loading:true};
  state.observationEvidence=observation;
  render();
  try {
    observation.message=observationSummary(kind,await client.intelligenceObservation(kind));
  } catch (error) {
    observation.message=error?.status===401?"Session expired. Sign in to read evidence."
      :error?.status===403?"AIMS denied access to this evidence."
      :error?.status===404?"Unavailable from this AIMS backend version.":"Could not read AIMS evidence.";
  } finally {
    observation.loading=false;
    if (state.observationEvidence===observation) render();
  }
}

async function checkIntelligenceBreaker(event) {
  event.preventDefault();
  if (state.breakerEvidence?.loading) return;
  const channel = new FormData(event.currentTarget).get("channel");
  await refreshIntelligenceBreaker(channel);
}

async function refreshIntelligenceBreaker(channel) {
  const evidence = {channel, loading:true};
  state.breakerEvidence = evidence;
  render();
  try {
    evidence.result = await client.intelligenceBreaker(channel);
  } catch (error) {
    evidence.error = error.message || "Safety status unavailable.";
  } finally {
    evidence.loading = false;
    if (state.breakerEvidence === evidence) render();
  }
}

async function releaseIntelligenceBreaker(event) {
  event.preventDefault();
  const evidence = state.breakerEvidence;
  const token = evidence?.result?.state?.incidentToken;
  // Do not reuse a release form after a status refresh or an identity change.
  if (state.bootstrap?.identity?.role !== "admin" || evidence?.loading || !token
      || evidence.result.enabled !== true || evidence.result.state.available !== true
      || !["wrong_autonomous_action","privacy_incident","policy_breach"].includes(evidence.result.state.critical)
      || !/^brk_[0-9a-hjkmnp-tv-z]{26}$/.test(token)
      || new FormData(event.currentTarget).get("reviewed") !== "yes") return;
  evidence.loading = true;
  render();
  try {
    const result = await client.releaseIntelligenceBreaker(evidence.channel, token);
    toast(result.released === true ? "Reviewed breaker incident released." : "Breaker remains held; review current evidence.");
  } catch (error) {
    toast(error.message || "Breaker release refused.", "error");
  } finally {
    if (state.breakerEvidence === evidence) await refreshIntelligenceBreaker(evidence.channel);
  }
}

async function loadGovernedLessons(offset = 0) {
  const e = {loading:true,offset};
  state.lessonEvidence = e; render();
  try { e.result = await client.intelligenceLessons(offset); }
  catch (error) { e.error = error.message || "Lessons unavailable."; }
  finally { e.loading=false; if(state.lessonEvidence===e)render(); }
}

async function inspectGovernedLesson(event) {
  event.preventDefault();
  const e=state.lessonEvidence, id=new FormData(event.currentTarget).get("lessonId");
  if (!e || e.loading || !e.result?.lessons?.some(row=>row.id===id)) return;
  e.loading=true; e.detail=null; e.error=null; render();
  try { const result=await client.intelligenceLesson(id); if(result.lesson?.id===id)e.detail=result.lesson; }
  catch(error){e.error=error.message || "Lesson evidence unavailable.";}
  finally{e.loading=false;if(state.lessonEvidence===e)render();}
}

async function disposeGovernedLesson(event) {
  event.preventDefault();
  const e=state.lessonEvidence, form=new FormData(event.currentTarget), disposition=form.get("disposition");
  if(state.bootstrap?.identity?.role!=="admin" || !e?.detail?.id || e.loading
    || !["retired","deleted"].includes(disposition) || form.get("confirmed")!=="yes") return;
  e.loading=true;render();
  try {await client.disposeIntelligenceLesson(e.detail.id,disposition);toast("Lesson disposition recorded.");}
  catch(error){toast(error.message || "Lesson disposition refused.","error");}
  finally{if(state.lessonEvidence===e)await loadGovernedLessons(e.offset);}
}

async function openContact(contactId) {
  if (!contactId) return;
  const request = ++contactRequest;
  const current = () => request === contactRequest && state.view === "contacts" && state.selectedContactId === contactId;
  state.selectedContactId = contactId;
  state.contactProfile = null;
  state.contactBusy = true;
  state.view = "contacts";
  history.replaceState(null, "", `${location.pathname}${location.search}#contacts`);
  render();
  try {
    const profile = await client.contact(contactId);
    if (!current()) return;
    state.contactProfile = profile;
    state.error = null;
  } catch (error) {
    if (current()) toast(error.message || "Contact could not be loaded.", "error");
  } finally {
    if (request === contactRequest) {
      state.contactBusy = false;
      if (current()) render();
    }
  }
}

function closeContact() {
  ++contactRequest;
  state.selectedContactId = "";
  state.contactProfile = null;
  state.contactBusy = false;
  render();
}

async function submitContactEdit(event) {
  event.preventDefault();
  if (!state.selectedContactId || state.contactBusy) return;
  const data = new FormData(event.currentTarget);
  state.contactBusy = true;
  render();
  try {
    const result = await client.updateContact(state.selectedContactId, {
      displayName: String(data.get("displayName") || "").trim(),
      primaryEmail: String(data.get("primaryEmail") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
    });
    state.contactProfile = result;
    const updated = result?.profile?.contact || result?.contact || null;
    if (updated) {
      for (const row of state.queue.filter((item) => item.contact_id === state.selectedContactId)) {
        row.display_name = updated.display_name;
        row.primary_email = updated.primary_email;
        row.phone = updated.phone;
      }
    }
    toast("Contact changes saved.");
  } catch (error) {
    toast(error.message || "Contact could not be updated.", "error");
  } finally {
    state.contactBusy = false;
    render();
  }
}

async function deleteContact() {
  if (!state.selectedContactId || state.contactBusy) return;
  const profile = state.contactProfile?.profile || state.contactProfile || {};
  const contact = profile.contact || {};
  const label = contact.display_name || contact.primary_email || "this contact";
  const linked = Number(profile.conversations?.length || 0);
  const confirmed = globalThis.confirm?.(`Delete ${label}? ${linked} linked conversation${linked === 1 ? "" : "s"} will be preserved but detached from this contact. This cannot be undone.`);
  if (!confirmed) return;
  state.contactBusy = true;
  render();
  try {
    await client.deleteContact(state.selectedContactId);
    state.selectedContactId = "";
    state.contactProfile = null;
    await loadBootstrap();
    state.view = "contacts";
    history.replaceState(null, "", `${location.pathname}${location.search}#contacts`);
    toast("Contact deleted. Linked conversations were preserved.");
  } catch (error) {
    toast(error.message || "Contact could not be deleted.", "error");
  } finally {
    state.contactBusy = false;
    render();
  }
}

async function loadManualMail() {
  const request = ++mailRequest;
  const mail = state.manualMail;
  const current = () => request === mailRequest && state.view === "mail";
  let accountKey = mail.accountKey;
  let folder = mail.folder;
  mail.loading = true; render();
  try {
    let accounts = mail.accounts;
    if (!accounts.length) {
      const result = await client.manualMailAccounts();
      if (!current()) return;
      accounts = result.accounts || [];
      if (!accounts.some(item => item.key === accountKey && item.enabled)) {
        accountKey = accounts.find(item => item.enabled)?.key || "admin";
      }
    }
    const folderResult = await client.manualMailFolders(accountKey);
    if (!current()) return;
    const folders = folderResult.folders || [];
    if (!folders.some(item => item.name === folder)) {
      folder = folders.find(item => item.name.toUpperCase() === "INBOX")?.name || folders[0]?.name || "INBOX";
    }
    const result = await client.manualMailMessages(accountKey, 30, folder);
    if (!current()) return;
    const messages = result.messages || [];
    const sameMailbox = mail.accountKey === accountKey && mail.folder === folder;
    Object.assign(mail, { accounts, accountKey, folder, folders, messages,
      selectedUid: sameMailbox && messages.some(item => String(item.uid) === String(mail.selectedUid))
        ? mail.selectedUid : messages[0]?.uid || null });
  } catch (error) {
    if (current()) {
      mail.messages = [];
      mail.selectedUid = null;
      toast(error?.message || "Mail could not be loaded.", "error");
    }
  } finally {
    if (request === mailRequest) {
      mail.loading = false;
      if (current()) render();
    }
  }
}

async function selectManualMailbox(key) {
  state.manualMail.accountKey = key; state.manualMail.folder = "INBOX"; state.manualMail.folders = []; state.manualMail.selectedUid = null; state.manualMail.messages = []; await loadManualMail();
}

async function selectManualMailFolder(folder) {
  state.manualMail.folder = folder; state.manualMail.selectedUid = null; state.manualMail.messages = []; await loadManualMail();
}

async function moveSelectedManualMail(destination) {
  const uid = state.manualMail.selectedUid; if (!uid || !destination) return;
  try {
    await client.moveManualMail(state.manualMail.accountKey, uid, state.manualMail.folder, destination);
    toast(`Email moved to ${destination}.`); state.manualMail.selectedUid = null; await loadManualMail();
  }
  catch (error) { toast(error?.message || "Email could not be moved.", "error"); }
}

async function deleteSelectedManualMail() {
  const uid = state.manualMail.selectedUid; if (!uid || !confirm("Delete this email permanently?")) return;
  try { await client.deleteManualMail(state.manualMail.accountKey, uid, state.manualMail.folder); toast("Email deleted."); state.manualMail.selectedUid = null; await loadManualMail(); }
  catch (error) { toast(error?.message || "Email could not be deleted.", "error"); }
}

function openManualMailComposer(reply = false) {
  const dialog = root.querySelector("#manual-mail-dialog"); const form = root.querySelector("#manual-mail-form"); if (!dialog || !form) return;
  form.reset();
  if (reply) {
    const message = state.manualMail.messages.find((item) => String(item.uid) === String(state.manualMail.selectedUid)); if (!message) return;
    form.elements.to.value = message.from?.address || "";
    form.elements.subject.value = /^re:/i.test(message.subject || "") ? message.subject : `Re: ${message.subject || ""}`;
    form.elements.inReplyTo.value = message.messageId || "";
    form.elements.references.value = JSON.stringify([...(message.references || []), message.messageId].filter(Boolean));
  }
  dialog.showModal(); form.elements[reply ? "bodyText" : "to"]?.focus();
}

async function submitManualMail(event) {
  event.preventDefault(); const form = event.currentTarget; const submit = form.querySelector('[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  const errorNotice = form.querySelector("[data-mail-compose-error]");
  if (errorNotice) { errorNotice.hidden = true; errorNotice.textContent = ""; }
  try {
    await client.sendManualMail(state.manualMail.accountKey, {
      to: [form.elements.to.value],
      subject: form.elements.subject.value,
      bodyText: form.elements.bodyText.value,
      inReplyTo: form.elements.inReplyTo.value,
      references: JSON.parse(form.elements.references.value || "[]"),
    });
    root.querySelector("#manual-mail-dialog")?.close(); toast("Email sent."); await loadManualMail();
  } catch (error) {
    if (errorNotice) { errorNotice.textContent = error?.message || "Email could not be sent."; errorNotice.hidden = false; }
    submit.disabled = false;
  }
}

async function loadBootstrap() {
  const initialBootstrap = !state.bootstrap;
  state.loading = true;
  state.error = null;
  try {
    const payload = await client.bootstrap();
    state.queue = payload.queue || payload.conversations || [];
    state.queueLoadedAt = new Date().toISOString();
    updateCommsNotifications(payload.notifications || []);
    state.bootstrap = payload;
    notificationPollDenied = false;
    await fetchOperationalStatus();
    const requestedView = location.hash.slice(1);
    state.view = requestedView && routableViews.has(requestedView) ? requestedView : state.view;
    if (["analytics", "intelligence"].includes(state.view)) await loadMetrics();
    if (state.view === "outreach") await loadOutreach();
    if (inboxRouteViews.has(state.view)) { normaliseFiltersForView(); await loadQueuePage(); }
    if (state.view === "quarantine") await loadQuarantine();
    void loadOperatorEvidence();
  } catch (error) {
    state.error = error instanceof Error ? error : new Error(String(error));
  } finally {
    state.loading = false;
    render();
    if (initialBootstrap) {
      if (state.bootstrap && !state.error) notifyHiveParent({ type: "aims-comms-ready" });
      else notifyHiveParent({ type: "aims-comms-error", code: "bootstrap_failed", detail: "The communications workspace could not finish loading. Reconnect through HIVE." });
    }
  }
}

async function loadOutreach() {
  if (state.outreachLoading) return;
  state.outreachLoading = true;
  state.outreachError = null;
  if (state.view === "outreach") render();
  const requests = await Promise.allSettled([
    client.outreachAutomationStatus(), client.bookFeatureStatus(), client.bookFeatureOverview(),
  ]);
  const result = (entry) => entry.status === "fulfilled"
    ? { data: entry.value, error: "" }
    : { data: null, error: entry.reason?.message || "Request failed." };
  state.outreach = {
    guest: result(requests[0]), bookStatus: result(requests[1]), bookOverview: result(requests[2]),
    loadedAt: new Date().toISOString(),
  };
  if (requests.every((entry) => entry.status === "rejected")) {
    state.outreachError = "All outreach status requests failed. Current campaign state could not be verified.";
  }
  state.outreachLoading = false;
  if (state.view === "outreach") render();
}

async function changeBookFeatureMode(mode) {
  const status = state.outreach?.bookStatus?.data;
  if (!status?.configurationVersion) return toast("Book Feature status is unavailable; refresh before changing mode.", "error");
  const label = mode === "suspended" ? "suspend both Outreach campaigns immediately" : "return both Outreach campaigns to assessment mode";
  if (!window.confirm(`Confirm: ${label}? Both campaigns will obey the effective mode.`)) return;
  const reason = window.prompt("Record the operational reason for this audited change:", mode === "suspended" ? "Operator kill switch" : "Continue controlled assessment");
  if (!reason?.trim()) return;
  try {
    await client.setBookFeatureMode(mode, Number(status.configurationVersion), reason.trim());
    toast(`Shared Outreach mode changed to ${mode}.`);
    await loadOutreach();
  } catch (error) { toast(error?.message || "Book Feature mode change failed.", "error"); }
}

async function configureBookFeatureTest() {
  const status = state.outreach?.bookStatus?.data;
  if (!status?.configurationVersion) return toast("Book Feature status is unavailable; refresh before configuring a test.", "error");
  const raw = window.prompt("Enter one to five verified test inboxes, separated by commas. Prospect addresses are not permitted here:", "");
  if (!raw) return;
  const recipients = raw.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (recipients.length < 1 || recipients.length > 5 || new Set(recipients).size !== recipients.length || recipients.some((value) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) {
    return toast("Enter one to five distinct, valid test inbox addresses.", "error");
  }
  const perRunInput = window.prompt("Maximum test messages per run (1–5):", "1");
  if (perRunInput === null) return;
  const perRunCap = Number(perRunInput);
  if (!Number.isInteger(perRunCap) || perRunCap < 1 || perRunCap > 5) return toast("Per-run cap must be an integer between 1 and 5.", "error");
  const dailyInput = window.prompt("Maximum test messages per day (1–10):", "1");
  if (dailyInput === null) return;
  const dailyCap = Number(dailyInput);
  if (!Number.isInteger(dailyCap) || dailyCap < 1 || dailyCap > 10 || dailyCap < perRunCap) return toast("Daily cap must be between the per-run cap and 10.", "error");
  const reason = window.prompt("Record the approval reason:", "Controlled delivery and inbound reconciliation test");
  if (!reason?.trim() || !window.confirm(`Enable controlled test for both campaigns, ${recipients.length} inbox(es), ${perRunCap} per run and ${dailyCap} per day?`)) return;
  try {
    await client.configureBookFeatureControlledTest({ recipients, perRunCap, dailyCap,
      reason: reason.trim(), expectedVersion: Number(status.configurationVersion) });
    toast("Controlled test enabled. Backend allowlist and caps are active.");
    await loadOutreach();
  } catch (error) { toast(error?.message || "Controlled-test configuration failed.", "error"); }
}

async function dispatchBookFeatureOnce() {
  if (!window.confirm("Process one QA-approved, allowlisted test message from either campaign? Provider acceptance is not delivery.")) return;
  try {
    const result = await client.runBookFeatureDispatchOnce();
    toast(result.processed ? `Outbox result: ${result.status || "processed"}.` : "No authorised outbox work was available.");
    await loadOutreach();
  } catch (error) { toast(error?.message || "Controlled dispatch failed.", "error"); }
}

async function reconcileBookFeatureDelivery(outboxId) {
  const outcome = "unknown";
  const providerEventId = window.prompt("Enter the immutable provider event or reconciliation reference:", "")?.trim();
  if (!providerEventId) return toast("A provider event reference is required.", "error");
  const note = window.prompt("Record why delivery is uncertain:", "")?.trim();
  if (!note || !window.confirm(`Flag outbox ${String(outboxId).slice(0, 12)} as unknown? Do not resend without verified evidence.`)) return;
  try {
    await client.reconcileBookFeatureDelivery(outboxId, { outcome, providerEventId, evidence: { operatorNote: note } });
    toast(`Delivery evidence recorded as ${outcome}.`);
    await loadOutreach();
  } catch (error) { toast(error?.message || "Delivery reconciliation failed.", "error"); }
}

async function loadQuarantine({ navigate = true } = {}) {
  const filter = state.quarantineStatus;
  const request = ++state.quarantineRequest;
  if (navigate) state.view = "quarantine";
  state.quarantineLoading = true; state.quarantineError = null; state.quarantine = [];
  if (state.view === "quarantine") render();
  try {
    const payload = await client.quarantine({ status: filter, limit: 500 });
    if (request !== state.quarantineRequest || filter !== state.quarantineStatus) return;
    if (!Array.isArray(payload.items)) throw new Error("Quarantine response invalid.");
    state.quarantine = payload.items;
  } catch (error) {
    if (request === state.quarantineRequest) state.quarantineError = error.message || "Quarantine could not be loaded.";
  } finally {
    if (request === state.quarantineRequest) { state.quarantineLoading = false; if (state.view === "quarantine") render(); }
  }
}

async function loadMetrics() {
  if (state.metricsLoading) return;
  state.metricsLoading = true;
  state.metricsError = null;
  render();
  try {
    const metricsResult = await client.metrics();
    state.metrics = readCommsMetrics(metricsResult);
    state.metricsLoadedAt = new Date().toISOString();
  } catch (error) { state.metricsError = error.message || "Metrics could not be loaded."; }
  try {
    state.intelligenceDigestUnavailable = false;
    state.intelligenceDigestError = null;
    try {
      const digestResult = await client.intelligenceDigest();
      state.intelligenceDigest = digestResult.digest;
      state.intelligenceState = { ...(digestResult.selfModel || {}), reflectionReport: digestResult.reflectionReport || null, shadowGovernance: digestResult.shadowGovernance || null };
    } catch (error) {
      state.intelligenceDigest = null;
      state.intelligenceState = null;
      if (error?.status === 404) state.intelligenceDigestUnavailable = true;
      else state.intelligenceDigestError = error?.message || "Intelligence digest could not be loaded.";
    }
    state.outreachReplyShadow = null;
    try { state.outreachReplyShadow = (await client.outreachReplyShadow()).observations; }
    catch { /* A disabled or older backend cannot be interpreted as zero. */ }
  } finally {
    state.metricsLoading = false;
    render();
  }
}

const conversationBusy = new Set();
const currentConversation = id => state.view === "workspace" && state.selectedConversationId === id;
async function mutateConversation(work) {
  const id = state.selectedConversationId;
  if (!id || conversationBusy.has(id)) return;
  conversationBusy.add(id);
  try { await work(id); } catch (error) { toast(error.message || "Conversation action failed.", "error"); }
  finally { conversationBusy.delete(id); }
}

function applyOperations(id, changes) {
  if (currentConversation(id) && state.workspace?.workspace?.operations) Object.assign(state.workspace.workspace.operations, changes);
  for (const row of [state.queue.find(item => item.id === id), state.queuePage?.rows.find(item => item.id === id)]) if (row) Object.assign(row, changes);
}

async function updateWorkspaceStatus(event) {
  const status = event.target.value;
  await mutateConversation(async id => {
    const result = await client.updateStatus(id, status, { expectedVersion: state.workspace?.workspace?.operations?.version ?? null });
    applyOperations(id, result.result);
    toast(`Conversation moved to ${titleCase(status)}.`);
  });
}

async function changeHandlingMode(mode) {
  if (!["automation", "person"].includes(mode)) return;
  const actor = state.bootstrap?.identity?.actor || "Jonathan";
  const assignment = { ownerId: mode === "person" ? actor : "AIMS", ownerType: mode,
    expectedVersion: state.workspace?.workspace?.operations?.version ?? null };
  await mutateConversation(async id => {
    const result = await client.assign(id, assignment);
    applyOperations(id, { ...(result?.result || result || {}), owner_id: assignment.ownerId, owner_type: assignment.ownerType });
    toast(mode === "person" ? "Assigned to me. AIMS autonomous replies are paused." : "Returned to AIMS automation.");
  });
}

async function archiveConversation() {
  const operations = state.workspace?.workspace?.operations;
  if (operations?.operational_status !== "resolved") return toast("Only completed conversations can be archived.", "error");
  await mutateConversation(async id => {
    const result = await client.updateStatus(id, "archived", { expectedVersion: operations?.version ?? null, reason: "manual_archive" });
    applyOperations(id, { ...(result?.result || result || {}), operational_status: "archived" });
    toast("Completed conversation archived.");
  });
}

async function deleteConversation() {
  const subject = state.workspace?.workspace?.conversation?.subject || "this conversation";
  const targetView = workspaceInboxView();
  if (!globalThis.confirm?.(`Permanently delete ${subject} and all associated messages/history? This cannot be undone.`)) return;
  await mutateConversation(async id => {
    await client.deleteConversation(id);
    state.queue = state.queue.filter(row => row.id !== id);
    state.queuePage.rows = state.queuePage.rows.filter(row => row.id !== id);
    if (currentConversation(id)) {
      state.workspace = null;
      state.selectedConversationId = "";
      navigate(targetView);
    }
    toast("Conversation and message history deleted.");
  });
}

function clearSentDraft(id, form, name, value) {
  if (!currentConversation(id)) return;
  const control = root.querySelector("#" + form.id)?.elements.namedItem(name);
  if (control?.value.trim() === value) control.value = "";
}

function draft() {
  const form = root.querySelector("#reply-form"), draft = state.workspace.workspace.ai.drafts[0];
  form.elements.message.value = draft.body_text || draft.content || "";
  form.elements.sourceDraftId.value = draft.id;
  form.elements.message.focus();
}

async function submitNote(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const bodyText = String(new FormData(form).get("bodyText") || "").trim();
  if (!bodyText) return;
  await mutateConversation(async id => {
    const result = await client.addNote(id, { bodyText, mentions: [] });
    if (currentConversation(id) && state.workspace?.workspace) {
      const workspace = state.workspace.workspace;
      workspace.notes = [result.note, ...(workspace.notes || [])];
      clearSentDraft(id, form, "bodyText", bodyText);
    }
    toast("Private note added.");
  });
}

async function submitReply(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const message = String(data.get("message") || "").trim();
  if (!message) return;
  const override = { reasonCategory: form.elements.reasonCategory.value, sourceDraftId: form.elements.sourceDraftId.value };
  const conversation = state.workspace?.workspace?.conversation || {};
  await mutateConversation(async id => {
    let result;
    if (conversation.channel === "chat") await client.sendChat(id, message, override);
    else if (conversation.channel === "email") {
      const outreachReplyMessageId = data.get("outreachReplyMessageId");
      const emailPayload = { message, bodyText: message, ...override };
      if (outreachReplyMessageId) emailPayload.outreachReplyMessageId = outreachReplyMessageId;
      result = await client.sendEmail(id, emailPayload);
    }
    else if (isSocialChannel(conversation.channel)) {
      await client.socialAction(id, "reply", { message, ...override,
        ...(data.get("replyMode") === "private" ? { private: true } : {}) });
    } else throw new AimsApiError("This channel does not expose a direct reply action.", { status: 409, code: "ui_reply_unsupported" });
    clearSentDraft(id, form, "message", message);
    form.elements.sourceDraftId.value = "";
    form.elements.reasonCategory.value = "unspecified";
    if (currentConversation(id)) {
      const request = conversationRequest;
      try {
        const fresh = await client.workspace(id);
        if (currentConversation(id) && request === conversationRequest) state.workspace = fresh;
      } catch { return toast("Reply accepted; refresh to load the latest conversation."); }
    }
    toast(result?.scheduled ? `Reply scheduled for ${formatDateTime(result.dueAt)}.` : "Reply accepted by AIMS.");
  });
}

async function fetchOperationalStatus() {
  const results = await Promise.allSettled([
    client.socialStatus(),
    client.providerHealth(),
    client.chatStatus(),
    client.emailStatus(),
  ]);
  if (results[0].status === "fulfilled") state.socialStatus = results[0].value;
  else state.socialStatus = null;
  if (results[1].status === "fulfilled") state.providerHealth = results[1].value;
  else if (results[1].reason?.payload?.health) state.providerHealth = { health: results[1].reason.payload.health };
  else state.providerHealth = null;
  if (results[2].status === "fulfilled") state.chatStatus = results[2].value;
  else state.chatStatus = null;
  if (results[3].status === "fulfilled") state.emailStatus = results[3].value;
  else state.emailStatus = null;
  state.monitoringUnavailable = results.some((result, index) => result.status === "rejected"
    && !(index === 1 && result.reason?.payload?.health));
  return results.filter((result, index) => result.status === "rejected" && !(index === 1 && result.reason?.payload?.health));
}

async function loadSocialStatus({ keepView = false } = {}) {
  try {
    const failures = await fetchOperationalStatus();
    if (failures.length) throw failures[0].reason;
    if (!keepView) state.view = "settings";
    render();
  } catch (error) { toast(error.message || "Social channel status could not be loaded.", "error"); }
}

async function reconcileSocial() {
  if (state.socialBusy) return;
  state.socialBusy = true; render();
  try {
    await client.reconcileSocialWebhooks();
    await loadSocialStatus({ keepView: true });
    toast("Facebook, Instagram and YouTube webhook families reconciled.");
  } catch (error) { toast(error.message || "Social webhooks could not be reconciled.", "error"); }
  finally { state.socialBusy = false; render(); }
}

async function pollSocial() {
  if (state.socialBusy) return;
  state.socialBusy = true; render();
  try {
    const result = await client.drainSocialPoll(10);
    await loadBootstrap();
    toast(`Social poll completed${result?.processedJobs !== undefined ? `: ${result.processedJobs} jobs` : ""}.`);
  } catch (error) { toast(error.message || "Social poll could not be completed.", "error"); }
  finally { state.socialBusy = false; render(); }
}

async function pollEmail() {
  if (state.socialBusy) return;
  state.socialBusy = true; render();
  try {
    const result = await client.drainEmailPoll(25);
    await loadBootstrap();
    toast(result?.skipped ? "Email poll skipped; check the worker window or lease." : `Info inbox poll completed: ${Number(result?.processed || 0)} messages.`);
  } catch (error) { toast(error.message || "Info inbox poll could not be completed.", "error"); }
  finally { state.socialBusy = false; render(); }
}

async function runSocialAction(button) {
  const action = button.dataset.socialAction;
  const body = action === "status" ? { status: button.dataset.socialStatus || "archived" } : {};
  body.reasonCategory = root.querySelector("#reply-form")?.elements.reasonCategory.value;
  try {
    await client.socialAction(state.selectedConversationId, action, body);
    toast(action === "read" ? "Provider conversation marked read." : "Provider conversation updated.");
    await openConversation(state.selectedConversationId);
  } catch (error) { toast(error.message || "Social action could not be completed.", "error"); }
}

async function requestSocialModeration(button) {
  const action = button.dataset.socialApproval;
  const body = { reasonCategory: root.querySelector("#reply-form")?.elements.reasonCategory.value };
  if (action === "moderate") body.moderationStatus = button.dataset.moderationStatus || "heldForReview";
  try {
    await client.requestSocialApproval(state.selectedConversationId, action, body);
    toast(`${titleCase(action)} action sent for approval.`);
    await openConversation(state.selectedConversationId);
  } catch (error) { toast(error.message || "Social approval could not be requested.", "error"); }
}

async function executeApprovedSocialModeration(button) {
  const approvalId = button.dataset.socialApprovedId;
  const approvals = state.workspace?.workspace?.ai?.approvals || [];
  const approval = approvals.find((item) => item.id === approvalId && item.status === "approved");
  if (!approval) return toast("Approved action could not be resolved.", "error");
  const metadata = approvalMetadata(approval);
  const idempotencyKey = String(metadata.idempotencyKey || "");
  if (!idempotencyKey) return toast("Approved action is missing its idempotency key.", "error");
  try {
    await client.socialAction(
      state.selectedConversationId,
      approval.action_type,
      { ...(metadata.actionBody || {}), approvalId: approval.id },
      { idempotencyKey },
    );
    toast(`${titleCase(approval.action_type || "Social")} action executed.`);
    await openConversation(state.selectedConversationId);
  } catch (error) { toast(error.message || "Approved social action could not be executed.", "error"); }
}

async function analyseConversation() {
  try {
    await client.analyse(state.selectedConversationId, { operation: "operator_refresh", scheduleFollowUp: true });
    toast("AIMS analysis started.");
  } catch (error) { toast(error.message || "Analysis could not be started.", "error"); }
}


async function decideApproval(approvalId, decision) {
  try {
    await client.decideApproval(approvalId, decision, "Decision recorded in AIMS UI");
    void loadOperatorEvidence();
    toast(`Approval ${decision === "approve" ? "granted" : "rejected"}.`);
    await openConversation(state.selectedConversationId);
  } catch (error) { toast(error.message || "Approval decision could not be recorded.", "error"); }
}

async function replayQuarantine(id) {
  if (state.quarantineBusy.has(id)) return;
  state.quarantineBusy.add(id);
  render();
  try {
    await client.replayQuarantine(id);
    toast("Action replay completed.");
  } catch (error) { toast(error.message || "Quarantine item could not be replayed.", "error"); }
  finally { state.quarantineBusy.delete(id); await loadQuarantine({ navigate: false }); }
}

async function closeQuarantine(id, action) {
  if (state.quarantineBusy.has(id)) return;
  const reason = globalThis.prompt?.(action === "dismiss"
    ? "Why is this action no longer needed? Any queued retry will be cancelled."
    : "How was this issue resolved? Any queued retry will be cancelled.");
  if (!reason?.trim()) return;
  state.quarantineBusy.add(id);
  render();
  try {
    if (action === "dismiss") await client.dismissQuarantine(id, reason.trim());
    else await client.resolveQuarantine(id, reason.trim());
    toast("Failure moved to history and queued retry cancelled where applicable.");
  } catch (error) { toast(error.message || "Failure could not be closed.", "error"); }
  finally { state.quarantineBusy.delete(id); await loadQuarantine({ navigate: false }); }
}

async function tidyQuarantine() {
  if (state.quarantineBusy.has("tidy")) return;
  state.quarantineBusy.add("tidy");
  render();
  try {
    const preview = (await client.tidyQuarantine(true)).result;
    const message = `Move ${preview.candidates} completed, cancelled or old orphaned failures to history and purge ${preview.purged.items} expired history records?`;
    if (!globalThis.confirm?.(`${message} Unresolved communications will be retained.`)) return;
    const result = (await client.tidyQuarantine(false)).result;
    toast(`Cleared ${result.cleared}; retained ${result.retained}; purged ${result.purged.items}.`);
  } catch (error) { toast(error.message || "Tidy-up could not be completed.", "error"); }
  finally { state.quarantineBusy.delete("tidy"); await loadQuarantine({ navigate: false }); }
}

async function openNotification(button) {
  const id = button.dataset.notificationId;
  acknowledgeCommsNotification(id);
  const conversationId = button.dataset.conversationId;
  try {
    await client.markNotification(id, "read");
    const notification = state.notifications.find((item) => item.id === id);
    if (notification) notification.status = "read";
  } catch (error) { toast(error?.message || "Notification could not be marked as read.", "error"); }
  if (conversationId) openConversation(conversationId);
  else if (state.notificationOpen) toggleNotifications();
}

function openCommands() {
  const dialog = document.getElementById("aims-commands");
  const input = dialog.querySelector("input");
  dialog.querySelector("datalist").innerHTML = [...navItems, ...inboxSubItems.slice(1)].map(([, label]) => `<option>${escapeHtml(label)}</option>`).join("");
  input.value = "";
  dialog.showModal();
  input.focus();
}
document.getElementById("aims-commands").addEventListener("submit", event => {
  const dialog = event.currentTarget;
  const match = [...navItems, ...inboxSubItems.slice(1)].find(([, label]) => label.toLowerCase() === dialog.querySelector("input").value.trim().toLowerCase());
  event.preventDefault();
  if (event.submitter?.value === "cancel") dialog.close();
  else if (match) { dialog.close(); navigate(match[0]); }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Tab" && state.sidebarOpen) {
    const drawer = root.querySelector("#aims-sidebar");
    const items = [...(drawer?.querySelectorAll('button:not([disabled]), a[href]') || [])].filter((item) =>
      item.getClientRects().length && getComputedStyle(item).visibility !== "hidden" && item.tabIndex >= 0);
    const first = items[0], last = items.at(-1);
    const escaped = !drawer?.contains(document.activeElement);
    if (items.length && (escaped || (event.shiftKey ? document.activeElement === first : document.activeElement === last))) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!document.querySelector("dialog[open]") && !state.sidebarOpen && !state.notificationOpen) openCommands();
  }
  if (event.key === "Escape" && state.notificationOpen) {
    event.preventDefault();
    toggleNotifications();
  } else if (event.key === "Escape" && state.sidebarOpen) {
    event.preventDefault();
    closeSidebar();
  }
});

// Poll only an established operator session, in either standalone or embedded mode.
root.addEventListener("click", event => {
  const button = event.target.closest("[data-notification-id]");
  if (button) void openNotification(button);
});
let notificationPollInFlight = false;
let notificationPollDenied = false;
async function pollCommsNotifications() {
  if (document.visibilityState === "hidden" || !state.bootstrap || state.loading || notificationPollInFlight || notificationPollDenied) return;
  notificationPollInFlight = true;
  try {
    const r = await client.notifications();
    if (Array.isArray(r.notifications)) {
      updateCommsNotifications(r.notifications);
      const list = root.querySelector(".notification-list");
      if (list && !list.contains(document.activeElement)) {
        const top = list.scrollTop;
        list.innerHTML = notificationRows();
        list.scrollTop = top;
        root.querySelector("#notification-panel-title + span").textContent = state.notifications.length + " recent";
      }
      const unread = state.notifications.filter(item => item.status !== "read").length;
      root.querySelectorAll('[aria-label="Notifications"] > span').forEach(badge => { badge.textContent = unread || ""; badge.hidden = !unread; });
    }
  } catch (error) {
    // Never continue polling after access is revoked or the session expires.
    if (error instanceof AimsApiError && (error.status === 401 || error.status === 403)) notificationPollDenied = true;
  } finally {
    notificationPollInFlight = false;
  }
}
setInterval(() => void pollCommsNotifications(), 15_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void pollCommsNotifications();
});
loadBootstrap();

