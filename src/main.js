// Wires the whole app together: IndexedDB-backed state ↔ Tiptap editor ↔ UI.

import * as store from "./state.js";
import { createEditor, refreshToolbar, runCommand } from "./editor.js";
import { importExternalHTML } from "./import.js";
import { processImageFile, imagesFromTransfer } from "./image.js";
import { copyHTML } from "./clipboard.js";
import { renderGallery, renderActiveTags, renderTagSuggest } from "./gallery.js";
import { makeChip, normalizeTagName } from "./tags.js";
import { openSlotPicker } from "./slot-picker.js";

// ---------- DOM refs ----------

const $ = (sel) => document.querySelector(sel);
const galleryEl = $("#gallery");
const titleInput = $("#title-input");
const tagInput = $("#tag-input");
const docTagsEl = $("#doc-tags");
const docTagSuggestEl = $("#doc-tag-suggest");
const searchInput = $("#search-input");
const activeTagsEl = $("#active-tags");
const tagSuggestEl = $("#tag-suggest");
const toolbarEl = $("#toolbar");
const editorMount = $("#editor");
const saveStatusEl = $("#save-status");
const toastEl = $("#toast");
const pasteDialog = $("#paste-dialog");
const pasteWarningsEl = $("#paste-warnings");
const importFileInput = $("#import-file");
const templateListEl = $("#template-list");
const slotFieldsPanel = $("#slot-fields-panel");
const slotTitleInput = $("#slot-title-input");
const slotDescRow = $("#slot-desc-row");
const slotDescToggle = $("#slot-desc-toggle");
const slotDescInput = $("#slot-desc-input");
const slotPreview = $("#slot-preview");
const slotPreviewBody = $("#slot-preview-body");
const workArea = $("#work-area");
const templateSaveBtn = $("#template-save-btn");

// ---------- app state ----------

const appState = {
  docs: [],
  activeId: null,
  filter: { text: "", tags: [] },
  view: "card",
  allTags: [],
  suppressSave: false,
  templates: [],
  activeTemplate: null,  // loaded template record when in slot mode
  collapsedFolders: new Set(),  // folder names that are collapsed
  hdSelectMode: false,
  hdSelected: new Set(),    // selected handout ids
  tlSelectMode: false,
  tlSelected: new Set(),    // selected template ids
};

let editor = null;

const saveActiveDebounced = store.debounce(saveActive, 1000);

// ---------- init ----------

async function init() {
  appState.docs = await store.listAll();
  appState.allTags = store.collectAllTags(appState.docs);
  appState.templates = await store.listTemplates();

  if (appState.docs.length === 0) {
    const seed = await store.create({
      title: "안녕하세요",
      html: "<p>여기는 새 핸드아웃입니다. 외부 디자인 템플릿을 붙여넣거나 직접 작성해보세요.</p>",
      tags: ["메모"],
    });
    appState.docs = [seed];
    appState.allTags = ["메모"];
  }

  appState.activeId = appState.docs[0].id;
  const firstDoc = appState.docs[0];

  editor = createEditor({
    element: editorMount,
    content: firstDoc.templateId ? (firstDoc.slotValues?.body || "<p></p>") : firstDoc.html,
    onUpdate: handleEditorUpdate,
    onSelectionUpdate: () => refreshToolbar(editor, toolbarEl),
  });

  bindToolbar();
  bindSidebar();
  bindHeader();
  bindTagInput();
  bindEditorMount();
  bindSideTabs();
  bindSlotDesc();
  bindSelectBars();

  // Enter slot mode if first doc is template-based
  if (firstDoc.templateId) {
    await enterSlotMode(firstDoc);
  } else {
    templateSaveBtn.hidden = false;
  }

  renderAll();
}

// ---------- render ----------

