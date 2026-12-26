import "./styles.css";
import {
  detectPage, warpPerspective, enhance, guessMode, rotateCanvas, loadImageFile,
  orderCorners, isConvex, polygonArea, makeCanvas,
} from "./scan.js";
import { buildPdf, canvasToJpeg } from "./pdf.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const QUALITY = {
  high: { maxSide: 2200, q: 0.86, label: "High" },
  balanced: { maxSide: 1650, q: 0.72, label: "Balanced" },
  small: { maxSide: 1150, q: 0.55, label: "Small file" },
};

const MODE_NAMES = {
  whiteboard: "Whiteboard",
  notes: "Notes",
  chalkboard: "Chalkboard",
  color: "Colour",
  original: "Original",
};

const state = {
  pages: [],
  selectedId: null,
  view: "clean",
  quality: "balanced",
  pageSize: "a4",
  grayscale: false,
  nextId: 1,
  inputBytes: 0,
  lastPdf: null,
};

/* ------------------------------ views / routing ------------------------------ */

const landingEl = $("#landing");
const appEl = $("#app-shell");

function applyView(view) {
  const tool = view === "tool";
  landingEl.hidden = tool;
  appEl.hidden = !tool;
  document.title = tool ? "Folio workspace: lecture photos to PDF" : "Folio: lecture photos to one clean PDF";
}

function routeFromHash() {
  const hash = location.hash;
  if (hash === "#tool") {
    applyView("tool");
    window.scrollTo(0, 0);
    return;
  }
  applyView("landing");
  const id = hash.slice(1);
  if (id) {
    const target = document.getElementById(id);
    if (target && landingEl.contains(target)) requestAnimationFrame(() => target.scrollIntoView());
  }
}

function openTool() {
  if (location.hash !== "#tool") history.pushState(null, "", "#tool");
  applyView("tool");
  window.scrollTo(0, 0);
}

function goHome() {
  if (location.hash) history.pushState(null, "", location.pathname + location.search);
  applyView("landing");
  window.scrollTo(0, 0);
}

$$("[data-open-tool]").forEach((el) =>
  el.addEventListener("click", (e) => {
    e.preventDefault();
    closeMenu();
    openTool();
  })
);
$$("[data-try-sample]").forEach((el) =>
  el.addEventListener("click", async (e) => {
    e.preventDefault();
    openTool();
    await loadSamples();
  })
);
$$("[data-home]").forEach((el) =>
  el.addEventListener("click", (e) => {
    e.preventDefault();
    goHome();
  })
);
window.addEventListener("popstate", routeFromHash);

const nav = $("#lp-nav");
const menuBtn = $("#lp-menu-btn");
function closeMenu() {
  nav.classList.remove("open");
  menuBtn.setAttribute("aria-expanded", "false");
}
menuBtn.addEventListener("click", () => {
  const open = !nav.classList.contains("open");
  nav.classList.toggle("open", open);
  menuBtn.setAttribute("aria-expanded", String(open));
});
$$("#lp-nav a:not([data-open-tool])").forEach((a) => a.addEventListener("click", closeMenu));

/* ------------------------------ helpers ------------------------------ */

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3200);
}

function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return "-";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

function selectedPage() {
  return state.pages.find((p) => p.id === state.selectedId) || null;
}

function rotatedSource(page) {
  if (!page.rotCache || page.rotCacheDeg !== page.rotation) {
    page.rotCache = rotateCanvas(page.source, page.rotation);
    page.rotCacheDeg = page.rotation;
  }
  return page.rotCache;
}

/* ------------------------------ processing ------------------------------ */

async function processPage(page) {
  page.busy = true;
  if (page.id === state.selectedId) showBusy("Straightening page...");
  await nextFrame();
  const src = rotatedSource(page);
  if (!page.corners) {
    const det = detectPage(src);
    page.corners = det.corners;
    page.autoFound = det.found;
  }
  const q = QUALITY[state.quality];
  page.warped = warpPerspective(src, page.corners, Math.max(q.maxSide, 1800));
  if (!page.mode) page.mode = guessMode(page.warped);
  await nextFrame();
  page.clean = enhance(page.warped, page.mode, page.strength, state.grayscale);
  page.thumb = page.clean.toDataURL("image/jpeg", 0.6);
  page.busy = false;
  page.dirty = false;
}

