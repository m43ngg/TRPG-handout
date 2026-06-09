// Tag → color mapping. Each tag name hashes to a stable hue so #메모 is always
// the same green, #벚꽃 is always the same pink, etc. Saturation/lightness are
// fixed for a consistent visual register across all chips.

function hashTagToHue(name) {
  // FNV-1a-ish: simple, stable across browsers, locale-aware via codePointAt.
  let h = 0x811c9dc5;
  const s = name.toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.codePointAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 360;
}

export function colorsFor(name) {
  const hue = hashTagToHue(name);
  return {
    bg: `hsl(${hue}, 70%, 92%)`,
    fg: `hsl(${hue}, 60%, 30%)`,
  };
}

export function makeChip({ name, removable = true, onRemove }) {
  const { bg, fg } = colorsFor(name);
  const span = document.createElement("span");
  span.className = "tag-chip";
  span.style.setProperty("--chip-bg", bg);
  span.style.setProperty("--chip-fg", fg);
  span.textContent = "#" + name;
  if (removable) {
    const x = document.createElement("button");
    x.type = "button";
    x.className = "x";
    x.textContent = "×";
    x.title = `'${name}' 태그 제거`;
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      onRemove?.(name);
    });
    span.appendChild(x);
  }
  return span;
}

// Normalize tag input: trim, strip leading '#', collapse whitespace.
export function normalizeTagName(input) {
  return String(input || "")
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, " ")
    .slice(0, 32);
}
