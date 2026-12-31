// Lets a test use a page or panel without a browser: a very small React (state, memo, effects) that draws the component
// to plain elements, and redraws after a click. `react` itself is stubbed here.
// (31 Dec 2026)
import { app, stub } from "./app.mjs"

stub("react", ["useState", "useEffect", "useMemo", "useCallback", "useRef"])
stub("react/jsx-runtime", ["jsx", "jsxs", "Fragment"])
let cells = null, at = 0, effects = [], dirty = false
const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
const cell = (make) => { const mine = cells, i = at++; if (!(i in mine)) mine[i] = make(); return mine[i] }
Object.assign(app, {
  jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }), Fragment: (p) => p.children,
  useState: (init) => {
    const c = cell(() => { const o = { v: typeof init === "function" ? init() : init }; o.set = (x) => { const n = typeof x === "function" ? x(o.v) : x; if (!Object.is(n, o.v)) { o.v = n; dirty = true } }; return o })
    return [c.v, c.set]
  },
  useMemo: (f, deps) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.v = f(); c.deps = deps } return c.v },
  useCallback: (f, deps) => app.useMemo(() => f, deps),
  useRef: (v) => cell(() => ({ current: v })),
  useEffect: (f, deps) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.deps = deps; effects.push(f) } },
})

// mount(Component, props) → { all(test), text(), click(label), settle() }. Every element: { type, props, text }
export function mount(Component, props = {}) {
  const store = new Map()
  let list = []
  const draw = (el, path) => {
    if (el == null || typeof el === "boolean") return ""
    if (Array.isArray(el)) return el.map((x, i) => draw(x, `${path}.${x?.key ?? i}`)).join("")
    if (typeof el !== "object") return String(el)
    if (typeof el.type === "function") {
      const id = `${path}/${el.type.name}`
      if (!store.has(id)) store.set(id, [])
      const before = [cells, at]
      cells = store.get(id); at = 0
      const out = el.type(el.props)
      ;[cells, at] = before
      return draw(out, id)
    }
    const me = { type: el.type, props: el.props || {} }
    list.push(me)
    return (me.text = draw(el.props?.children, `${path}/${String(el.type)}`))
  }
  let shown = ""
  const render = () => { dirty = false; list = []; shown = draw({ type: Component, props }, ""); for (const f of effects.splice(0)) f() }
  const settle = async () => { for (let i = 0; i < 40; i++) { await new Promise((r) => setImmediate(r)); if (dirty) render() } }
  render()
  const all = (test) => list.filter(test)
  return {
    all, settle, text: () => shown,
    // Clicks and waits for the answer. A disabled button does nothing, as in the browser
    click: async (label) => { const b = all((e) => e.type === "button" && e.text === label)[0]; if (!b) throw new Error(`no button "${label}"`); if (!b.props.disabled) b.props.onClick(); await settle() },
    type: async (placeholder, value) => { const i = all((e) => /input|textarea/.test(e.type) && String(e.props.placeholder || "").startsWith(placeholder))[0]; if (!i) throw new Error(`no field "${placeholder}"`); i.props.onChange({ target: { value } }); await settle() },
    value: (placeholder) => all((e) => /input|textarea/.test(e.type) && String(e.props.placeholder || "").startsWith(placeholder))[0]?.props.value,
  }
}