function renderAll() {
  galleryEl.className = "gallery " + (appState.view === "card" ? "view-card" : "view-list");

  renderGallery({
    container: galleryEl,
    docs: appState.docs,
    activeId: appState.activeId,
    filter: appState.filter,
    onSelect: selectDoc,
    selectMode: appState.hdSelectMode,
    selectedIds: appState.hdSelected,
    onToggleSelect: toggleHandoutSelect,
  });

  renderActiveTags({
    container: activeTagsEl,
    tags: appState.filter.tags,
    onRemove: (name) => {
      appState.filter.tags = appState.filter.tags.filter(
        (t) => t.toLowerCase() !== name.toLowerCase(),
      );
      renderAll();
    },
  });

  const active = currentDoc();
  if (active) {
    if (titleInput.value !== active.title) titleInput.value = active.title;
    renderDocTags(active);
  }
}

function renderDocTags(doc) {
  docTagsEl.innerHTML = "";
  for (const t of doc.tags || []) {
    docTagsEl.appendChild(
      makeChip({
        name: t,
        removable: true,
        onRemove: async (name) => {
          doc.tags = doc.tags.filter(
            (x) => x.toLowerCase() !== name.toLowerCase(),
          );
          await persist(doc);
          renderAll();
        },
      }),
    );
  }
}

function renderTemplateGallery() {
  templateListEl.innerHTML = "";
  if (appState.templates.length === 0) {
    templateListEl.innerHTML = '<p class="tl-empty">저장된 템플릿 없음<br><small>핸드아웃 탭에서 디자인을 붙여넣은 뒤<br>"📐 템플릿 저장" 버튼으로 등록하세요.</small></p>';
    return;
  }

  // Group by folder (empty folder = "폴더 없음" at bottom)
  const groups = new Map(); // folderName → tmpl[]
  for (const tmpl of appState.templates) {
    const key = tmpl.folder || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tmpl);
  }

  // Sorted: named folders first (alphabetical), then unfiled
  const sortedKeys = [...groups.keys()].sort((a, b) => {
    if (a === "" && b !== "") return 1;
    if (b === "" && a !== "") return -1;
    return a.localeCompare(b, "ko");
  });

  for (const folderKey of sortedKeys) {
    const templates = groups.get(folderKey);
    const collapsed = appState.collapsedFolders.has(folderKey);

    // Folder header (clickable to collapse/expand)
    const header = document.createElement("div");
    header.className = "tl-folder-header" + (collapsed ? " collapsed" : "");
    header.innerHTML = `<span class="tl-folder-caret">${collapsed ? "▶" : "▼"}</span><span class="tl-folder-icon">📁</span><span class="tl-folder-name">${escapeHtml(folderKey || "폴더 없음")}</span><span class="tl-folder-count">${templates.length}</span>`;
    header.addEventListener("click", () => {
      if (appState.collapsedFolders.has(folderKey)) appState.collapsedFolders.delete(folderKey);
      else appState.collapsedFolders.add(folderKey);
      renderTemplateGallery();
    });
    templateListEl.appendChild(header);

    if (collapsed) continue;

    for (const tmpl of templates) {
      const card = document.createElement("div");
      card.className = "template-card";
      card.dataset.id = tmpl.id;
      const sel = appState.tlSelectMode;
      const checked = appState.tlSelected.has(tmpl.id);
      if (sel) card.classList.add("select-mode");
      if (checked) card.classList.add("selected");
      card.innerHTML = `
        ${sel ? `<input type="checkbox" class="tc-check" data-id="${tmpl.id}" ${checked ? "checked" : ""} />` : ""}
        <div class="tc-name">${escapeHtml(tmpl.name)}</div>
        <div class="tc-meta">${tmpl.hasDesc ? "제목 · 부연설명 · 본문" : "제목 · 본문"}</div>
        <div class="tc-folder-row">
          <span class="tc-folder-label">폴더</span>
          <input class="tc-folder-input" type="text" value="${escapeHtml(tmpl.folder || "")}" placeholder="폴더 이름 입력" data-id="${tmpl.id}" list="folder-datalist" />
        </div>
        <div class="tc-actions">
          <button class="tc-use" data-id="${tmpl.id}">이 템플릿으로 만들기</button>
          <button class="tc-del" data-id="${tmpl.id}" title="템플릿 삭제">🗑</button>
        </div>
      `;
      if (sel) {
        card.addEventListener("click", (e) => {
          if (e.target.closest(".tc-folder-input")) return;
          toggleTemplateSelect(tmpl.id);
        });
      }
      templateListEl.appendChild(card);
    }
  }

  // Datalist for folder autocomplete
  const existingFolders = [...new Set(appState.templates.map((t) => t.folder).filter(Boolean))];
  let dl = document.getElementById("folder-datalist");
  if (!dl) { dl = document.createElement("datalist"); dl.id = "folder-datalist"; document.body.appendChild(dl); }
  dl.innerHTML = existingFolders.map((f) => `<option value="${escapeHtml(f)}">`).join("");

  templateListEl.querySelectorAll(".tc-use").forEach((btn) => {
    btn.addEventListener("click", () => newFromTemplate(btn.dataset.id));
  });
  templateListEl.querySelectorAll(".tc-del").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tmpl = appState.templates.find((t) => t.id === btn.dataset.id);
      if (!tmpl) return;
      if (!confirm(`"${tmpl.name}" 템플릿을 삭제할까요?\n이 템플릿으로 만든 핸드아웃은 유지됩니다.`)) return;
      await store.removeTemplate(tmpl.id);
      appState.templates = appState.templates.filter((t) => t.id !== tmpl.id);
      renderTemplateGallery();
      toast("템플릿 삭제됨");
    });
  });
  templateListEl.querySelectorAll(".tc-folder-input").forEach((input) => {
    input.addEventListener("change", async () => {
      const tmpl = appState.templates.find((t) => t.id === input.dataset.id);
      if (!tmpl) return;
      tmpl.folder = input.value.trim();
      await store.putTemplate(tmpl);
      appState.templates = await store.listTemplates();
      renderTemplateGallery();
    });
  });
}

