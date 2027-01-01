import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('console preserves readable dark-theme interaction contrast', async () => {
  const tokens = await readFile(new URL('../packages/theme/tokens.css', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(tokens, /--aims-accent-ink: #03131f/)
  assert.match(tokens, /--aims-danger-strong: #be123c/)
  assert.match(styles, /\.button\.primary \{[^}]*color: var\(--aims-accent-ink\)/)
  assert.doesNotMatch(styles, /border-color: #(c9ebdc|f2ddb6|f2cbd1|d9d1ff|c5e8f8|d8e4ef)/)
})

test('console retains keyboard, touch and responsive queue affordances', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(app, /event\.preventDefault\(\); openConversation/)
  assert.match(styles, /\.queue-cards \{ display: none; \}/)
  assert.match(styles, /@media \(max-width: 640px\)[\s\S]*\.queue-cards \{ display: grid/)
  assert.match(styles, /@media \(pointer: coarse\)/)
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/)
})

test('console renders quarantine API fields and separates email worker scheduling from poll health', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  assert.match(app, /escapeHtml\(item\.action_type \|\| item\.source_type\)/)
  assert.match(app, /item\.error_message \|\| ""/)
  assert.match(app, /emailAccount\.workerRunning[\s\S]*?emailAccount\.workerStarted \? "Scheduled"/)
  assert.match(app, /emailPollState\.lastSuccessAt/)
})

test('CogniPal announces asynchronous state and loads its isolated production stylesheet', async () => {
  const widget = await readFile(new URL('../apps/widget/cognipal-widget.js', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/widget/cognipal-widget.css', import.meta.url), 'utf8')
  assert.match(widget, /role="log" aria-live="polite" aria-relevant="additions text"/)
  assert.match(widget, /class="cp-wake" role="status"/)
  assert.match(widget, /class="cp-typing" role="status" aria-label="CogniPal is thinking"/)
  assert.match(widget, /new URL\("\.\/cognipal-widget\.css", import\.meta\.url\)\.href/)
  assert.match(widget, /<link rel="stylesheet" href="\$\{escapeHtml\(STYLE_URL\)\}">/)
  assert.match(styles, /\.cp-send \{ width:44px; height:44px;/)
})


test('console exposes named navigation, search and overlay semantics', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.match(html, /href="#aims-main-content"/)
  assert.match(html, /aria-label="Search conversations"/)
  assert.match(app, /staticMarkup\("shell-search"/)
  assert.match(html, /<template id="notification-panel-template">\s*<aside[^>]*id="notification-panel" role="dialog"/)
  assert.match(app, /staticMarkup\("notification-panel-template"/)
  assert.match(app, /aria-current="page"/)
  assert.match(app, /aria-busy="true"/)
  assert.match(styles, /\.skip-link/)
  assert.match(styles, /height: 100dvh/)
})

test('console surfaces autonomous replies as read-only sent provenance rather than approvals', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  assert.match(app, /Sent automatically/)
  assert.match(app, /autonomous_reply_sent/)
  assert.match(app, /last_auto_sent_at/)
  assert.match(app, /Evidence-backed|Deterministic \/ conversational/)
})

test('Comms Hub uses mapped supplied attention sounds and keeps routine alerts silent', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const sounds = await readFile(new URL('../docs/NOTIFICATION_SOUNDS.md', import.meta.url), 'utf8')
  const contract = JSON.parse(await readFile(new URL('../.github/schemas/notification-event.schema.json', import.meta.url), 'utf8'))
  assert.match(app, /comms_2_review_required\.mp3/)
  assert.match(app, /comms_3_urgent\.mp3/)
  assert.match(app, /meta\.requires_action === true/)
  assert.match(app, /notifyHiveParent\(\{ type: "aims-comms-notification", id, category: event \}\)/)
  assert.match(app, /client\.notifications\(\)/)
  assert.match(app, /updateCommsNotifications\(r\.notifications\)/)
  assert.match(app, /aims-comms-audio-preferences-v1/)
  assert.match(sounds, /apps\/console\/audio\/comms\//)
  assert.ok(contract.required.includes('notification_id'))
  assert.ok(contract.required.includes('acknowledged_at'))
  assert.ok(contract.required.includes('resolved_at'))
})


test('operator overview shows actual attention items, not ordinary conversations', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  assert.match(app, /const urgent = state\.queue\s*\.filter\(\(row\) => !\["resolved", "archived"\]\.includes\(row\.operational_status\) && \(row\.response_overdue/)
  assert.match(app, /\["critical", "high"\]/)
  assert.match(app, /\["blocked", "quarantined", "escalated"\]/)
  assert.match(app, /No conversations need attention/)
  assert.match(app, /in the loaded queue/)
  assert.doesNotMatch(app, /Queue snapshot only · Provider health in Settings/)
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.match(html, /<template id="sidebar-identity">[\s\S]*?Protected gateway session only/)
  assert.match(app, /staticMarkup\("sidebar-identity"/)
  assert.doesNotMatch(app + html, /<strong>Connected<\/strong><small>Protected gateway<\/small>/)
})

test('manual mail inherits defined readable semantic text tokens', async () => {
  const tokens = await readFile(new URL('../packages/theme/tokens.css', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  for (const name of ['aims-text-secondary', 'aims-text-muted']) {
    assert.match(tokens, new RegExp(`--${name}: var\\(--aims-text-(soft|faint)\\)`))
    assert.match(styles, new RegExp(`var\\(--${name}\\)`))
  }
})


test('mobile KPI layouts retain a compact two-column grid even on narrow phones', async () => {
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(styles, /@media \(max-width: 480px\)[\s\S]*?\.summary-grid, \.metric-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/)
  assert.doesNotMatch(styles, /@media \(max-width: 360px\) \{\s*\.summary-grid, \.metric-grid \{ grid-template-columns: 1fr; \}/)
  assert.match(styles, /\.summary-card:nth-last-child\(-n\+2\) \{ border-bottom: 0; \}/)
})


test('operator overview does not claim healthy or empty state on failed refresh', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.match(html, /Queue refresh failed/)
  assert.match(app, /staticMarkup\("shell-snapshot-warning"/)
  assert.match(app, /Last loaded snapshot; refresh failed/)
  assert.match(app, /Attention status unavailable/)
  assert.match(app, /Some monitoring is unavailable/)
  assert.match(html, /data-view="settings">Channel settings/)
  assert.doesNotMatch(html.match(/<template id="dashboard-health">([\s\S]*?)<\/template>/)[1], /Social:|Mail:|Chat:/)
  assert.match(app, /!socialLoaded \? "Unknown"/)
  assert.match(app, /!emailLoaded \? "Unknown"/)
  assert.match(app, /!chatLoaded \? "Unknown"/)
  assert.match(styles, /\.dashboard-health/)
  assert.match(app, /else state\.providerHealth = null/)
  assert.match(styles, /\.snapshot-warning/)
  assert.match(styles, /\.dashboard-health/)
  assert.match(styles, /@media \(pointer: coarse\) \{ \.nav-subitem, \.quick-filter, \.button\.compact, \.text-button, \.back-button, input:not\(\[type=checkbox\]\), select \{ min-height:44px/)
})

test('embedded icon navigation retains accessible names on mobile', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  for (const name of ['embedded-nav-button', 'embedded-subnav-button']) {
    const template = html.match(new RegExp('<template id="' + name + '">([\\s\\S]*?)</template>'))?.[1]
    assert.match(template || '', /data-view="\{\{1\}\}" aria-label="\{\{2\}\}"/)
  }
  assert.match(app, /staticMarkup\("embedded-nav-button",[\s\S]{0,200}key, escapeHtml\(label\)/)
  assert.match(app, /staticMarkup\("embedded-subnav-button",[\s\S]{0,200}subKey, escapeHtml\(subLabel\)/)
  assert.match(html, /Ctrl \/ ⌘ K/)
})

test('mobile navigation isolates background and contains keyboard focus', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const css = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(app, /aria-modal="true"/)
  assert.match(app, /state\.sidebarOpen \? "inert"/)
  assert.match(app, /event\.key === "Tab" && state\.sidebarOpen/)
  assert.match(app, /focusAfterRender\("#aims-main-content"\)/)
  assert.match(css, /body\.aims-nav-open \{ overflow: hidden; \}/)
  assert.match(css, /\.sidebar \{ overflow-y: auto; overscroll-behavior: contain; \}/)
  assert.match(css, /\.manual-mail-row:focus-visible/)
})


test('status count badges and error toasts use semantic colours with WCAG AA normal-text contrast', async () => {
  const tokens = await readFile(new URL('../packages/theme/tokens.css', import.meta.url), 'utf8')
  const css = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  const hex = (name) => {
    const match = tokens.match(new RegExp('--' + name + ': (#[0-9a-f]{6});', 'i'))
    assert.ok(match, 'Missing brand token ' + name)
    return match[1]
  }
  const luminance = (value) => {
    const rgb = [1, 3, 5].map((start) => parseInt(value.slice(start, start + 2), 16) / 255)
      .map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
  }
  const contrast = (a, b) => {
    const values = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (values[0] + 0.05) / (values[1] + 0.05)
  }
  for (const [foreground, background] of [
    ['aims-text', 'aims-danger-strong'],
    ['aims-ink-inverse', 'aims-warning'],
    ['aims-text', 'aims-surface-overlay'],
    ['aims-accent-ink', 'aims-accent'],
    ['aims-text-faint', 'aims-surface-overlay'],
  ]) assert.ok(contrast(hex(foreground), hex(background)) >= 4.5, foreground + ' on ' + background + ' fails 4.5:1')
  for (const [selector, background, foreground] of [
    ['.nav-item b, .embedded-nav-item b', 'aims-warning', 'aims-ink-inverse'],
    ['.notification-button span, .embedded-notification-button span', 'aims-surface-overlay', 'aims-text'],
    ['.toast-error', 'aims-danger-strong', 'aims-text'],
  ]) {
    const start = css.indexOf(selector + ' {')
    assert.ok(start >= 0, 'Missing tested status selector ' + selector)
    const rule = css.slice(start, css.indexOf('}', start))
    assert.ok(rule.includes(`background: var(--${background})`))
    assert.ok(rule.includes(`color: var(--${foreground})`))
  }
})

test('mobile navigation recaptures keyboard focus after asynchronous re-render and ignores hidden controls', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  assert.match(app, /getComputedStyle\(item\)\.visibility !== "hidden"/)
  assert.match(app, /item\.tabIndex >= 0/)
  assert.match(app, /!drawer\?\.contains\(document\.activeElement\)/)
  assert.match(app, /escaped \|\| \(event\.shiftKey/)
})


test('all console semantic CSS tokens resolve and keyboard focus stays visible', async () => {
  const tokens = await readFile(new URL('../packages/theme/tokens.css', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  const defined = new Set([...(`${tokens}\n${styles}`).matchAll(/(--aims-[\w-]+)\s*:/g)].map(match => match[1]))
  for (const [, name] of styles.matchAll(/var\(\s*(--aims-[\w-]+)/g)) {
    assert.ok(defined.has(name), `Undefined console theme token: ${name}`)
  }
  assert.match(styles, /\.themed-select-option:focus-visible,[\s\S]*?outline: 2px solid var\(--aims-accent-strong\)/)
  assert.match(styles, /\.manual-mail-dialog\s*\{[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;[^}]*\}/)
  assert.match(styles, /@media \(max-width: 360px\)\s*\{[\s\S]*?\.summary-card strong\s*\{[^}]*overflow-wrap:\s*anywhere/)
})


test('embedded navigation keeps visible labels, scrolling and focus affordances on narrow screens', async () => {
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.doesNotMatch(styles, /\.embedded-nav-item span \{ display: none/)
  assert.match(styles, /\.embedded-nav-item span \{ display: inline/)
  assert.match(styles, /\.embedded-nav-item \{ min-height: 44px/)
  assert.match(styles, /\.embedded-nav-scroll, \.embedded-inbox-subnav-scroll \{ scrollbar-width: thin/)
  assert.match(styles, /\.embedded-notification-button:focus-visible \{ outline: 2px solid/)
})


test('workspace readiness follows bootstrap and notifications poll without overlap in both modes', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const handoff = app.slice(app.indexOf('try {\n  await acceptHiveHandoff()'), app.indexOf('const client ='))
  assert.doesNotMatch(handoff, /aims-comms-ready/)
  const bootstrap = app.slice(app.indexOf('async function loadBootstrap()'), app.indexOf('async function loadOutreach()'))
  assert.match(bootstrap, /render\(\);\s*if \(initialBootstrap\)/)
  assert.match(bootstrap, /state\.bootstrap && !state\.error/)
  assert.match(app, /notificationPollInFlight \|\| notificationPollDenied/)
  assert.match(app, /error\.status === 401 \|\| error\.status === 403/)
  assert.match(app, /setInterval\(\(\) => void pollCommsNotifications\(\), 15_000\)/)
  assert.doesNotMatch(app, /if \(config\.embedded\) setInterval/)
})


test('embedded communications uses the host shell without a second desktop sidebar', async () => {
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(styles, /\.layout\.embedded \{[^}]*display: block/)
  assert.match(styles, /\.layout\.embedded > \.sidebar,\s*\.layout\.embedded > \.scrim \{ display: none; \}/)
  assert.match(styles, /\.layout\.embedded > \.main \{[^}]*width: 100%/)
  assert.match(styles, /\.layout\.embedded \.embedded-nav-item\.active,[\s\S]*?border-bottom-color: var\(--aims-accent\)/)
})


test('all distinct navigation destinations use unique icon artwork', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const nav = app.slice(app.indexOf('const navItems = ['), app.indexOf('const inboxRouteViews'))
  const names = [...nav.matchAll(/icons\.(\w+)\]/g)].map(match => match[1])
  assert.equal(names.length, 14)
  assert.equal(new Set(names).size, names.length)
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  const artwork = names.map(name => {
    const start = html.indexOf('<svg data-icon="' + name + '"')
    assert.ok(start >= 0, 'missing SVG for ' + name)
    const end = html.indexOf('</svg>', start)
    assert.ok(end > start)
    return html.slice(start, end + 6).replace(/ data-icon="[^"]+"/, '')
  })
  assert.equal(new Set(artwork).size, artwork.length)
  assert.match(nav, /"outreach", "Outreach", icons\.outreach/)
  assert.match(nav, /"analytics", "Analytics", icons\.analytics/)
})


test('compact inbox preserves distinct indicators and avoids duplicate channel labels', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const css = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(app, /interactionLabel\(row\) !== channelLabel\(row.channel\)/)
  assert.match(app, /staticMarkup\("queue-card"/)
  assert.match(app, /priorityPill\(row\.priority_label\)[\s\S]*statusPill\(row\.operational_status\)/)
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.match(html, /<template id="queue-card">[\s\S]*class="queue-card-lamps"[\s\S]*\{\{5\}\}[\s\S]*\{\{6\}\}/)
  assert.match(html, /class="comms-indicator-key"/)
  assert.match(app, /staticMarkup\("comms-indicator-key"/)
  assert.match(app, /state.queueLoadedAt = new Date\(\).toISOString\(\)/)
  assert.match(css, /\.queue-card-lamps \{ display: grid/)
  assert.match(css, /\.quick-filter, \.filter-disclosure > summary \{ min-height: 44px/)
})


test('queue table row renders its complete accessible template contract', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  const source = app.slice(app.indexOf('function queueTable('), app.indexOf('function dashboardView()'))
  assert.match(source, /staticMarkup\("queue-table-row"/)
  const template = html.match(/<template id="queue-table-row">([\s\S]*?)<\/template>/)[1]
  assert.deepEqual([...new Set([...template.matchAll(/\{\{(\d+)\}\}/g)].map(([, slot]) => Number(slot)))].sort((a, b) => a - b),
    Array.from({ length: 17 }, (_, i) => i))
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char])
  const staticMarkup = (id, ...values) => id === 'queue-table-row'
    ? template.replace(/\{\{(\d+)\}\}/g, (_, slot) => values[Number(slot)] ?? '')
    : ''
  const render = new Function(
    'emptyState', 'staticMarkup', 'escapeHtml', 'channelLabel', 'formatRelativeTime',
    'interactionLabel', 'priorityPill', 'statusPill', 'secondsToAge', 'titleCase', 'icons',
    `return (${source})`,
  )(
    () => '', staticMarkup, escapeHtml, (value) => value, () => 'yesterday',
    () => 'reply', () => '<span>High priority</span>', () => '<span>Open status</span>',
    () => '100s', (value) => value[0].toUpperCase() + value.slice(1), { arrow: '<svg aria-hidden="true"></svg>' },
  )
  const rendered = render([{
    id: 'conversation-1', display_name: 'Pat <contact>', primary_email: '', channel: 'email',
    subject: 'Subject', summary_text: 'Summary <text>', last_auto_sent_at: '2026-12-14T10:00:00Z',
    priority_label: 'high', operational_status: 'open', response_overdue: true, age_seconds: 100,
    owner_type: 'automation', owner_id: null, risk_level: 'high', intent: 'sales',
  }], 1, true)
  assert.match(rendered, /aria-label="Open conversation with Pat &lt;contact&gt;"/)
  assert.match(rendered, /<small>Summary &lt;text&gt; · Sent automatically yesterday<\/small>/)
  assert.match(rendered, /High priority/)
  assert.match(rendered, /Open status/)
  assert.match(rendered, /class="age overdue">100s/)
  assert.match(rendered, /class="owner"><i>A<\/i>Automated/)
  assert.match(rendered, /class="ai-state risk-high">Sales/)
  assert.match(rendered, /class="row-arrow" data-conversation-id="conversation-1"/)
  assert.match(rendered, /<svg aria-hidden="true"><\/svg>/)
})

test('inert templates cannot shadow their own live rendered IDs', async () => {
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  for (const [, id, body] of html.matchAll(/<template id="([^"]+)">([\s\S]*?)<\/template>/g)) {
    assert.ok(![...body.matchAll(/\bid="([^"]+)"/g)].some(match => match[1] === id), id + ' shadows a live element')
  }
})

test('notification badges respect hidden state in standalone and embedded consoles', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  assert.match(styles, /\.notification-button span\[hidden\],\s*\.embedded-notification-button span\[hidden\]\s*\{\s*display:\s*none;\s*\}/)
  assert.match(app, /unread \? "" : "hidden",\s*unread \|\| ""/)
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.match(html, /<button class="embedded-notification-button"[^>]+>[\s\S]*?<span\s+data-slot-3=""\s*>\{\{4\}\}<\/span>/)
  assert.match(html, /<button class="icon-button notification-button"[^>]+>[\s\S]*?<span \{\{7\}\}>\{\{8\}\}<\/span>/)
  assert.match(app, /state.notificationOpen, icons.bell, unread \? "" : "hidden", unread \|\| ""/)
  assert.match(app, /badge\.hidden = !unread/)
})

test('embedded mobile navigation keeps icon buttons available instead of selectors', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const styles = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8')
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /embeddedViewSelect|data-embedded-view/)
  assert.doesNotMatch(html, /embedded-workspace-select|embedded-view-select/)
  assert.doesNotMatch(styles, /embedded-workspace-select/)
  assert.match(html, /<div class="embedded-nav-scroll">/)
  assert.match(html, /<div class="embedded-inbox-subnav-scroll">/)
  assert.match(styles, /\.embedded-nav-scroll, \.embedded-inbox-subnav-scroll \{ display: flex;/)
  assert.doesNotMatch(styles, /\.layout\.embedded \.embedded-nav-scroll,\s*\.layout\.embedded \.embedded-inbox-subnav-scroll\s*\{[^}]*display:\s*none/)
  assert.match(html, /<button class="embedded-notification-button"/)
})


test('intelligence digest client and view keep disabled, unavailable and measured states distinct', async () => {
  const api = await readFile(new URL('../packages/api-client/index.js', import.meta.url), 'utf8')
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8')
  assert.match(api, /intelligenceDigest\(query = \{\}\).*\/intelligence\/digest/)
  assert.match(html, /Capture is disabled\. Counts are unavailable, not zero\./)
  assert.match(html, /Unavailable from this AIMS backend version\./)
  assert.match(html, /Expired without signal/)
  assert.match(html, /id="intelligence-digest"/)
})


test('embedded navigation restores horizontal position and reveals the selected tab without scrolling the page', async () => {
  const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8')
  const source = app.slice(app.indexOf('function keepActiveTabVisible('), app.indexOf('function render()'))
  const reveal = new Function(source + '\nreturn keepActiveTabVisible')()
  for (const [left, right, expected] of [[20, 60, 30], [90, 140, 70], [-20, 20, 10]]) {
    const scroller = { scrollLeft: 0, querySelector: () => ({ getBoundingClientRect: () => ({ left, right }) }),
      getBoundingClientRect: () => ({ left: 0, right: 100 }) }
    reveal(scroller, 30)
    assert.equal(scroller.scrollLeft, expected)
  }
  assert.match(app, /root.querySelectorAll\(navSelector\)\.forEach\(\(scroller, i\) => keepActiveTabVisible\(scroller, navScroll\[i\]\)\)/)
  assert.doesNotMatch(source, /scrollIntoView|window\.scroll/)
})

test('shared headend design keeps tokens, control rhythm, focus and announcements consistent', async () => {
  const [doc, tokens, styles, html, app] = await Promise.all([
    'docs/HEADEND-DESIGN.md', 'packages/theme/tokens.css', 'apps/console/styles.css',
    'apps/console/index.html', 'apps/console/app.js',
  ].map(path => readFile(new URL('../' + path, import.meta.url), 'utf8')))
  for (const [key, value] of Object.entries({
    bg: '#061126', 'surface-raised': '#0a192d', 'surface-overlay': '#10223a', accent: '#24c8f0',
    text: '#eaf7ff', 'text-faint': '#a9c1d1', success: '#6ee7b7', warning: '#fcd34d', danger: '#fda4af',
  })) {
    assert.ok(doc.includes(value));
    assert.ok(tokens.includes(`--aims-${key}: ${value};`));
  }
  assert.match(tokens, /--aims-info: var\(--aims-text-faint\)/)
  assert.match(tokens, /--aims-font: ui-sans-serif, system-ui/)
  assert.match(tokens, /--aims-type-xs: 0\.75rem;[\s\S]*?--aims-type-sm: 0\.875rem;/)
  assert.match(tokens, /--aims-type-lg: 1\.25rem;/)
  assert.match(styles, /\.page-header h1 \{[^}]*font-size: var\(--aims-type-lg\)/)
  assert.match(styles, /\.embedded-nav-item svg, \.embedded-inbox-subnav-item svg \{ width: 16px; height: 16px;/)
  assert.match(styles, /\.signal-info, \.signal-neutral \{ color: var\(--aims-text-faint\)/)
  assert.doesNotMatch(styles, /\.pill-open[^}]*aims-success|\.pill-snoozed[^}]*aims-warning/)
  assert.match(styles, /a:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible,[^}]*outline: 2px solid var\(--aims-accent-strong\)/)
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?scroll-behavior: auto !important/)
  assert.match(html, /<div id="app" class="app-loading">\s*<div class="boot-card" role="status">/)
  assert.doesNotMatch(html, /<div id="app"[^>]*aria-live=/)
  assert.match(app, /class="loading-state" role="status">Loading mail…/)
  assert.match(app, /event\.metaKey \|\| event\.ctrlKey/)
  assert.match(app, /event\.key\.toLowerCase\(\) === "k"/)
  assert.match(doc, /320, 360, 768 and 1440 CSS pixels/)
})
