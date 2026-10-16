/**
 * Bootstrap Theme Builder — the web tool this repository ships.
 *
 * It imports the same resolver, the same routing table and the same Sass emitter the CLI
 * uses — `bstokens verify` proves that pipeline reproduces upstream byte for byte, so what
 * you see here and what you compile are the same thing by construction.
 */

import { ext, index, walk, childKeys, authoredValue } from '../tools/lib/tokens.mjs'
import { expandColorScales } from '../tools/lib/color-scale.mjs'
import { COMPONENTS } from '../tools/lib/sass-targets.mjs'
import { FILE_FOR_GROUP, GROUP_DESCRIPTIONS } from '../tools/lib/curation.mjs'
import {
  clone,
  withOverrides,
  withoutBrokenReferences,
  diffResolved,
  themeCss,
  SHIPPED_PREFIX,
  themeScss,
  themeJson,
  mapsTouched,
  createHue,
  createRole,
  validateNewName,
  pathsOfAddition,
  redeclaredNote
} from '../tools/lib/overrides.mjs'
import { sourceEdits } from '../tools/lib/source-value.mjs'
import { unresolvedReferences } from '../tools/lib/value.mjs'
import { projectFiles, PREFIX_PLUGIN_CALL } from '../tools/lib/project.mjs'
import {
  DIALS,
  PRESETS,
  HUES,
  NEUTRAL_CANDIDATES,
  availableHues,
  addedHues,
  hueOfRole,
  repointRole,
  repairContrast,
  sameHueCandidates,
  selectedOption
} from './easy.js'
import { OPTIONS, changedOptions, dropStaleOptions, optionByName } from '../tools/lib/config-surface.mjs'
import { importScss } from '../tools/lib/import-scss.mjs'
import { applyMigrations } from '../tools/lib/migrations.mjs'
import { upstreamFindings } from '../tools/lib/validate.mjs'
import { parseComputedColor, formatColor, hexToRgb, rgbToHex, contrastRatio, contrastGrade } from './color.js'
import { contrastPartner, apcaLc, apcaLevel } from '../tools/lib/contrast.mjs'
import { audit, reportFor, markdown as contrastReport } from '../tools/lib/report.mjs'
import {
  loadStore,
  saveStore,
  activeTheme,
  blankTheme,
  uniqueName,
  toFragment,
  fromFragment
} from './themes.js'

const MODE_KEY = 'bootstrap-tokens.chooser.mode'

const PRIMITIVE_ORDER = [
  'color',
  'color-tint',
  'color-shade',
  'color-mix',
  'spacing',
  'spacing-negative',
  'size',
  'radius',
  'border-width',
  'font-size',
  'line-height',
  'font-weight',
  'breakpoint',
  'container',
  'grid',
  'aspect-ratio',
  'position',
  'z-index',
  'opacity'
]

const SEMANTIC_ORDER = [
  'theme-color',
  'bg',
  'fg',
  'border',
  'type',
  'elevation',
  'shadow',
  'focus',
  'control',
  'motion',
  'decoration'
]

const LABELS = {
  'color-tint': 'Tint recipe',
  'color-shade': 'Shade recipe',
  'color-mix': 'Mixing inputs',
  'spacing-negative': 'Negative spacing',
  'theme-color': 'Theme colors',
  bg: 'Backgrounds',
  fg: 'Foregrounds',
  type: 'Typography',
  'z-index': 'Z-index',
  'font-size': 'Font sizes',
  'line-height': 'Line heights',
  'font-weight': 'Font weights'
}

const label = (id) => LABELS[id] ?? id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase())

const $ = (selector) => document.querySelector(selector)

const state = {
  baseTree: null,
  baseDoc: null,
  doc: null,
  meta: { bootstrap: 'unknown' },
  store: loadStore(),
  migrations: [],
  overrides: {},
  markup: loadMarkup(),
  findings: new Map(),
  vision: 'normal',
  mode: loadMode(),
  section: 'theme-color',
  // Side by side is the point on a wide screen; on a narrow one it halves an already small
  // preview, so start from the reader's own preference there.
  scheme: globalThis.innerWidth >= 1024
    ? 'split'
    : (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  query: '',
  scenario: 'components',
  compareScheme: 'light',
  exportTab: 'scss',
  previewReady: false,
  past: [],
  future: [],
  baseOptions: {},
  options: {}
}

/** Write the working state back into the active theme and persist the store. */
function save() {
  const theme = activeTheme(state.store)
  theme.overrides = state.overrides
  theme.options = state.options
  theme.updatedAt = new Date().toISOString()
  saveStore(state.store)
}

/** Make `theme` the one being edited. History does not survive the switch, by design. */
function openTheme(id) {
  const theme = state.store.themes.find((candidate) => candidate.id === id)
  if (!theme) return

  state.store.activeId = id
  ;({ overrides: state.overrides, options: state.options } = migrate(theme.overrides ?? {}, theme.options ?? {}))
  state.past.length = 0
  state.future.length = 0

  saveStore(state.store)
  recompute()
  render()
}

function addTheme(theme) {
  state.store.themes.push(theme)
  openTheme(theme.id)
}

/*
 * Pasted markup is stored per browser, not per theme.
 *
 * It is a description of *your page*, not of the theme — you want to see the same chunk of
 * your app under every theme you try, and duplicating it into each saved theme would mean
 * updating it in four places when your markup changes.
 */
const MARKUP_KEY = 'bstokens.markup'

function loadMarkup() {
  try {
    return localStorage.getItem(MARKUP_KEY) ?? ''
  } catch {
    return ''
  }
}

function saveMarkup(markup) {
  state.markup = markup
  try {
    if (markup) localStorage.setItem(MARKUP_KEY, markup)
    else localStorage.removeItem(MARKUP_KEY)
  } catch {
    /* a private window, or storage turned off — the preview still works this session */
  }
}

/** Simple is the default: most people want a theme, not a token browser. */
function loadMode() {
  try {
    return localStorage.getItem(MODE_KEY) === 'advanced' ? 'advanced' : 'simple'
  } catch {
    return 'simple'
  }
}

function setMode(mode) {
  state.mode = mode
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* ignore */
  }
  render()
}

/* ---------------------------------------------------------------- sections */

/**
 * Sixty components in one alphabetical list is a scan, not a menu. Grouping them the way
 * people think about interfaces means you can find "the thing I'm looking at" without
 * knowing its Bootstrap name.
 */
const COMPONENT_GROUPS = [
  { title: 'Forms', names: ['form-control', 'form-label', 'form-text', 'form-adorn', 'form-floating', 'check', 'radio', 'switch', 'range', 'input-group-addon', 'combobox-control', 'otp', 'strength'] },
  { title: 'Actions', names: ['btn', 'button-link', 'button-styled', 'btn-close', 'icon-link'] },
  { title: 'Navigation', names: ['nav', 'nav-tabs', 'nav-pills', 'nav-underline', 'tab-pane', 'navbar', 'navbar-dark', 'navbar-nav', 'breadcrumb', 'pagination', 'menu', 'stepper'] },
  { title: 'Feedback', names: ['alert', 'badge', 'chip', 'progress', 'spinner-border', 'spinner-grow', 'placeholder', 'placeholder-wave', 'toast', 'tooltip', 'popover'] },
  { title: 'Overlays', names: ['dialog', 'drawer', 'drawer-backdrop'] },
  { title: 'Content', names: ['card', 'list-group', 'accordion', 'table', 'blockquote', 'figure', 'thumbnail', 'prose', 'reboot-type', 'reboot-kbd', 'reboot-mark', 'avatar', 'carousel', 'datepicker', 'hover-lift', 'stretched-link'] }
]

function sections() {
  const groups = new Set(Object.keys(state.baseDoc.tree))
  const componentNames = new Set(COMPONENTS.map((c) => c.name))

  const primitive = PRIMITIVE_ORDER.filter((id) => groups.has(id))
  const semantic = SEMANTIC_ORDER.filter((id) => groups.has(id))

  const unlisted = [...groups].filter(
    (id) => !primitive.includes(id) && !semantic.includes(id) && !componentNames.has(id)
  )

  const grouped = COMPONENT_GROUPS.map((group) => ({
    title: group.title,
    items: group.names.filter((id) => groups.has(id)).map((id) => ({ id, label: id }))
  }))

  // Anything the grouping forgot still has to be reachable.
  const placed = new Set(COMPONENT_GROUPS.flatMap((group) => group.names))
  const rest = [...componentNames].filter((id) => groups.has(id) && !placed.has(id)).sort()
  if (rest.length > 0) grouped.push({ title: 'Other', items: rest.map((id) => ({ id, label: id })) })

  return [
    { title: 'Semantic', items: semantic.map((id) => ({ id, label: label(id) })) },
    { title: 'Primitive', items: [...primitive, ...unlisted].map((id) => ({ id, label: label(id) })) },
    ...grouped
  ]
}

/** The token paths a section shows, filtered by the search box. */
function pathsFor(sectionId) {
  const paths = []
  const group = state.doc.tree[sectionId]

  if (group) {
    for (const [suffix, token] of walk(group)) {
      if (ext(token).generated) continue
      paths.push(`${sectionId}.${suffix}`)
    }
  }

  if (!state.query) return paths
  const needle = state.query.toLowerCase()
  return paths.filter((path) => {
    const cssVar = ext(state.doc.tokens.get(path)).cssVar ?? ''
    return path.toLowerCase().includes(needle) || cssVar.toLowerCase().includes(needle)
  })
}

/** Sections that currently match the search, so the rail can narrow with the results. */
function searchMatches() {
  if (!state.query) return null
  const needle = state.query.toLowerCase()
  const counts = new Map()

  for (const [path, token] of walk(state.doc.tree)) {
    if (ext(token).generated) continue
    const cssVar = ext(token).cssVar ?? ''
    if (!path.toLowerCase().includes(needle) && !cssVar.toLowerCase().includes(needle)) continue
    const group = path.split('.')[0]
    counts.set(group, (counts.get(group) ?? 0) + 1)
  }
  return counts
}

/* ------------------------------------------------------------------ values */

/** The editable string for a token: the override if any, else its authored value. */
function editableValue(path, side = 'value') {
  const override = state.overrides[path]
  if (override && override[side] !== undefined && override[side] !== null) return override[side]

  return authoredValue(state.baseDoc.tokens.get(path), side)
}

const isChanged = (path) => Object.hasOwn(state.overrides, path)

/**
 * Run `render()` without losing where the panel was scrolled to.
 *
 * `renderSimple()` and `renderEditor()` rebuild their container by clearing it and appending
 * fresh children, which briefly leaves the scrolling ancestor with nothing to scroll — the
 * browser clamps its `scrollTop` to 0 right then, and nothing puts it back. That is invisible
 * for a click that intentionally shows new content (filtering a search), but for a value tweak
 * it means every dial or field edit yanks you back to the top of a long list. Switching section
 * needs the opposite treatment, see `revealEditorTop()`.
 * See https://github.com/twbs/bootstrap/discussions/42924#discussioncomment-18418198.
 *
 * Which element actually scrolls depends on viewport width: `.panel-body` itself above the
 * `64rem` breakpoint, but the whole document below it, where `.panel-body` switches to
 * `overflow: visible` so the controls scroll under the pinned preview (see app.css). Both are
 * saved and restored so the fix holds on either layout.
 */