// ---------- slot mode ----------

async function enterSlotMode(doc) {
  const tmpl = await store.getTemplate(doc.templateId);
  appState.activeTemplate = tmpl;

  if (!tmpl) {
    // Template was deleted — fall back to plain editing of the rendered html.
    exitSlotMode(doc);
    return;
  }

  doc.slotValues = doc.slotValues || {};

  // Body editor gets slot body content
  appState.suppressSave = true;
  editor.commands.setContent(doc.slotValues.body || "<p></p>", false);
  appState.suppressSave = false;

  // Slot fields panel
  slotFieldsPanel.hidden = false;
  slotTitleInput.value = doc.slotValues.title || "";

  if (tmpl.hasDesc) {
    slotDescRow.hidden = false;
    slotDescToggle.checked = doc.slotValues.showDesc !== false;
    slotDescInput.value = doc.slotValues.desc || "";
    slotDescInput.disabled = !slotDescToggle.checked;
  } else {
    slotDescRow.hidden = true;
  }

  // Live preview on, hide the plain title bar input (slot title drives it)
  slotPreview.hidden = false;
  workArea.classList.add("split");
  titleInput.parentElement.classList.add("slot-mode");
  templateSaveBtn.hidden = true;

  updateSlotPreview();
}

function exitSlotMode(doc) {
  appState.activeTemplate = null;
  slotFieldsPanel.hidden = true;
  slotPreview.hidden = true;
  workArea.classList.remove("split");
  titleInput.parentElement.classList.remove("slot-mode");
  templateSaveBtn.hidden = false;

  appState.suppressSave = true;
  editor.commands.setContent(doc?.html || "<p></p>", false);
  appState.suppressSave = false;
}

