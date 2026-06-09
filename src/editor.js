// Tiptap editor wrapper. Outputs HTML with inline styles only — no class names —
// so that pasting into the 코코핸드아웃 sanitizer (which strips class/id/style with
// only whitelisted CSS properties) preserves the design.
//
// We add a custom StyledDiv block node plus the PreserveAttrs / TextStyleX
// extensions so imported templates (벚꽃 boundary divs, NPC cards, etc.) survive
// Tiptap's schema parse with their inline `style` intact.

import { Editor, Node, Extension, mergeAttributes } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import TextAlign from "@tiptap/extension-text-align";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import Highlight from "@tiptap/extension-highlight";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";

// Generic styled <div> block. Tiptap's StarterKit doesn't include divs, which
// means imported templates with `<div style="border: 2px solid pink">...</div>`
// wrappers would lose their styles. This node preserves the style + title
// attrs and renders back as a plain <div>.
const StyledDiv = Node.create({
  name: "styledDiv",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      style: { default: null, parseHTML: (el) => el.getAttribute("style") || null, renderHTML: (a) => (a.style ? { style: a.style } : {}) },
      title: { default: null, parseHTML: (el) => el.getAttribute("title") || null, renderHTML: (a) => (a.title ? { title: a.title } : {}) },
    };
  },
  parseHTML() {
    return [{ tag: "div" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes), 0];
  },
});

// Global preservation of `style` and a few HTML attrs on every block node and
// the image node. Without this, Tiptap's default StarterKit/Image/Table nodes
// throw away all inline `style` attrs on parse — so a Google Docs `<p style=
// "text-align: center; color: red">` becomes a plain `<p>` and the design is
// lost. We layer the attribute onto EVERY relevant node type via globalAttrs.
//
// Coexists with extensions that already write to `style` (TextAlign, Color,
// Highlight) because Tiptap's mergeAttributes concatenates style strings.
const PreserveAttrs = Extension.create({
  name: "preserveAttrs",
  addGlobalAttributes() {
    const passthrough = (name) => ({
      default: null,
      parseHTML: (el) => el.getAttribute(name) || null,
      renderHTML: (attrs) => (attrs[name] ? { [name]: attrs[name] } : {}),
    });
    const styleAttr = {
      style: passthrough("style"),
      title: passthrough("title"),
      // Legacy HTML alignment attrs — Google Docs sometimes uses
      // `<table align="center">` instead of the inline-style equivalent.
      align: passthrough("align"),
    };
    const cellAttr = {
      ...styleAttr,
      width: passthrough("width"),
      height: passthrough("height"),
      valign: passthrough("valign"),
    };
    return [
      {
        types: [
          "paragraph", "heading",
          "bulletList", "orderedList", "listItem",
          "blockquote", "horizontalRule",
          "table", "tableRow",
        ],
        attributes: styleAttr,
      },
      {
        // Image needs width/height too — Google Docs uses bare HTML attrs
        // like `<img width="800" height="120">` for sized banners.
        types: ["image"],
        attributes: {
          ...styleAttr,
          width: passthrough("width"),
          height: passthrough("height"),
        },
      },
      {
        // Cells already carry colspan/rowspan from the table extension; we
        // add style/title/width/height too.
        types: ["tableCell", "tableHeader"],
        attributes: cellAttr,
      },
    ];
  },
});

// TextStyle (a <span> mark) extended to also preserve an arbitrary `style`
// attribute on spans that came from imported HTML. Color/Highlight still work
// on top — they target the `color`/`backgroundColor` sub-attributes and
// Tiptap merges those into a single rendered style attribute.
const TextStyleX = TextStyle.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      style: {
        default: null,
        parseHTML: (el) => {
          const s = el.getAttribute("style");
          if (!s) return null;
          // Strip out color / background-color so TextStyle/Color/Highlight
          // own those — leaves only the "extra" styles (font-family,
          // font-size, etc.) on this attribute.
          return s
            .split(";")
            .map((p) => p.trim())
            .filter((p) => {
              const name = p.split(":")[0].trim().toLowerCase();
              return p && name !== "color" && name !== "background-color" && name !== "background";
            })
            .join("; ") || null;
        },
        renderHTML: (a) => (a.style ? { style: a.style } : {}),
      },
    };
  },
});

// Cap pasted images at a width that fits the editor area even after typical
// table-cell padding. The editor content area is ~678px (760 max-width minus
// 80px horizontal padding); subtract another ~80px of headroom for the cell
// padding/borders most templates use. On paste, oversized imgs are rewritten
// with proportional height so they fit.
const MAX_IMG_WIDTH = 600;