function renderPreservingScroll() {
  const panelBody = $('.panel-body')
  const panelScrollTop = panelBody?.scrollTop
  const pageScrollTop = document.scrollingElement.scrollTop
  render()
  if (panelBody) panelBody.scrollTop = panelScrollTop
  document.scrollingElement.scrollTop = pageScrollTop
}

/**
 * Bring the top of the All tokens editor into view after switching section.
 *
 * On the wide layout the rail and the editor scroll together inside `.panel-body`, so reaching
 * a rail button low in the list leaves the panel scrolled well past where a short section ends:
 * the editor rendered, but entirely above the visible area, and the pane looked empty. On the
 * narrow layout the editor is stacked below the rail, so the same click leaves it below the
 * fold, under the pinned preview. The editor heading is left where it is when it already sits
 * in the upper half of what you can see, so a click near the editor does not move the rail.
 * Same two scrolling elements as `renderPreservingScroll()`.
 */
function revealEditorTop() {
  const panelBody = $('.panel-body')
  const panelScrolls = getComputedStyle(panelBody).overflowY !== 'visible'
  const scroller = panelScrolls ? panelBody : document.scrollingElement

  // What is visible: below the sticky search box on the wide layout, above the pinned preview
  // on the narrow one.
  const panelRect = panelBody.getBoundingClientRect()
  const visibleTop = panelScrolls ? panelRect.top + $('.rail-search').offsetHeight : 0
  const visibleBottom = panelScrolls ? panelRect.bottom : $('.preview').getBoundingClientRect().top

  const editorTop = $('.editor').getBoundingClientRect().top
  if (editorTop >= visibleTop && editorTop <= (visibleTop + visibleBottom) / 2) return
  scroller.scrollTop += editorTop - visibleTop
}

/**
 * Every mutation goes through here, so exploring is always reversible.
 *
 * A tool whose whole purpose is "try a value and see" needs undo more than it needs almost
 * anything else; without it the only way back is a destructive Reset, which makes people
 * stop experimenting.
 */
function mutate(change) {
  state.past.push(JSON.stringify({ overrides: state.overrides, options: state.options }))
  if (state.past.length > 100) state.past.shift()
  state.future.length = 0

  change()

  save()
  recompute()
  renderPreservingScroll()
}

const snapshot = () => JSON.stringify({ overrides: state.overrides, options: state.options })

function restore(json) {
  const { overrides, options } = JSON.parse(json)
  state.overrides = overrides ?? {}
  state.options = options ?? {}
  save()
  recompute()
  renderPreservingScroll()
}

function undo() {
  const previous = state.past.pop()
  if (previous === undefined) return
  state.future.push(snapshot())
  restore(previous)
}

function redo() {
  const next = state.future.pop()
  if (next === undefined) return
  state.past.push(snapshot())
  restore(next)
}

/** Record one edit without touching the DOM, so batches apply as a single update. */
function writeOverride(path, side, value) {
  const base = editableBase(path, side)
  const next = { ...(state.overrides[path] ?? {}) }

  if (value === base || value === undefined) delete next[side]
  else next[side] = value

  if (Object.keys(next).length === 0) delete state.overrides[path]
  else state.overrides[path] = next
}

function setOverride(path, side, value) {
  mutate(() => writeOverride(path, side, value))
}

/** Apply a `{ path: value | { value, dark } }` batch — how every Simple-mode dial writes. */
function applyValues(values, { focus = null } = {}) {
  mutate(() => {
    for (const [path, entry] of Object.entries(values)) {
      const override = typeof entry === 'string' ? { value: entry } : entry

      // A creation has to be recorded before its value, or `writeOverride` sees a token
      // that does not exist, finds no default to compare against, and drops the payload.
      if (override.create) {
        state.overrides[path] = { ...(state.overrides[path] ?? {}), create: override.create }
      }

      if ('value' in override) writeOverride(path, 'value', override.value)
      if ('dark' in override) writeOverride(path, 'dark', override.dark)
    }
  })
  if (focus) postToPreview({ focus })
}

function editableBase(path, side) {
  return authoredValue(state.baseDoc.tokens.get(path), side)
}

function clearOverride(path) {
  mutate(() => {
    delete state.overrides[path]
  })
}

/* ----------------------------------------------------------------- probing */

let probe = null

/**
 * The probe lives inside the preview document on purpose. A token value like
 * `var(--theme-bg-subtle, var(--bg-1))` or `color-mix(in oklch, var(--blue-500) 50%, …)`
 * only means something where Bootstrap's custom properties exist, so the swatch asks the
 * previewed page what the value resolves to rather than trying to compute it here.
 */
function ensureProbe() {
  const document_ = $('#preview').contentDocument
  if (!document_?.body) return null
  if (probe?.ownerDocument === document_ && probe.isConnected) return probe

  probe = document_.createElement('span')
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
  document_.body.append(probe)
  return probe
}

/** Ask the browser what a CSS color actually resolves to. */
function resolveColor(css, scheme) {
  if (!css) return null
  const element = ensureProbe()
  if (!element) return null

  try {
    element.style.colorScheme = scheme
    element.style.color = ''
    element.style.color = css
    if (!element.style.color) return null
    return parseComputedColor(element.ownerDocument.defaultView.getComputedStyle(element).color)
  } catch {
    return null
  }
}

/* --------------------------------------------------------------- rendering */

function renderRail() {
  const matches = searchMatches()
  const rail = $('#rail')
  rail.textContent = ''

  for (const group of sections()) {
    const items = group.items.filter((item) => !matches || matches.has(item.id))
    if (items.length === 0) continue

    const heading = document.createElement('div')
    heading.className = 'rail-group'
    heading.textContent = group.title
    rail.append(heading)

    for (const item of items) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'rail-item'
      button.setAttribute('aria-current', String(item.id === state.section))

      const name = document.createElement('span')
      name.textContent = item.label

      const count = document.createElement('span')
      count.className = 'count'
      if (matches?.has(item.id)) count.textContent = String(matches.get(item.id))
      else if (changedIn(item.id) > 0) {
        count.className = 'count dot'
        count.textContent = `${changedIn(item.id)} ●`
      }

      button.append(name, count)
      button.addEventListener('click', () => {
        state.section = item.id
        renderPreservingScroll()
        revealEditorTop()
      })
      rail.append(button)
    }
  }
}

function changedIn(sectionId) {
  return Object.keys(state.overrides).filter((path) => path.split('.')[0] === sectionId).length
}

/*
 * Components whose markup is produced by a third-party library at runtime, so there is no
 * static DOM to put in the sample. Vendoring the library would add a runtime dependency for
 * a couple of components, and a hand-written copy of its DOM would rot, so the panel says
 * why instead of looking like an oversight.
 */
const THIRD_PARTY_MARKUP = new Set(['calendar', 'datepicker'])

/**
 * Whether the sample actually renders a component, asked of the preview rather than kept in
 * a list here.
 *
 * A hand-maintained list would go stale the first time the sample changed, and the failure
 * mode is the one this is meant to prevent: the panel claiming something is visible when it
 * is not. Forty of sixty-two components had no markup at all, so editing their tokens
 * changed nothing on screen and the tool said nothing about it.
 */
function isPreviewed(component) {
  // Only the component gallery claims to render everything; the page and states scenarios
  // are deliberately partial, so the warning would be noise there.
  if (state.scenario !== 'components') return true

  const document_ = $('#preview').contentDocument
  if (!document_) return true

  const selector = component.selector.split(',')[0].trim()
  try {
    return Boolean(document_.querySelector(selector))
  } catch {
    return true
  }
}

function renderEditor() {
  const paths = pathsFor(state.section)
  const component = COMPONENTS.find((c) => c.name === state.section)

  $('#section-title').textContent = label(state.section)

  const note = $('#section-note')
  note.textContent = component
    ? `Emitted on ${component.selector} · ${component.sassMap}`
    : (GROUP_DESCRIPTIONS[state.section] ?? '')

  /*
   * Two different disappointments, and telling them apart matters.
   *
   * A component the sample does not draw still exports and still works in your project. A
   * map Bootstrap defines and never `@include`s does not: the export is written, Sass
   * accepts it, and nothing happens anywhere. Saying "they still export" about the second
   * would be true and useless — the value never reaches CSS. See issue #16.
   */
  const warning = $('#section-warning')
  const problem = component?.inert
    ? `Bootstrap defines ${component.sassMap} and never uses it, so changes here have no effect — not in the preview, and not in your project either. That is a bug in Bootstrap, not a limitation of this tool.`
    : component && !isPreviewed(component)
      ? THIRD_PARTY_MARKUP.has(component.name)
        ? `${component.selector} is markup that vanilla-calendar renders at runtime, so the sample has no static copy of it and changes here will not show in the preview. They still export.`
        : `The sample does not render ${component.selector}, so changes here will not show in the preview. They still export.`
      : null

  warning.hidden = !problem
  if (problem) warning.textContent = problem

  const editor = $('#editor')
  editor.textContent = ''

  if (paths.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'empty'

    if (state.query) {
      // A filtered empty state names the query and offers the way out of it.
      empty.append(`No tokens match “${state.query}” in ${label(state.section)}. `)

      const clear = document.createElement('button')
      clear.type = 'button'
      clear.className = 'link-button'
      clear.textContent = 'Clear search'
      clear.addEventListener('click', () => {
        state.query = ''
        $('#search').value = ''
        render()
      })
      empty.append(clear)
    } else {
      empty.textContent = 'No editable tokens in this group.'
    }

    editor.append(empty)
    return
  }

  const fragment = document.createDocumentFragment()
  for (const path of paths) fragment.append(renderToken(path))
  editor.append(fragment)
}

function renderToken(path) {
  const token = state.doc.tokens.get(path)
  const meta = ext(token)

  const row = document.createElement('div')
  row.className = `token${isChanged(path) ? ' is-changed' : ''}`

  const name = document.createElement('div')
  name.className = 'token-name'
  name.translate = false

  const code = document.createElement('code')
  code.textContent = path
  name.append(code)

  if (meta.cssVar) {
    const cssVar = document.createElement('span')
    cssVar.className = 'cssvar'
    cssVar.textContent = meta.cssVar
    name.append(cssVar)
  }

  if (token.$description) {
    const description = document.createElement('span')
    description.className = 'desc'
    description.textContent = token.$description
    name.append(description)
  }

  const controls = document.createElement('div')
  controls.className = 'token-controls'

  if (meta.readonly) {
    const note = document.createElement('span')
    note.className = 'readonly-note'
    note.textContent = meta.readonly
    controls.append(note)
  } else {
    const hasDark = Boolean(ext(state.baseDoc.tokens.get(path)).dark) || Boolean(state.overrides[path]?.dark)
    controls.append(renderField(path, 'value', hasDark ? 'light' : '', token))
    if (hasDark) controls.append(renderField(path, 'dark', 'dark', token))
  }

  const finding = state.findings.get(path)
  if (finding) {
    const note = document.createElement('p')
    note.className = 'token-finding'
    note.textContent = `Bootstrap drops this value: ${finding[0]} Editing it changes nothing, here or in your project.`
    controls.append(note)
  }

  // An edit that reaches plain `.btn` and not `.btn-solid` looks broken unless it says so.
  // custom.scss behaves the same, so this explains the result rather than warning about it.
  const variants = isChanged(path) ? redeclaredNote(token, path) : null
  if (variants) {
    const note = document.createElement('p')
    note.className = 'token-variants'
    note.textContent = variants
    controls.append(note)
  }

  if (isChanged(path)) {
    const reset = document.createElement('button')
    reset.type = 'button'
    reset.className = 'token-reset'
    reset.textContent = 'Reset to default'
    reset.addEventListener('click', () => {
      clearOverride(path)
    })
    controls.append(reset)
  }

  row.append(name, controls)
  return row
}