// Re-render the live preview from the current doc's slot values + editor body.
function updateSlotPreview() {
  const doc = currentDoc();
  if (!doc || !appState.activeTemplate) return;
  const sv = {
    title: doc.slotValues?.title || "",
    desc: doc.slotValues?.desc || "",
    showDesc: doc.slotValues?.showDesc !== false,
    body: editor.getHTML(),
  };
  slotPreviewBody.innerHTML = store.renderTemplate(appState.activeTemplate.html, sv);
}

// ---------- editor & save ----------

function currentDoc() {
  return appState.docs.find((d) => d.id === appState.activeId) || null;
}

function handleEditorUpdate() {
  if (appState.suppressSave) return;
  refreshToolbar(editor, toolbarEl);
  if (appState.activeTemplate) updateSlotPreview();
  setSaveStatus("저장 중…");
  saveActiveDebounced();
}

async function saveActive() {
  const doc = currentDoc();
  if (!doc || !editor) return;

  if (doc.templateId && appState.activeTemplate) {
    doc.slotValues = doc.slotValues || {};
    doc.slotValues.body = editor.getHTML();
    doc.html = store.renderTemplate(appState.activeTemplate.html, doc.slotValues);
  } else {
    doc.html = editor.getHTML();
  }

  await persist(doc);
}

async function persist(doc) {
  const saved = await store.put(doc);
  const idx = appState.docs.findIndex((d) => d.id === saved.id);
  if (idx >= 0) appState.docs[idx] = saved;
  appState.allTags = store.collectAllTags(appState.docs);
  setSaveStatus("저장됨");
  updateActiveCardInPlace(saved);
  renderDocTags(saved);
}

function updateActiveCardInPlace(doc) {
  const card = galleryEl.querySelector(`.card[data-id="${doc.id}"]`);
  if (!card) return;
  const titleEl = card.querySelector(".title");
  if (titleEl) titleEl.textContent = doc.title || "제목 없음";
  const meta = card.querySelector(".meta");
  if (!meta) return;
  const oldTags = meta.querySelector(".tags");
  if (oldTags) oldTags.remove();
  if (doc.tags && doc.tags.length) {
    const tagsDiv = document.createElement("div");
    tagsDiv.className = "tags";
    for (const t of doc.tags) {
      tagsDiv.appendChild(makeChip({ name: t, removable: false }));
    }
    meta.appendChild(tagsDiv);
  }
}

function setSaveStatus(text) {
  saveStatusEl.textContent = text;
}

async function selectDoc(id) {
  if (id === appState.activeId) return;
  saveActiveDebounced.flush();
  appState.activeId = id;
  const doc = currentDoc();
  if (!doc) return;

  if (doc.templateId) {
    await enterSlotMode(doc);
  } else {
    exitSlotMode(doc);
  }

  renderAll();
}

// ---------- new from template ----------

async function newFromTemplate(templateId) {
  const tmpl = await store.getTemplate(templateId);
  if (!tmpl) { toast("템플릿을 찾을 수 없습니다"); return; }

  const slotValues = { title: "", desc: "", showDesc: true, body: "<p></p>" };
  const html = store.renderTemplate(tmpl.html, slotValues);

  const doc = await store.create({ title: "", html, templateId, slotValues });
  appState.docs.unshift(doc);
  appState.activeId = doc.id;

  // Switch to handouts tab
  switchSideTab("handouts");

  await enterSlotMode(doc);
  renderAll();
  slotTitleInput.focus();
  toast(`"${tmpl.name}" 템플릿으로 새 핸드아웃 만들기`);
}

// ---------- toolbar ----------

function bindToolbar() {
  toolbarEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-cmd]");
    if (!btn) return;
    const cmd = btn.dataset.cmd;
    runCommand(editor, cmd);
  });

  toolbarEl.querySelectorAll('input[type="color"][data-cmd]').forEach((input) => {
    input.addEventListener("input", () => {
      runCommand(editor, input.dataset.cmd, { value: input.value });
    });
  });

  const headingSel = toolbarEl.querySelector('[data-cmd="heading"]');
  headingSel.addEventListener("change", () => {
    runCommand(editor, "heading", { value: headingSel.value });
  });
}

