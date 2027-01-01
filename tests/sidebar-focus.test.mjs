import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Exercise the exact render capture/restore and Tab handler with inert
// DOM fixtures. No provider calls, browser dependency or credentials.
const app = readFileSync(new URL('../apps/console/app.js', import.meta.url), 'utf8')
const html = readFileSync(new URL('../apps/console/index.html', import.meta.url), 'utf8')
const capture = app.slice(app.indexOf('  const active = sameEntity'), app.indexOf('  renderedEntity = entity;'))
const restore = app.slice(app.indexOf('  const restoredFocus ='), app.indexOf('  if (sameView) window.scrollTo'))
const simulateRender = new Function('root', 'document', 'state', 'sameEntity', 'getComputedStyle', 'refresh',
  capture + '\nrefresh();\n' + restore)
const trapStart = app.indexOf('  if (event.key === "Tab" && state.sidebarOpen)')
const trapEnd = app.indexOf('  if ((event.metaKey || event.ctrlKey)', trapStart)
const simulateTab = new Function('root', 'document', 'state', 'getComputedStyle', 'event',
  app.slice(trapStart, trapEnd))
const openSource = app.slice(app.indexOf('function openSidebar()'), app.indexOf('function closeSidebar()'))
const simulateOpen = new Function('document', 'state', 'render', openSource + '\nopenSidebar();')
const closeSource = app.slice(app.indexOf('function closeSidebar()'), app.indexOf('function toggleNotifications('))
const simulateClose = new Function('document', 'state', 'render', closeSource + '\ncloseSidebar();')

function fixture() {
  const document = { activeElement: null, getElementById: id => Object.values(current).find(item => item.id === id) }
  const state = { sidebarOpen: false }
  function control(key, overrides = {}) {
    return {
      key, id: key === 'search' ? 'global-search' : key === 'scrim' ? '' : 'n-' + (key === 'menu' ? 'open' : key.replace('view:', '')),
      tabIndex: 0, visible: true,
      dataset: key.startsWith('view:') ? { view: key.slice(5) } : ['scrim', 'close'].includes(key) ? { action: 'close-sidebar' }
        : key === 'menu' ? { action: 'open-sidebar' } : {},
      getAttribute: name => name === 'href' && key === 'home' ? '/fixture-home' : null,
      getClientRects() { return this.visible ? [{}] : [] },
      focus() { document.activeElement = this },
      ...overrides,
    }
  }
  function makeControls() {
    return { scrim: control('scrim', { tabIndex: -1 }), close: control('close'),
      dashboard: control('view:dashboard'), settings: control('view:settings'), home: control('home'),
      hidden: control('view:hidden', { visible: false }), invisible: control('view:invisible', { visibility: 'hidden' }),
      negative: control('view:negative', { tabIndex: -1 }), disabled: control('view:disabled', { disabled: true }),
      menu: control('menu'), search: control('search') }
  }
  let current = makeControls()
  const root = {
    contains: item => Object.values(current).includes(item),
    querySelector: selector => {
      if (selector === '#n-open') return current.menu
      if (selector === '#n-close') return current.close
      if (selector === '[data-action="close-sidebar"]') return current.scrim
      if (selector === '#aims-sidebar') {
        const items = [current.close, current.dashboard, current.settings, current.hidden, current.invisible,
          current.negative, current.disabled, current.home]
        return { contains: item => items.includes(item), querySelectorAll: () => items.filter(item => !item.disabled) }
      }
      return null
    },
  }
  const getComputedStyle = item => ({ visibility: item.visibility || 'visible' })
  const refresh = () => {
    current = makeControls()
    document.activeElement = null
  }
  const render = () => simulateRender(root, document, state, true, getComputedStyle, refresh)
  function tab(shiftKey = false) {
    let prevented = false
    simulateTab(root, document, state, getComputedStyle, { key: 'Tab', shiftKey, preventDefault() { prevented = true } })
    return prevented
  }
  return { document, state, root, render, tab, current: () => current }
}

test('initial modal render focuses actual drawer Close, never duplicate-labelled scrim', () => {
  const f = fixture()
  f.current().menu.focus()
  simulateOpen(f.document, f.state, f.render)
  assert.equal(f.state.sidebarOpen, true)
  assert.equal(f.document.activeElement, f.current().close)
  assert.notEqual(f.document.activeElement, f.current().scrim)
})

test('background full renders preserve semantic close, navigation and home focus', () => {
  const f = fixture()
  f.state.sidebarOpen = true
  for (const key of ['close', 'dashboard', 'settings', 'home']) {
    const previous = f.current()[key]
    previous.focus()
    f.render()
    assert.notEqual(f.document.activeElement, previous)
    assert.equal(f.document.activeElement, f.current()[key])
  }
  f.current().scrim.focus()
  assert.equal(f.tab(), true)
  assert.equal(f.document.activeElement, f.current().close)
})

test('Tab and reverse Tab wrap only inside the current drawer; close restores trigger', () => {
  const f = fixture()
  f.state.sidebarOpen = true
  f.current().home.focus()
  assert.equal(f.tab(), true)
  assert.equal(f.document.activeElement, f.current().close)
  assert.equal(f.tab(true), true)
  assert.equal(f.document.activeElement, f.current().home)
  simulateClose(f.document, f.state, f.render)
  assert.equal(f.state.sidebarOpen, false)
  assert.equal(f.document.activeElement, f.current().menu)
  f.render()
  assert.equal(f.document.activeElement, f.current().menu)
  assert.equal(f.tab(), false)
})

test('background desktop render preserves main search focus without opening or trapping navigation', () => {
  const f = fixture()
  f.current().search.focus()
  f.render()
  assert.equal(f.state.sidebarOpen, false)
  assert.equal(f.document.activeElement, f.current().search)
  assert.equal(f.tab(), false)
  assert.equal(f.document.activeElement, f.current().search)
})


test('actual drawer templates expose stable unique IDs and leave scrim outside focus identity', () => {
  for (const id of ['n-close', 'n-open', 'n-inbox', 'n-home']) {
    assert.equal([...html.matchAll(new RegExp('id="' + id + '"', 'g'))].length, 1)
  }
  assert.match(html, /<button class="scrim"[^>]*tabindex="-1"/)
  assert.doesNotMatch(html, /<button class="scrim"[^>]*id="n-close"/)
  for (const name of ['sidebar-item', 'sidebar-subitem']) {
    const template = html.match(new RegExp('<template id="' + name + '">([\\s\\S]*?)</template>'))?.[1]
    assert.match(template || '', /data-view="\{\{1\}\}" id="n-\{\{1\}\}"/)
    assert.ok(app.includes('staticMarkup("' + name + '"'))
  }
  assert.match(app, /const focusId = active\?\.id;/)
})