function renderField(path, side, modeLabel, token) {
  const field = document.createElement('div')
  field.className = 'field'

  if (modeLabel) {
    const mode = document.createElement('span')
    mode.className = 'mode'
    mode.textContent = modeLabel
    field.append(mode)
  }

  const isColor = token.$type === 'color'
  const resolved = isColor ? resolvedSide(path, side) : null
  const rgb = isColor ? resolveColor(resolved, side === 'dark' ? 'dark' : 'light') : null

  if (isColor) {
    const swatch = document.createElement('span')
    swatch.className = 'swatch'
    swatch.title = resolved ?? ''
    const inner = document.createElement('span')
    inner.style.background = rgb ? rgbToHex(rgb) : 'transparent'
    swatch.append(inner)
    field.append(swatch)
  }

  const input = document.createElement('input')
  input.type = 'text'
  input.spellcheck = false
  input.value = editableValue(path, side)
  input.setAttribute('aria-label', `${path} ${side === 'dark' ? 'dark value' : 'value'}`)

  const error = document.createElement('p')
  error.className = 'field-error'
  error.hidden = true

  const flagMissing = (missing) => {
    input.setAttribute('aria-invalid', 'true')
    error.textContent = `References a token that doesn't exist: ${missing.map((ref) => `{${ref}}`).join(', ')}`
    error.hidden = false
  }

  const missing = unresolvedReferences(input.value, state.doc.tokens)
  if (missing.length > 0) flagMissing(missing)

  input.addEventListener('change', () => {
    const value = input.value.trim()
    const missing = unresolvedReferences(value, state.doc.tokens)
    if (missing.length > 0) {
      flagMissing(missing)
      return
    }
    input.removeAttribute('aria-invalid')
    error.hidden = true
    setOverride(path, side, value)
  })
  field.append(input)

  // A native picker only makes sense when the authored value is a literal color; a token
  // that aliases another one should keep its alias rather than being flattened to a swatch.
  if (isColor && rgb && isLiteralColor(input.value)) {
    const picker = document.createElement('input')
    picker.type = 'color'
    picker.value = rgbToHex(rgb)
    picker.setAttribute('aria-label', `${path} color picker`)
    picker.addEventListener('input', () => {
      setOverride(path, side, formatColor(hexToRgb(picker.value), input.value))
    })
    field.append(picker)
  }

  const contrast = isColor ? renderContrast(path, side) : null
  if (contrast) field.append(contrast)

  field.append(error)

  return field
}

function renderContrast(path, side) {
  const pair = contrastPartner(path)
  if (!pair || !state.doc.tokens.has(pair.partner)) return null

  const scheme = side === 'dark' ? 'dark' : 'light'
  const foreground = resolveColor(resolvedSide(path, side), scheme)
  const background = resolveColor(resolvedSide(pair.partner, side), scheme)
  if (!foreground || !background) return null

  const ratio = contrastRatio(foreground, background)
  const grade = contrastGrade(ratio)

  const badge = document.createElement('span')
  badge.className = `contrast${grade.ok === true ? ' is-pass' : grade.ok === false ? ' is-fail' : ' is-warn'}`
  badge.textContent = `${ratio.toFixed(1)}:1 ${grade.level}`

  // The badge shows WCAG because that is the number conformance is measured against; APCA
  // goes in the tooltip because it is the one that will tell you a pair WCAG calls "AA" is
  // still too weak for body text, and the two disagree often enough to be worth having.
  const lc = apcaLc(foreground, background)
  badge.title =
    `${path} ${pair.label} (${pair.partner}), ${scheme} scheme\n` +
    `WCAG 2: ${ratio.toFixed(2)}:1 ${grade.level}\n` +
    `APCA: Lc ${lc.toFixed(0)} — ${apcaLevel(lc).use}`
  return badge
}

const isLiteralColor = (value) => /^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/i.test(String(value).trim())

function resolvedSide(path, side, doc = state.doc) {
  try {
    const full = doc.cssValueOf(path)
    const pair = /^light-dark\((.*)\)$/s.exec(full)
    if (!pair) return full
    const split = splitTop(pair[1])
    return side === 'dark' ? split[1] : split[0]
  } catch {
    return null
  }
}

/** The WCAG ratio of a pair on one side, or null when either end does not resolve to a color. */
function ratioFor(path, partnerPath, side, doc = state.doc) {
  const scheme = side === 'dark' ? 'dark' : 'light'
  const foreground = resolveColor(resolvedSide(path, side, doc), scheme)
  const background = resolveColor(resolvedSide(partnerPath, side, doc), scheme)
  return foreground && background ? contrastRatio(foreground, background) : null
}

function splitTop(value) {
  let depth = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++
    else if (value[i] === ')') depth--
    else if (value[i] === ',' && depth === 0) return [value.slice(0, i).trim(), value.slice(i + 1).trim()]
  }
  return [value, value]
}

/* ------------------------------------------------------------- simple mode */

const read = (path, side = 'value') => editableValue(path, side)

/** Which color schemes the panel should report on, following the preview. */
const shownSchemes = () =>
  state.scheme === 'split' ? ['light', 'dark'] : [state.scheme === 'compare' ? state.compareScheme : state.scheme]

/** The token paths every dial owns, so we can tell "edited elsewhere" from "edited here". */
function dialTokens() {
  const paths = new Set()
  for (const dial of DIALS) {
    if (dial.kind === 'choice') {
      for (const option of dial.options) for (const path of Object.keys(option.values)) paths.add(path)
      continue
    }
    for (const key of ['base', 'fg', 'fg-emphasis', 'bg', 'bg-subtle', 'bg-muted', 'border', 'focus-ring', 'contrast']) {
      paths.add(`theme-color.${dial.role}.${key}`)
    }
    // The contrast repair can point links at primary's text color; a preset owns that too.
    if (dial.role === 'primary') paths.add('type.link.color')
    const hue = hueOfRole(state.doc, dial.role, read)
    if (hue) paths.add(`color.${hue}.base`)
  }
  return paths
}

/** Resolve a hue's 500 step to an actual color, for swatches and contrast decisions. */
function hueColor(hue, scheme = 'light') {
  try {
    return resolveColor(state.doc.cssValueOf(`color.${hue}.500`), scheme)
  } catch {
    return null
  }
}

/**
 * Pick the text color that sits on a role's fill. White on yellow is the default a naive
 * substitution would produce, and it is unreadable — so choose by measured contrast.
 */
function contrastTokenFor(hue) {
  const fill = hueColor(hue)
  if (!fill) return '{color.white}'

  const onWhite = contrastRatio(fill, [255, 255, 255])
  const dark = resolveColor(state.doc.cssValueOf('color.gray.900'), 'light') ?? [17, 17, 17]
  return onWhite >= contrastRatio(fill, dark) ? '{color.white}' : '{color.gray.900}'
}

function renderSimple() {
  const container = $('#simple')
  container.textContent = ''

  const intro = renderIntro()
  if (intro) container.append(intro)

  container.append(renderPresets())

  let section = null
  for (const dial of DIALS) {
    if (dial.section !== section) {
      section = dial.section
      const heading = document.createElement('h3')
      heading.className = 'dial-section'
      heading.textContent = section
      container.append(heading)
    }
    container.append(dial.kind === 'hue' ? renderHueDial(dial) : renderChoiceDial(dial))
  }

  container.append(renderOptions())
  container.append(renderSimpleFooter())
}

/** Whether an option has been moved away from Bootstrap's default. */
const optionValue = (name) => state.options[name]?.value ?? state.baseOptions[name]?.value

function setOption(name, value) {
  mutate(() => {
    if (value === state.baseOptions[name]?.value) delete state.options[name]
    else state.options[name] = { ...state.baseOptions[name], value }
  })
}

/**
 * Build options change *what CSS Bootstrap generates*, not what values it holds — so unlike
 * every other control here, they cannot be shown in the preview. Overriding custom
 * properties cannot un-write a `border-radius` declaration that was never emitted. Saying so
 * is better than a switch that appears to do nothing.
 */
function renderOptions() {
  const section = document.createElement('div')
  section.className = 'options'

  const heading = document.createElement('h3')
  heading.className = 'dial-section'
  heading.textContent = 'Build options'
  section.append(heading)

  const note = document.createElement('p')
  note.className = 'options-note'
  note.textContent =
    'These change which CSS Bootstrap generates, so the preview cannot show them — they appear in the export. Turning one off also makes the stylesheet smaller.'
  section.append(note)

  let group = null
  for (const option of OPTIONS) {
    if (!state.baseOptions[option.name]) continue

    if (option.group !== group) {
      group = option.group
      const label = document.createElement('p')
      label.className = 'options-group'
      label.textContent = group
      section.append(label)
    }

    section.append(option.kind === 'flag' ? renderFlag(option) : renderOptionValue(option))
  }

  return section
}

function renderFlag(option) {
  const row = document.createElement('label')
  row.className = 'option-row'

  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = optionValue(option.name) === 'true'
  input.addEventListener('change', () => setOption(option.name, String(input.checked)))

  const text = document.createElement('span')
  const name = document.createElement('code')
  name.textContent = option.name
  name.translate = false
  const help = document.createElement('span')
  help.className = 'option-help'
  help.textContent = option.describe
  text.append(name, help)

  row.append(input, text)
  if (state.options[option.name]) row.classList.add('is-changed')
  return row
}

