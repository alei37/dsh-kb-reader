/**
 * A tiny function-component renderer used by the verification scripts.
 *
 * React is not installed in this repo (the real runtime is injected by the DSH
 * web shell), so the smoke test and the visual preview need their own
 * renderer. It supports the hook subset the plugin uses and one re-render
 * loop, and renders to an HTML string with the plugin's class names intact —
 * which is enough both to assert on markup and to screenshot it.
 */

export function createRenderer(options = {}) {
  let viewportWidth = Number(options.viewportWidth) > 0 ? Number(options.viewportWidth) : 820;
  let CURRENT = null;
  let HOOK = 0;
  let dirty = false;
  let pendingEffects = [];
  const instances = new Map();
  const hostNodes = [];

  function createElement(type, props, ...children) {
    const flat = [];
    const push = (value) => {
      if (Array.isArray(value)) { value.forEach(push); return; }
      if (value === null || value === undefined || value === false || value === true) return;
      flat.push(value);
    };
    push(children);
    return { type, props: { ...(props || {}), children: flat } };
  }

  function instanceFor(key) {
    if (!instances.has(key)) instances.set(key, { hooks: [], effects: {}, cleanups: {} });
    return instances.get(key);
  }

  function sameDeps(a, b) {
    if (!a || !b) return false;
    if (a.length !== b.length) return false;
    return a.every((value, index) => Object.is(value, b[index]));
  }

  const React = {
    createElement,
    useState(initial) {
      const instance = CURRENT;
      const index = HOOK;
      HOOK += 1;
      if (!(index in instance.hooks)) {
        instance.hooks[index] = typeof initial === 'function' ? initial() : initial;
      }
      const set = (next) => {
        const value = typeof next === 'function' ? next(instance.hooks[index]) : next;
        if (Object.is(value, instance.hooks[index])) return;
        instance.hooks[index] = value;
        dirty = true;
      };
      return [instance.hooks[index], set];
    },
    useEffect(fn, deps) {
      const instance = CURRENT;
      const index = HOOK;
      HOOK += 1;
      const previous = instance.effects[index];
      if (!previous || !sameDeps(previous.deps, deps)) {
        pendingEffects.push({ instance, index, fn, deps });
      }
    },
    useCallback(fn, deps) {
      const instance = CURRENT;
      const index = HOOK;
      HOOK += 1;
      const previous = instance.hooks[index];
      if (!previous || !sameDeps(previous.deps, deps)) instance.hooks[index] = { fn, deps };
      return instance.hooks[index].fn;
    },
    useMemo(fn, deps) {
      const instance = CURRENT;
      const index = HOOK;
      HOOK += 1;
      const previous = instance.hooks[index];
      if (!previous || !sameDeps(previous.deps, deps)) instance.hooks[index] = { value: fn(), deps };
      return instance.hooks[index].value;
    },
    useRef(initial) {
      const instance = CURRENT;
      const index = HOOK;
      HOOK += 1;
      if (!(index in instance.hooks)) instance.hooks[index] = { current: initial };
      return instance.hooks[index];
    },
  };

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // React appends `px` to bare numbers except for these unitless properties.
  // Without it, `{ left: 120, top: 254 }` becomes `left:120` (invalid) and the
  // bubble menu falls back to static position instead of floating over the text.
  const UNITLESS = new Set([
    'opacity', 'zIndex', 'fontWeight', 'lineHeight', 'flex', 'flexGrow',
    'flexShrink', 'order', 'zoom', 'columnCount', 'scale', 'tabSize',
  ]);

  function styleText(style) {
    if (!style) return '';
    return Object.entries(style)
      .filter(([, value]) => value !== null && value !== undefined && value !== false)
      .map(([key, value]) => {
        if (key.startsWith('--')) return `${key}:${value}`;
        const name = key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
        const rendered = typeof value === 'number' && !UNITLESS.has(key) ? `${value}px` : value;
        return `${name}:${rendered}`;
      })
      .join(';');
  }

  // SVG attributes keep their camelCase spelling; HTML attributes are kebab-cased
  // the way React does it. Without this, an <svg> loses width/height/viewBox and
  // stretches to fill its container — which looks like a layout bug that is not one.
  const SVG_ATTRS = new Set([
    'viewBox', 'preserveAspectRatio', 'gradientUnits', 'gradientTransform',
    'patternUnits', 'clipPath', 'clipPathUnits', 'maskUnits', 'stopColor',
    'stopOpacity', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin',
    'strokeDasharray', 'strokeDashoffset', 'strokeOpacity', 'fillOpacity',
    'fillRule', 'clipRule', 'textAnchor', 'dominantBaseline', 'fontFamily',
    'fontSize', 'fontWeight', 'patternContentUnits', 'markerWidth',
    'markerHeight', 'markerUnits', 'refX', 'refY',
  ]);

  const SKIP_PROPS = new Set([
    'children', 'className', 'style', 'ref', 'key', 'dangerouslySetInnerHTML',
    'autoFocus', 'spellCheck', 'readOnly', 'draggable', 'tabIndex', 'contentEditable',
    'defaultValue', 'defaultChecked',
  ]);

  function attributeName(name) {
    if (SVG_ATTRS.has(name)) return name;
    return name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
  }

  function attributesFor(props) {
    const out = [];
    if (props.className) out.push(` class="${escapeHtml(props.className)}"`);
    for (const [name, value] of Object.entries(props)) {
      if (SKIP_PROPS.has(name)) continue;
      if (name.startsWith('on')) continue;
      if (name.startsWith('data-') || name.startsWith('aria-')) {
        if (value !== false && value !== null && value !== undefined) {
          out.push(` ${name}="${escapeHtml(value)}"`);
        }
        continue;
      }
      if (name === 'style') continue;
      if (value === null || value === undefined || value === false) continue;
      if (typeof value === 'function' || typeof value === 'object') continue;
      if (name === 'autoFocus') continue;
      out.push(` ${attributeName(name)}="${escapeHtml(value)}"`);
    }
    return out.join('');
  }

  function fakeNode(className) {
    const width = viewportWidth;
    return {
      className: className || '',
      clientWidth: width,
      scrollTop: 0,
      contains: () => true,
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height: 1000, bottom: 1000 }),
      addEventListener() {},
      removeEventListener() {},
    };
  }

  function renderElement(node, key) {
    if (node === null || node === undefined || node === false || node === true) return '';
    if (Array.isArray(node)) return node.map((child, index) => renderElement(child, `${key}.${index}`)).join('');
    if (typeof node === 'string' || typeof node === 'number') return escapeHtml(node);
    if (typeof node === 'function') return renderElement({ type: node, props: {} }, key);
    if (typeof node !== 'object' || !node.type) return '';

    const { type, props } = node;
    const children = props.children || [];

    if (typeof type === 'function') {
      // 组件名必须进 key：同一路径换组件（Library → Reader → Review）时，
      // 否则会复用上一个组件的 hook 槽，state 全部串到别的组件上。
      const instance = instanceFor(key + '<' + (type.name || 'anon') + '>');
      const previous = CURRENT;
      const previousIndex = HOOK;
      CURRENT = instance;
      HOOK = 0;
      let output;
      try {
        output = type(props);
      } finally {
        CURRENT = previous;
        HOOK = previousIndex;
      }
      return renderElement(output, `${key}<${type.name || 'anon'}>`);
    }

    if (typeof type !== 'string') return '';
    const attributes = [];
    if (props.style) attributes.push(` style="${escapeHtml(styleText(props.style))}"`);
    attributes.push(attributesFor(props));

    const record = { type, props, key, node: null };
    if (props.ref && typeof props.ref === 'object') {
      record.node = fakeNode(props.className);
      props.ref.current = record.node;
    }
    hostNodes.push(record);

    // <textarea value="..."> 是无效 HTML：浏览器只认标签里的文本。不转成子节点，
    // 截图里就永远是空框（编辑态看起来像丢了内容）。
    const inner = type === 'textarea' && typeof props.value === 'string'
      ? escapeHtml(props.value)
      : renderElement(children, `${key}>${type}`);
    return `<${type}${attributes.join('')}>${inner}</${type}>`;
  }

  function runEffects() {
    const batch = pendingEffects;
    pendingEffects = [];
    for (const effect of batch) {
      const previous = effect.instance.cleanups[effect.index];
      if (typeof previous === 'function') {
        try { previous(); } catch { /* ignore */ }
      }
      effect.instance.effects[effect.index] = { deps: effect.deps };
      let cleanup;
      try {
        cleanup = effect.fn();
      } catch (error) {
        throw new Error(`effect threw: ${error && error.message}`);
      }
      if (typeof cleanup === 'function') effect.instance.cleanups[effect.index] = cleanup;
      else delete effect.instance.cleanups[effect.index];
    }
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  let currentTree = null;

  async function render(tree) {
    currentTree = tree;
    let html = '';
    for (let pass = 0; pass < 40; pass += 1) {
      dirty = false;
      hostNodes.length = 0;
      html = renderElement(tree, 'root');
      runEffects();
      await tick();
      if (!dirty && pendingEffects.length === 0) break;
    }
    return html;
  }

  async function update() {
    return render(currentTree);
  }

  function findByClass(fragment) {
    return hostNodes.filter((node) => {
      const cls = node.props.className;
      return typeof cls === 'string' && cls.split(/\s+/).includes(fragment);
    });
  }

  function setViewportWidth(width) {
    const next = Number(width);
    if (Number.isFinite(next) && next > 0) viewportWidth = next;
  }

  function reset() {
    instances.clear();
    hostNodes.length = 0;
    pendingEffects = [];
    currentTree = null;
    CURRENT = null;
    HOOK = 0;
    dirty = false;
  }

  return {
    React,
    createElement,
    render,
    update,
    findByClass,
    hostNodes,
    setViewportWidth,
    reset,
    get tick() { return tick; },
  };
}
