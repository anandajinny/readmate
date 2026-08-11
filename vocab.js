// Vocabulary page — reads/writes chrome.storage.local only. No network.

const listEl = document.getElementById("list");
const emptyEl = document.getElementById("empty");
const statsEl = document.getElementById("stats");
const searchEl = document.getElementById("search");
const sheetsEl = document.getElementById("sheets");
const openSheetEl = document.getElementById("openSheet");
const sheetsInfoEl = document.getElementById("sheetsInfo");
const syncStatusEl = document.getElementById("syncStatus");

// Modal elements
const modalEl = document.getElementById("setupModal");
const modalCloseEl = document.getElementById("modalClose");
const modalCancelEl = document.getElementById("modalCancel");
const modalSaveEl = document.getElementById("modalSave");
const urlInputEl = document.getElementById("urlInput");
const sheetUrlInputEl = document.getElementById("sheetUrlInput");
const modalErrorEl = document.getElementById("modalError");
const copyCodeEl = document.getElementById("copyCode");
const scriptCodeEl = document.getElementById("scriptCode");

let allEntries = [];
const expanded = new Set(); // entry ids whose history is open

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
async function loadEntries() {
  const { vocabEntries } = await chrome.storage.local.get("vocabEntries");
  allEntries = Array.isArray(vocabEntries) ? vocabEntries : [];
}

async function deleteEntry(id) {
  allEntries = allEntries.filter((e) => e.id !== id);
  await chrome.storage.local.set({ vocabEntries: allEntries });
  render();
}

// Same light stemmer as background, so history grouping matches occurrences.
function stem(word) {
  let w = (word || "")
    .toLowerCase()
    .trim()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
  if (w.length <= 3) return w;
  const rules = [
    [/ies$/, "y"],
    [/(ss)es$/, "$1"],
    [/(ch|sh|x|z|s)es$/, "$1"],
    [/ing$/, ""],
    [/edly$/, ""],
    [/ed$/, ""],
    [/ly$/, ""],
    [/s$/, ""]
  ];
  for (const [re, rep] of rules) {
    if (re.test(w)) {
      const candidate = w.replace(re, rep);
      if (candidate.length >= 3) return candidate;
    }
  }
  return w;
}

function termsMatch(a, b) {
  const sa = stem(a);
  const sb = stem(b);
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  const longer = sa.length >= sb.length ? sa : sb;
  const shorter = sa.length >= sb.length ? sb : sa;
  return shorter.length >= 4 && longer.startsWith(shorter);
}