function renderOptionValue(option) {
  const row = document.createElement('div')
  row.className = 'option-row option-row-value'
  if (state.options[option.name]) row.classList.add('is-changed')

  const text = document.createElement('span')
  const name = document.createElement('code')
  name.textContent = option.name
  name.translate = false
  const help = document.createElement('span')
  help.className = 'option-help'
  help.textContent = option.describe
  text.append(name, help)

  const control =
    option.kind === 'choice'
      ? Object.assign(document.createElement('select'), {})
      : Object.assign(document.createElement('input'), { type: 'text', spellcheck: false })

  if (option.kind === 'choice') {
    for (const choice of option.choices) {
      const item = document.createElement('option')
      item.value = choice
      item.textContent = choice.replace(/"/g, '')
      control.append(item)
    }
    control.value = optionValue(option.name)
    control.addEventListener('change', () => setOption(option.name, control.value))
  } else {
    control.value = optionValue(option.name)
    control.addEventListener('change', () => setOption(option.name, control.value.trim()))
  }

  control.setAttribute('aria-label', option.name)
  row.append(text, control)
  return row
}

const INTRO_KEY = 'bootstrap-tokens.chooser.intro'

/**
 * What this is, once, for someone who has just arrived.
 *
 * Eight dials and a preview explain themselves eventually, but not what the thing *produces*
 * — and the export is the whole point. Three sentences, dismissed forever on the first
 * click, rather than a tour nobody finishes.
 */
function renderIntro() {
  let seen = false
  try {
    seen = localStorage.getItem(INTRO_KEY) === 'seen'
  } catch {
    seen = false
  }
  if (seen) return null

  const card = document.createElement('section')
  card.className = 'intro'

  const heading = document.createElement('h3')
  heading.textContent = 'Design a Bootstrap theme'

  const body = document.createElement('p')
  body.textContent =
    'Change anything below and the preview re-themes as you go. When it looks right, Export gives you a custom.scss carrying only what you changed — or a whole project ready to compile.'

  const actions = document.createElement('div')
  actions.className = 'intro-actions'

  const surprise = document.createElement('button')
  surprise.type = 'button'
  surprise.className = 'button button-primary'
  surprise.textContent = 'Surprise me'
  surprise.addEventListener('click', () => applyRandomTheme())

  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.className = 'button'
  dismiss.textContent = 'Got it'
  dismiss.addEventListener('click', () => {
    try {
      localStorage.setItem(INTRO_KEY, 'seen')
    } catch {
      /* ignore */
    }
    card.remove()
  })

  actions.append(surprise, dismiss)
  card.append(heading, body, actions)
  return card
}

const pick = (list) => list[Math.floor(Math.random() * list.length)]

/**
 * A coherent theme, not a random one.
 *
 * Rolling every dial independently produces noise. This picks a brand hue, an accent a fixed
 * distance around the wheel from it so the two relate, and one shape idea applied
 * consistently — then repairs any contrast the combination broke, so "surprise me" cannot
 * hand back something unreadable.
 */
function applyRandomTheme() {
  const hues = availableHues(state.doc).filter((hue) => !['gray', 'pewter'].includes(hue))
  const brand = pick(hues)
  const accent = hues[(hues.indexOf(brand) + 4 + Math.floor(Math.random() * 5)) % hues.length]

  const shape = pick([
    { radius: 'Square', density: 'Compact', border: 'Bold' },
    { radius: 'Slight', density: 'Default', border: 'Default' },
    { radius: 'Round', density: 'Comfortable', border: 'Default' },
    { radius: 'Pillowy', density: 'Spacious', border: 'Hairline' }
  ])

  const values = {}
  for (const path of dialTokens()) values[path] = { value: undefined, dark: undefined }

  Object.assign(
    values,
    hueValues(DIALS.find((dial) => dial.id === 'primary'), brand),
    hueValues(DIALS.find((dial) => dial.id === 'accent'), accent)
  )

  for (const [id, label] of Object.entries({ ...shape, typeface: pick(['System', 'Geometric', 'Humanist', 'Serif']) })) {
    const dial = DIALS.find((candidate) => candidate.id === id)
    const option = dial?.options.find((candidate) => candidate.label === label)
    if (option) Object.assign(values, option.values)
  }

  applyValues(values, { focus: 'buttons' })
  repairIntroducedContrast()
}

/** Fix anything the roll broke, so a surprise is never an unreadable one. */
function repairIntroducedContrast() {
  const health = themeHealth()
  if (!health) return

  const fixes = {}
  for (const issue of health.issues.filter((candidate) => !candidate.inherited)) {
    const pair = contrastPartner(issue.path)
    if (!pair) continue

    const side = issue.scheme === 'dark' ? 'dark' : 'value'
    const fix = suggestContrastFix(issue.path, pair.partner, side)
    if (!fix) continue

    fixes[issue.path] = { ...(fixes[issue.path] ?? {}), [side]: fix.value }
  }

  if (Object.keys(fixes).length > 0) applyValues(fixes)
}

function renderPresets() {
  const row = document.createElement('div')
  row.className = 'presets'

  const label = document.createElement('span')
  label.className = 'presets-label'
  label.textContent = 'Start from'
  row.append(label)

  for (const preset of PRESETS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'chip-button'
    button.textContent = preset.label
    button.addEventListener('click', () => applyPreset(preset))
    row.append(button)
  }

  const surprise = document.createElement('button')
  surprise.type = 'button'
  surprise.className = 'chip-button'
  surprise.textContent = 'Surprise me'
  surprise.addEventListener('click', () => applyRandomTheme())
  row.append(surprise)

  return row
}

/**
 * A preset clears every dial-owned token before applying its own, so it is a *state*, not a
 * merge — and the whole thing is one history entry, so one undo takes you back.
 *
 * A hue that suits the preset can still miss AA on a step Bootstrap picked for blue, so the
 * contrast it breaks is repaired before anything is applied: still one entry, and a preset
 * never hands back a theme the report would fail.
 */
function applyPreset(preset) {
  const values = {}
  for (const path of dialTokens()) values[path] = { value: undefined, dark: undefined }

  for (const dial of DIALS) {
    const choice = preset.dials[dial.id]
    if (!choice) continue

    if (dial.kind === 'hue') {
      Object.assign(values, hueValues(dial, choice))
      continue
    }
    const option = dial.options.find((candidate) => candidate.label === choice)
    if (option) Object.assign(values, option.values)
  }

  Object.assign(values, repairContrast(state.baseTree, state.baseDoc, { ...state.overrides, ...values }))
  applyValues(values, { focus: 'buttons' })
}

function hueValues(dial, toHue) {
  // Repointing always starts from Bootstrap's own definition, not the current one, so
  // switching hue twice does not compound substitutions.
  const readBase = (path, side = 'value') => authoredValue(state.baseDoc.tokens.get(path), side)

  const fromHue = hueOfRole(state.baseDoc, dial.role, readBase)
  if (!fromHue) return {}

  return repointRole(state.baseDoc, dial.role, fromHue, toHue, {
    read: readBase,
    contrastFor: contrastTokenFor
  })
}

function dialShell(dial, current) {
  const row = document.createElement('div')
  row.className = `dial${current === null ? ' is-custom' : ''}`

  const head = document.createElement('div')
  head.className = 'dial-head'

  const label = document.createElement('label')
  label.className = 'dial-label'
  label.textContent = dial.label
  head.append(label)

  if (current === null) {
    const custom = document.createElement('span')
    custom.className = 'dial-custom'
    custom.textContent = 'Custom'
    custom.title = 'These tokens hold a value none of these options represents. The All tokens tab shows it.'
    head.append(custom)
  }

  // Progressive disclosure: eight permanently-visible explanations is a wall of text before
  // the user has done anything. The label carries the meaning; the rest is on request.
  const info = document.createElement('button')
  info.type = 'button'
  info.className = 'dial-info'
  info.textContent = '?'
  info.setAttribute('aria-expanded', 'false')
  info.setAttribute('aria-label', `What does ${dial.label} change?`)
  head.append(info)

  row.append(head)

  const help = document.createElement('p')
  help.className = 'dial-help'
  help.textContent = dial.help
  help.hidden = true
  info.addEventListener('click', () => {
    help.hidden = !help.hidden
    info.setAttribute('aria-expanded', String(!help.hidden))
  })
  row.append(help)

  return row
}

function renderChoiceDial(dial) {
  const current = selectedOption(dial, read)
  const row = dialShell(dial, current)

  const group = document.createElement('div')
  group.className = dial.swatch ? 'dial-swatches' : 'segmented dial-options'
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', dial.label)

  for (const option of dial.options) {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('aria-pressed', String(current === option))
    button.addEventListener('click', () => applyValues(option.values, { focus: dial.preview }))

    if (dial.swatch) {
      button.className = 'dial-swatch'
      button.append(optionPreview(dial, option))

      const caption = document.createElement('span')
      caption.className = 'dial-swatch-label'
      caption.textContent = option.label
      button.append(caption)
    } else {
      button.textContent = option.label
    }

    group.append(button)
  }

  row.append(group)
  return row
}

/**
 * Draw what an option does, using the option's own value.
 *
 * A row of words ("Square, Slight, Default, Round") asks the user to click, look somewhere
 * else, and infer. A row of shapes lets them choose by eye, which is what a design tool is
 * for — and it means the explanatory sentence underneath stops carrying the whole load.
 */
function optionPreview(dial, option) {
  const value = Object.values(option.values)[0]
  const box = document.createElement('span')
  box.className = `swatch-preview swatch-${dial.swatch}`
  box.setAttribute('aria-hidden', 'true')

  if (dial.swatch === 'radius') {
    box.style.borderRadius = value
    return box
  }

  if (dial.swatch === 'border') {
    box.style.borderWidth = value
    return box
  }

  if (dial.swatch === 'density') {
    // Three stacked bars whose gap is the value: density read as rhythm, not as a number.
    box.style.gap = `calc(${value} * .45)`
    for (let i = 0; i < 3; i++) box.append(document.createElement('span'))
    return box
  }

  if (dial.swatch === 'shadow') {
    const strength = Number(value) || 0
    box.style.boxShadow =
      strength === 0
        ? 'none'
        : `0 ${1.5 * strength}px ${4 * strength}px rgb(0 0 0 / ${Math.min(0.42, 0.1 * strength + 0.06)})`
    return box
  }

  if (dial.swatch === 'font') {
    // The quoting that makes it a valid Sass map value is not valid CSS here.
    box.style.fontFamily = String(value).replace(/^"|"$/g, '')
    box.textContent = 'Ag'
    return box
  }

  if (dial.swatch === 'text-size') {
    box.style.fontSize = value
    box.textContent = 'Aa'
    return box
  }

  box.textContent = option.label
  return box
}

function renderHueDial(dial) {
  const activeHue = hueOfRole(state.doc, dial.role, read)
  const row = dialShell(dial, activeHue ?? null)

  const grid = document.createElement('div')
  grid.className = 'hue-grid'

  for (const hue of availableHues(state.doc)) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `hue${HUES.includes(hue) ? '' : ' is-added'}`
    button.title = HUES.includes(hue) ? hue : `${hue} (added by this theme)`
    button.setAttribute('aria-label', hue)
    button.setAttribute('aria-pressed', String(hue === activeHue))

    const rgb = hueColor(hue)
    button.style.background = rgb ? rgbToHex(rgb) : 'transparent'
    button.addEventListener('click', () => applyValues(hueValues(dial, hue), { focus: dial.preview }))
    grid.append(button)
  }

  row.append(grid)
  if (activeHue) row.append(renderRoleContrast(dial))
  if (activeHue) row.append(renderCustomHue(dial, activeHue))
  if (dial.role === 'primary') row.append(renderAddColor())
  return row
}

/**
 * Adding a scale rather than painting over one of Bootstrap's.
 *
 * Until this existed, a custom brand color had to overwrite `color.blue.base`, which also
 * recolored every `--blue-*` utility on the page. A new scale gets its own thirteen steps,
 * its own `--brand-*` properties and its own `.theme-brand` class, and Bootstrap's sixteen
 * are left alone.
 */
function renderAddColor() {
  const wrap = document.createElement('div')
  wrap.className = 'add-color'

  for (const hue of addedHues(state.doc)) {
    const chip = document.createElement('span')
    chip.className = 'added-chip'

    const swatch = document.createElement('span')
    const rgb = hueColor(hue)
    swatch.className = 'added-chip-swatch'
    swatch.style.background = rgb ? rgbToHex(rgb) : 'transparent'

    const name = document.createElement('code')
    name.textContent = hue
    name.translate = false

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'added-chip-remove'
    remove.textContent = '×'
    remove.setAttribute('aria-label', `Remove the ${hue} color`)
    remove.addEventListener('click', () => removeAddition(hue))

    chip.append(swatch, name, remove)
    wrap.append(chip)
  }

  const add = document.createElement('button')
  add.type = 'button'
  add.className = 'chip-button add-color-button'
  add.textContent = '+ Add a color'
  add.addEventListener('click', () => openAddColor(wrap))
  wrap.append(add)

  return wrap
}

