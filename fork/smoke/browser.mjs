// A throwaway browser with the built addon and its real sidebar. click and drag use the real mouse of $DISPLAY;
// fast and press send made-up events and work headless.
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const EXT_ID = '{3c078156-979c-498b-8990-85f7987dd929}'
export const sleep = ms => new Promise(r => setTimeout(r, ms))
const here = path.dirname(new URL(import.meta.url).pathname)

async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn().catch(() => false)
    if (v) return v
    await sleep(100)
  }
  throw new Error('timed out: ' + what)
}

const freePort = () =>
  new Promise(ok => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => ok(port))
    })
  })

function bidi(url) {
  const ws = new WebSocket(url)
  const waits = new Map()
  const logs = []
  let seq = 0
  ws.onmessage = e => {
    const m = JSON.parse(String(e.data))
    if (m.id === undefined) return m.method === 'log.entryAdded' && logs.push(m.params)
    const w = waits.get(m.id)
    waits.delete(m.id)
    if (m.type === 'error') w?.[1](new Error(m.error + ': ' + m.message))
    else w?.[0](m.result)
  }
  ws.onclose = () => waits.forEach(w => w[1](new Error('browser gone')))
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      const id = ++seq
      const timer = setTimeout(() => no(new Error('no answer: ' + method)), 60000)
      waits.set(id, [v => (clearTimeout(timer), ok(v)), v => (clearTimeout(timer), no(v))])
      ws.send(JSON.stringify({ id, method, params }))
    })
  return { opened: new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no))), send, logs, close: () => ws.close() }
}

