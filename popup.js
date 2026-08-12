// Toolbar popup — shows on-device AI status and opens the Vocabulary.

const dot = document.getElementById("dot");
const statusText = document.getElementById("statusText");
const openBtn = document.getElementById("open");
const langSelect = document.getElementById("lang");

// Keep in sync with the list in content-script.js.
const LANGS = [
  { code: "KO", name: "Korean", label: "한국어 (Korean)" },
  { code: "ZH", name: "Chinese", label: "中文 (Chinese)" },
  { code: "TW", name: "Traditional Chinese (Taiwan)", label: "繁體中文 (Taiwanese)" },
  { code: "JA", name: "Japanese", label: "日本語 (Japanese)" },
  { code: "ES", name: "Spanish", label: "Español (Spanish)" },
  { code: "VI", name: "Vietnamese", label: "Tiếng Việt (Vietnamese)" },
  { code: "FR", name: "French", label: "Français (French)" },
  { code: "TH", name: "Thai", label: "ไทย (Thai)" }
];

const STATUS = {
  available: {
    cls: "ok",
    text: "On-device AI ready. Select text and right-click to explain."
  },
  downloadable: {
    cls: "warn",
    text: "AI model not downloaded yet. Your first lookup will start a one-time download."
  },
  downloading: {
    cls: "warn",
    text: "AI model is downloading (one-time). Try a lookup again shortly."
  },
  unavailable: {
    cls: "err",
    text: "On-device AI isn't available on this device. It needs a supported desktop (roughly 16GB+ RAM or 4GB+ VRAM)."
  },
  unsupported: {
    cls: "err",
    text: "Chrome's built-in AI (Prompt API) isn't in this browser. Needs Chrome 138+ on desktop."
  }
};

function setStatus(key) {
  const s = STATUS[key] || STATUS.unavailable;
  dot.className = "dot " + s.cls;
  statusText.textContent = s.text;
}

openBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("vocab.html") });
  window.close();
});

// Populate the language selector and reflect the saved choice.
for (const l of LANGS) {
  const opt = document.createElement("option");
  opt.value = l.code;
  opt.textContent = l.label;
  langSelect.appendChild(opt);
}

chrome.storage.local.get("nativeLang", ({ nativeLang }) => {
  if (nativeLang && nativeLang.code) langSelect.value = nativeLang.code;
});

langSelect.addEventListener("change", () => {
  const chosen = LANGS.find((l) => l.code === langSelect.value);
  if (chosen) {
    chrome.storage.local.set({
      nativeLang: { code: chosen.code, name: chosen.name }
    });
  }
});

chrome.runtime.sendMessage({ type: "GET_AVAILABILITY" }, (resp) => {
  if (chrome.runtime.lastError || !resp) {
    setStatus("unavailable");
    return;
  }
  setStatus(resp.availability);
});