function openAddColor(wrap) {
  if (wrap.querySelector('.add-color-form')) return

  const form = document.createElement('form')
  form.className = 'add-color-form'

  const name = document.createElement('input')
  name.type = 'text'
  name.placeholder = 'brand'
  name.setAttribute('aria-label', 'Color name')
  name.autocomplete = 'off'

  const color = document.createElement('input')
  color.type = 'color'
  color.value = '#6d4aff'
  color.setAttribute('aria-label', 'Color')

  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'button button-primary'
  submit.textContent = 'Add'

  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'button'
  cancel.textContent = 'Cancel'
  cancel.addEventListener('click', () => form.remove())

  const error = document.createElement('p')
  error.className = 'add-color-error'
  error.hidden = true

  const asRole = document.createElement('label')
  asRole.className = 'add-color-role'
  const roleBox = document.createElement('input')
  roleBox.type = 'checkbox'
  roleBox.checked = true
  asRole.append(roleBox, document.createTextNode(' Also add a matching theme role'))

  form.addEventListener('submit', (event) => {
    event.preventDefault()

    const chosen = name.value.trim().toLowerCase()
    const problem = validateNewName(chosen, availableHues(state.doc))
    error.textContent = problem ?? ''
    error.hidden = !problem
    if (problem) return

    const value = formatColor(hexToRgb(color.value), 'oklch(0 0 0)')
    const additions = {
      ...createHue(chosen, value),
      ...(roleBox.checked ? createRole(chosen, chosen, { contrast: contrastTokenFor(chosen) }) : {})
    }

    form.remove()
    applyValues(additions, { focus: 'palette' })
  })

  form.append(name, color, asRole, submit, cancel, error)
  wrap.append(form)
  name.focus()
}

/** Remove an added scale, and any role built from it. */
function removeAddition(hue) {
  mutate(() => {
    for (const path of pathsOfAddition(state.overrides, `color.${hue}`)) delete state.overrides[path]
    for (const path of Object.keys(state.overrides)) {
      if (path.startsWith(`theme-color.${hue}.`)) delete state.overrides[path]
    }
  })
}

/**
 * The point of an easy mode is not to hide the consequences. Picking yellow as a brand
 * color is a legitimate choice that makes the role's text unreadable on the page, so say
 * so here rather than letting it ship.
 */
function renderRoleContrast(dial) {
  const row = document.createElement('div')
  row.className = 'dial-contrast'

  for (const scheme of shownSchemes()) {
    for (const [key, caption] of [['contrast', 'on fill'], ['fg', 'on page']]) {
      const badge = renderContrast(`theme-color.${dial.role}.${key}`, scheme === 'dark' ? 'dark' : 'value')
      if (!badge) continue

      const item = document.createElement('span')
      item.className = 'dial-contrast-item'

      const text = document.createElement('span')
      text.textContent = shownSchemes().length > 1 ? `${scheme} ${caption}` : caption
      item.append(text, badge)
      row.append(item)
    }
  }

  if (row.querySelector('.is-fail')) {
    const warning = document.createElement('span')
    warning.className = 'dial-contrast-warning'
    warning.textContent = 'Fails WCAG AA for body text.'
    row.append(warning)

    for (const scheme of shownSchemes()) {
      for (const key of ['contrast', 'fg']) {
        const tokenPath = `theme-color.${dial.role}.${key}`
        const pair = contrastPartner(tokenPath)
        if (!pair) continue

        const side = scheme === 'dark' ? 'dark' : 'value'
        const ratio = ratioFor(tokenPath, pair.partner, side, state.doc)
        if (ratio === null || ratio >= 4.5) continue

        const fix = renderContrastFix(tokenPath, pair.partner, side)
        if (fix) {
          if (shownSchemes().length > 1) fix.textContent += ` (${scheme})`
          warning.after(fix)
        }
      }
    }
  }

  return row
}

/**
 * A custom brand color has to land somewhere. Bootstrap builds `primary` out of a named
 * scale, so the honest place is that scale's base — and the note says so, because it also
 * recolors the `--blue-*` utilities.
 */
function renderCustomHue(dial, hue) {
  const wrap = document.createElement('div')
  wrap.className = 'hue-custom'

  const path = `color.${hue}.base`
  const rgb = resolveColor(state.doc.cssValueOf(path), 'light')

  const picker = document.createElement('input')
  picker.type = 'color'
  picker.value = rgb ? rgbToHex(rgb) : '#000000'
  picker.setAttribute('aria-label', `Custom ${dial.role} color`)
  picker.addEventListener('input', () => {
    applyValues(
      {
        [path]: formatColor(hexToRgb(picker.value), read(path)),
        [`theme-color.${dial.role}.contrast`]: contrastTokenFor(hue)
      },
      { focus: dial.preview }
    )
  })

  const note = document.createElement('span')
  note.className = 'hue-note'
  note.textContent = `Custom — redefines the ${hue} scale, which also recolors --${hue}-* elsewhere.`

  wrap.append(picker, note)
  return wrap
}

function renderSimpleFooter() {
  const footer = document.createElement('div')
  footer.className = 'simple-footer'

  const owned = dialTokens()
  const elsewhere = Object.keys(state.overrides).filter((path) => !owned.has(path))
  const total = Object.keys(state.overrides).length

  const summary = document.createElement('p')
  summary.textContent = total === 0
    ? 'Nothing changed yet. Pick a brand color, or start from a preset above.'
    : `${total} token${total === 1 ? '' : 's'} changed. Export writes only what you touched.`
  footer.append(summary)

  if (elsewhere.length > 0) {
    const notice = document.createElement('p')
    notice.className = 'simple-notice'
    notice.textContent = `${elsewhere.length} of them are outside these controls (${elsewhere.slice(0, 3).join(', ')}${elsewhere.length > 3 ? ', …' : ''}).`
    footer.append(notice)
  }

  const link = document.createElement('button')
  link.type = 'button'
  link.className = 'link-button'
  link.textContent = `Edit all ${state.baseDoc.tokens.size} tokens →`
  link.addEventListener('click', () => setMode('advanced'))
  footer.append(link)

  return footer
}

/* ------------------------------------------------------------ contrast fix */

/**
 * The nearest value that would pass, for a color pair that does not.
 *
 * Telling someone a pair fails and stopping there leaves them to guess which of thirteen
 * steps to try. The repair prefers the *same hue* — moving along the scale keeps the design
 * intent and changes only the contrast — and only falls back to the neutral poles when the
 * value was never on a scale, which is what `contrast` sub-keys usually look like.
 *
 * "Nearest" is by distance along the scale, so the fix is the smallest change that works
 * rather than the safest-looking one.
 */
function suggestContrastFix(path, partnerPath, side) {
  const current = editableValue(path, side === 'dark' ? 'dark' : 'value')
  const scheme = side === 'dark' ? 'dark' : 'light'

  const background = resolveColor(resolvedSide(partnerPath, side), scheme)
  if (!background) return null

  const onScale = /^\{color\.([\w-]+)\.([\w]+)\}$/.exec(String(current).trim())
  const candidates = onScale ? sameHueCandidates(onScale[1], onScale[2]) : NEUTRAL_CANDIDATES

  for (const candidate of candidates) {
    const color = resolveColor(candidateCss(candidate), scheme)
    if (!color) continue

    const ratio = contrastRatio(color, background)
    if (ratio >= 4.5) return { value: candidate, ratio }
  }

  return null
}

function candidateCss(reference) {
  const path = reference.replace(/[{}]/g, '')
  try {
    return state.doc.cssValueOf(path)
  } catch {
    return null
  }
}

/** A button that applies the suggestion, or nothing when there is no honest suggestion. */
function renderContrastFix(path, partnerPath, side) {
  const fix = suggestContrastFix(path, partnerPath, side)
  if (!fix) return null

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'contrast-fix'
  button.textContent = `Use ${fix.value.replace(/[{}]/g, '').replace('color.', '')}`
  button.title = `${fix.value} would give ${fix.ratio.toFixed(1)}:1`
  button.addEventListener('click', () =>
    setOverride(path, side === 'dark' ? 'dark' : 'value', fix.value)
  )

  return button
}

/* ----------------------------------------------------------------- changes */

/**
 * Everything this theme changes, as a list you can read and undo one row at a time.
 *
 * The only previous answer to "what have I actually done?" was to open the export and read
 * Sass, which is a poor question to have to answer that way — and no answer at all for the
 * build options, which do not appear as tokens.
 */
function themeChanges() {
  const rows = []

  for (const path of Object.keys(state.overrides)) {
    const token = state.doc.tokens.get(path)
    if (!token) continue

    const added = Boolean(ext(token).added)
    const after = editableValue(path, 'value')
    rows.push({
      kind: 'token',
      key: path,
      before: added ? null : authoredValue(state.baseDoc.tokens.get(path), 'value'),
      after,
      added,
      invalid: unresolvedReferences(after, state.doc.tokens),
      revert: () => clearOverride(path)
    })
  }

  for (const [name, option] of Object.entries(state.options)) {
    rows.push({
      kind: 'option',
      key: name,
      before: state.baseOptions[name]?.value ?? null,
      after: option.value,
      revert: () => setOption(name, state.baseOptions[name]?.value)
    })
  }

  return rows.sort((a, b) => a.key.localeCompare(b.key))
}

function renderChanges() {
  const button = $('#change-count')
  const detail = $('#changes-detail')
  const rows = themeChanges()

  button.textContent = rows.length === 0 ? 'no changes' : `${rows.length} change${rows.length === 1 ? '' : 's'}`
  button.classList.toggle('is-active', rows.length > 0)
  button.disabled = rows.length === 0

  if (rows.length === 0) {
    detail.hidden = true
    button.setAttribute('aria-expanded', 'false')
    return
  }

  $('#changes-head').textContent = `${rows.length} change${rows.length === 1 ? '' : 's'} in this theme. Everything else is Bootstrap's default.`

  const list = $('#changes-list')
  list.textContent = ''

  for (const row of rows) {
    const item = document.createElement('li')
    item.className = 'change-row'

    const key = document.createElement('code')
    key.className = 'change-key'
    key.textContent = row.key

    const values = document.createElement('span')
    values.className = 'change-values'
    if (row.added) {
      const badge = document.createElement('span')
      badge.className = 'change-added'
      badge.textContent = 'added'
      values.append(badge, document.createTextNode(` ${row.after}`))
    } else {
      const before = document.createElement('s')
      before.textContent = row.before ?? '—'
      values.append(before, document.createTextNode(' → '), document.createTextNode(row.after))
    }

    const revert = document.createElement('button')
    revert.type = 'button'
    revert.className = 'change-revert'
    revert.textContent = 'Revert'
    revert.setAttribute('aria-label', `Revert ${row.key}`)
    revert.addEventListener('click', () => row.revert())

    item.append(key, values, revert)

    // A broken reference this theme somehow already carries (an older export, an imported
    // file) gets the same visible flag a field would show — the change list must never
    // disagree with the field about a value's validity.
    if (row.invalid?.length > 0) {
      const warning = document.createElement('p')
      warning.className = 'change-invalid'
      warning.textContent = `Broken — references a token that doesn't exist: ${row.invalid.map((ref) => `{${ref}}`).join(', ')}`
      item.append(warning)
    }
    list.append(item)
  }
}

/* ------------------------------------------------------------------ health */

/**
 * One answer to "is this theme readable?".
 *
 * Per-control badges tell you about the control you are looking at; they cannot tell you
 * that the theme as a whole has a problem three sections down. This also separates issues
 * *you* introduced from ones Bootstrap's defaults already have — a fresh visitor seeing a
 * warning they did not cause learns to ignore warnings.
 */