// ---------- editor drop/paste hooks ----------

function bindEditorMount() {
  editorMount.addEventListener("drop", async (e) => {
    const files = imagesFromTransfer(e.dataTransfer);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    for (const file of files) {
      try {
        const { src } = await processImageFile(file);
        runCommand(editor, "insertImage", { src, alt: file.name });
      } catch (err) {
        toast(err.message || "이미지 처리 실패");
      }
    }
  }, true);

  editorMount.addEventListener("paste", async (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = imagesFromTransfer(dt);
    if (files.length > 0) {
      e.preventDefault();
      for (const file of files) {
        try {
          const { src } = await processImageFile(file);
          runCommand(editor, "insertImage", { src, alt: file.name });
        } catch (err) {
          toast(err.message || "이미지 처리 실패");
        }
      }
      return;
    }
    const html = dt.getData("text/html");
    if (html && /<style[\s>]/i.test(html)) {
      e.preventDefault();
      e.stopPropagation();
      openPasteDialog(html);
    }
  }, true);
}

// ---------- sidebar ----------

function bindSideTabs() {
  document.querySelectorAll(".side-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchSideTab(btn.dataset.tab));
  });
}

function switchSideTab(tab) {
  document.querySelectorAll(".side-tab").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab),
  );
  $("#pane-handouts").hidden = tab !== "handouts";
  $("#pane-templates").hidden = tab !== "templates";
  if (tab === "templates") renderTemplateGallery();
}

// ---------- multi-select / bulk delete ----------

function toggleHandoutSelect(id) {
  if (appState.hdSelected.has(id)) appState.hdSelected.delete(id);
  else appState.hdSelected.add(id);
  updateHdSelectUI();
  renderAll();
}

function updateHdSelectUI() {
  const n = appState.hdSelected.size;
  $("#hd-select-count").textContent = `${n}개`;
}

function exitHdSelectMode() {
  appState.hdSelectMode = false;
  appState.hdSelected.clear();
  $("#hd-select-actions").hidden = true;
  $("#hd-select-toggle").hidden = false;
  renderAll();
}

function toggleTemplateSelect(id) {
  if (appState.tlSelected.has(id)) appState.tlSelected.delete(id);
  else appState.tlSelected.add(id);
  $("#tl-select-count").textContent = `${appState.tlSelected.size}개`;
  renderTemplateGallery();
}

function exitTlSelectMode() {
  appState.tlSelectMode = false;
  appState.tlSelected.clear();
  $("#tl-select-actions").hidden = true;
  $("#tl-select-toggle").hidden = false;
  renderTemplateGallery();
}

