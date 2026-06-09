// Slot picker: renders template HTML in a dialog, lets user click to assign
// slots (title, desc, body). Returns { html, hasDesc, name } or null if cancelled.

const STEPS = [
  { key: "title", label: "① 제목 셀을 클릭하세요", skippable: false },
  { key: "desc",  label: "② 부연설명 셀을 클릭하세요", skippable: true },
  { key: "body",  label: "③ 본문 셀을 클릭하세요", skippable: false },
];

export function openSlotPicker(html) {
  return new Promise((resolve) => {
    const dialog   = document.getElementById("slot-picker-dialog");
    const preview  = document.getElementById("slot-picker-preview");
    const hintEl   = document.getElementById("slot-picker-hint");
    const skipBtn  = document.getElementById("slot-picker-skip-btn");
    const cancelBtn = document.getElementById("slot-picker-cancel-btn");
    const nameRow    = document.getElementById("slot-picker-name-row");
    const nameInput  = document.getElementById("slot-picker-name");
    const folderInput = document.getElementById("slot-picker-folder");
    const backBtn  = document.getElementById("slot-picker-back-btn");
    const saveBtn  = document.getElementById("slot-picker-save-btn");

    // Parse and annotate candidates with serial numbers
    const parsed = new DOMParser().parseFromString(html, "text/html");
    let sn = 0;
    parsed.querySelectorAll("td, th, p, h1, h2, h3, h4, h5, h6, li").forEach((el) => {
      el.dataset.sn = String(++sn);
    });
    preview.innerHTML = parsed.body.innerHTML;

    let stepIdx = 0;
    const picked = {}; // slot key → data-sn value

    function updateHighlights() {
      preview.querySelectorAll("[data-sn]").forEach((el) => {
        el.classList.remove("sp-candidate", "sp-title", "sp-desc", "sp-body");
        el.classList.add("sp-candidate");
      });
      for (const [key, snVal] of Object.entries(picked)) {
        const el = preview.querySelector(`[data-sn="${snVal}"]`);
        if (el) { el.classList.remove("sp-candidate"); el.classList.add("sp-" + key); }
      }
    }

    function updateUI() {
      if (stepIdx < STEPS.length) {
        const step = STEPS[stepIdx];
        hintEl.textContent = step.label + (step.skippable ? " (건너뛰기 가능)" : "");
        skipBtn.hidden = !step.skippable;
        nameRow.hidden = true;
        updateHighlights();
      } else {
        hintEl.textContent = "슬롯 지정 완료! 템플릿 이름을 입력하세요.";
        skipBtn.hidden = true;
        nameRow.hidden = false;
        nameInput.value = "";
        folderInput.value = "";
        nameInput.focus();
      }
    }

    function advance() { stepIdx++; updateUI(); }

    function finish() {
      for (const [key, snVal] of Object.entries(picked)) {
        const el = preview.querySelector(`[data-sn="${snVal}"]`);
        if (el) el.dataset.slot = key;
      }
      preview.querySelectorAll("[data-sn]").forEach((el) => {
        delete el.dataset.sn;
        el.classList.remove("sp-candidate", "sp-title", "sp-desc", "sp-body");
      });
      const templateHtml = preview.innerHTML;
      const hasDesc = "desc" in picked;
      const name = nameInput.value.trim() || "새 템플릿";
      const folder = folderInput.value.trim();
      cleanup();
      dialog.close();
      resolve({ html: templateHtml, hasDesc, name, folder });
    }

    const onPreviewClick = (e) => {
      e.preventDefault();
      if (stepIdx >= STEPS.length) return;
      let el = e.target.closest("[data-sn]");
      if (!el) return;
      // These templates are table-based — each logical slot is a whole cell.
      // Snap the pick to the enclosing <td>/<th> so the entire cell (including
      // any placeholder text) gets replaced, not just one paragraph.
      const cell = el.closest("td[data-sn], th[data-sn]");
      if (cell) el = cell;
      picked[STEPS[stepIdx].key] = el.dataset.sn;
      advance();
    };
    const onSkip = () => { if (STEPS[stepIdx]?.skippable) advance(); };
    const onCancel = () => { cleanup(); dialog.close(); resolve(null); };
    const onBack = () => {
      if (stepIdx > 0) { stepIdx--; delete picked[STEPS[stepIdx].key]; updateUI(); }
    };
    const onSave = () => { if (picked.title || picked.body) finish(); };

    function cleanup() {
      preview.removeEventListener("click", onPreviewClick);
      skipBtn.removeEventListener("click", onSkip);
      cancelBtn.removeEventListener("click", onCancel);
      backBtn.removeEventListener("click", onBack);
      saveBtn.removeEventListener("click", onSave);
    }

    preview.addEventListener("click", onPreviewClick);
    skipBtn.addEventListener("click", onSkip);
    cancelBtn.addEventListener("click", onCancel);
    backBtn.addEventListener("click", onBack);
    saveBtn.addEventListener("click", onSave);

    stepIdx = 0;
    updateUI();
    dialog.showModal();
  });
}