let healthCache = { key: null, value: null }

function themeHealth() {
  if (!state.previewReady) return null

  /*
   * The same `audit` the exported report runs, not a second implementation of it.
   *
   * They used to be two, and they disagreed: the header said three issues while the report
   * said four, because each had its own idea of which pairs counted and what "inherited"
   * meant. A number in a header that does not match the number in the file you hand a
   * reviewer is worse than no number, so there is now one function and one answer.
   *
   * Memoised on the overrides because it runs on every render and walks the document four
   * times — twice per scheme, once for the theme and once for Bootstrap's defaults.
   */
  const key = JSON.stringify(state.overrides)
  if (healthCache.key !== key) {
    const rows = audit(state.doc, state.baseDoc)
      .filter((row) => !row.wcag.ok)
      .map((row) => ({ ...row, scheme: row.mode }))

    healthCache = {
      key,
      value: {
        issues: rows,
        introduced: rows.filter((row) => !row.inherited).length,
        inherited: rows.filter((row) => row.inherited).length
      }
    }
  }

  return healthCache.value
}

/**
 * The health summary is a disclosure, not a tooltip.
 *
 * The failing pairs used to live in a `title` attribute, which does not open on keyboard
 * focus and is not reliably announced — so the list of contrast problems was unreachable to
 * exactly the people a contrast warning exists for. Each row is also a link into the token
 * that causes it, which turns the summary from a complaint into a route to the fix.
 */
function announceHealth(text) {
  const status = $('#health-status')
  if (status.textContent !== text) status.textContent = text
}

function renderHealth() {
  const button = $('#health')
  const detail = $('#health-detail')
  const health = themeHealth()

  if (!health) {
    button.hidden = true
    detail.hidden = true
    announceHealth('')
    return
  }

  button.hidden = false

  if (health.issues.length === 0) {
    button.className = 'health is-ok'
    button.textContent = 'Contrast OK'
    announceHealth(button.textContent)
    button.disabled = true
    detail.hidden = true
    button.setAttribute('aria-expanded', 'false')
    return
  }

  button.disabled = false
  button.className = `health ${health.introduced > 0 ? 'is-warn' : 'is-muted'}`

  // Lead with the source. "12 contrast issues" on a page the visitor has not touched reads
  // as an accusation; naming Bootstrap's defaults makes it information instead.
  button.textContent = health.introduced > 0
    ? `${health.introduced} contrast issue${health.introduced === 1 ? '' : 's'}`
    : `Bootstrap defaults: ${health.inherited} contrast issue${health.inherited === 1 ? '' : 's'}`
  announceHealth(button.textContent)

  $('#health-detail-head').textContent = health.introduced > 0
    ? 'Below WCAG AA (4.5:1) for body text. Select one to edit it.'
    : 'These already fail in stock Bootstrap — not something you changed.'

  const list = $('#health-list')
  list.textContent = ''

  // Two groups, matching the header's own "yours vs. Bootstrap's" framing: the pair a user
  // needs to act on should never be lost among the ones Bootstrap already fails.
  const introduced = health.issues.filter((issue) => !issue.inherited)
  const inherited = health.issues.filter((issue) => issue.inherited)

  if (introduced.length > 0) {
    const section = document.createElement('div')
    const heading = document.createElement('p')
    heading.className = 'health-group-heading'
    heading.textContent = `Introduced by this theme (${introduced.length})`
    section.append(heading, buildHealthIssueList(introduced))
    list.append(section)
  }

  if (inherited.length > 0) {
    const details = document.createElement('details')
    details.className = 'health-group-inherited'
    // Collapsed by default: not something the user needs to act on right now.
    if (introduced.length === 0) details.open = true
    const summary = document.createElement('summary')
    summary.className = 'health-group-heading'
    summary.textContent = `Already in Bootstrap (${inherited.length})`
    details.append(summary, buildHealthIssueList(inherited))
    list.append(details)
  }
}

function buildHealthIssueList(issues) {
  const ul = document.createElement('ul')

  for (const issue of issues) {
    const item = document.createElement('li')

    const link = document.createElement('button')
    link.type = 'button'
    link.className = 'health-issue'
    link.addEventListener('click', () => {
      closeHealth()
      revealToken(issue.path)
    })

    const path = document.createElement('code')
    path.textContent = issue.path
    path.translate = false

    const meta = document.createElement('span')
    meta.className = 'health-issue-meta'
    meta.textContent = `${issue.scheme} · ${issue.ratio.toFixed(1)}:1${issue.inherited ? ' · inherited' : ''}`

    link.append(path, meta)
    item.append(link)

    // A warning that also carries its own fix is worth more than one that does not.
    const pair = contrastPartner(issue.path)
    if (pair) {
      const fix = renderContrastFix(issue.path, pair.partner, issue.scheme === 'dark' ? 'dark' : 'value')
      if (fix) {
        fix.addEventListener('click', closeHealth)
        item.append(fix)
      }
    }

    ul.append(item)
  }

  return ul
}

function closeHealth() {
  $('#health').setAttribute('aria-expanded', 'false')
  $('#health-detail').hidden = true
}

/** Open All tokens at the group holding `path`, and highlight the row. */
function revealToken(path) {
  state.mode = 'advanced'
  state.section = path.split('.')[0]
  state.query = ''
  $('#search').value = ''
  render()

  const row = [...document.querySelectorAll('#editor .token')].find(
    (element) => element.querySelector('.token-name code')?.textContent === path
  )
  if (!row) return

  row.scrollIntoView({ block: 'center' })
  row.classList.add('is-revealed')
  row.addEventListener('animationend', () => row.classList.remove('is-revealed'), { once: true })
}

/* ------------------------------------------------------------------ update */

/** Draw whichever mode is active. Both read the same override state. */
function render() {
  const simple = state.mode === 'simple'
  document.body.dataset.mode = state.mode

  $('#simple').hidden = !simple
  $('#advanced').hidden = simple

  syncTabs($('#mode'), (tab) => tab.dataset.mode === state.mode)

  $('#undo').disabled = state.past.length === 0
  $('#redo').disabled = state.future.length === 0
  $('#reset').disabled = Object.keys(state.overrides).length + Object.keys(state.options).length === 0

  if (simple) renderSimple()
  else {
    renderRail()
    renderEditor()
  }

  renderHealth()
  renderThemes()
}

function recompute() {
  try {
    state.doc = withOverrides(state.baseTree, state.overrides)
  } catch (error) {
    console.error('Could not apply overrides', error)
    return
  }

  const changes = diffResolved(state.baseDoc, state.doc)

  renderChanges()
  $('#reset').disabled = Object.keys(state.overrides).length + Object.keys(state.options).length === 0

  postToPreview({
    css: themeCss(changes, { scope: state.scheme === 'compare' ? '.pane-after' : null }),
    hues: availableHues(state.doc),
    scenario: state.scenario,
    markup: state.markup,
    vision: state.vision,
    compareScheme: state.compareScheme
  })
}

function postToPreview(message) {
  const frame = $('#preview')
  // Same origin only: the message carries the visitor's pasted markup and theme.
  if (state.previewReady && frame.contentWindow) frame.contentWindow.postMessage(message, '/')
}

/* ------------------------------------------------------------------ export */

function exportContent() {
  const version = state.meta.bootstrap

  if (state.exportTab === 'scss') {
    return {
      filename: 'custom.scss',
      note:
        mapsTouched(state.doc, state.overrides).size || Object.keys(state.options).length
          ? 'The usual choice. Bootstrap merges these keys over its own defaults, so this carries only what you changed.'
          : 'Nothing is overridden yet, so this is stock Bootstrap.',
      steps: [
        'Save it as <code>scss/custom.scss</code> in your project.',
        // The exact release: a range like `bootstrap@6` never matches a prerelease, so it
        // fails with "No matching version" for as long as v6 is in alpha.
        `Install what it needs: <code>npm i bootstrap@${/^\d+\.\d+\.\d+/.test(version) ? version : 'next'}</code> and <code>npm i -D sass postcss postcss-cli postcss-prefix-custom-properties</code>.`,
        // Bootstrap's build adds `bs-` after Sass, and its JavaScript reads the prefixed names.
        // A default kept for that JavaScript only: see PREFIX_PLUGIN_CALL for when it goes.
        `Save Bootstrap’s prefix step as <code>postcss.config.mjs</code>: <code>import prefixCustomProperties from 'postcss-prefix-custom-properties'; export default { plugins: [${PREFIX_PLUGIN_CALL}] }</code>.`,
        'Compile it, then add the prefix: <code>npx sass scss/custom.scss css/app.css</code> and <code>npx postcss css/app.css --replace --no-map</code>.',
        'Link <code>css/app.css</code> instead of Bootstrap’s own stylesheet.'
      ],
      text: themeScss(state.doc, state.overrides, {
        version,
        options: changedOptions(state.baseOptions, { ...state.baseOptions, ...state.options })
      })
    }
  }

  if (state.exportTab === 'css') {
    // Loaded after Bootstrap's shipped stylesheet, whose build prefixes every custom property.
    const css = themeCss(diffResolved(state.baseDoc, state.doc), { prefix: SHIPPED_PREFIX })
    return {
      filename: 'theme.css',
      note:
        'No build step. Load it after Bootstrap’s stylesheet and it re-themes at runtime. Its rules go into Bootstrap’s own layers, so they reach what custom.scss reaches and nothing more.',
      steps: [
        'Save it next to your HTML.',
        'Add it <em>after</em> Bootstrap: <code>&lt;link href="theme.css" rel="stylesheet"&gt;</code>. Loaded first, it would set the order of Bootstrap’s layers before Bootstrap does.'
      ],
      text: css || '/* Nothing overridden yet. */\n'
    }
  }

  if (state.exportTab === 'a11y') {
    /*
     * The same audit the CLI writes, generated here. A reviewer cannot see the warning
     * badges in someone else's browser, so the evidence that a theme is readable has to be
     * something you can attach to a pull request — and it has to be the identical document,
     * which is why the rendering lives in tools/lib/report.mjs rather than twice.
     */
    const { summary, ...rest } = reportFor(state.baseTree, state.baseDoc, state.overrides, {
      theme: activeTheme(state.store)?.name ?? 'this theme',
      version
    })
    return {
      filename: 'contrast-report.md',
      note:
        summary.introduced === 0 && summary.regressed === 0
          ? 'Every pair a reader has to see, measured by WCAG 2 and APCA. Nothing here is caused by your theme.'
          : `${summary.introduced} pair(s) fail WCAG AA because of your theme. The report separates those from the ones Bootstrap's defaults already had.`,
      steps: [
        'Attach it to the pull request that adds the theme.',
        'Or run it in CI: <code>npx bstokens report --theme theme.json --fail-on introduced</code>.'
      ],
      text: contrastReport({ summary, ...rest })
    }
  }

  if (state.exportTab === 'json') {
    return {
      filename: 'theme.json',
      note: 'Your edits, portable. Import it back here to carry on, or hand it to the maintainer export.',
      text: themeJson(state.overrides, { version })
    }
  }

  return {
    filename: 'eject.txt',
    note:
      'For Bootstrap maintainers: this writes the values into Bootstrap’s own Sass files, so the ' +
      'result is an ordinary pull request rather than a consumer override.',
    text: maintainerExport(version)
  }
}

