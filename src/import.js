// External HTML cleanup.
//
// Goal: take HTML from Google Docs / arbitrary web pages and turn it into the
// shape the 코코핸드아웃 sanitizer accepts:
//   1. Resolve all <style> rules and class-based selectors into inline `style="..."`
//      (sanitizer strips class/id, so anything not inlined is lost).
//   2. Filter inline CSS to the property whitelist; flag the rest in warnings.
//   3. Drop disallowed tags entirely; unwrap their children when reasonable.
//   4. Drop non-https / non-data-image img src.
//
// The cascade-resolving step uses a sandbox iframe so the browser does the
// CSS specificity and inheritance work for us. Resolved styles are diffed
// against a fresh same-tag element to keep only meaningfully-set properties.

const ALLOWED_TAGS = new Set([
  "DIV", "P", "SPAN", "BR", "B", "I", "STRONG", "EM", "U", "S", "A", "IMG",
  "UL", "OL", "LI", "BLOCKQUOTE", "CODE", "PRE", "HR",
  "H1", "H2", "H3", "H4", "H5", "H6",
  "SUB", "SUP", "SMALL", "MARK",
  "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD",
  "CAPTION", "COLGROUP", "COL",
]);

const ALLOWED_ATTRS = {
  "*": ["style", "title"],
  IMG: ["src", "alt", "title", "width", "height", "style"],
  A: ["href", "title", "rel", "style"],
  TD: ["colspan", "rowspan", "width", "height", "style", "title"],
  TH: ["colspan", "rowspan", "width", "height", "style", "title"],
  COL: ["span", "width", "style"],
  COLGROUP: ["span", "style"],
};

const CSS_EXACT = new Set([
  "color", "text-align", "text-indent", "text-transform", "text-shadow",
  "line-height", "letter-spacing", "word-spacing", "white-space",
  "word-break", "word-wrap", "overflow-wrap",
  "width", "height", "min-width", "max-width", "min-height", "max-height",
  "box-sizing", "box-shadow",
  "border-collapse", "border-spacing",
  "display", "vertical-align", "float", "clear",
  "visibility", "opacity",
  "caption-side", "empty-cells", "table-layout",
]);

const CSS_PREFIX = [
  "background",
  "text-decoration",
  "font",
  "margin",
  "padding",
  "border",       // border, border-radius, border-color, etc.
  "outline",
  "overflow",
  "list-style",
];

const CSS_BLOCKED_EXACT = new Set([
  "position", "z-index", "transform", "transition", "animation",
  "top", "left", "right", "bottom",
]);

function isAllowedCssProp(prop) {
  if (CSS_BLOCKED_EXACT.has(prop)) return false;
  if (CSS_EXACT.has(prop)) return true;
  for (const p of CSS_PREFIX) {
    if (prop === p || prop.startsWith(p + "-")) return true;
  }
  return false;
}