async function reprocessAll() {
  for (const p of state.pages) {
    await processPage(p);
    renderPageList();
    if (p.id === state.selectedId) renderStage();
  }
  hideBusy();
  updateSummary();
}

/* ------------------------------ adding files ------------------------------ */

const fileInput = $("#file-input");

function isImage(file) {
  return /^image\/(jpeg|png|webp|gif|bmp)$/.test(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name);
}

async function addFiles(fileList) {
  const files = [...fileList];
  const images = files.filter(isImage);
  if (!images.length) {
    toast("Please choose image files (JPG, PNG or WebP).");
    return;
  }
  if (images.length < files.length) toast("Some files were skipped because they are not images.");
  openTool();
  showEditor();
  showBusy("Reading photos...");
  const added = [];
  for (const file of images) {
    try {
      const source = await loadImageFile(file);
      const page = {
        id: state.nextId++,
        name: file.name,
        source,
        rotation: 0,
        corners: null,
        mode: null,
        strength: 60,
        bytes: file.size,
      };
      state.pages.push(page);
      state.inputBytes += file.size;
      added.push(page);
    } catch (err) {
      console.error(err);
      toast("Could not open " + file.name + ". Try a JPG or PNG.");
    }
  }
  if (!state.selectedId && state.pages.length) state.selectedId = state.pages[0].id;
  showEditor();
  renderPageList();
  for (const p of added) {
    $("#busy-text").textContent = "Straightening " + p.name + "...";
    await processPage(p);
    renderPageList();
    if (p.id === state.selectedId) renderStage();
  }
  hideBusy();
  renderStage();
  updateSummary();
  $("#result").hidden = true;
}

const SAMPLE_FILES = [
  "lecture-photo-3-whiteboard.jpg",
  "lecture-photo-1-notebook.jpg",
  "lecture-photo-4-whiteboard.jpg",
  "lecture-photo-2-chalkboard.jpg",
];

async function loadSamples() {
  showBusy("Loading sample photos...");
  const files = [];
  for (const name of SAMPLE_FILES) {
    const res = await fetch("./samples/" + name);
    const blob = await res.blob();
    files.push(new File([blob], name, { type: "image/jpeg" }));
  }
  await addFiles(files);
}

fileInput.addEventListener("change", async () => {
  if (fileInput.files.length) await addFiles(fileInput.files);
  fileInput.value = "";
});
["#btn-pick", "#btn-add", "#btn-add-top"].forEach((sel) => $(sel).addEventListener("click", () => fileInput.click()));
$("#btn-sample").addEventListener("click", loadSamples);

// Drag and drop anywhere
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  dragDepth++;
  if (!appEl.hidden && state.pages.length) $("#drag-overlay").hidden = false;
  $("#drop-card").classList.add("over");
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    $("#drag-overlay").hidden = true;
    $("#drop-card").classList.remove("over");
  }
});
window.addEventListener("dragover", (e) => {
  if ([...(e.dataTransfer?.types || [])].includes("Files")) e.preventDefault();
});
window.addEventListener("drop", async (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  e.preventDefault();
  dragDepth = 0;
  $("#drag-overlay").hidden = true;
  $("#drop-card").classList.remove("over");
  if (e.dataTransfer.files.length) await addFiles(e.dataTransfer.files);
});

/* ------------------------------ rendering ------------------------------ */

function showEditor() {
  const has = state.pages.length > 0;
  $("#drop").hidden = has;
  $("#editor").hidden = !has;
  $("#btn-add-top").hidden = !has;
}

function showBusy(text) {
  $("#busy-text").textContent = text;
  $("#stage-busy").hidden = false;
}
function hideBusy() {
  $("#stage-busy").hidden = true;
}

