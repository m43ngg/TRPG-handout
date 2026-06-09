// Gallery (left panel) rendering. Pure render functions — given the docs
// array, the active doc id, and the current filter, produces DOM.

import { makeChip, colorsFor } from "./tags.js";

export function renderGallery({
  container,
  docs,
  activeId,
  filter,
  onSelect,
  selectMode = false,
  selectedIds = null,
  onToggleSelect,
}) {
  container.innerHTML = "";
  const filtered = docs.filter((d) => matchesFilter(d, filter));

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.padding = "12px";
    empty.style.textAlign = "center";
    empty.textContent = docs.length === 0 ? "아직 핸드아웃이 없어요. + 버튼으로 추가하세요." : "검색 결과 없음";
    container.appendChild(empty);
    return;
  }

  for (const doc of filtered) {
    const card = document.createElement("div");
    card.className = "card";
    card.role = "listitem";
    card.dataset.id = doc.id;
    if (doc.id === activeId) card.classList.add("active");

    if (selectMode) {
      card.classList.add("select-mode");
      const checked = selectedIds?.has(doc.id);
      if (checked) card.classList.add("selected");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "card-check";
      cb.checked = !!checked;
      cb.addEventListener("click", (e) => {
        e.stopPropagation();
        onToggleSelect?.(doc.id);
      });
      card.appendChild(cb);
    }

    const meta = document.createElement("div");
    meta.className = "meta";

    const title = document.createElement("div");
    title.className = "title";
    title.textContent = doc.title || "제목 없음";
    meta.appendChild(title);

    // Plain-text preview (first ~80 chars of body, stripped of tags). Gives
    // a hint of content without the hopelessly-tiny scaled-pixel thumbnail.
    const stripped = (doc.html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (stripped) {
      const snippet = document.createElement("div");
      snippet.className = "snippet";
      snippet.textContent = stripped.slice(0, 80);
      meta.appendChild(snippet);
    }

    if (doc.tags && doc.tags.length) {
      const tagsDiv = document.createElement("div");
      tagsDiv.className = "tags";
      for (const t of doc.tags) {
        tagsDiv.appendChild(makeChip({ name: t, removable: false }));
      }
      meta.appendChild(tagsDiv);
    }

    card.appendChild(meta);
    card.addEventListener("click", () => {
      if (selectMode) onToggleSelect?.(doc.id);
      else onSelect?.(doc.id);
    });
    container.appendChild(card);
  }
}

function matchesFilter(doc, { text, tags }) {
  if (tags && tags.length) {
    const docTags = new Set((doc.tags || []).map((t) => t.toLowerCase()));
    for (const t of tags) {
      if (!docTags.has(t.toLowerCase())) return false;
    }
  }
  if (text) {
    const q = text.toLowerCase();
    const stripped = (doc.html || "").replace(/<[^>]+>/g, " ");
    if (!((doc.title || "") + " " + stripped).toLowerCase().includes(q)) return false;
  }
  return true;
}

// Render the "active tag" chips that the user is currently filtering by.
export function renderActiveTags({ container, tags, onRemove }) {
  container.innerHTML = "";
  for (const t of tags) {
    container.appendChild(makeChip({ name: t, removable: true, onRemove }));
  }
}

// Render an autocomplete dropdown of tag suggestions.
export function renderTagSuggest({ container, suggestions, onPick }) {
  container.innerHTML = "";
  if (!suggestions.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  for (const s of suggestions) {
    const btn = document.createElement("button");
    btn.type = "button";
    const { bg, fg } = colorsFor(s);
    btn.innerHTML = `<span class="tag-chip" style="--chip-bg:${bg};--chip-fg:${fg}">#${escapeHtml(s)}</span>`;
    btn.addEventListener("mousedown", (e) => {
      // mousedown to fire before the input's blur, which closes the panel.
      e.preventDefault();
      onPick?.(s);
    });
    container.appendChild(btn);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}
