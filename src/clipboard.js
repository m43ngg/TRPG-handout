// Copy editor HTML to the clipboard as both text/html and text/plain.
// 코코핸드아웃 picks up text/html on Ctrl+V and runs its sanitizer over it.

function htmlToPlain(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  // Convert <br> and block boundaries to newlines to keep paragraphs.
  const blocks = tmp.querySelectorAll("p, div, li, h1, h2, h3, h4, h5, h6, br, tr");
  blocks.forEach((b) => b.appendChild(document.createTextNode("\n")));
  return tmp.textContent.replace(/\n{3,}/g, "\n\n").trim();
}

export async function copyHTML(html) {
  const plain = htmlToPlain(html);

  if (navigator.clipboard && typeof navigator.clipboard.write === "function" && typeof ClipboardItem !== "undefined") {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plain], { type: "text/plain" }),
      });
      await navigator.clipboard.write([item]);
      return true;
    } catch (e) {
      // Fall through to legacy path below.
      console.warn("clipboard.write 실패, 폴백 사용:", e);
    }
  }

  return copyViaExecCommand(html);
}

// Legacy fallback: stage a contenteditable div with the HTML, select it, and
// fire the browser's native copy command. Works on http:// and file:// where
// the async clipboard API may be blocked.
function copyViaExecCommand(html) {
  const stage = document.createElement("div");
  stage.contentEditable = "true";
  stage.style.position = "fixed";
  stage.style.left = "-9999px";
  stage.style.top = "0";
  stage.innerHTML = html;
  document.body.appendChild(stage);

  const range = document.createRange();
  range.selectNodeContents(stage);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (e) {
    ok = false;
  }
  sel.removeAllRanges();
  document.body.removeChild(stage);
  return ok;
}