function historyFor(term) {
  return allEntries
    .filter((e) => termsMatch(e.term, term))
    .sort((a, b) => (a.occurrence || 0) - (b.occurrence || 0));
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  const q = searchEl.value.trim().toLowerCase();

  // Most recent first (entries are appended chronologically).
  let entries = allEntries.slice().reverse();
  if (q) entries = entries.filter((e) => (e.term || "").toLowerCase().includes(q));

  statsEl.textContent = `${allEntries.length} entr${
    allEntries.length === 1 ? "y" : "ies"
  } saved${q ? ` · ${entries.length} match${entries.length === 1 ? "" : "es"}` : ""}`;
  sheetsEl.disabled = allEntries.length === 0;

  listEl.innerHTML = "";
  emptyEl.hidden = entries.length !== 0;

  for (const entry of entries) {
    listEl.appendChild(renderEntry(entry));
  }
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function renderEntry(entry) {
  const li = el("li", "entry");

  const head = el("div", "entry-head");

  const termBtn = el("button", "term", entry.term);
  head.appendChild(termBtn);

  if (entry.occurrence && entry.occurrence > 1) {
    head.appendChild(el("span", "badge", `×${entry.occurrence}`));
  }

  head.appendChild(el("div", "spacer"));
  head.appendChild(el("span", "date", entry.date || ""));

  // Two-step inline confirm (no native confirm() — Chrome can suppress those,
  // which silently blocks deletion). First click arms it; second deletes.
  const del = el("button", "delete", "Delete");
  let armed = false;
  let resetTimer = null;
  del.addEventListener("click", () => {
    if (armed) {
      clearTimeout(resetTimer);
      deleteEntry(entry.id);
      return;
    }
    armed = true;
    del.textContent = "Confirm delete";
    del.classList.add("armed");
    resetTimer = setTimeout(() => {
      armed = false;
      del.textContent = "Delete";
      del.classList.remove("armed");
    }, 3000);
  });
  head.appendChild(del);

  li.appendChild(head);

  li.appendChild(el("p", "meaning", entry.meaning || ""));

  if (entry.contextSentence) {
    const ctx = el("div", "context", `“${entry.contextSentence}”`);
    if (entry.source) ctx.appendChild(el("span", "src", `— ${entry.source}`));
    li.appendChild(ctx);
  }

  // Expandable full history for repeat terms.
  const history = historyFor(entry.term);
  if (history.length > 1) {
    termBtn.title = "Show all past encounters of this term";
    if (expanded.has(entry.id)) {
      li.appendChild(renderHistory(history));
    }
    termBtn.addEventListener("click", () => {
      if (expanded.has(entry.id)) expanded.delete(entry.id);
      else expanded.add(entry.id);
      render();
    });
  } else {
    termBtn.style.cursor = "default";
  }

  return li;
}

function renderHistory(history) {
  const wrap = el("div", "history");
  wrap.appendChild(el("h4", null, `All ${history.length} encounters`));
  const ol = el("ol");
  for (const h of history) {
    const item = el("li");
    item.appendChild(el("div", "h-meaning", h.meaning || ""));
    if (h.contextSentence)
      item.appendChild(el("div", "h-context", `“${h.contextSentence}”`));
    item.appendChild(
      el("div", "h-date", [h.date, h.source].filter(Boolean).join(" · "))
    );
    ol.appendChild(item);
  }
  wrap.appendChild(ol);
  return wrap;
}

// ---------------------------------------------------------------------------
// Google Sheets sync
// ---------------------------------------------------------------------------
const EXEC_RE = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/;

function showStatus(kind, text) {
  syncStatusEl.hidden = false;
  syncStatusEl.className = "sync-status " + kind;
  syncStatusEl.textContent = text;
}

async function getSheetsUrl() {
  const { sheetsWebAppUrl } = await chrome.storage.local.get("sheetsWebAppUrl");
  return sheetsWebAppUrl || "";
}

async function setSheetsUrl(url) {
  await chrome.storage.local.set({ sheetsWebAppUrl: url });
}

// Show the "Open Sheet ↗" link whenever a sheet is connected. The href is set
// once we know the spreadsheet URL; clicking fetches it on demand otherwise.
async function refreshSheetLink() {
  const { sheetsWebAppUrl, sheetUrl, sheetTabUrl, sheetUrlManual } =
    await chrome.storage.local.get([
      "sheetsWebAppUrl",
      "sheetUrl",
      "sheetTabUrl",
      "sheetUrlManual"
    ]);
  // A user-pasted URL wins; otherwise use the auto-discovered Vocab-tab URL.
  const target = sheetUrlManual ? sheetUrl : sheetTabUrl || sheetUrl;
  openSheetEl.hidden = !(sheetsWebAppUrl || target);
  if (target) openSheetEl.href = target;
  else openSheetEl.removeAttribute("href");
}

async function openSheet(e) {
  e.preventDefault();
  // Prefer a user-pasted URL, then the Vocab-tab URL (…#gid=…).
  let { sheetTabUrl, sheetUrl, sheetUrlManual } =
    await chrome.storage.local.get(["sheetTabUrl", "sheetUrl", "sheetUrlManual"]);
  let target = sheetUrlManual ? sheetUrl : sheetTabUrl || sheetUrl;
  if (!target) {
    showStatus("info", "Fetching the sheet link…");
    const r = await chrome.runtime.sendMessage({ type: "PROBE_SHEET" });
    target = (r && (r.tabUrl || r.url)) || null;
  }
  if (target) {
    syncStatusEl.hidden = true;
    window.open(target, "_blank", "noopener");
  } else {
    showStatus(
      "err",
      "No sheet link yet. Click ⓘ and paste your Google Sheet URL (copy it from the sheet's address bar) into the “Google Sheet URL” field."
    );
  }
}

// ---- Setup / info modal ----
let codeLoaded = false;

async function loadScriptCode() {
  if (codeLoaded) return;
  try {
    const res = await fetch(chrome.runtime.getURL("apps-script.gs"));
    scriptCodeEl.textContent = await res.text();
    codeLoaded = true;
  } catch (e) {
    scriptCodeEl.textContent =
      "// Couldn't load the code. Open apps-script.gs in the extension folder and copy it.";
  }
}

async function openModal() {
  modalErrorEl.hidden = true;
  const { sheetsWebAppUrl, sheetUrl } = await chrome.storage.local.get([
    "sheetsWebAppUrl",
    "sheetUrl"
  ]);
  urlInputEl.value = sheetsWebAppUrl || "";
  sheetUrlInputEl.value = sheetUrl || "";
  loadScriptCode();
  modalEl.hidden = false;
  document.addEventListener("keydown", onModalKey, true);
  setTimeout(() => urlInputEl.focus(), 50);
}

function closeModal() {
  modalEl.hidden = true;
  document.removeEventListener("keydown", onModalKey, true);
}

function onModalKey(e) {
  if (e.key === "Escape") closeModal();
}

function showModalError(text) {
  modalErrorEl.hidden = false;
  modalErrorEl.textContent = text;
}

const SHEET_RE = /^https:\/\/docs\.google\.com\/spreadsheets\//;

// Save both URLs from the modal, then push existing entries.
async function saveFromModal() {
  const webUrl = urlInputEl.value.trim();
  const sheetUrl = sheetUrlInputEl.value.trim();

  if (webUrl && !EXEC_RE.test(webUrl)) {
    showModalError(
      "The Web App URL should start with https://script.google.com/macros/s/… and end with /exec."
    );
    return;
  }
  if (sheetUrl && !SHEET_RE.test(sheetUrl)) {
    showModalError(
      "The Google Sheet URL should look like https://docs.google.com/spreadsheets/d/…/edit"
    );
    return;
  }

  // Persist (or clear) each field independently.
  if (webUrl) await setSheetsUrl(webUrl);
  else await chrome.storage.local.remove("sheetsWebAppUrl");

  // A pasted URL is authoritative: flag it and drop any auto-discovered tab URL.
  if (sheetUrl) {
    await chrome.storage.local.set({ sheetUrl, sheetUrlManual: true });
    await chrome.storage.local.remove("sheetTabUrl");
  } else {
    await chrome.storage.local.remove([
      "sheetUrl",
      "sheetTabUrl",
      "sheetUrlManual"
    ]);
  }

  closeModal();
  await refreshSheetLink();

  if (webUrl) {
    showStatus("ok", "Google Sheets connected. Syncing your saved words…");
    syncAll();
  } else if (sheetUrl) {
    showStatus("ok", "Sheet link saved.");
  } else {
    showStatus("info", "Google Sheets settings cleared.");
  }
}

async function copyCode() {
  await loadScriptCode();
  try {
    await navigator.clipboard.writeText(scriptCodeEl.textContent);
    copyCodeEl.textContent = "Copied ✓";
    setTimeout(() => (copyCodeEl.textContent = "Copy code"), 1500);
  } catch (e) {
    // Fallback: select the text so the user can copy manually.
    const range = document.createRange();
    range.selectNodeContents(scriptCodeEl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    copyCodeEl.textContent = "Select & copy (Ctrl/Cmd+C)";
  }
}

async function syncAll() {
  if (!allEntries.length) return;

  // No URL yet → guide the user to set up a sheet first.
  const url = await getSheetsUrl();
  if (!url) {
    openModal();
    return;
  }

  const original = sheetsEl.textContent;
  sheetsEl.disabled = true;
  sheetsEl.textContent = "Syncing…";
  showStatus("info", "Sending entries to Google Sheets…");

  const result = await chrome.runtime.sendMessage({ type: "SYNC_SHEETS" });

  sheetsEl.disabled = false;
  sheetsEl.textContent = original;

  if (!result || result.ok === false) {
    if (result && result.noUrl) {
      showStatus("err", "No Google Sheets URL set.");
    } else {
      showStatus(
        "err",
        "Sync failed: " +
          ((result && (result.error || result.raw)) ||
            "check the Web App URL and that it's deployed to 'Anyone'.")
      );
    }
    return;
  }

  const added = result.added || 0;
  const skipped = result.skipped || 0;
  showStatus(
    "ok",
    `Synced ✓  ${added} added, ${skipped} already in the sheet.`
  );
  refreshSheetLink();
}

// ---------------------------------------------------------------------------
// Wire up
// ---------------------------------------------------------------------------
searchEl.addEventListener("input", render);
sheetsEl.addEventListener("click", syncAll);
openSheetEl.addEventListener("click", openSheet);
sheetsInfoEl.addEventListener("click", openModal);
modalCloseEl.addEventListener("click", closeModal);
modalCancelEl.addEventListener("click", closeModal);
modalSaveEl.addEventListener("click", saveFromModal);
copyCodeEl.addEventListener("click", copyCode);
urlInputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveFromModal();
});
// Click on the dimmed backdrop (outside the card) closes the modal.
modalEl.addEventListener("click", (e) => {
  if (e.target === modalEl) closeModal();
});

// Live-refresh if a new word gets saved while this page is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.vocabEntries) {
    allEntries = Array.isArray(changes.vocabEntries.newValue)
      ? changes.vocabEntries.newValue
      : [];
    render();
  }
  if (changes.sheetUrl) refreshSheetLink();
});

(async function init() {
  await loadEntries();
  render();
  refreshSheetLink();
  const url = await getSheetsUrl();
  if (!url) {
    showStatus(
      "info",
      "Tip: click ⓘ to connect a Google Sheet — then new words auto-sync there."
    );
  }
})();