function bindSelectBars() {
  // ----- handouts -----
  $("#hd-select-toggle").addEventListener("click", () => {
    appState.hdSelectMode = true;
    appState.hdSelected.clear();
    $("#hd-select-toggle").hidden = true;
    $("#hd-select-actions").hidden = false;
    updateHdSelectUI();
    renderAll();
  });
  $("#hd-select-cancel").addEventListener("click", exitHdSelectMode);
  $("#hd-select-all").addEventListener("click", () => {
    const visible = appState.docs.filter((d) => store.matches(d, appState.filter));
    const allSelected = visible.every((d) => appState.hdSelected.has(d.id));
    if (allSelected) appState.hdSelected.clear();
    else visible.forEach((d) => appState.hdSelected.add(d.id));
    updateHdSelectUI();
    renderAll();
  });
  $("#hd-select-delete").addEventListener("click", async () => {
    const ids = [...appState.hdSelected];
    if (ids.length === 0) { toast("선택된 항목이 없습니다"); return; }
    if (!confirm(`핸드아웃 ${ids.length}개를 삭제할까요?`)) return;
    for (const id of ids) await store.remove(id);
    appState.docs = appState.docs.filter((d) => !appState.hdSelected.has(d.id));
    if (appState.docs.length === 0) {
      appState.docs = [await store.create({})];
    }
    // If active doc was deleted, switch to first remaining
    if (!appState.docs.some((d) => d.id === appState.activeId)) {
      appState.activeId = appState.docs[0].id;
      const next = currentDoc();
      if (next?.templateId) await enterSlotMode(next);
      else exitSlotMode(next);
    }
    appState.allTags = store.collectAllTags(appState.docs);
    exitHdSelectMode();
    toast(`${ids.length}개 삭제됨`);
  });

  // ----- templates -----
  $("#tl-select-toggle").addEventListener("click", () => {
    appState.tlSelectMode = true;
    appState.tlSelected.clear();
    $("#tl-select-toggle").hidden = true;
    $("#tl-select-actions").hidden = false;
    $("#tl-select-count").textContent = "0개";
    renderTemplateGallery();
  });
  $("#tl-select-cancel").addEventListener("click", exitTlSelectMode);
  $("#tl-select-all").addEventListener("click", () => {
    const all = appState.templates;
    const allSelected = all.every((t) => appState.tlSelected.has(t.id));
    if (allSelected) appState.tlSelected.clear();
    else all.forEach((t) => appState.tlSelected.add(t.id));
    $("#tl-select-count").textContent = `${appState.tlSelected.size}개`;
    renderTemplateGallery();
  });
  $("#tl-select-delete").addEventListener("click", async () => {
    const ids = [...appState.tlSelected];
    if (ids.length === 0) { toast("선택된 항목이 없습니다"); return; }
    if (!confirm(`템플릿 ${ids.length}개를 삭제할까요?\n이 템플릿으로 만든 핸드아웃은 유지됩니다.`)) return;
    for (const id of ids) await store.removeTemplate(id);
    appState.templates = await store.listTemplates();
    exitTlSelectMode();
    toast(`${ids.length}개 삭제됨`);
  });
}

