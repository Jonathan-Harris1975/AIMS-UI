import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const app = await readFile(new URL('../apps/console/app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../apps/console/styles.css', import.meta.url), 'utf8');
// Pure presentation helpers: exercise the actual source without booting the browser console.
const helpers = app.slice(app.indexOf('function signalLamp('), app.indexOf('function emptyState('));
const { signalLamp, notificationSignal, statusPill, priorityPill } = new Function(
  'escapeHtml', 'titleCase', helpers + '\nreturn { signalLamp, notificationSignal, statusPill, priorityPill };'
)(value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;'), String);
test('signal lamps have fixed lens order and no implied health for informational/unknown states', () => {
  for (const tone of ['red', 'amber', 'green', 'neutral', 'info', 'orange', 'purple', 'low', 'invalid']) {
    const html = signalLamp(tone);
    assert.match(html, /aria-hidden="true"/);
    assert.deepEqual([...html.matchAll(/data-lens="([^"]+)"/g)].map(x => x[1]), ['red','amber','green']);
    assert.equal([...html.matchAll(/data-active="true"/g)].length, ["red","amber","green"].includes(tone) ? 1 : 0);
  }
  assert.match(signalLamp('red'), /data-lens="red" data-active="true"/);
  assert.match(signalLamp('green'), /data-lens="green" data-active="true"/);
  assert.match(signalLamp('invalid'), /signal-neutral/);
});
test('notifications distinguish severity from operational success', () => {
  assert.deepEqual(notificationSignal('critical'), {tone:'red',label:'Critical'});
  assert.deepEqual(notificationSignal('warning'), {tone:'amber',label:'Warning'});
  assert.deepEqual(notificationSignal('info'), {tone:'info',label:'Information'});
  assert.deepEqual(notificationSignal('unexpected'), {tone:'neutral',label:'Unknown severity'});
});
test('monitoring snapshot cannot be presented as green verified health', () => {
  assert.match(app, /state\.monitoringUnavailable \|\| state\.error \? "amber" : "neutral"/);
  assert.match(html, /not verified channel health/);
  assert.match(app, /labelledSignal\("neutral",\s*!socialLoaded \? "Social configuration unknown"/);
  assert.match(css, /\.signal-lamp > span\[data-active="true"\]/);
});

test('routine notification severity remains accessible without a redundant visible label', async () => {
  const html = await readFile(new URL('../apps/console/index.html', import.meta.url), 'utf8');
  const template = html.match(/<template id="notice-row">([\s\S]*?)<\/template>/)[1];
  const { tone, label } = notificationSignal('critical');
  const render = new Function('document', helpers + '\nreturn staticMarkup;')({ getElementById: () => ({ innerHTML: template }) });
  const row = render('notice-row', 'critical', label, 'id', '', signalLamp(tone), 'Title', 'Body', 'Now');
  assert.match(row, /<span class="sr-only">Critical: <\/span>/);
  assert.match(row, /title="Critical"/);
  assert.match(row, /signal-lamp signal-red/);
});

test('monitoring state is visible and links to authoritative configuration', () => {
  assert.match(html, /<strong>Channel monitoring<\/strong><small>/);
  assert.match(html, /data-view="settings">Channel settings/);
  assert.match(css, /\.signal-green \{ color: var\(--aims-success\);/);
});

test('priority and conversation states have one visible caption and accessible context', () => {
  for (const [value, tone] of [['critical','red'], ['high','amber'], ['medium','amber'], ['low','neutral'], ['normal','info'], [null,'neutral']]) {
    const markup = priorityPill(value);
    assert.match(markup, new RegExp('signal-lamp signal-' + tone));
    assert.match(markup, /title="Priority: /);
    assert.match(markup, /<span class="sr-only">Priority: /);
    assert.match(markup, /<span class="indicator-caption" aria-hidden="true">/);
    assert.equal([...markup.matchAll(/data-active="true"/g)].length, ["red","amber","green"].includes(tone) ? 1 : 0);
  }
  for (const [value, tone] of [['open','info'], ['pending','amber'], ['blocked','red'], ['unknown','neutral'], ['queued','info'], ['snoozed','neutral'], ['resolved','green'], ['sent','green']]) {
    const markup = statusPill(value);
    assert.match(markup, new RegExp('signal-lamp signal-' + tone));
    assert.match(markup, /<span class="sr-only">Status: /);
    assert.match(markup, /<span class="indicator-caption" aria-hidden="true">/);
    assert.equal([...markup.matchAll(/data-active="true"/g)].length, ["red","amber","green"].includes(tone) ? 1 : 0);
  }
});

test('shared legend uses the exact same renderer on unified and social queues', () => {
  assert.match(app, /group\(\[\["critical", "Critical \/ urgent"\][\s\S]*prioritySignal\)/);
  assert.match(app, /group\(\[\["blocked", "Failed \/ blocked"\][\s\S]*statusSignal\)/);
  assert.equal((app.match(/indicatorKey\(\)/g) || []).length, 3);
  const template = html.match(/<template id="comms-indicator-key">([\s\S]*?)<\/template>/)[1];
  assert.doesNotMatch(template, /data-active=/);
  assert.match(template, /Unlit lenses are informational or unknown/);
});

test('console lenses are circular, bright and keep forced-colours support', () => {
  assert.match(css, /\.signal-lamp \{[\s\S]*?border-radius: 999px;/);
  assert.match(css, /\.signal-lamp > span \{[\s\S]*?border-radius: 50%;/);
  assert.match(css, /\.signal-lamp > span\[data-active="true"\] \{[^}]*box-shadow: 0 0 5px currentColor/);
  for (const [tone, colour] of [['red', '#ff5267'], ['amber', '#ffcf32'], ['green', '#36e78c']]) {
    assert.ok(css.includes('.signal-lamp.signal-' + tone + ' { color: ' + colour + '; }'));
  }
  assert.match(css, /@media \(forced-colors: active\) \{[\s\S]*?box-shadow: none/);
});