// `url(...)` must point to https:// or data: only.
function isSafeCssValue(value) {
  if (!value) return true;
  if (/expression\s*\(/i.test(value)) return false;
  if (/javascript:/i.test(value)) return false;
  if (/@import/i.test(value)) return false;
  const urls = value.match(/url\s*\(\s*(['"]?)([^'")]+)\1\s*\)/gi);
  if (urls) {
    for (const u of urls) {
      const m = u.match(/url\s*\(\s*(['"]?)([^'")]+)\1\s*\)/i);
      if (!m) continue;
      const dest = m[2].trim();
      if (!/^https:\/\//i.test(dest) && !/^data:image\//i.test(dest)) {
        return false;
      }
    }
  }
  return true;
}

function isSafeImgSrc(src) {
  if (!src) return false;
  return /^https:\/\//i.test(src) || /^data:image\//i.test(src);
}

function isSafeHref(href) {
  if (!href) return false;
  return /^https:\/\//i.test(href);
}

// ---------- inline style filtering ----------

function filterInlineStyle(styleText, warnings) {
  if (!styleText) return "";
  const decls = [];
  for (const raw of styleText.split(";")) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const prop = raw.slice(0, idx).trim().toLowerCase();
    const value = raw.slice(idx + 1).trim();
    if (!prop || !value) continue;
    if (!isAllowedCssProp(prop)) {
      warnings.add(`삭제된 CSS: ${prop}`);
      continue;
    }
    if (!isSafeCssValue(value)) {
      warnings.add(`삭제된 안전하지 않은 값: ${prop}`);
      continue;
    }
    decls.push(`${prop}: ${value}`);
  }
  return decls.join("; ");
}

// ---------- cascade resolution via sandbox iframe ----------

// Snapshot every relevant computed property of an element.
function snapshotComputed(cs) {
  const out = {};
  // Collect all whitelisted properties. We enumerate the computed style by
  // walking its indexable list (each browser exposes every declared property
  // including longhands).
  for (let i = 0; i < cs.length; i++) {
    const prop = cs[i];
    if (isAllowedCssProp(prop)) {
      out[prop] = cs.getPropertyValue(prop);
    }
  }
  return out;
}

// Properties that inherit from parent in CSS. For these, we skip writing
// inline if the element's computed value matches its parent's — they'd be
// inherited anyway, and writing them would bloat every span/p with the page's
// default font-family.
//
// Non-inheritable properties (margin, padding, border, display, background…)
// are written even when they match the parent, because removing the parent's
// rule wouldn't change the child's value, so the child genuinely has its own
// (e.g. UA default <p> margin needs to survive when the 코코핸드아웃 host
// strips its own block margins).
const INHERITED_PROPS = new Set([
  "color", "font-family", "font-size", "font-weight", "font-style",
  "font-variant", "font-stretch", "line-height", "letter-spacing",
  "word-spacing", "text-align", "text-indent", "text-transform",
  "white-space", "word-break", "overflow-wrap",
  "list-style", "list-style-type", "list-style-position", "list-style-image",
  "visibility", "caption-side", "empty-cells",
]);

// Resolve all CSS into inline style attributes on each element. After this,
// <style> blocks and class attributes can be safely dropped.
function resolveCascade(html, warnings) {
  return new Promise((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.left = "-9999px";
    iframe.style.width = "800px";
    iframe.style.height = "600px";
    iframe.setAttribute("sandbox", "allow-same-origin");
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument;
    doc.open();
    doc.write("<!doctype html><html><head></head><body></body></html>");
    doc.close();

    // Inject the user's HTML. If it includes a full document, just use the body.
    const wrapper = doc.createElement("div");
    wrapper.innerHTML = html;
    doc.body.appendChild(wrapper);

    // Defer one frame so styles compute.
    requestAnimationFrame(() => {
      const all = wrapper.querySelectorAll("*");
      const view = iframe.contentWindow;

      // Capture computed styles for every element BEFORE we mutate any of them
      // (mutations invalidate layout and rewrites would feed back into
      // descendants' computed values). Includes wrapper so root elements can
      // be diffed against it.
      const snapshots = new Map();
      snapshots.set(wrapper, snapshotComputed(view.getComputedStyle(wrapper)));
      for (const el of all) {
        const tag = el.tagName;
        if (tag === "STYLE" || tag === "SCRIPT" || tag === "LINK" || tag === "META") continue;
        snapshots.set(el, snapshotComputed(view.getComputedStyle(el)));
      }

      // Write back: inheritable props only if they differ from parent; other
      // props unconditionally.
      for (const [el, snap] of snapshots) {
        if (el === wrapper) continue;
        const parentSnap = snapshots.get(el.parentElement) || {};
        const inlineDecls = parseDeclarations(el.getAttribute("style") || "");

        for (const [prop, value] of Object.entries(snap)) {
          if (!value) continue;
          if (INHERITED_PROPS.has(prop) && parentSnap[prop] === value) continue;
          if (!isSafeCssValue(value)) continue;
          if (!(prop in inlineDecls)) {
            inlineDecls[prop] = value;
          }
        }

        const merged = Object.entries(inlineDecls)
          .map(([p, v]) => `${p}: ${v}`)
          .join("; ");
        if (merged) el.setAttribute("style", merged);
      }

      const result = wrapper.innerHTML;
      document.body.removeChild(iframe);
      resolve(result);
    });
  });
}

function parseDeclarations(styleText) {
  const out = {};
  if (!styleText) return out;
  for (const raw of styleText.split(";")) {
    const idx = raw.indexOf(":");
    if (idx < 0) continue;
    const prop = raw.slice(0, idx).trim().toLowerCase();
    const value = raw.slice(idx + 1).trim();
    if (prop && value) out[prop] = value;
  }
  return out;
}

// ---------- tag/attribute sanitizing pass ----------

function sanitizeTree(rootHtml, warnings) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div id="root">${rootHtml}</div>`, "text/html");
  const root = doc.getElementById("root");

  // Walk in a snapshot to allow mutation.
  const all = Array.from(root.querySelectorAll("*"));
  for (const el of all) {
    if (!el.isConnected) continue;
    const tag = el.tagName;

    if (tag === "STYLE" || tag === "SCRIPT" || tag === "LINK" || tag === "META" || tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED") {
      el.remove();
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown tags rather than deleting them — preserves text and
      // any allowed descendants. Already-removed dangerous tags (STYLE,
      // SCRIPT, IFRAME, ...) were handled above.
      unwrap(el);
      continue;
    }

    // Image src safety.
    if (tag === "IMG") {
      const src = el.getAttribute("src");
      if (!isSafeImgSrc(src)) {
        warnings.add(`삭제된 이미지 (https:// 또는 data:image/ 만 허용): ${src?.slice(0, 60) || "빈 src"}`);
        el.remove();
        continue;
      }
    }

    if (tag === "A") {
      const href = el.getAttribute("href");
      if (!isSafeHref(href)) {
        warnings.add(`링크 https://로 변환 필요 또는 삭제: ${href?.slice(0, 60)}`);
        el.removeAttribute("href");
      }
      // Force safe rel.
      el.setAttribute("rel", "noopener noreferrer");
    }

    // Filter attributes.
    const allowed = new Set([
      ...(ALLOWED_ATTRS["*"] || []),
      ...(ALLOWED_ATTRS[tag] || []),
    ]);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (!allowed.has(name)) {
        el.removeAttribute(attr.name);
      }
    }

    // Filter inline style.
    const style = el.getAttribute("style");
    if (style) {
      const filtered = filterInlineStyle(style, warnings);
      if (filtered) el.setAttribute("style", filtered);
      else el.removeAttribute("style");
    }
  }

  return root.innerHTML;
}

function unwrap(el) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

// ---------- public API ----------

export async function importExternalHTML(rawHtml) {
  const warnings = new Set();
  // Quick guard against absurdly large input — anything over ~2MB after trim
  // is almost certainly a base64-image-heavy single-page snapshot that the
  // iframe approach will struggle with.
  if (rawHtml.length > 2_000_000) {
    warnings.add("입력이 너무 큽니다 (2MB 초과). 일부만 처리되었습니다.");
    rawHtml = rawHtml.slice(0, 2_000_000);
  }

  const cascaded = await resolveCascade(rawHtml, warnings);
  const sanitized = sanitizeTree(cascaded, warnings);
  return {
    html: sanitized,
    warnings: [...warnings],
  };
}
