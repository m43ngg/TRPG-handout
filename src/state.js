// IndexedDB-backed store for handouts.
// Schema: { id, title, html, tags: string[], createdAt, updatedAt }

const DB_NAME = "handout-editor";
const DB_VERSION = 2;
const STORE = "handouts";
const TSTORE = "templates";

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt");
      }
      if (!db.objectStoreNames.contains(TSTORE)) {
        db.createObjectStore(TSTORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function withStore(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    const result = fn(store);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function uid() {
  return "h_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export async function listAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = req.result || [];
      items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function get(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function put(doc) {
  const now = Date.now();
  const record = {
    id: doc.id || uid(),
    title: doc.title || "",
    html: doc.html || "",
    tags: Array.isArray(doc.tags) ? [...new Set(doc.tags.filter(Boolean))] : [],
    createdAt: doc.createdAt || now,
    updatedAt: now,
    ...(doc.templateId ? { templateId: doc.templateId } : {}),
    ...(doc.slotValues ? { slotValues: doc.slotValues } : {}),
  };
  await withStore("readwrite", (store) => store.put(record));
  return record;
}

export async function remove(id) {
  await withStore("readwrite", (store) => store.delete(id));
}

// ---------- templates ----------

async function withTStore(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TSTORE, mode);
    const store = tx.objectStore(TSTORE);
    const result = fn(store);
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function putTemplate(tmpl) {
  const now = Date.now();
  const record = {
    id: tmpl.id || "t_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    name: tmpl.name || "새 템플릿",
    html: tmpl.html || "",
    hasDesc: !!tmpl.hasDesc,
    folder: tmpl.folder || "",
    createdAt: tmpl.createdAt || now,
  };
  await withTStore("readwrite", (s) => s.put(record));
  return record;
}

export async function listTemplates() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TSTORE, "readonly");
    const req = tx.objectStore(TSTORE).getAll();
    req.onsuccess = () =>
      resolve((req.result || []).sort((a, b) => b.createdAt - a.createdAt));
    req.onerror = () => reject(req.error);
  });
}

export async function getTemplate(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TSTORE, "readonly");
    const req = tx.objectStore(TSTORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function removeTemplate(id) {
  await withTStore("readwrite", (s) => s.delete(id));
}

const INLINE_TAGS = /^(p|h[1-6]|span|li|a|b|i|strong|em|small|mark|sub|sup)$/i;

// Replace only the visible text inside a slot element, keeping the whole nested
// structure (the <p> that holds text-align, the <span> that holds color/font,
// etc.) intact. This is how title/desc keep their original styling.
function setSlotText(doc, el, text) {
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  if (nodes.length === 0) {
    el.textContent = text;
  } else {
    nodes[0].textContent = text;
    for (let i = 1; i < nodes.length; i++) nodes[i].textContent = "";
  }
}

// Collect inheritable text styling (align/color/font…) from a placeholder so
// the body content can inherit the template's look even when we replace it.
function inheritableStyle(el) {
  const props = [
    "text-align", "color", "font-family", "font-size",
    "font-weight", "font-style", "line-height", "letter-spacing",
  ];
  const got = {};
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    for (const p of props) {
      if (!got[p] && node.style && node.style.getPropertyValue(p)) {
        got[p] = node.style.getPropertyValue(p);
      }
    }
    for (const c of node.children) scan(c);
  };
  scan(el);
  return Object.entries(got).map(([k, v]) => `${k}: ${v}`).join("; ");
}

export function renderTemplate(templateHtml, { title = "", desc = "", showDesc = true, body = "" } = {}) {
  const doc = new DOMParser().parseFromString(templateHtml, "text/html");

  const titleEl = doc.querySelector('[data-slot="title"]');
  if (titleEl) setSlotText(doc, titleEl, title);

  const descEl = doc.querySelector('[data-slot="desc"]');
  if (descEl) {
    if (!showDesc || !desc.trim()) {
      (descEl.closest("tr") || descEl).remove();
    } else {
      setSlotText(doc, descEl, desc);
    }
  }

  // Body is rich HTML: wrap it in a div that inherits the placeholder's styling
  // (centering, color, font) so plain body text matches the template look,
  // while the user's own formatting still overrides via the inner elements.
  const bodyEl = doc.querySelector('[data-slot="body"]');
  if (bodyEl) {
    const wrap = doc.createElement("div");
    const inherited = inheritableStyle(bodyEl);
    if (inherited) wrap.setAttribute("style", inherited);
    wrap.innerHTML = body || "<p></p>";
    if (INLINE_TAGS.test(bodyEl.tagName)) {
      bodyEl.replaceWith(wrap);
    } else {
      bodyEl.innerHTML = "";
      bodyEl.appendChild(wrap);
    }
  }

  return doc.body.innerHTML;
}

export async function create(seed = {}) {
  return put({
    id: uid(),
    title: seed.title || "",
    html: seed.html || "<p></p>",
    tags: seed.tags || [],
    createdAt: Date.now(),
    templateId: seed.templateId,
    slotValues: seed.slotValues,
  });
}

// ---------- search ----------

const stripTags = (html) => (html || "").replace(/<[^>]+>/g, " ");

export function matches(doc, { text, tags }) {
  if (tags && tags.length) {
    const docTags = new Set((doc.tags || []).map((t) => t.toLowerCase()));
    for (const t of tags) {
      if (!docTags.has(t.toLowerCase())) return false;
    }
  }
  if (text) {
    const q = text.toLowerCase();
    const hay = (
      (doc.title || "") + " " + stripTags(doc.html)
    ).toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function collectAllTags(docs) {
  const seen = new Map(); // lower → original
  for (const d of docs) {
    for (const t of d.tags || []) {
      const k = t.toLowerCase();
      if (!seen.has(k)) seen.set(k, t);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, "ko"));
}

// ---------- backup ----------

export async function exportAll() {
  const [items, templates] = await Promise.all([listAll(), listTemplates()]);
  return {
    format: "handout-editor",
    version: 2,
    exportedAt: Date.now(),
    items,
    templates,
  };
}

export async function importAll(payload, { replace = false } = {}) {
  if (!payload || payload.format !== "handout-editor" || !Array.isArray(payload.items)) {
    throw new Error("올바르지 않은 백업 파일입니다");
  }
  if (replace) {
    await withStore("readwrite", (store) => store.clear());
    await withTStore("readwrite", (s) => s.clear());
  }
  let count = 0;
  for (const it of payload.items) {
    if (!it || typeof it !== "object") continue;
    await put({
      id: it.id,
      title: it.title || "",
      html: it.html || "",
      tags: it.tags || [],
      createdAt: it.createdAt,
      templateId: it.templateId,
      slotValues: it.slotValues,
    });
    count++;
  }
  if (Array.isArray(payload.templates)) {
    for (const t of payload.templates) {
      if (!t || typeof t !== "object") continue;
      await putTemplate(t);
    }
  }
  return count;
}

// ---------- debounced autosave ----------

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      fn(...args);
    }, ms);
  };
  wrapped.flush = (...args) => {
    if (t) clearTimeout(t);
    t = null;
    fn(...args);
  };
  wrapped.cancel = () => {
    if (t) clearTimeout(t);
    t = null;
  };
  return wrapped;
}