function renderPageList() {
  const list = $("#page-list");
  list.innerHTML = "";
  state.pages.forEach((p, i) => {
    const li = document.createElement("li");
    li.className = "page-item" + (p.id === state.selectedId ? " selected" : "");
    li.draggable = true;
    li.dataset.id = String(p.id);
    li.innerHTML =
      '<div class="page-thumb">' + (p.thumb ? '<img alt="" src="' + p.thumb + '" />' : '<span class="spinner"></span>') + "</div>" +
      '<div class="page-meta"><span class="page-num">Page ' + (i + 1) + '</span><span class="page-mode">' + (p.mode ? MODE_NAMES[p.mode] : "") + "</span>" +
      '<span class="page-moves">' +
      '<button class="mini-btn" type="button" data-move="-1" aria-label="Move page ' + (i + 1) + ' earlier"' + (i === 0 ? " disabled" : "") + '><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>' +
      '<button class="mini-btn" type="button" data-move="1" aria-label="Move page ' + (i + 1) + ' later"' + (i === state.pages.length - 1 ? " disabled" : "") + '><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>' +
      "</span></div>";
    li.addEventListener("click", (e) => {
      const mv = e.target.closest("[data-move]");
      if (mv) {
        e.stopPropagation();
        movePage(p.id, Number(mv.dataset.move));
        return;
      }
      selectPage(p.id);
    });
    li.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("application/x-folio-page", String(p.id));
      e.dataTransfer.effectAllowed = "move";
      li.classList.add("dragging");
    });
    li.addEventListener("dragend", () => {
      li.classList.remove("dragging");
      $$(".drop-target").forEach((el) => el.classList.remove("drop-target"));
    });
    li.addEventListener("dragover", (e) => {
      if ([...(e.dataTransfer.types || [])].includes("application/x-folio-page")) {
        e.preventDefault();
        e.stopPropagation();
        li.classList.add("drop-target");
      }
    });
    li.addEventListener("dragleave", () => li.classList.remove("drop-target"));
    li.addEventListener("drop", (e) => {
      const fromId = Number(e.dataTransfer.getData("application/x-folio-page"));
      if (!fromId) return;
      e.preventDefault();
      e.stopPropagation();
      li.classList.remove("drop-target");
      reorderPage(fromId, p.id);
    });
    list.appendChild(li);
  });
  $("#page-count").textContent = String(state.pages.length);
}

function movePage(id, dir) {
  const i = state.pages.findIndex((p) => p.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= state.pages.length) return;
  const [p] = state.pages.splice(i, 1);
  state.pages.splice(j, 0, p);
  renderPageList();
  renderStage();
  $("#result").hidden = true;
}

function reorderPage(fromId, toId) {
  if (fromId === toId) return;
  const from = state.pages.findIndex((p) => p.id === fromId);
  const to = state.pages.findIndex((p) => p.id === toId);
  if (from < 0 || to < 0) return;
  const [p] = state.pages.splice(from, 1);
  state.pages.splice(to, 0, p);
  renderPageList();
  renderStage();
  $("#result").hidden = true;
}

function selectPage(id) {
  state.selectedId = id;
  renderPageList();
  renderStage();
}