function shrinkOversizedImagesInHTML(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const imgs = doc.querySelectorAll("img");
  for (const img of imgs) {
    const wAttr = parseInt(img.getAttribute("width") || "", 10);
    const hAttr = parseInt(img.getAttribute("height") || "", 10);
    const styleW = parseInt((img.getAttribute("style") || "").match(/(?:^|;)\s*width\s*:\s*([\d.]+)\s*px/i)?.[1] || "", 10);
    const styleH = parseInt((img.getAttribute("style") || "").match(/(?:^|;)\s*height\s*:\s*([\d.]+)\s*px/i)?.[1] || "", 10);
    const w = styleW || wAttr || 0;
    const h = styleH || hAttr || 0;
    if (w <= MAX_IMG_WIDTH) continue;
    const ratio = h / w;
    const newW = MAX_IMG_WIDTH;
    const newH = Math.round(newW * ratio) || null;
    img.setAttribute("width", String(newW));
    if (newH) img.setAttribute("height", String(newH));
    let style = (img.getAttribute("style") || "")
      .replace(/(?:^|;)\s*width\s*:[^;]+;?/gi, ";")
      .replace(/(?:^|;)\s*height\s*:[^;]+;?/gi, ";")
      .replace(/;+/g, ";")
      .replace(/^;|;$/g, "");
    style = style ? `${style}; width: ${newW}px${newH ? `; height: ${newH}px` : ""}`
                  : `width: ${newW}px${newH ? `; height: ${newH}px` : ""}`;
    img.setAttribute("style", style);
  }
  // Also clamp tables that declare an explicit width > MAX so they don't
  // overflow the editor area (the inline style still wins for visual width,
  // but at least the upper bound matches the container).
  const tables = doc.querySelectorAll("table");
  for (const t of tables) {
    const tw = parseInt((t.getAttribute("style") || "").match(/(?:^|;)\s*width\s*:\s*([\d.]+)\s*px/i)?.[1] || "", 10);
    if (tw > MAX_IMG_WIDTH) {
      let style = (t.getAttribute("style") || "").replace(/(?:^|;)\s*width\s*:[^;]+;?/gi, ";");
      style = style.replace(/;+/g, ";").replace(/^;|;$/g, "");
      style = style ? `${style}; width: ${MAX_IMG_WIDTH}px` : `width: ${MAX_IMG_WIDTH}px`;
      t.setAttribute("style", style);
    }
  }
  return doc.body.firstChild.innerHTML;
}

export function createEditor({ element, content, onUpdate, onSelectionUpdate }) {
  const editor = new Editor({
    element,
    content: content || "<p></p>",
    editorProps: {
      transformPastedHTML(html) {
        return shrinkOversizedImagesInHTML(html);
      },
    },
    extensions: [
      StarterKit.configure({
        // Disable code marks/blocks — sanitizer allows them but they're rarely
        // used for handouts and the toolbar omits them.
        code: false,
        codeBlock: false,
      }),
      StyledDiv,
      PreserveAttrs,
      Underline,
      TextStyleX,
      Color.configure({ types: ["textStyle"] }),
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({
        types: ["heading", "paragraph"],
        alignments: ["left", "center", "right", "justify"],
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        protocols: ["https"],
        HTMLAttributes: {
          rel: "noopener noreferrer",
        },
      }),
      Image.configure({
        // Inline mode is essential: Google Docs templates center images via
        // `<p style="text-align: center"><img></p>`, which only works if the
        // <img> is inline (block images are not affected by the parent's
        // text-align). With inline=true, design templates with centered
        // postal banners / decorative dividers render correctly.
        inline: true,
        allowBase64: true,
      }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    onUpdate: ({ editor }) => onUpdate?.(editor),
    onSelectionUpdate: ({ editor }) => onSelectionUpdate?.(editor),
  });
  return editor;
}

// Sync toolbar button "active" state from current selection marks.
export function refreshToolbar(editor, toolbarEl) {
  if (!editor) return;
  const set = (sel, on) => {
    const btn = toolbarEl.querySelector(sel);
    if (btn) btn.classList.toggle("active", !!on);
  };
  set('[data-cmd="bold"]', editor.isActive("bold"));
  set('[data-cmd="italic"]', editor.isActive("italic"));
  set('[data-cmd="underline"]', editor.isActive("underline"));
  set('[data-cmd="strike"]', editor.isActive("strike"));
  set('[data-cmd="align-left"]', editor.isActive({ textAlign: "left" }));
  set('[data-cmd="align-center"]', editor.isActive({ textAlign: "center" }));
  set('[data-cmd="align-right"]', editor.isActive({ textAlign: "right" }));

  const headingSel = toolbarEl.querySelector('[data-cmd="heading"]');
  if (headingSel) {
    let v = "0";
    for (let i = 1; i <= 6; i++) {
      if (editor.isActive("heading", { level: i })) {
        v = String(i);
        break;
      }
    }
    if (headingSel.value !== v) headingSel.value = v;
  }
}

export function runCommand(editor, cmd, opts = {}) {
  if (!editor) return;
  const c = editor.chain().focus();
  switch (cmd) {
    case "bold": c.toggleBold().run(); break;
    case "italic": c.toggleItalic().run(); break;
    case "underline": c.toggleUnderline().run(); break;
    case "strike": c.toggleStrike().run(); break;
    case "color":
      if (opts.value) c.setColor(opts.value).run();
      break;
    case "unsetColor": c.unsetColor().run(); break;
    case "highlight":
      if (opts.value) c.toggleHighlight({ color: opts.value }).run();
      break;
    case "unsetHighlight": c.unsetHighlight().run(); break;
    case "heading": {
      const level = Number(opts.value || 0);
      if (level === 0) c.setParagraph().run();
      else c.setHeading({ level }).run();
      break;
    }
    case "align-left": c.setTextAlign("left").run(); break;
    case "align-center": c.setTextAlign("center").run(); break;
    case "align-right": c.setTextAlign("right").run(); break;
    case "hr": c.setHorizontalRule().run(); break;
    // insertImage is driven by drag/paste of image files, not a toolbar button.
    case "insertImage":
      if (opts.src) c.setImage({ src: opts.src, alt: opts.alt || "" }).run();
      break;
    case "undo": c.undo().run(); break;
    case "redo": c.redo().run(); break;
  }
}
