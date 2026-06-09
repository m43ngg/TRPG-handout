// Auto-resize images on drop/paste so the resulting data: URL stays a
// reasonable size. Max 1200px on the long edge, JPEG 0.85.
//
// PNGs with transparency are kept as PNG; everything else is converted to JPEG.

const MAX_EDGE = 1200;
const JPEG_QUALITY = 0.85;

export async function processImageFile(file) {
  if (!file || !file.type.startsWith("image/")) {
    throw new Error("이미지 파일이 아닙니다");
  }
  if (file.type === "image/svg+xml") {
    // SVG can carry script; we already block <script> tags via sanitizer,
    // but to be safe we don't allow raw SVG embed.
    throw new Error("SVG는 지원하지 않습니다");
  }

  const bitmap = await loadImage(file);
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");

  const isPng = file.type === "image/png";
  if (!isPng) {
    // Paint a white background so JPEG conversion doesn't black-fill alpha.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();

  const mime = isPng ? "image/png" : "image/jpeg";
  const dataUrl = canvas.toDataURL(mime, isPng ? undefined : JPEG_QUALITY);
  return { src: dataUrl, width: w, height: h };
}

function loadImage(file) {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(file);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("이미지 로드 실패"));
    };
    img.src = url;
  });
}

// Pull image files from a DataTransfer (drag or paste event).
export function imagesFromTransfer(dt) {
  if (!dt) return [];
  const files = [];
  if (dt.items) {
    for (const item of dt.items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f && f.type.startsWith("image/")) files.push(f);
      }
    }
  } else if (dt.files) {
    for (const f of dt.files) {
      if (f.type.startsWith("image/")) files.push(f);
    }
  }
  return files;
}