function renderStage() {
  const page = selectedPage();
  if (!page) return;
  const idx = state.pages.indexOf(page);
  $("#page-label").textContent = "Page " + (idx + 1) + " of " + state.pages.length;

  const clean = $("#clean-canvas");
  if (page.clean) {
    clean.width = page.clean.width;
    clean.height = page.clean.height;
    clean.getContext("2d").drawImage(page.clean, 0, 0);
    const src = rotatedSource(page);
    $("#page-info").textContent =
      page.clean.width + " x " + page.clean.height + " px - " + MODE_NAMES[page.mode] +
      (page.autoFound === false ? " - edges not found, adjust corners" : "");
    void src;
  }

  $$("#mode-grid button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === page.mode)));
  $("#strength").value = String(page.strength);
  $("#strength-out").textContent = String(page.strength);
  $("#strength").disabled = page.mode === "original";

  const adjust = state.view === "adjust";
  $("#clean-wrap").hidden = adjust;
  $("#adjust-wrap").hidden = !adjust;
  $("#adjust-actions").hidden = !adjust;
  $$("#view-toggle button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.view === state.view)));
  if (adjust) renderAdjust(page);
}

function setView(view) {
  state.view = view;
  renderStage();
}
$$("#view-toggle button").forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
$("#btn-done-adjust").addEventListener("click", () => setView("clean"));

/* ------------------------------ corner adjustment ------------------------------ */

const adjustInner = $("#adjust-inner");
const origCanvas = $("#orig-canvas");

function renderAdjust(page) {
  const src = rotatedSource(page);
  const view = $("#stage-view");
  const maxW = view.clientWidth - 64;
  const maxH = view.clientHeight - 64;
  const s = Math.min(maxW / src.width, maxH / src.height, 1);
  const dw = Math.round(src.width * s);
  const dh = Math.round(src.height * s);
  origCanvas.width = src.width;
  origCanvas.height = src.height;
  origCanvas.getContext("2d").drawImage(src, 0, 0);
  origCanvas.style.width = dw + "px";
  origCanvas.style.height = dh + "px";
  adjustInner.style.width = dw + "px";
  adjustInner.style.height = dh + "px";
  positionHandles(page);
}

function positionHandles(page) {
  const src = rotatedSource(page);
  const dw = origCanvas.clientWidth || parseFloat(origCanvas.style.width);
  const dh = origCanvas.clientHeight || parseFloat(origCanvas.style.height);
  const sx = dw / src.width, sy = dh / src.height;
  $$(".handle", adjustInner).forEach((h) => {
    const c = page.corners[Number(h.dataset.corner)];
    h.style.left = c.x * sx + "px";
    h.style.top = c.y * sy + "px";
  });
  const svg = $("#quad-svg");
  svg.setAttribute("viewBox", "0 0 " + dw + " " + dh);
  $("#quad-poly").setAttribute("points", page.corners.map((c) => c.x * sx + "," + c.y * sy).join(" "));
}

let dragCorner = null;
$$(".handle", adjustInner).forEach((h) => {
  h.addEventListener("pointerdown", (e) => {
    const page = selectedPage();
    if (!page) return;
    e.preventDefault();
    h.setPointerCapture(e.pointerId);
    dragCorner = { index: Number(h.dataset.corner), page, start: page.corners.map((c) => ({ ...c })) };
    $("#loupe").hidden = false;
  });
  h.addEventListener("pointermove", (e) => {
    if (!dragCorner) return;
    const page = dragCorner.page;
    const src = rotatedSource(page);
    const rect = origCanvas.getBoundingClientRect();
    const x = Math.min(src.width, Math.max(0, ((e.clientX - rect.left) / rect.width) * src.width));
    const y = Math.min(src.height, Math.max(0, ((e.clientY - rect.top) / rect.height) * src.height));
    const next = page.corners.map((c) => ({ ...c }));
    next[dragCorner.index] = { x, y };
    if (isConvex(next) && polygonArea(next) > src.width * src.height * 0.02) {
      page.corners = next;
      page.autoFound = true;
    }
    positionHandles(page);
    drawLoupe(page, x, y, e);
  });
  const end = async () => {
    if (!dragCorner) return;
    const page = dragCorner.page;
    dragCorner = null;
    $("#loupe").hidden = true;
    showBusy("Straightening page...");
    await nextFrame();
    page.corners = orderCornersKeep(page.corners);
    await processPage(page);
    hideBusy();
    renderPageList();
    positionHandles(page);
    $("#result").hidden = true;
  };
  h.addEventListener("pointerup", end);
  h.addEventListener("pointercancel", end);
});

// Keep the user's corner order (tl, tr, br, bl) as dragged; orderCorners is only for detection.
function orderCornersKeep(corners) {
  return corners;
}

function drawLoupe(page, x, y, e) {
  const src = rotatedSource(page);
  const loupe = $("#loupe");
  const lc = $("#loupe-canvas");
  const ctx = lc.getContext("2d");
  const zoom = 2.2;
  const size = 120 / zoom;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 120, 120);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, x - size / 2, y - size / 2, size, size, 0, 0, 120, 120);
  const rect = adjustInner.getBoundingClientRect();
  let lx = e.clientX - rect.left - 60;
  let ly = e.clientY - rect.top - 150;
  if (ly < 0) ly = e.clientY - rect.top + 30;
  loupe.style.left = lx + "px";
  loupe.style.top = ly + "px";
}

