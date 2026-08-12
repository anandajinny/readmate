// ReadMate — content script (injected on demand via chrome.scripting).
// Gathers selection context and renders the in-page result popup.

(() => {
  // Guard against double-injection (executeScript may run this more than once).
  if (window.__vocabHelperInjected) return;
  window.__vocabHelperInjected = true;

  const POPUP_ID = "vocab-helper-popup";
  let lastRect = null; // remembered at gather time, before the popup steals focus
  let currentEntryId = null; // id of the entry shown in the current popup

  // Languages offered on first use. `name` is sent to the model, `code` is the
  // translation-line label, `label` is what the user sees.
  const LANGS = [
    { code: "KO", name: "Korean", label: "한국어" },
    { code: "ZH", name: "Chinese", label: "中文" },
    { code: "TW", name: "Traditional Chinese (Taiwan)", label: "繁體中文" },
    { code: "JA", name: "Japanese", label: "日本語" },
    { code: "ES", name: "Spanish", label: "Español" },
    { code: "VI", name: "Vietnamese", label: "Tiếng Việt" },
    { code: "FR", name: "French", label: "Français" },
    { code: "TH", name: "Thai", label: "ไทย" }
  ];

  // Labels the popup will render as rows. Anything else (e.g. a stray "TIRE:"
  // the model sometimes hallucinates) is treated as noise and dropped.
  const KNOWN_LABELS = new Set(["EN", ...LANGS.map((l) => l.code)]);

  // After the extension is reloaded/updated, an old content script left in the
  // page becomes "orphaned" — any chrome.* call throws "Extension context
  // invalidated". These helpers make such calls fail silently instead.
  function extAlive() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }
  function safeSend(message) {
    if (!extAlive()) return;
    try {
      chrome.runtime.sendMessage(message);
    } catch (_) {
      /* orphaned context — ignore */
    }
  }

  // Remove any popup left behind by a previous (possibly orphaned) instance.
  (function clearStalePopup() {
    const stale = document.getElementById(POPUP_ID);
    if (stale) stale.remove();
  })();

  // -------------------------------------------------------------------------
  // Selection + surrounding-context extraction
  // -------------------------------------------------------------------------
  // Find the full sentence containing `term` inside `text`.
  function sentenceContaining(text, term) {
    const clean = ((text || "") + "").replace(/\s+/g, " ").trim();
    if (!clean || !term) return "";
    const sentences = clean.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [clean];
    const lc = term.toLowerCase();
    const hit = sentences.find((s) => s.toLowerCase().includes(lc));
    return (hit || "").trim();
  }

  function gatherContext() {
    const sel = window.getSelection();
    const term = sel ? sel.toString().trim() : "";

    let contextSentence = "";
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);

      // Remember where the selection is so we can place the popup near it.
      try {
        const r = range.getBoundingClientRect();
        if (r && (r.width || r.height)) lastRect = r;
      } catch (_) {}

      let node = range.commonAncestorContainer;
      if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
      const block =
        (node &&
          node.closest &&
          node.closest(
            "p,li,td,th,dd,dt,blockquote,figcaption,section,article,main,div,h1,h2,h3,h4,h5,h6"
          )) ||
        node ||
        document.body;

      // Sentence within the containing block (the paragraph the user selected in).
      contextSentence = sentenceContaining(
        block.innerText || block.textContent,
        term
      );
    }

    // Last resort: just the term (e.g. Chrome's PDF viewer exposes no context).
    if (!contextSentence) contextSentence = term;

    // Keep it readable: window ~140 chars around the term if very long.
    if (contextSentence.length > 320) {
      const idx = contextSentence.toLowerCase().indexOf(term.toLowerCase());
      if (idx >= 0) {
        const start = Math.max(0, idx - 140);
        const end = Math.min(contextSentence.length, idx + term.length + 140);
        contextSentence =
          (start > 0 ? "…" : "") +
          contextSentence.slice(start, end) +
          (end < contextSentence.length ? "…" : "");
      } else {
        contextSentence = contextSentence.slice(0, 320) + "…";
      }
    }

    return { term, contextSentence, pageTitle: document.title || "" };
  }

  // -------------------------------------------------------------------------
  // Popup rendering
  // -------------------------------------------------------------------------
  function removePopup() {
    const existing = document.getElementById(POPUP_ID);
    if (existing) existing.remove();
    document.removeEventListener("keydown", onEsc, true);
  }

  function onEsc(e) {
    if (e.key === "Escape") removePopup();
  }

  function ensurePopup() {
    removePopup();

    const host = document.createElement("div");
    host.id = POPUP_ID;
    // Use a shadow root so page styles can't leak into the popup.
    const shadow = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      .vh-card {
        position: fixed;
        z-index: 2147483647;
        max-width: 340px;
        min-width: 240px;
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        line-height: 1.5;
        color: #1a1a1a;
        background: #ffffff;
        border: 1px solid rgba(0,0,0,0.12);
        border-radius: 12px;
        box-shadow: 0 8px 28px rgba(0,0,0,0.18);
        padding: 12px 14px;
        animation: vh-in 120ms ease-out;
      }
      @keyframes vh-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
      .vh-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
      .vh-term { font-weight: 700; font-size: 14px; color: #0b57d0; word-break: break-word; flex: 1; }
      .vh-badge {
        font-size: 11px; font-weight: 700; color: #fff; background: #e8710a;
        border-radius: 999px; padding: 1px 8px; white-space: nowrap;
      }
      .vh-close {
        border: none; background: transparent; cursor: pointer; font-size: 16px;
        line-height: 1; color: #666; padding: 2px 4px; border-radius: 6px;
      }
      .vh-close:hover { background: rgba(0,0,0,0.06); color: #000; }
      .vh-body { white-space: pre-wrap; word-break: break-word; }
      .vh-row { display: flex; gap: 8px; margin: 3px 0; align-items: baseline; }
      .vh-lang {
        font-weight: 700; font-size: 10px; letter-spacing: 0.03em;
        color: #e8710a; min-width: 22px; flex: none;
      }
      .vh-text { flex: 1; }
      .vh-note {
        margin-top: 8px; padding-top: 8px; border-top: 1px dashed rgba(0,0,0,0.12);
        font-size: 12px; color: #555;
      }
      .vh-note b { color: #e8710a; }
      .vh-muted { color: #666; }
      .vh-loading { display: inline-flex; align-items: center; gap: 8px; color: #555; }
      .vh-spinner {
        width: 14px; height: 14px; border: 2px solid rgba(0,0,0,0.15);
        border-top-color: #0b57d0; border-radius: 50%; animation: vh-spin 0.8s linear infinite;
      }
      @keyframes vh-spin { to { transform: rotate(360deg); } }
      .vh-error { color: #b3261e; }
      .vh-ask { margin-bottom: 10px; }
      .vh-langs {
        display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;
      }
      .vh-langbtn {
        border: 1px solid rgba(0,0,0,0.12); background: #f6f7f9; color: #1a1a1a;
        border-radius: 8px; padding: 8px 4px; font-size: 12px; cursor: pointer;
        font-family: inherit; text-align: center;
      }
      .vh-langbtn:hover { border-color: #0b57d0; background: #eef3fe; }
      @media (prefers-color-scheme: dark) {
        .vh-langbtn {
          background: #2a2b2e; color: #e8eaed; border-color: rgba(255,255,255,0.14);
        }
        .vh-langbtn:hover { border-color: #8ab4f8; background: #33363b; }
      }
      .vh-foot { margin-top: 10px; }
      .vh-ctx {
        margin-top: 10px; padding-top: 10px;
        border-top: 1px dashed rgba(0,0,0,0.12);
      }
      .vh-ctxlabel { font-size: 12px; color: #555; margin-bottom: 6px; }
      .vh-ctxinput {
        width: 100%; box-sizing: border-box; resize: vertical;
        font-family: inherit; font-size: 12px; line-height: 1.4;
        padding: 6px 8px; border: 1px solid rgba(0,0,0,0.15);
        border-radius: 8px; background: #fff; color: #1a1a1a;
      }
      .vh-ctxinput:focus { outline: 2px solid #0b57d0; outline-offset: 0; }
      .vh-ctxbtn {
        margin-top: 6px; border: none; border-radius: 8px; cursor: pointer;
        background: #0b57d0; color: #fff; font-size: 12px; font-weight: 600;
        padding: 6px 12px; font-family: inherit;
      }
      .vh-ctxbtn:hover { filter: brightness(1.05); }
      .vh-foot .vh-link { display: block; margin-top: 10px; text-align: right; }
      .vh-link {
        font-size: 11px; color: #0b57d0; cursor: pointer; text-decoration: none;
        background: none; border: none; padding: 0;
      }
      .vh-link:hover { text-decoration: underline; }
      @media (prefers-color-scheme: dark) {
        .vh-card { color: #e8eaed; background: #202124; border-color: rgba(255,255,255,0.14); }
        .vh-term { color: #8ab4f8; }
        .vh-close { color: #aaa; }
        .vh-close:hover { background: rgba(255,255,255,0.1); color: #fff; }
        .vh-note { color: #bbb; border-top-color: rgba(255,255,255,0.14); }
        .vh-muted, .vh-loading { color: #bbb; }
        .vh-link { color: #8ab4f8; }
        .vh-ctx { border-top-color: rgba(255,255,255,0.14); }
        .vh-ctxlabel { color: #bbb; }
        .vh-ctxinput {
          background: #2a2b2e; color: #e8eaed; border-color: rgba(255,255,255,0.18);
        }
      }
    `;

    const card = document.createElement("div");
    card.className = "vh-card";

    shadow.appendChild(style);
    shadow.appendChild(card);
    (document.body || document.documentElement).appendChild(host);

    positionCard(card);
    document.addEventListener("keydown", onEsc, true);

    return card;
  }

  function positionCard(card) {
    // Default: top-right-ish; override with selection rect when we have one.
    let top = 20;
    let left = window.innerWidth - 360;
    if (lastRect) {
      top = lastRect.bottom + 8;
      left = lastRect.left;
    }
    // Clamp into viewport after a tick (we know card size once attached).
    card.style.top = Math.max(8, top) + "px";
    card.style.left = Math.max(8, Math.min(left, window.innerWidth - 360)) + "px";
    requestAnimationFrame(() => {
      const r = card.getBoundingClientRect();
      if (r.bottom > window.innerHeight - 8 && lastRect) {
        card.style.top = Math.max(8, lastRect.top - r.height - 8) + "px";
      }
      if (r.right > window.innerWidth - 8) {
        card.style.left = Math.max(8, window.innerWidth - r.width - 8) + "px";
      }
    });
  }

  function headHTML(term, badge) {
    return `
      <div class="vh-head">
        <span class="vh-term"></span>
        ${badge ? `<span class="vh-badge"></span>` : ""}
        <button class="vh-close" title="Close (Esc)">×</button>
      </div>`;
  }

  function wireCommon(card, term, badgeText) {
    const termEl = card.querySelector(".vh-term");
    if (termEl) termEl.textContent = term;
    const badgeEl = card.querySelector(".vh-badge");
    if (badgeEl && badgeText) badgeEl.textContent = badgeText;
    const closeEl = card.querySelector(".vh-close");
    if (closeEl) closeEl.addEventListener("click", removePopup);
  }

  function renderLoading(term) {
    const card = ensurePopup();
    card.innerHTML =
      headHTML(term, false) +
      `<div class="vh-loading"><span class="vh-spinner"></span> Explaining…</div>`;
    wireCommon(card, term);
  }

  // First-use onboarding: let the user choose their translation language.
  function renderLanguagePicker(term) {
    const card = ensurePopup();
    card.innerHTML =
      headHTML(term, false) +
      `<div class="vh-body">
         <div class="vh-ask">Which language should translations be in?
           <span class="vh-muted">(you can change this later)</span></div>
         <div class="vh-langs"></div>
       </div>`;
    wireCommon(card, term);
    const grid = card.querySelector(".vh-langs");
    for (const l of LANGS) {
      const b = document.createElement("button");
      b.className = "vh-langbtn";
      b.textContent = l.label;
      b.title = l.name;
      b.addEventListener("click", () => {
        safeSend({ type: "SET_LANGUAGE", code: l.code, name: l.name });
        renderLoading(term); // background continues the lookup automatically
      });
      grid.appendChild(b);
    }
  }

  function renderStatus(term, message) {
    const card = ensurePopup();
    card.innerHTML =
      headHTML(term, false) +
      `<div class="vh-body vh-muted"></div>`;
    wireCommon(card, term);
    card.querySelector(".vh-body").textContent = message;
  }

  function renderError(term, message) {
    const card = ensurePopup();
    card.innerHTML =
      headHTML(term, false) + `<div class="vh-body vh-error"></div>`;
    wireCommon(card, term);
    card.querySelector(".vh-body").textContent = message;
  }

  function renderResult({ term, meaning, occurrence, pastSnippets, streaming }) {
    const card = ensurePopup();
    const isRepeat = occurrence && occurrence > 1;
    const badge = isRepeat ? `×${occurrence}` : "";

    card.innerHTML =
      headHTML(term, !!badge) +
      `<div class="vh-body"></div>` +
      `<div class="vh-foot">
         <div class="vh-ctx">
           <div class="vh-ctxlabel">Wrong meaning for your context? Paste the sentence:</div>
           <textarea class="vh-ctxinput" rows="2" placeholder="Paste the sentence that contains this word…"></textarea>
           <button class="vh-ctxbtn">Explain in context</button>
         </div>
         <button class="vh-link">Open Vocabulary →</button>
       </div>`;

    wireCommon(card, term, badge);

    const body = card.querySelector(".vh-body");
    if (streaming && !meaning) {
      // Waiting for the first token — show a tiny spinner.
      body.innerHTML = `<span class="vh-loading"><span class="vh-spinner"></span> Explaining…</span>`;
    } else {
      setMeaning(card, meaning || "");
    }

    const link = card.querySelector(".vh-link");
    if (link) {
      link.addEventListener("click", () => safeSend({ type: "OPEN_TRACKER" }));
    }

    // Context re-run: paste a sentence → re-explain the same word in that context.
    const ctxInput = card.querySelector(".vh-ctxinput");
    const ctxBtn = card.querySelector(".vh-ctxbtn");
    const runCtx = () => {
      const sentence = ctxInput.value.trim();
      if (!sentence) {
        ctxInput.focus();
        return;
      }
      const t = (card.querySelector(".vh-term").textContent || term).trim();
      safeSend({
        type: "EXPLAIN_WITH_CONTEXT",
        term: t,
        contextSentence: sentence,
        entryId: currentEntryId
      });
      renderLoading(t); // background re-streams into a fresh card
    };
    if (ctxBtn) ctxBtn.addEventListener("click", runCtx);
    if (ctxInput) {
      ctxInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) runCtx();
      });
    }
  }

  function getCard() {
    const host = document.getElementById(POPUP_ID);
    if (!host) return null;
    const root = host.shadowRoot || host;
    return root.querySelector(".vh-card");
  }

  // Render "EN: …\nKO: …" as clean labeled rows (works on partial streamed text).
  // A "TERM:" line updates the popup header instead of the body.
  function setMeaning(card, text) {
    const body = card.querySelector(".vh-body");
    if (!body) return;
    const lines = (text || "").split(/\r?\n/).filter((l) => l.trim() !== "");
    if (!lines.length) {
      body.textContent = text || "";
      return;
    }
    body.innerHTML = "";

    const termEl = card.querySelector(".vh-term");
    const setHeader = (b) => {
      const v = (b || "").trim().replace(/^["']|["']$/g, "");
      if (v && termEl) termEl.textContent = v;
    };
    const addRow = (label, txt) => {
      const row = document.createElement("div");
      row.className = "vh-row";
      const lang = document.createElement("span");
      lang.className = "vh-lang";
      lang.textContent = label;
      const t = document.createElement("span");
      t.className = "vh-text";
      t.textContent = txt;
      row.appendChild(lang);
      row.appendChild(t);
      body.appendChild(row);
    };
    const addPlain = (txt) => {
      const row = document.createElement("div");
      row.className = "vh-text";
      row.textContent = txt;
      body.appendChild(row);
    };

    const hasEN = lines.some((l) => /^\s*EN\s*[:：]/i.test(l));
    let enShown = false;
    let translationShown = false;
    const seen = new Set(); // de-dupe row texts (lowercased)

    // Render a row once, respecting the one-EN / one-translation limits.
    const tryRow = (label, txt) => {
      const key = txt.toLowerCase();
      if (!txt || seen.has(key)) return; // empty or duplicate → drop
      if (label === "EN") {
        if (enShown) return; // only the first EN line
      } else if (translationShown) {
        return; // only the first translation line
      }
      addRow(label, txt);
      seen.add(key);
      if (label === "EN") enShown = true;
      else translationShown = true;
    };

    for (const line of lines) {
      const termLine = line.match(/^\s*(TERM|BASE)\s*[:：]\s*(.*)$/i);
      if (termLine) {
        setHeader(termLine[2]);
        continue; // header, not a body row
      }

      const m = line.match(/^\s*([A-Za-z][A-Za-z '’\-]{0,40})\s*[:：]\s*(.*)$/);
      if (m) {
        const labelRaw = m[1].trim();
        const label = labelRaw.toUpperCase();
        const rest = (m[2] || "").trim();
        if (KNOWN_LABELS.has(label)) {
          tryRow(label, rest);
          continue;
        }
        // Fallback: the model skipped labels and wrote "baseform: definition"
        // (e.g. "disrupt: to interrupt…"). Put the base form in the header and
        // give the definition an EN badge — but only when there's no real EN
        // line, so a stray "TIRE:" alongside a proper EN is still dropped.
        if (
          !hasEN &&
          !enShown &&
          rest.length >= 3 &&
          labelRaw.split(/\s+/).length <= 3
        ) {
          setHeader(labelRaw);
          tryRow("EN", rest);
          continue;
        }
        continue; // stray/hallucinated label → noise
      }

      addPlain(line);
    }
  }

  function updateStreamBody(term, text) {
    const card = getCard();
    if (!card) return false;
    if (!card.querySelector(".vh-body")) return false;
    setMeaning(card, text);
    return true;
  }

  // -------------------------------------------------------------------------
  // Messaging
  // -------------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case "GATHER_CONTEXT":
        sendResponse(gatherContext());
        return; // sync response
      case "ASK_LANGUAGE":
        renderLanguagePicker(msg.term);
        break;
      case "SHOW_LOADING":
        renderLoading(msg.term);
        break;
      case "SHOW_STATUS":
        renderStatus(msg.term, msg.message);
        break;
      case "SHOW_ERROR":
        renderError(msg.term, msg.message);
        break;
      case "SHOW_RESULT":
        renderResult(msg);
        break;
      case "SHOW_STREAM_START":
        currentEntryId = null; // new lookup — id known only at STREAM_END
        renderResult({
          term: msg.term,
          meaning: "",
          occurrence: msg.occurrence,
          pastSnippets: msg.pastSnippets,
          streaming: true
        });
        break;
      case "STREAM_CHUNK":
        // If the card was dismissed/lost, rebuild it with what we have.
        if (!updateStreamBody(msg.term, msg.text)) {
          renderResult({ term: msg.term, meaning: msg.text });
        }
        break;
      case "STREAM_END":
        updateStreamBody(msg.term, msg.text);
        currentEntryId = msg.entryId || null;
        break;
    }
  });
})();