/**
 * The maintainer route. The chooser deliberately does not try to produce the patched files
 * itself: it has no copy of Bootstrap's sources, and guessing at them would risk writing a
 * file that does not match the maintainer's checkout. Instead it shows exactly which
 * declaration each edit lands on — the `to` values come from the same renderer the CLI
 * uses — and hands over the command that does the locating properly.
 */
function maintainerExport(version) {
  const edits = sourceEdits(state.baseDoc, state.doc, state.overrides)

  const lines = [
    '# 1. Save the theme.json tab next to your Bootstrap checkout.',
    '# 2. Patch the sources in place:',
    '',
    '    npx bstokens eject --theme theme.json --src ../bootstrap --in-place',
    '',
    '# 3. Check it still compiles and matches what you previewed here:',
    '',
    '    npx bstokens eject --theme theme.json --src ../bootstrap --verify',
    '',
    '# Drop --in-place to write to build/bootstrap-v6 instead of touching the checkout.',
    ''
  ]

  if (edits.length === 0) {
    lines.push('# Nothing is overridden yet, so no source file would change.')
    return `${lines.join('\n')}\n`
  }

  lines.push(`# ${edits.length} declaration(s) would change:`, '')

  let currentFile
  for (const edit of edits) {
    if (edit.file !== currentFile) {
      currentFile = edit.file
      lines.push(`# ${currentFile ?? 'unknown file'}`)
    }
    lines.push(`#   ${edit.key}:`)
    lines.push(`#     - ${edit.from ?? '(new)'}`)
    lines.push(`#     + ${edit.to}`)
  }

  lines.push('', `# Bootstrap ${version}. Run \`npm run sync\` first if your checkout is newer.`)
  return `${lines.join('\n')}\n`
}

/* --------------------------------------------------------------- sandbox */

/**
 * Open the theme as a running project in a browser sandbox.
 *
 * The export dialog ends where the interesting part starts: a `custom.scss` and four
 * numbered steps, and the steps are where people fall off. This skips them — one click and
 * the theme is a Vite dev server compiling Bootstrap's own source Sass, with a page you can
 * click around in and StackBlitz's *Download project* as the way out.
 *
 * The files are the ones `bstokens init --template vite` writes, from the same generator, so
 * the sandbox and the CLI cannot describe different projects.
 *
 * A hand-built form POST rather than `@stackblitz/sdk`: this repository has no runtime
 * dependencies and does not want one for twenty lines of `<input type="hidden">`. The form
 * is built, submitted and thrown away inside the click handler, which is also what makes the
 * privacy claim beside the button true — there is no request until someone asks for one.
 */
function openInStackblitz() {
  const name = activeTheme(state.store)?.name ?? 'Bootstrap theme'

  const files = projectFiles({
    doc: state.doc,
    overrides: state.overrides,
    options: state.options,
    baseOptions: state.baseOptions,
    name,
    version: state.meta.bootstrap,
    template: 'vite'
  })

  const form = document.createElement('form')
  form.method = 'POST'
  // Opens on the theme itself, which is the file someone will want to edit first.
  form.action = 'https://stackblitz.com/run?file=src%2Fscss%2Fstyles.scss'
  form.target = '_blank'
  form.rel = 'noopener'

  const field = (fieldName, value) => {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = fieldName
    input.value = value
    form.append(input)
  }

  // `node` is the WebContainer template: it installs from package.json and runs the
  // `stackblitz.startCommand` the generated project declares.
  field('project[template]', 'node')
  field('project[title]', name)
  field(
    'project[description]',
    `A Bootstrap v6 theme, generated by bootstrap-tokens. Bootstrap ${state.meta.bootstrap}.`
  )
  for (const [path, contents] of Object.entries(files)) field(`project[files][${path}]`, contents)

  document.body.append(form)
  form.submit()
  form.remove()

  const button = $('#stackblitz')
  button.textContent = 'Opening StackBlitz…'
  setTimeout(() => (button.textContent = 'Open in StackBlitz'), 2500)
}

/** Report an import problem beside the control that caused it, not in a modal alert. */
function showExportMessage(text) {
  const element = $('#export-message')
  element.textContent = text
  element.hidden = !text
}

function renderExport() {
  showExportMessage('')
  const { note, text, steps, filename } = exportContent()

  $('#export-note').textContent = note
  $('#export-code').textContent = text
  $('#download').textContent = `Download ${filename}`

  // "Here is your code" is not an answer to "what do I do with it?".
  const list = $('#export-steps')
  list.textContent = ''
  list.hidden = !steps
  for (const step of steps ?? []) {
    const item = document.createElement('li')
    item.innerHTML = step
    for (const code of item.querySelectorAll('code')) code.translate = false
    list.append(item)
  }

  syncTabs($('#export-tabs'), (tab) => tab.dataset.tab === state.exportTab)
}

/** A page-level message about something that happened to the theme on its own. */
function showNotice(text) {
  const notice = $('#notice')
  $('#notice-text').textContent = text
  notice.hidden = false
}

/* ------------------------------------------------------------ your markup */

function openMarkup() {
  $('#markup-input').value = state.markup
  describeMarkup(state.markup)
  $('#markup').showModal()
  $('#markup-input').focus()
}

/**
 * Say what will actually be rendered.
 *
 * Pasted markup is stripped of anything that executes before it goes into the preview, and
 * a preview that silently drops half of what you pasted is worse than one that says so —
 * you would spend the next ten minutes wondering why your theme "broke" a widget that was
 * never drawn.
 */
function describeMarkup(markup) {
  const note = $('#markup-note')
  if (!markup.trim()) {
    note.textContent = 'Stored in this browser only, and used with every theme you try.'
    return
  }

  const parsed = new DOMParser().parseFromString(`<body>${markup}</body>`, 'text/html')
  const removed = parsed.body.querySelectorAll('script, iframe, object, embed, link, meta, base, noscript')
  const handlers = [...parsed.body.querySelectorAll('*')].filter((element) =>
    [...element.attributes].some((attribute) => attribute.name.toLowerCase().startsWith('on'))
  )

  const dropped = [
    removed.length > 0 ? `${removed.length} element(s) that would execute` : null,
    handlers.length > 0 ? `${handlers.length} inline event handler(s)` : null
  ].filter(Boolean)

  note.textContent = dropped.length > 0
    ? `Rendered without ${dropped.join(' and ')} — the preview shares an origin with this page, so nothing pasted here is allowed to run.`
    : 'Stored in this browser only, and used with every theme you try.'
}

function wireMarkup() {
  const input = $('#markup-input')
  input.addEventListener('input', () => describeMarkup(input.value))

  $('#markup-save').addEventListener('click', () => {
    saveMarkup(input.value)
    state.scenario = 'yours'
    for (const button of document.querySelectorAll('#scenario button')) {
      button.setAttribute('aria-pressed', String(button.dataset.scenario === 'yours'))
    }
    postToPreview({ scenario: 'yours', markup: state.markup })
    $('#markup').close()
  })

  $('#markup-clear').addEventListener('click', () => {
    input.value = ''
    saveMarkup('')
    describeMarkup('')
    postToPreview({ markup: '' })
  })
}

/**
 * Bring a saved theme's overrides up to date with any renames upstream has made.
 *
 * Bootstrap 6 is an alpha, so token names move. Without this a theme saved last month comes
 * back quietly missing the values whose names changed — the worst failure a theme file can
 * have, because nothing tells you to look.
 */
function migrate(overrides, options = {}) {
  if (!state.baseDoc) return { overrides, options }

  const { overrides: renamedOverrides, renamed, dropped } = applyMigrations(overrides, state.migrations, state.baseDoc)

  // A value naming a token that does not exist would be counted as a change yet missing from
  // custom.scss and theme.css, so it is refused here, as the field refuses it when typed.
  const { overrides: migrated, broken } = withoutBrokenReferences(state.baseTree, renamedOverrides)

  // Options have no rename table: one upstream removed is simply gone, and exporting it would
  // make the Sass fail to compile (`with ()` rejects a variable that is not declared).
  const { options: keptOptions, dropped: droppedOptions } = dropStaleOptions(options, state.baseOptions)

  if (renamed.length + dropped.length + broken.length + droppedOptions.length === 0) return { overrides: migrated, options: keptOptions }

  // Say it on the page, not in the console. A value vanishing from a saved theme is the
  // one thing about a theme file that has to be noticed, and nobody has devtools open.
  const parts = [
    renamed.length > 0 ? `${renamed.length} value(s) followed a rename upstream` : null,
    dropped.length > 0
      ? `${dropped.length} value(s) referred to tokens that no longer exist and were dropped: ${dropped
          .map((entry) => entry.path)
          .join(', ')}`
      : null,
    broken.length > 0
      ? `${broken.length} value(s) referenced tokens that do not exist and were not kept: ${broken
          .map((entry) => `${entry.path} (${entry.missing.map((ref) => `{${ref}}`).join(', ')})`)
          .join(', ')}`
      : null,
    droppedOptions.length > 0
      ? `${droppedOptions.length} option(s) no longer exist in Bootstrap and were dropped: ${droppedOptions.join(', ')}`
      : null
  ].filter(Boolean)

  showNotice(`This theme was written against an older Bootstrap or edited by hand. ${parts.join('; ')}.`)
  return { overrides: migrated, options: keptOptions }
}

/* ------------------------------------------------------------------ themes */

function renderThemes() {
  const theme = activeTheme(state.store)
  $('#theme-name-text').textContent = theme.name

  const list = $('#theme-list')
  list.textContent = ''

  for (const candidate of state.store.themes) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('aria-current', String(candidate.id === state.store.activeId))

    const name = document.createElement('span')
    name.textContent = candidate.name

    const count = document.createElement('span')
    count.className = 'count'
    const edits = Object.keys(candidate.overrides ?? {}).length + Object.keys(candidate.options ?? {}).length
    count.textContent = edits === 0 ? 'stock' : `${edits}`

    button.append(name, count)
    button.addEventListener('click', () => {
      closeThemeMenu()
      openTheme(candidate.id)
    })

    item.append(button)
    list.append(item)
  }

  $('#theme-delete').disabled = state.store.themes.length < 2
}

const closeThemeMenu = () => {
  $('#theme-name').setAttribute('aria-expanded', 'false')
  $('#theme-menu').hidden = true
}

function wireThemes() {
  $('#theme-name').addEventListener('click', () => {
    const open = $('#theme-name').getAttribute('aria-expanded') === 'true'
    $('#theme-name').setAttribute('aria-expanded', String(!open))
    $('#theme-menu').hidden = open
  })

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.theme-picker')) closeThemeMenu()
  })

  $('#theme-new').addEventListener('click', () => {
    closeThemeMenu()
    addTheme(blankTheme(uniqueName(state.store, 'Untitled theme')))
  })

  $('#theme-duplicate').addEventListener('click', () => {
    const current = activeTheme(state.store)
    closeThemeMenu()
    addTheme({
      ...blankTheme(uniqueName(state.store, `${current.name} copy`)),
      overrides: JSON.parse(JSON.stringify(current.overrides)),
      options: JSON.parse(JSON.stringify(current.options))
    })
  })

  $('#theme-rename').addEventListener('click', () => {
    const current = activeTheme(state.store)
    const name = prompt('Name this theme', current.name)
    closeThemeMenu()
    if (!name?.trim()) return

    current.name = name.trim()
    saveStore(state.store)
    render()
  })

  $('#theme-delete').addEventListener('click', () => {
    if (state.store.themes.length < 2) return

    const current = activeTheme(state.store)
    closeThemeMenu()
    if (!confirm(`Delete “${current.name}”? This cannot be undone.`)) return

    state.store.themes = state.store.themes.filter((theme) => theme.id !== current.id)
    openTheme(state.store.themes[0].id)
  })
}