$("#btn-redetect").addEventListener("click", async () => {
  const page = selectedPage();
  if (!page) return;
  page.corners = null;
  showBusy("Finding the page...");
  await processPage(page);
  hideBusy();
  renderPageList();
  renderStage();
});

$("#btn-full").addEventListener("click", async () => {
  const page = selectedPage();
  if (!page) return;
  const src = rotatedSource(page);
  page.corners = [
    { x: 0, y: 0 },
    { x: src.width, y: 0 },
    { x: src.width, y: src.height },
    { x: 0, y: src.height },
  ];
  page.autoFound = true;
  showBusy("Updating page...");
  await processPage(page);
  hideBusy();
  renderPageList();
  renderStage();
});

window.addEventListener("resize", () => {
  const page = selectedPage();
  if (page && state.view === "adjust") renderAdjust(page);
});

/* ------------------------------ page tools ------------------------------ */

async function rotateSelected(dir) {
  const page = selectedPage();
  if (!page) return;
  // Rotating changes the source orientation, so detect corners again.
  page.rotation = (((page.rotation + dir * 90) % 360) + 360) % 360;
  page.corners = null;
  showBusy("Rotating...");
  await processPage(page);
  hideBusy();
  renderPageList();
  renderStage();
  $("#result").hidden = true;
}
$("#btn-rot-left").addEventListener("click", () => rotateSelected(-1));
$("#btn-rot-right").addEventListener("click", () => rotateSelected(1));

$("#btn-delete").addEventListener("click", () => {
  const page = selectedPage();
  if (!page) return;
  const i = state.pages.indexOf(page);
  state.pages.splice(i, 1);
  state.inputBytes -= page.bytes || 0;
  const next = state.pages[Math.min(i, state.pages.length - 1)];
  state.selectedId = next ? next.id : null;
  showEditor();
  renderPageList();
  renderStage();
  updateSummary();
  $("#result").hidden = true;
});

$("#btn-clear").addEventListener("click", () => {
  state.pages = [];
  state.selectedId = null;
  state.inputBytes = 0;
  state.view = "clean";
  state.lastPdf = null;
  $("#result").hidden = true;
  showEditor();
  renderPageList();
  updateSummary();
});

/* ------------------------------ modes and settings ------------------------------ */

async function setMode(page, mode) {
  page.mode = mode;
  showBusy("Cleaning page...");
  await nextFrame();
  page.clean = enhance(page.warped, page.mode, page.strength, state.grayscale);
  page.thumb = page.clean.toDataURL("image/jpeg", 0.6);
  hideBusy();
  renderPageList();
  if (page.id === state.selectedId) renderStage();
  $("#result").hidden = true;
}

$$("#mode-grid button").forEach((b) =>
  b.addEventListener("click", () => {
    const page = selectedPage();
    if (page) setMode(page, b.dataset.mode);
  })
);

let strengthTimer;
$("#strength").addEventListener("input", () => {
  const page = selectedPage();
  if (!page) return;
  page.strength = Number($("#strength").value);
  $("#strength-out").textContent = String(page.strength);
  clearTimeout(strengthTimer);
  strengthTimer = setTimeout(() => setMode(page, page.mode), 120);
});

$("#btn-apply-all").addEventListener("click", async () => {
  const page = selectedPage();
  if (!page) return;
  for (const p of state.pages) {
    p.mode = page.mode;
    p.strength = page.strength;
    p.clean = enhance(p.warped, p.mode, p.strength, state.grayscale);
    p.thumb = p.clean.toDataURL("image/jpeg", 0.6);
    await nextFrame();
  }
  renderPageList();
  renderStage();
  toast("All pages now use " + MODE_NAMES[page.mode] + " mode.");
});