function bindSidebar() {
  $("#new-btn").addEventListener("click", async () => {
    const doc = await store.create({});
    appState.docs.unshift(doc);
    appState.activeId = doc.id;
    exitSlotMode(doc);
    titleInput.focus();
    titleInput.select();
    renderAll();
  });

  document.querySelectorAll(".view-toggle button").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.view = btn.dataset.view;
      document.querySelectorAll(".view-toggle button").forEach((b) =>
        b.classList.toggle("active", b === btn),
      );
      renderAll();
    });
  });

  searchInput.addEventListener("input", () => {
    const raw = searchInput.value;
    const tagMatches = [...raw.matchAll(/#([^\s#]+)/g)].map((m) => m[1]);
    if (tagMatches.length > 0) {
      for (const t of tagMatches) {
        if (!appState.filter.tags.some((x) => x.toLowerCase() === t.toLowerCase())) {
          appState.filter.tags.push(t);
        }
      }
      searchInput.value = raw.replace(/#[^\s#]+\s*/g, "").trim();
    }
    appState.filter.text = searchInput.value.trim();
    showSearchTagSuggest();
    renderAll();
  });

  searchInput.addEventListener("focus", showSearchTagSuggest);
  searchInput.addEventListener("blur", () => {
    setTimeout(() => (tagSuggestEl.hidden = true), 150);
  });

  $("#export-btn").addEventListener("click", async () => {
    const payload = await store.exportAll();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `handouts-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast("백업 파일이 다운로드되었습니다");
  });

  $("#import-btn").addEventListener("click", () => importFileInput.click());
  importFileInput.addEventListener("change", async () => {
    const file = importFileInput.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const count = await store.importAll(payload, { replace: false });
      appState.docs = await store.listAll();
      appState.allTags = store.collectAllTags(appState.docs);
      appState.templates = await store.listTemplates();
      renderAll();
      toast(`${count}개 복원됨`);
    } catch (e) {
      toast(e.message || "복원 실패");
    } finally {
      importFileInput.value = "";
    }
  });
}

function showSearchTagSuggest() {
  const q = searchInput.value.trim().toLowerCase();
  const taken = new Set(appState.filter.tags.map((t) => t.toLowerCase()));
  const suggestions = appState.allTags
    .filter((t) => !taken.has(t.toLowerCase()))
    .filter((t) => !q || t.toLowerCase().includes(q))
    .slice(0, 8);
  renderTagSuggest({
    container: tagSuggestEl,
    suggestions,
    onPick: (name) => {
      if (!appState.filter.tags.some((x) => x.toLowerCase() === name.toLowerCase())) {
        appState.filter.tags.push(name);
      }
      searchInput.value = "";
      appState.filter.text = "";
      renderAll();
      searchInput.focus();
    },
  });
}

// ---------- header (title, copy, delete, template-save) ----------

function bindHeader() {
  titleInput.addEventListener("input", () => {
    const doc = currentDoc();
    if (!doc) return;
    doc.title = titleInput.value;
    // In slot mode, also update slotValues.title and re-render
    if (doc.templateId && appState.activeTemplate) {
      doc.slotValues = doc.slotValues || {};
      doc.slotValues.title = titleInput.value;
    }
    setSaveStatus("저장 중…");
    saveActiveDebounced();
  });

  $("#copy-btn").addEventListener("click", async () => {
    if (!editor) return;
    saveActiveDebounced.flush();
    // doc.html is always the up-to-date rendered HTML (for both modes)
    const doc = currentDoc();
    const html = doc ? doc.html : editor.getHTML();
    const ok = await copyHTML(html);
    toast(ok ? "복사 완료" : "복사 실패");
  });

  $("#delete-btn").addEventListener("click", async () => {
    const doc = currentDoc();
    if (!doc) return;
    if (!confirm(`"${doc.title || "제목 없음"}" 핸드아웃을 삭제할까요?`)) return;
    await store.remove(doc.id);
    appState.docs = appState.docs.filter((d) => d.id !== doc.id);
    if (appState.docs.length === 0) {
      const fresh = await store.create({});
      appState.docs = [fresh];
    }
    appState.activeId = appState.docs[0].id;
    const next = currentDoc();
    if (next?.templateId) {
      await enterSlotMode(next);
    } else {
      exitSlotMode(next);
    }
    appState.allTags = store.collectAllTags(appState.docs);
    renderAll();
    toast("삭제됨");
  });

  templateSaveBtn.addEventListener("click", async () => {
    const doc = currentDoc();
    if (!doc) return;
    const html = editor.getHTML();
    if (!html || html === "<p></p>") {
      toast("먼저 템플릿 디자인을 붙여넣어 주세요");
      return;
    }
    const result = await openSlotPicker(html);
    if (!result) return;
    const tmpl = await store.putTemplate({
      name: result.name,
      html: result.html,
      hasDesc: result.hasDesc,
      folder: result.folder,
    });
    appState.templates.unshift(tmpl);
    toast(`"${tmpl.name}" 템플릿 저장됨`);
  });
}

// ---------- slot desc panel ----------

function bindSlotDesc() {
  // 제목 슬롯: 슬롯 title + 갤러리 제목(doc.title)을 함께 갱신
  slotTitleInput.addEventListener("input", () => {
    const doc = currentDoc();
    if (!doc?.slotValues) return;
    doc.slotValues.title = slotTitleInput.value;
    doc.title = slotTitleInput.value;
    if (titleInput.value !== slotTitleInput.value) titleInput.value = slotTitleInput.value;
    updateSlotPreview();
    setSaveStatus("저장 중…");
    saveActiveDebounced();
  });

  slotDescToggle.addEventListener("change", () => {
    const doc = currentDoc();
    if (!doc?.slotValues) return;
    doc.slotValues.showDesc = slotDescToggle.checked;
    slotDescInput.disabled = !slotDescToggle.checked;
    updateSlotPreview();
    setSaveStatus("저장 중…");
    saveActiveDebounced();
  });

  slotDescInput.addEventListener("input", () => {
    const doc = currentDoc();
    if (!doc?.slotValues) return;
    doc.slotValues.desc = slotDescInput.value;
    updateSlotPreview();
    setSaveStatus("저장 중…");
    saveActiveDebounced();
  });
}

// ---------- doc-level tag input ----------

function bindTagInput() {
  tagInput.addEventListener("input", () => showDocTagSuggest());
  tagInput.addEventListener("focus", () => showDocTagSuggest());
  tagInput.addEventListener("blur", () => {
    setTimeout(() => (docTagSuggestEl.hidden = true), 150);
  });
  tagInput.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" && e.key !== ",") return;
    e.preventDefault();
    const name = normalizeTagName(tagInput.value);
    if (!name) return;
    await addTagToActiveDoc(name);
    tagInput.value = "";
    showDocTagSuggest();
  });
}

async function addTagToActiveDoc(name) {
  const doc = currentDoc();
  if (!doc) return;
  if (!doc.tags) doc.tags = [];
  if (doc.tags.some((t) => t.toLowerCase() === name.toLowerCase())) return;
  doc.tags.push(name);
  await persist(doc);
}

function showDocTagSuggest() {
  const q = tagInput.value.trim().toLowerCase();
  const doc = currentDoc();
  const taken = new Set((doc?.tags || []).map((t) => t.toLowerCase()));
  const suggestions = appState.allTags
    .filter((t) => !taken.has(t.toLowerCase()))
    .filter((t) => !q || t.toLowerCase().includes(q))
    .slice(0, 8);
  renderTagSuggest({
    container: docTagSuggestEl,
    suggestions,
    onPick: async (name) => {
      await addTagToActiveDoc(name);
      tagInput.value = "";
      tagInput.focus();
    },
  });
}

// ---------- paste dialog ----------

function openPasteDialog(prefill = "") {
  const form = pasteDialog.querySelector("form");
  form.reset();
  form.elements.html.value = prefill;
  pasteWarningsEl.hidden = true;
  pasteWarningsEl.textContent = "";

  const handler = async () => {
    pasteDialog.removeEventListener("close", handler);
    if (pasteDialog.returnValue !== "ok") return;
    const raw = form.elements.html.value;
    if (!raw.trim()) return;
    toast("HTML 인라인화 중…");
    try {
      const { html, warnings } = await importExternalHTML(raw);
      const doc = await store.create({
        title: "새 디자인 (가져옴)",
        html,
      });
      appState.docs.unshift(doc);
      appState.activeId = doc.id;
      exitSlotMode(doc);
      renderAll();
      if (warnings.length) {
        toast(`가져옴 — ${warnings.length}건 경고 (콘솔 확인)`);
        console.warn("import warnings:\n  - " + warnings.join("\n  - "));
      } else {
        toast("가져옴 완료");
      }
    } catch (e) {
      toast(e.message || "가져오기 실패");
    }
  };
  pasteDialog.addEventListener("close", handler);
  pasteDialog.returnValue = "";
  pasteDialog.showModal();
}

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.shiftKey && (e.key === "V" || e.key === "v")) {
    e.preventDefault();
    openPasteDialog();
  }
});

// ---------- toast ----------

let toastTimer = null;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 2400);
}

// ---------- helpers ----------

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
}

window.addEventListener("beforeunload", () => {
  saveActiveDebounced.flush();
});

init().catch((e) => {
  console.error(e);
  toast("초기화 실패: " + e.message);
});