/**
 * Load a theme someone shared.
 *
 * Called at startup and again on `hashchange`, because pasting a link into the address bar
 * of a page that is already open changes the fragment without reloading — so a listener is
 * the difference between a share link that works and one that works only in a fresh tab.
 */
async function adoptSharedTheme() {
  const fragment = location.hash.startsWith('#theme=') ? location.hash.slice('#theme='.length) : ''
  if (!fragment) return false

  const shared = await fromFragment(fragment)
  // Clear the fragment either way: a link that silently does nothing on reload is worse
  // than one that failed once.
  history.replaceState(null, '', location.pathname + location.search)
  if (!shared) return false

  shared.name = uniqueName(state.store, shared.name)
  state.store.themes.push(shared)
  state.store.activeId = shared.id
  saveStore(state.store)
  return true
}

/* -------------------------------------------------------------------- wire */

/**
 * Make a `role="tablist"` behave like one.
 *
 * Declaring the roles without the keyboard behavior is worse than not declaring them: a
 * screen reader announces "tab, 1 of 4" and the user reaches for the arrow keys, which did
 * nothing. This adds the roving tabindex and arrow/Home/End handling the pattern requires.
 */
function wireTabs(list, select) {
  const tabs = [...list.querySelectorAll('[role="tab"]')]

  const focusTab = (index) => {
    const next = tabs[(index + tabs.length) % tabs.length]
    next.focus()
    next.click()
  }

  list.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(event.target)
    if (index === -1) return

    const keys = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }
    if (!(event.key in keys)) return

    event.preventDefault()
    focusTab(keys[event.key])
  })

  for (const tab of tabs) tab.addEventListener('click', () => select(tab))
}

/** Keep `aria-selected` and the roving tabindex in step after any change. */
function syncTabs(list, isSelected) {
  for (const tab of list.querySelectorAll('[role="tab"]')) {
    const selected = isSelected(tab)
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
  }
}

function wire() {
  $('#search').addEventListener('input', (event) => {
    state.query = event.target.value.trim()
    render()
  })

  for (const button of document.querySelectorAll('#scheme button')) {
    button.setAttribute('aria-pressed', String(button.dataset.scheme === state.scheme))
    button.addEventListener('click', () => {
      state.scheme = button.dataset.scheme
      for (const other of document.querySelectorAll('#scheme button')) {
        other.setAttribute('aria-pressed', String(other === button))
      }
      // The scope of the override stylesheet changes with the mode, so recompute rather
      // than only telling the preview which mode to draw.
      postToPreview({ scheme: state.scheme })
      recompute()
      render()
    })
  }

  wireTabs($('#mode'), (tab) => setMode(tab.dataset.mode))

  // What the artboards render: a component gallery, a realistic page, every state, or your
  // own markup.
  for (const button of document.querySelectorAll('#scenario button')) {
    button.setAttribute('aria-pressed', String(button.dataset.scenario === state.scenario))
    button.addEventListener('click', () => {
      const scenario = button.dataset.scenario
      // Picking "Your markup" with nothing pasted yet, or picking it again, opens the
      // editor — the tab is the way in, so it should not be a dead end the first time.
      if (scenario === 'yours' && (state.scenario === 'yours' || !state.markup)) openMarkup()

      state.scenario = scenario
      for (const other of document.querySelectorAll('#scenario button')) {
        other.setAttribute('aria-pressed', String(other === button))
      }
      postToPreview({ scenario: state.scenario, markup: state.markup })
    })
  }

  wireMarkup()

  $('#notice-dismiss').addEventListener('click', () => {
    $('#notice').hidden = true
  })

  /*
   * Vision simulation, on the artboard only.
   *
   * The color-vision options answer a question the contrast readout cannot: contrast
   * survives color blindness almost unchanged, so a palette can pass every ratio and still
   * collapse into one color for eight percent of men. Success and danger buttons that
   * differ only in hue are the usual casualty, and you cannot reason your way to noticing
   * that. Blurred vision and reduced contrast cover the other common case — low acuity,
   * where the loss is in edges and fine detail rather than hue.
   *
   * Not persisted — it is a way of looking at the theme, not a property of it, and a tool
   * that silently reopens in simulated deuteranopia would be a confusing one.
   */
  $('#vision').addEventListener('change', (event) => {
    state.vision = event.target.value
    postToPreview({ vision: state.vision })
  })

  // No confirm(): the action is undoable, and a modal to guard a reversible action just
  // trains people to dismiss modals.
  $('#reset').addEventListener('click', () => mutate(() => {
    state.overrides = {}
    state.options = {}
  }))

  wireThemes()

  window.addEventListener('hashchange', async () => {
    if (await adoptSharedTheme()) openTheme(state.store.activeId)
  })

  $('#share').addEventListener('click', async () => {
    const fragment = await toFragment(activeTheme(state.store))
    const url = `${location.origin}${location.pathname}#theme=${fragment}`

    await navigator.clipboard.writeText(url)
    const done = url.length > 2000 ? 'Copied (long link)' : 'Link copied'
    $('#share').textContent = done
    $('#export-status').textContent = done
    setTimeout(() => {
      $('#share').textContent = 'Copy share link'
      $('#export-status').textContent = ''
    }, 1600)
  })

  $('#change-count').addEventListener('click', () => {
    const open = $('#change-count').getAttribute('aria-expanded') === 'true'
    $('#change-count').setAttribute('aria-expanded', String(!open))
    $('#changes-detail').hidden = open
  })

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.changes-wrap')) {
      $('#change-count').setAttribute('aria-expanded', 'false')
      $('#changes-detail').hidden = true
    }
  })

  $('#health').addEventListener('click', () => {
    const open = $('#health').getAttribute('aria-expanded') === 'true'
    $('#health').setAttribute('aria-expanded', String(!open))
    $('#health-detail').hidden = open
  })

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.health-wrap')) closeHealth()
  })

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeHealth()
  })

  $('#undo').addEventListener('click', undo)
  $('#redo').addEventListener('click', redo)

  window.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return
    if (event.target.matches('input, textarea')) return

    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
  })

  $('#open-export').addEventListener('click', () => {
    renderExport()
    $('#export').showModal()
  })

  wireTabs($('#export-tabs'), (tab) => {
    state.exportTab = tab.dataset.tab
    renderExport()
  })

  $('#copy').addEventListener('click', async () => {
    const { text } = exportContent()
    await navigator.clipboard.writeText(text)
    $('#copy').textContent = 'Copied'
    $('#export-status').textContent = 'Copied'
    setTimeout(() => {
      $('#copy').textContent = 'Copy'
      $('#export-status').textContent = ''
    }, 1200)
  })

  $('#stackblitz').addEventListener('click', openInStackblitz)

  $('#download').addEventListener('click', () => {
    const { filename, text } = exportContent()
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    URL.revokeObjectURL(url)
  })

  /**
   * Accepts either shape. A `theme.json` is ours; a `custom.scss` is what someone already
   * has — and being able to open the second is the difference between a tool you adopt and
   * a tool you evaluate.
   */
  $('#import').addEventListener('change', async (event) => {
    const file = event.target.files?.[0]
    if (!file) return

    try {
      const text = await file.text()
      const scss = file.name.endsWith('.scss') || text.includes('@use')

      const theme = scss
        ? importScss(text, state.baseDoc)
        : (() => {
            const parsed = JSON.parse(text)
            if (!parsed || typeof parsed.overrides !== 'object') throw new Error('not a theme file')
            return { overrides: parsed.overrides, options: parsed.options ?? {}, unmapped: [] }
          })()

      const edits = Object.keys(theme.overrides).length + Object.keys(theme.options).length
      if (edits === 0 && theme.unmapped.length === 0) {
        showExportMessage(`${file.name} configures nothing — it is stock Bootstrap.`)
        return
      }

      // Land it as its own theme rather than overwriting the open one.
      addTheme({
        ...blankTheme(uniqueName(state.store, file.name.replace(/\.(json|scss)$/, ''))),
        overrides: theme.overrides,
        options: theme.options
      })
      renderExport()

      showExportMessage(
        theme.unmapped.length > 0
          ? `Imported ${edits} setting${edits === 1 ? '' : 's'}. ${theme.unmapped.length} could not be placed: ${theme.unmapped.slice(0, 3).map((u) => u.name).join(', ')}.`
          : ''
      )
    } catch {
      showExportMessage('Unable to read that file. Choose a theme.json or a custom.scss.')
    }
    event.target.value = ''
  })

}

/* ------------------------------------------------------------------- start */

/**
 * The preview frame and the chooser race each other on startup, and either can win. Rather
 * than depend on one handshake, treat both signals as "the frame is live" and make the sync
 * idempotent: the frame announces itself, and we also watch its load event in case it was
 * already up before this module finished importing.
 */
function markPreviewReady() {
  state.previewReady = true
  probe = null
  postToPreview({ scheme: state.scheme, scenario: state.scenario })
  if (state.doc) {
    recompute()
    render()
  }
}

window.addEventListener('message', (event) => {
  if (event.source === $('#preview').contentWindow && event.data?.ready) markPreviewReady()
})

const frame = document.getElementById('preview')
frame.addEventListener('load', markPreviewReady)
if (frame.contentDocument?.readyState === 'complete') markPreviewReady()

async function start() {
  const [tree, meta, options, migrations] = await Promise.all([
    fetch('../build/json/tokens.tree.json').then((r) => r.json()),
    fetch('../tokens/meta.json').then((r) => r.json()).catch(() => ({ bootstrap: 'unknown' })),
    fetch('../tokens/config/options.json').then((r) => r.json()).catch(() => ({})),
    fetch('../tokens/migrations.json').then((r) => r.json()).then((m) => m.migrations ?? []).catch(() => [])
  ])

  state.migrations = migrations

  state.baseOptions = options
  await adoptSharedTheme()

  state.baseTree = tree
  state.meta = meta
  // Before migrating, not after: `migrate` needs the document to tell a renamed token from
  // one that is simply gone, and with it unset it returned every override untouched — so
  // the startup path, the one every visitor takes, had never migrated anything.
  state.baseDoc = index(expandColorScales(clone(tree)))

  /*
   * Which of Bootstrap's own values do not work. Computed from the base document, because
   * these are facts about upstream rather than about a theme, and shown on the token itself
   * — the person editing `navbar-dark.navbar-color` is exactly the person who needs to know
   * that nothing typed there will have any effect. Without it the tool looks broken when
   * Bootstrap is, which is the worst way for a fidelity tool to be wrong.
   */
  state.findings = upstreamFindings(state.baseDoc, {
    declared: meta.declaredCustomProperties ? new Set(meta.declaredCustomProperties) : null
  })

  const theme = activeTheme(state.store)
  ;({ overrides: state.overrides, options: state.options } = migrate(theme.overrides ?? {}, theme.options ?? {}))

  state.doc = withOverrides(tree, state.overrides)

  $('#brand-sub').textContent = `Bootstrap ${meta.bootstrap}`
  $('#search').placeholder = `Search ${state.baseDoc.tokens.size} tokens…`

  wire()
  render()
  recompute()
}

start().catch((error) => {
  console.error(error)
  $('#brand-sub').textContent = 'Could not load the token document. Run npm run build, then reload.'
})