function setSeg(container, attr, value) {
  $$("button", container).forEach((b) => b.setAttribute("aria-checked", String(b.dataset[attr] === value)));
}

$$("#quality button").forEach((b) =>
  b.addEventListener("click", async () => {
    state.quality = b.dataset.q;
    setSeg($("#quality"), "q", state.quality);
    $("#result").hidden = true;
    await updateEstimate();
  })
);
$$("#pagesize button").forEach((b) =>
  b.addEventListener("click", () => {
    state.pageSize = b.dataset.size;
    setSeg($("#pagesize"), "size", state.pageSize);
    $("#result").hidden = true;
  })
);
$("#grayscale").addEventListener("change", async () => {
  state.grayscale = $("#grayscale").checked;
  showBusy("Updating pages...");
  for (const p of state.pages) {
    p.clean = enhance(p.warped, p.mode, p.strength, state.grayscale);
    p.thumb = p.clean.toDataURL("image/jpeg", 0.6);
    await nextFrame();
  }
  hideBusy();
  renderPageList();
  renderStage();
  $("#result").hidden = true;
});

/* ------------------------------ summary and export ------------------------------ */

function updateSummary() {
  $("#sum-pages").textContent = String(state.pages.length);
  $("#sum-in").textContent = state.pages.length ? formatBytes(state.inputBytes) : "-";
  updateEstimate();
}

let estimateToken = 0;
async function updateEstimate() {
  const token = ++estimateToken;
  if (!state.pages.length) {
    $("#sum-out").textContent = "-";
    return;
  }
  $("#sum-out").textContent = "estimating...";
  try {
    const { blob } = await makePdf();
    if (token === estimateToken) $("#sum-out").textContent = "about " + formatBytes(blob.size);
  } catch {
    if (token === estimateToken) $("#sum-out").textContent = "-";
  }
}

function scaledForExport(canvas) {
  const max = QUALITY[state.quality].maxSide;
  const s = Math.min(1, max / Math.max(canvas.width, canvas.height));
  if (s === 1) return canvas;
  const c = makeCanvas(canvas.width * s, canvas.height * s);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

async function makePdf() {
  const pages = [];
  for (const p of state.pages) {
    if (!p.clean) continue;
    const c = scaledForExport(p.clean);
    const jpeg = await canvasToJpeg(c, QUALITY[state.quality].q);
    pages.push({ jpeg, width: c.width, height: c.height });
  }
  const name = cleanFileName();
  const blob = buildPdf(pages, { pageSize: state.pageSize, title: name });
  return { blob, count: pages.length };
}

function cleanFileName() {
  const raw = $("#filename").value.trim().replace(/\.pdf$/i, "");
  const safe = raw.replace(/[\\/:*?"<>|]+/g, "-").trim();
  return safe || "lecture-notes";
}

$("#btn-export").addEventListener("click", async () => {
  if (!state.pages.length) return;
  const btn = $("#btn-export");
  btn.disabled = true;
  $("#export-label").textContent = "Building PDF...";
  showBusy("Building PDF...");
  try {
    await nextFrame();
    const { blob, count } = await makePdf();
    const filename = cleanFileName() + ".pdf";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    state.lastPdf = { size: blob.size, pages: count, name: filename };
    $("#result-text").textContent =
      "Saved " + filename + " with " + count + (count === 1 ? " page" : " pages") + " (" + formatBytes(blob.size) + ").";
    $("#result").hidden = false;
    $("#sum-out").textContent = formatBytes(blob.size);
  } catch (err) {
    console.error(err);
    toast("Something went wrong while building the PDF.");
  } finally {
    btn.disabled = false;
    $("#export-label").textContent = "Download PDF";
    hideBusy();
  }
});

// Debug / test hook
window.__folio = { state, detectPage };

routeFromHash();
showEditor();
updateSummary();