/** opts: addon (folder), settings, css, extra xpi files, uuid, before(profile) */
export async function start(opts = {}) {
  const uuid = opts.uuid ?? '11111111-2222-3333-4444-555555555555'
  const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sb-smoke-'))
  const server = http.createServer((q, r) => {
    const name = decodeURIComponent(q.url.slice(1))
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    r.end(`<!doctype html><title>${name}</title>${name}`)
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  const page = name => `http://127.0.0.1:${server.address().port}/${encodeURIComponent(name)}`

  fs.mkdirSync(path.join(profile, 'extensions'))
  const xpi = path.join(profile, 'extensions', EXT_ID + '.xpi')
  spawnSync('zip', ['-qr', xpi, '.', '-x', '*__tests__*'], { cwd: opts.addon })
  fs.writeFileSync(path.join(profile, 'harness.html'), '<!doctype html><title>harness</title>')
  spawnSync('zip', ['-q', xpi, 'harness.html'], { cwd: profile })
  const uuids = { [EXT_ID]: uuid }
  for (const [id, file] of Object.entries(opts.xpis ?? {})) fs.copyFileSync(file, path.join(profile, 'extensions', id + '.xpi'))
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify(uuids),
    'extensions.webextensions.tabhide.enabled': true,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.shell.checkDefaultBrowser': false,
    'browser.tabs.warnOnClose': false,
    'extensions.autoDisableScopes': 0,
    'extensions.enabledScopes': 15,
    'extensions.update.enabled': false,
    'xpinstall.signatures.required': false,
    'browser.startup.page': 3,
    'browser.sessionstore.restore_on_demand': true,
    'browser.warnOnQuit': false,
    'browser.warnOnQuitShortcut': false,
    'media.volume_scale': '0.0',
    ...opts.prefs,
  }
  fs.writeFileSync(
    path.join(profile, 'user.js'),
    Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')
  )
  fs.writeFileSync(path.join(profile, 'extension-preferences.json'), JSON.stringify({ [EXT_ID]: { permissions: ['tabHide'], origins: [] } }))
  opts.before?.(profile)

  const port = await freePort()
  const wf = spawn(process.env.BROWSER_BIN || 'waterfox', [...(opts.headless ? ['--headless'] : []), '--no-remote', '--profile', profile, '--remote-debugging-port', String(port), '--remote-allow-system-access', '--width', '1900', '--height', '1160'], { stdio: 'ignore', detached: true })
  const stop = () => {
    try { process.kill(-wf.pid, 'SIGKILL') } catch {}
    server.close()
    for (let i = 0; i < 20; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break } catch { spawnSync('sleep', ['0.2']) }
    }
  }
  process.once('exit', stop)
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => process.exit(128))

  await until(() => new Promise((ok, no) => net.connect(port, '127.0.0.1', function () { this.end(); ok(true) }).on('error', no)), 'the browser to start', 60000)
  const b = bidi(`ws://127.0.0.1:${port}/session`)
  await b.opened
  await b.send('session.new', { capabilities: {} })
  await b.send('session.subscribe', { events: ['log.entryAdded'] })
  const ctx = (await b.send('browsingContext.create', { type: 'tab' })).context
  await b.send('browsingContext.navigate', { context: ctx, url: `moz-extension://${uuid}/harness.html`, wait: 'complete' })

  /** Runs in an extension page: sb is the sidebar's window, Tabs its state */
  const ev = async (body, arg) => {
    const res = await b.send('script.evaluate', {
      expression: `(async arg => { const sb = browser.extension.getViews({ type: 'sidebar' })[0]; const Tabs = sb?.getSideberyState?.().Tabs; ${body} })(${JSON.stringify(arg ?? null)}).then(v => JSON.stringify(v))`,
      target: { context: ctx },
      awaitPromise: true,
    })
    if (res.type === 'exception') throw new Error('in page: ' + res.exceptionDetails.text)
    return res.result?.value === undefined ? undefined : JSON.parse(res.result.value)
  }
  const chrome = async expression => {
    const tree = await b.send('browsingContext.getTree', { 'moz:scope': 'chrome' })
    const res = await b.send('script.evaluate', { expression, target: { context: tree.contexts[0].context }, awaitPromise: true })
    if (res.type === 'exception') throw new Error('in chrome: ' + res.exceptionDetails.text)
    return res.result?.value
  }
  const ready = () => until(() => ev(`return !!sb && sb.document.querySelectorAll('.Tab').length > 0`), 'the sidebar', 60000)
  await ready()
  const reload = async () => {
    await ev(`sb.location.reload()`)
    await sleep(1500)
    await ready()
    await sleep(500)
  }
  if (opts.settings) {
    await ev(`
      const cur = (await browser.storage.local.get('settings')).settings || {}
      await browser.storage.local.set({ settings: { ...cur, ...arg.settings }, sidebarCSS: arg.css || '' })
    `, { settings: opts.settings, css: opts.css })
    await reload()
  }
  return { ev, chrome, page, reload, stop, profile, logs: b.logs, uuid }
}

const x = (...args) => {
  const r = spawnSync('xdotool', args.map(String))
  if (r.status !== 0) throw new Error('xdotool ' + args.join(' ') + ': ' + r.stderr)
}

