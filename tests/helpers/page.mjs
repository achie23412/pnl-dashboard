// Runs a page component without a browser: its own state and effects, and the tree of elements it returns. Components
// inside the page are not run, their props are what a test looks at and clicks. const page = open(Page, props);
// page.find((props, type) => …) gives one element's props, page.settle() waits for fetches and shows the new state.
import React from "react"

const DISPATCHER = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher
const changed = (a, b) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]))

export function open(Page, props = {}) {
  const slots = []
  let at = 0, dirty = true, effects = [], tree = null
  const slot = (make) => (slots[at] ||= make(), slots[at++])
  const useMemo = (fn, deps) => { const s = slot(() => ({})); if (changed(s.deps, deps)) Object.assign(s, { v: fn(), deps }); return s.v }
  const useEffect = (fn, deps) => { const s = slot(() => ({})); if (changed(s.deps, deps)) { s.deps = deps; effects.push(fn) } }
  const hooks = {
    useState: (init) => {
      const s = slot(() => {
        const me = { v: typeof init === "function" ? init() : init }
        me.set = (v) => { const next = typeof v === "function" ? v(me.v) : v; if (!Object.is(next, me.v)) { me.v = next; dirty = true } }
        return me
      })
      return [s.v, s.set]
    },
    useMemo, useEffect, useLayoutEffect: useEffect, useCallback: (fn, deps) => useMemo(() => fn, deps),
    useRef: (v) => slot(() => ({ current: v })), useContext: (c) => c._currentValue, useId: () => "id",
  }
  const render = () => {
    for (let n = 0; dirty; n++) {
      if (n > 50) throw new Error("the page keeps changing")
      dirty = false; at = 0
      const before = DISPATCHER.current
      DISPATCHER.current = hooks
      try { tree = Page(props) } finally { DISPATCHER.current = before }
      for (const fn of effects.splice(0)) fn()
    }
    return tree
  }
  const all = (test) => {
    const out = []
    const walk = (x) => {
      if (Array.isArray(x)) return x.forEach(walk)
      if (!x || typeof x !== "object" || !x.props) return
      if (test(x.props, x.type)) out.push(x.props)
      walk(x.props.children)
    }
    walk(render())
    return out
  }
  return {
    all,
    find: (test) => { const hit = all(test); if (hit.length !== 1) throw new Error(`${hit.length} elements, not 1`); return hit[0] },
    settle: async () => { for (let i = 0; i < 20; i++) { render(); await new Promise((r) => setTimeout(r, 0)) } },
  }
}
// The text inside an element
export const textOf = (x) => (Array.isArray(x) ? x.map(textOf).join("") : x && typeof x === "object" ? textOf(x.props?.children) : x == null || typeof x === "boolean" ? "" : String(x))