/** The sidebar under test with a layout, and what a user does to it */
export async function sidebar(br, layout) {
  const { ev, page } = br
  // tabs are named after their ids in the layout
  const made = await ev(`
    const made = []
    for (const [i, t] of arg.tabs.entries()) {
      const n = await browser.tabs.create({ url: arg.base + 'T' + t.id, title: 'T' + t.id, discarded: true, active: false })
      made.push(n.id)
    }
    for (const [i, t] of arg.tabs.entries()) if (t.pinned) await browser.tabs.update(made[i], { pinned: true })
    return made
  `, { tabs: layout, base: page('') })
  const ids = Object.fromEntries(layout.map((t, i) => [t.id, made[i]]))
  await sleep(1500)
  // the harness page itself: a pinned tab ahead of the layout
  await ev(`
    const me = await browser.tabs.getCurrent()
    await browser.tabs.update(me.id, { pinned: true })
    await browser.tabs.move(me.id, { index: 0 })
    const others = (await browser.tabs.query({ currentWindow: true })).filter(t => t.id !== me.id && !arg.includes(t.id))
    if (others.length) await browser.tabs.remove(others.map(t => t.id))
  `, made)
  await sleep(1000)
  await ev(`
    const panelId = sb.getSideberyState().Sidebar.activePanelId
    for (const t of arg.layout) {
      const { id, pinned, ...data } = t
      await browser.sessions.setTabValue(arg.ids[id], 'data', { folded: false, ...data, id: arg.ids[id], panelId, parentId: arg.ids[t.parentId] ?? -1 })
    }
    await browser.storage.local.set({ tabsDataCache: [] })
  `, { layout, ids })
  await br.reload()

  // What the sidebar asks of the browser and what the browser tells it. slow: every answer takes that long, as on
  // a busy machine
  const trace = (slow = 0) => ev(`
    const b = sb.browser.tabs, log = (sb.__log = []), t0 = sb.performance.now()
    const say = (...a) => { log.push(Math.round(sb.performance.now() - t0) + ' ' + a.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' ').slice(0, 150)); if (log.length > 400) log.shift() }
    for (const k of ['move', 'update']) {
      const was = b[k].bind(b)
      b[k] = async (...a) => {
        const quiet = k === 'update' && !('pinned' in a[1])
        if (!quiet) say('ask', k, ...a)
        sb.__open = (sb.__open ?? 0) + 1
        if (arg) await new sb.Promise(r => sb.setTimeout(r, arg / 2))
        try { return await was(...a) }
        catch (e) { say('FAILED', k, ...a, String(e)); throw e }
        finally { if (arg) await new sb.Promise(r => sb.setTimeout(r, arg / 2)); sb.__open--; if (!quiet) say('done', k, a[0]) }
      }
    }
    b.onMoved.addListener((id, i) => say('moved', id, i.fromIndex + '>' + i.toIndex))
    b.onUpdated.addListener((id, c) => say('pinned', id, c.pinned), { properties: ['pinned'] })
    return b.move.toString().length
  `, slow)
  const traced = n => ev(`return sb.__log.slice(-arg)`, n)

  /** Every difference between the sidebar's list, the browser and the rows on screen */
  const look = fs.readFileSync(path.join(here, 'look.js'), 'utf8')
  const state = () => ev(look)
  const settle = async (ms = 3000) => {
    const last = Date.now() + ms + 40000
    let s
    for (let end = Date.now() + ms; ; ) {
      s = await state()
      // on a busy machine the browser can owe its answer for seconds: the time counts from there
      if (await ev(`return sb.__open > 0`)) end = Date.now() + ms
      // a slowed browser takes its time over many tabs
      const more = process.env.SLOW && s.errs.some(e => e.includes('still marked')) ? 40000 : 0
      if (!s.errs.length || Date.now() > Math.min(end + more, last)) return s
      await sleep(250)
    }
  }

  /** The screen point of a row: a tab id, 'sN' for the head row on tab N, 'fN' for its fold arrow */
  const at = async (row, fy = 0.5, scroll = true) => {
    const p = await ev(`
      const doc = sb.document
      const kind = typeof arg.row === 'string' ? arg.row[0] : 't'
      const id = +String(arg.row).replace(/^\\D/, '')
      let el = kind === 's' ? doc.querySelector('.sep-row[data-dnd-id="' + id + '"], .TabSep[data-dnd-id="' + id + '"]') : doc.getElementById('tab' + id)
      if (kind === 'f') el = el?.querySelector('.exp')
      if (!el) return null
      if (arg.scroll) el.scrollIntoView({ block: 'nearest' })
      await new Promise(r => setTimeout(r, 60))
      const r = el.getBoundingClientRect()
      const x = r.x + r.width / 2, y = r.y + r.height * arg.fy
      return [Math.round(sb.mozInnerScreenX + x), Math.round(sb.mozInnerScreenY + y)]
    `, { row, fy, scroll })
    if (!p) throw new Error('no row ' + row)
    return p
  }
  const click = async (row, { button = 1, key, fy = 0.5 } = {}) => {
    const [px, py] = await at(row, fy)
    x('mousemove', px, py)
    await sleep(80)
    if (key) x('keydown', key)
    x('click', button)
    if (key) x('keyup', key)
    await sleep(250)
  }
  /** hold: work done while the button is still down, right before the drop */
  const drag = async (from, to, fy = 0.5, { button = 1, hold, after } = {}) => {
    const [ax, ay] = await at(from)
    // a target out of sight is reached by scrolling the list under the mouse, as a user cannot
    const [bx, by] = await at(to, fy)
    const [cx, cy] = await at(from, 0.5, false)
    x('mousemove', cx, cy)
    await sleep(120)
    x('mousedown', button)
    await sleep(120)
    const [dx, dy] = [bx, (await at(to, fy, false))[1]]
    for (let i = 1; i <= 8; i++) {
      x('mousemove', Math.round(cx + ((dx - cx) * i) / 8) + 2, Math.round(cy + ((dy - cy) * i) / 8))
      await sleep(45)
    }
    x('mousemove', dx + 1, (await at(to, fy, false))[1])
    await sleep(150)
    x('mousemove', dx, (await at(to, fy, false))[1])
    await sleep(150)
    await hold?.()
    x('mouseup', button)
    await after?.()
    await sleep(300)
    x('mousemove', 1200, 900)
  }
  /** The same without a mouse, some ten times faster: the sidebar's handlers get made-up events */
  const fast = (from, to, fy = 0.5, { ctrl = false } = {}) => ev(`
    const doc = sb.document
    const find = r => typeof r === 'string' ? doc.querySelector('.sep-row[data-dnd-id="' + r.slice(1) + '"], .TabSep[data-dnd-id="' + r.slice(1) + '"]') : doc.getElementById('tab' + r)
    const a = find(arg.from), b = find(arg.to)
    if (!a || !b) return 'no row'
    const dt = new sb.DataTransfer()
    const fire = (el, type, x, y) => el.dispatchEvent(new sb.DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: x, clientY: y, ctrlKey: arg.ctrl }))
    b.scrollIntoView({ block: 'nearest' })
    const ar = a.getBoundingClientRect()
    fire(a, 'dragstart', ar.x + ar.width / 2, ar.y + ar.height / 2)
    await new Promise(r => setTimeout(r, 40))
    const br = b.getBoundingClientRect()
    const x = br.x + br.width / 2, y = br.y + br.height * arg.fy
    const hit = doc.elementFromPoint(x, y)
    if (!hit) return 'nothing there'
    fire(hit, 'dragenter', x, y)
    fire(hit, 'dragover', x, y)
    await new Promise(r => setTimeout(r, 40))
    fire(hit, 'dragover', x, y)
    fire(hit, 'drop', x, y)
    fire(a, 'dragend', x, y)
    return 'ok'
  `, { from, to, fy, ctrl })
  const press = (row, init = {}) => ev(`
    const doc = sb.document
    const kind = typeof arg.row === 'string' ? arg.row[0] : 't', id = +String(arg.row).replace(/^\\D/, '')
    let el = kind === 's' ? doc.querySelector('.sep-row[data-dnd-id="' + id + '"], .TabSep[data-dnd-id="' + id + '"]') : doc.getElementById('tab' + id)
    if (kind === 'f') el = el?.querySelector('.exp')
    if (!el) return 'no row'
    const r = el.getBoundingClientRect()
    for (const type of ['mousedown', 'mouseup', ...(arg.init.button ? [] : ['click'])]) {
      el.dispatchEvent(new sb.MouseEvent(type, { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, ...arg.init }))
    }
    return 'ok'
  `, { row, init })
  const shot = file => spawnSync('import', ['-window', 'root', '-crop', '420x1200+0+0', file])
  return { ids, trace, traced, state, settle, at, click, drag, fast, press, shot, x }
}
