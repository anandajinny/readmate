// ReadMate — background service worker
// Responsibilities: context menu, on-device AI session, repeat detection, storage.

const MENU_ID = "vocab-helper-explain";

// ---------------------------------------------------------------------------
// Context menu registration
// ---------------------------------------------------------------------------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Explain "%s" with ReadMate',
    contexts: ["selection"]
  });
  warmUp();
});

// Pre-warm the model whenever the worker spins up, so the first click is fast.
chrome.runtime.onStartup && chrome.runtime.onStartup.addListener(warmUp);

function warmUp() {
  getBaseSession().catch(() => {
    /* not available / still downloading — the click handler surfaces this */
  });
}

// ---------------------------------------------------------------------------
// Keep-warm: for a short window after each use, keep the service worker (and
// the model session) alive so the *next* lookup is fast, not cold. Outside the
// window the alarm clears itself and everything is allowed to sleep — no 24/7
// background residency.
// ---------------------------------------------------------------------------
const KEEPWARM_ALARM = "readmate-keepwarm";
const WARM_WINDOW_MS = 10 * 60 * 1000; // stay warm for 10 min after last use

// Call on every lookup: extend the warm window, ensure the alarm, warm now.
async function touchWarm() {
  try {
    await chrome.storage.session.set({ warmUntil: Date.now() + WARM_WINDOW_MS });
    const existing = await chrome.alarms.get(KEEPWARM_ALARM);
    if (!existing) chrome.alarms.create(KEEPWARM_ALARM, { periodInMinutes: 0.5 });
  } catch (_) {}
  warmUp();
}

chrome.alarms &&
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name !== KEEPWARM_ALARM) return;
    let warmUntil = 0;
    try {
      ({ warmUntil = 0 } = await chrome.storage.session.get("warmUntil"));
    } catch (_) {}
    if (warmUntil && Date.now() < warmUntil) {
      warmUp(); // still within the window — keep the model session warm
    } else {
      chrome.alarms.clear(KEEPWARM_ALARM); // window elapsed — let it sleep
    }
  });

// ---------------------------------------------------------------------------
// On-device AI session (Prompt API / Gemini Nano)
// ---------------------------------------------------------------------------
// The static instructions live in a system prompt set ONCE at session creation,
// so each per-request prompt stays tiny (just the term + sentence). This is much
// faster than resending the full template every time.
const SYSTEM_PROMPT = `You are a fast dictionary that helps someone read English in a non-native language.
Input: a term, a target language (with a short label), and usually the sentence it appeared in.
Pick the sense that fits the whole sentence — consider literal, figurative, and business/technical senses, not just the most common one (e.g. "disrupted by video games" → 판도를 뒤엎다, not 방해하다). With no sentence, give the standard meaning; never invent context.
Use the base dictionary form (lemma) ONLY for genuine inflections: verb tense/-ing → infinitive, plural noun → singular, phrasal verbs/idioms → canonical form dropping any inserted object ("pull this off" → "pull off"). Do NOT strip derivational endings or change an already-base word — keep the word's part of speech. Watch for words that are BOTH a base verb AND a derived noun/adjective: lemmatize to the SELECTED word's own form, never to the shorter root verb. Adjective "disruptive" → "disruptive" NOT "disrupt". Noun "offerings" → "offering" (drop only the plural -s) NOT "offer"; "meetings" → "meeting" NOT "meet"; "findings" → "finding" NOT "find". TERM must always be a real dictionary word and keep the SELECTED word's part of speech.
For a verb, write EN as "to ..." and translate it as a verb too. EN and the translation must be the SAME sense and part of speech — never let the translation drift to a different sense than the EN definition.
Include the preposition/particle a word usually takes as part of the base form on the TERM line ("accustomed" → "accustomed to", "interested" → "interested in").
EN must be a real DEFINITION of the meaning — never just repeat or restate the term or its base form as the definition.
Reply in EXACTLY this format — each line MUST start with its label:
TERM: <base form>
EN: <one-line English definition>
<LABEL>: <translation in the target language's own script; never romanization>
Always use the literal labels "TERM:" and "EN:" (and the given label for the last line). Output at most ONE translation line — no duplicate or extra lines. If the target language is English, omit the last line.
Example 1 — an adjective stays an adjective, and EN/KO match (target Korean, label KO):
TERM: disruptive
EN: causing upheaval that overturns an existing market or order
KO: 판도를 뒤엎는
Example 2 — a derived noun keeps its form; only the plural -s is dropped (target Korean, label KO):
TERM: offering
EN: a product or service made available for sale
KO: 판매 상품
Example 3 (target Korean, label KO):
TERM: accustomed to
EN: familiar with something through habit or experience
KO: 익숙하다`;

let basePromise = null;

async function getAvailability() {
  if (!("LanguageModel" in self)) return "unsupported";
  try {
    return await LanguageModel.availability();
  } catch (e) {
    console.error("[ReadMate] availability() failed", e);
    return "unavailable";
  }
}

// A warm "base" session that already carries the system prompt. Per request we
// clone it, so each lookup is independent (no context pile-up) yet skips the
// system-prompt processing cost.
async function getBaseSession() {
  if (basePromise) return basePromise;
  basePromise = LanguageModel.create({
    initialPrompts: [{ role: "system", content: SYSTEM_PROMPT }],
    // Kick the model download if the browser hasn't fetched it yet.
    monitor(m) {
      m.addEventListener("downloadprogress", (e) => {
        console.log(`[ReadMate] model download ${(e.loaded * 100).toFixed(0)}%`);
      });
    }
  }).catch((e) => {
    // Reset so a later attempt can retry.
    basePromise = null;
    throw e;
  });
  return basePromise;
}

// ---------------------------------------------------------------------------
// Repeat-word tracking helpers
// ---------------------------------------------------------------------------

// Very light stemmer — good enough to collapse plural/verb-form variants.
function stem(word) {
  let w = (word || "").toLowerCase().trim().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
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
  // Allow one to be a stem-prefix of the other (leverage / leveraging).
  const longer = sa.length >= sb.length ? sa : sb;
  const shorter = sa.length >= sb.length ? sb : sa;
  return shorter.length >= 4 && longer.startsWith(shorter);
}

async function getEntries() {
  const { vocabEntries } = await chrome.storage.local.get("vocabEntries");
  return Array.isArray(vocabEntries) ? vocabEntries : [];
}

async function saveEntry(entry) {
  const entries = await getEntries();
  entries.push(entry);
  await chrome.storage.local.set({ vocabEntries: entries });
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Google Sheets sync (via a user-owned Apps Script web app)
// ---------------------------------------------------------------------------
async function getSheetsUrl() {
  const { sheetsWebAppUrl } = await chrome.storage.local.get("sheetsWebAppUrl");
  return sheetsWebAppUrl || "";
}

// POSTs entries to the user's Apps Script /exec URL. The script de-dupes by id,
// so it's safe to send a single new entry (auto-sync) or the whole list.
async function syncEntries(entries) {
  const url = await getSheetsUrl();
  if (!url) return { ok: false, noUrl: true };
  if (!entries || !entries.length) return { ok: true, added: 0, skipped: 0 };
  try {
    const res = await fetch(url, {
      method: "POST",
      // text/plain avoids a CORS preflight; host_permissions let us read the reply.
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ entries })
    });
    const text = await res.text();
    let result;
    try {
      result = JSON.parse(text);
    } catch (_) {
      result = { ok: res.ok, raw: text.slice(0, 200) };
    }
    // Remember the spreadsheet's URL (and the Vocab-tab URL) for the UI link,
    // unless the user pasted their own URL (that one wins).
    if (result && result.url) {
      const { sheetUrlManual } = await chrome.storage.local.get("sheetUrlManual");
      if (!sheetUrlManual) {
        const toStore = { sheetUrl: result.url };
        if (result.tabUrl) toStore.sheetTabUrl = result.tabUrl;
        await chrome.storage.local.set(toStore);
      }
    }
    return result;
  } catch (e) {
    console.warn("[ReadMate] Sheets sync failed", e);
    return { ok: false, error: String(e) };
  }
}

// Discover the spreadsheet URL by POSTing an empty batch (same path as syncing,
// which we know works). Returns the sheet URL if the deployed script is current.
async function probeSheet() {
  const url = await getSheetsUrl();
  if (!url) return { ok: false, noUrl: true };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ entries: [] })
    });
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {}
    if (data.url) {
      const { sheetUrlManual } = await chrome.storage.local.get("sheetUrlManual");
      if (!sheetUrlManual) {
        const toStore = { sheetUrl: data.url };
        if (data.tabUrl) toStore.sheetTabUrl = data.tabUrl;
        await chrome.storage.local.set(toStore);
      }
    }
    return { ok: !!data.url, url: data.url, tabUrl: data.tabUrl };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function makeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// Prompt building
// ---------------------------------------------------------------------------
function buildUserPrompt({ term, contextSentence, lang }) {
  // Keep this minimal — the fewer input/output tokens, the faster Nano responds.
  // Repeat-tracking is shown in the UI (badge/note), not asked of the model.
  const langLine = `Target language: ${lang.name} (label: ${lang.code})`;
  const body = hasRealContext(term, contextSentence)
    ? `Term: "${term}"\nSentence: "${contextSentence}"`
    : // No real sentence (e.g. PDFs). Without context we can't safely tell a
      // derived word from an inflection, so DON'T lemmatize — define the exact
      // word as written and echo it back unchanged on the TERM line.
      `Term: "${term}"\n(No sentence context available. Give the most common general meaning of this EXACT word. Do NOT convert it to a base/dictionary form — set TERM to "${term}" exactly as given.)`;
  return `${langLine}\n${body}`;
}

// Whether we have a real surrounding sentence (web page) or a user-pasted one —
// as opposed to a bare word from a PDF. Lemmatization only happens WITH context.
function hasRealContext(term, contextSentence) {
  return !!(
    contextSentence &&
    contextSentence.trim().toLowerCase() !== (term || "").trim().toLowerCase()
  );
}

// Safety net for the model over-stripping a DERIVED word down to its shorter
// root verb (e.g. "offerings" → "offer", "disruptive" → "disrupt"). The prompt
// asks it not to, but Nano still slips, so we correct the base deterministically.
// Only single words are touched, and only when the model reached its base by
// removing a *derivational* suffix — genuine inflections are left to the model.
function reconcileBase(selected, modelBase) {
  const sel = (selected || "").toLowerCase().trim();
  const base = (modelBase || "").toLowerCase().trim();
  if (!sel || !base) return modelBase;
  if (/[^a-z'-]/.test(sel)) return modelBase; // phrases / multi-word: trust model
  if (!sel.startsWith(base) || sel.length <= base.length) return modelBase;
  const removed = sel.slice(base.length); // what the model stripped off
  // Purely inflectional strips (plural / verb tense) are legitimate — keep them.
  if (/^(s|es|d|ed|ing|ies|'s)$/.test(removed)) return modelBase;
  // Otherwise it stripped a derivational ending. Rebuild the lemma from the
  // SELECTION by removing only a trailing plural, preserving the derived form.
  let lemma = sel;
  if (/(ches|shes|sses|xes|zes)$/.test(lemma)) lemma = lemma.replace(/es$/, "");
  else if (/ies$/.test(lemma)) lemma = lemma.replace(/ies$/, "y");
  else if (/[^su]s$/.test(lemma)) lemma = lemma.replace(/s$/, ""); // not -ss/-us
  return lemma;
}

// Split the model output into the base-form term (from the "TERM:" line) and the
// remaining EN/KO meaning lines.
function parseModelOutput(text) {
  const lines = (text || "").split(/\r?\n/);
  let base = "";
  const rest = [];
  for (const line of lines) {
    const m = line.match(/^\s*(TERM|BASE)\s*[:：]\s*(.*)$/i);
    if (m) {
      if (!base) base = m[2].trim().replace(/^["']|["']$/g, "");
    } else if (line.trim()) {
      rest.push(line.trim());
    }
  }
  return { base, meaning: rest.join("\n") };
}

// ---------------------------------------------------------------------------
// Content-script injection + messaging
// ---------------------------------------------------------------------------
async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content-script.js"]
  });
}

function sendToTab(tabId, message) {
  return chrome.tabs.sendMessage(tabId, message).catch((e) => {
    console.warn("[ReadMate] sendMessage failed", e);
  });
}

// ---------------------------------------------------------------------------
// Language preference (asked once, on first use)
// ---------------------------------------------------------------------------
async function getNativeLang() {
  const { nativeLang } = await chrome.storage.local.get("nativeLang");
  return nativeLang && nativeLang.code ? nativeLang : null;
}

// Requests waiting for a first-time language choice, keyed by tabId.
const pendingByTab = new Map();

// ---------------------------------------------------------------------------
// Main click handler
// ---------------------------------------------------------------------------
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab || tab.id == null) return;

  const tabId = tab.id;

  // 1. Inject content script (safe to run repeatedly — it self-guards).
  try {
    await ensureContentScript(tabId);
  } catch (e) {
    console.error("[ReadMate] cannot inject into this page", e);
    return; // e.g. chrome:// pages, PDF viewer, web store — nothing we can do.
  }

  // 2. Ask the page for the selection + surrounding context.
  let ctx;
  try {
    ctx = await chrome.tabs.sendMessage(tabId, { type: "GATHER_CONTEXT" });
  } catch (e) {
    console.error("[ReadMate] gather failed", e);
    return;
  }

  const term = (ctx && ctx.term ? ctx.term : info.selectionText || "").trim();
  if (!term) return;

  const req = {
    term,
    contextSentence: (ctx && ctx.contextSentence) || term,
    source: (ctx && ctx.pageTitle) || tab.title || ""
  };

  // 3. First-time onboarding: ask which language to translate into, then
  //    continue with this exact request once the user picks.
  const lang = await getNativeLang();
  if (!lang) {
    pendingByTab.set(tabId, req);
    sendToTab(tabId, { type: "ASK_LANGUAGE", term });
    return;
  }

  explainTerm(tabId, req, lang);
});

// Generate + stream + save the explanation for one request.
// If updateId is given, correct that existing entry instead of adding a new one
// (used when the user pastes a sentence to get a context-aware meaning).
async function explainTerm(tabId, req, lang, updateId = null) {
  const { term, contextSentence, source } = req;

  // Keep the model warm for a while so follow-up lookups aren't cold.
  touchWarm();

  // Show a loading popup right away.
  sendToTab(tabId, { type: "SHOW_LOADING", term });

  // Availability gate — surface a clear message if the model can't run.
  const availability = await getAvailability();
  if (availability === "unsupported" || availability === "unavailable") {
    sendToTab(tabId, {
      type: "SHOW_ERROR",
      term,
      message:
        availability === "unsupported"
          ? "Chrome's built-in AI (Prompt API) isn't available in this browser. It needs Chrome 138+ on a supported desktop device."
          : "The on-device model is unavailable on this device. It requires a supported desktop with enough RAM/VRAM (roughly 16GB+ RAM or 4GB+ VRAM)."
    });
    return;
  }
  if (availability === "downloadable" || availability === "downloading") {
    sendToTab(tabId, {
      type: "SHOW_STATUS",
      term,
      message:
        "Chrome is downloading the on-device AI model (one-time, a few minutes). Starting it now — please try again shortly if this takes too long."
    });
    // Continue: getBaseSession() below will trigger/await the download.
  }

  // Repeat detection (skipped when correcting an existing entry).
  let occurrence = 1;
  let pastSnippets = [];
  if (updateId) {
    const existing = (await getEntries()).find((e) => e.id === updateId);
    occurrence = (existing && existing.occurrence) || 1;
  } else {
    const entries = await getEntries();
    const matches = entries.filter((e) => termsMatch(e.term, term));
    occurrence = matches.length + 1;
    pastSnippets = matches
      .slice(-2)
      .map((e) => (e.contextSentence || "").slice(0, 100))
      .filter(Boolean);
  }

  // Run the model — STREAMING, so text appears as it's generated.
  let meaning = "";
  let cloned = null;
  try {
    const base = await getBaseSession();
    cloned = await base.clone(); // independent context per lookup
    const userPrompt = buildUserPrompt({ term, contextSentence, lang });

    // Render the result shell (badge) immediately, then fill it.
    sendToTab(tabId, {
      type: "SHOW_STREAM_START",
      term,
      occurrence,
      pastSnippets
    });

    const stream = cloned.promptStreaming(userPrompt);
    for await (const chunk of stream) {
      // The API has shipped both cumulative and delta chunks — handle both.
      if (typeof chunk !== "string") continue;
      if (chunk.startsWith(meaning)) meaning = chunk;
      else meaning += chunk;
      sendToTab(tabId, { type: "STREAM_CHUNK", term, text: meaning });
    }
    meaning = meaning.trim();
  } catch (e) {
    console.error("[ReadMate] prompt failed", e);
    sendToTab(tabId, {
      type: "SHOW_ERROR",
      term,
      message:
        "Couldn't generate an explanation right now. If this is the first run, the model may still be downloading — try again in a moment."
    });
    return;
  } finally {
    if (cloned && typeof cloned.destroy === "function") cloned.destroy();
  }

  if (!meaning) {
    sendToTab(tabId, {
      type: "SHOW_ERROR",
      term,
      message: "The model returned an empty response. Please try again."
    });
    return;
  }

  // Pull the base form out of the "TERM:" line; store it as the term and keep
  // only the meaning lines. WITH context, we lemmatize and let reconcileBase undo
  // any derivational over-stripping. WITHOUT context (e.g. PDFs) we can't reliably
  // tell a derived word from an inflection, so we keep the selected form exactly —
  // no lemmatizing, no guessing — which is both safer and matches what the user sees.
  const parsed = parseModelOutput(meaning);
  const baseForm = hasRealContext(term, contextSentence)
    ? reconcileBase(term, parsed.base) || parsed.base || term
    : term.trim();
  // Reflect the corrected base in the rendered popup header, not just the saved
  // entry — the content script builds the header from this "TERM:" line.
  if (baseForm && baseForm !== parsed.base) {
    meaning = meaning.replace(
      /^(\s*(?:TERM|BASE)\s*[:：]\s*).*$/im,
      `$1${baseForm}`
    );
  }
  let entry;
  let savedId = updateId;
  try {
    const all = await getEntries();
    const idx = updateId ? all.findIndex((e) => e.id === updateId) : -1;
    if (idx >= 0) {
      // Correct the existing entry in place (context re-run).
      entry = {
        ...all[idx],
        term: baseForm,
        contextSentence,
        meaning: parsed.meaning
      };
      all[idx] = entry;
      await chrome.storage.local.set({ vocabEntries: all });
      savedId = entry.id;
    } else {
      // Fresh lookup — add a new entry.
      entry = {
        id: makeId(),
        term: baseForm,
        contextSentence,
        meaning: parsed.meaning,
        source,
        date: todayISO(),
        occurrence
      };
      await saveEntry(entry);
      savedId = entry.id;
    }
  } catch (e) {
    console.error("[ReadMate] save failed", e);
  }

  // Auto-sync to Google Sheets (no-op if no URL configured).
  // Note: the sheet de-dupes by id, so an in-place correction won't overwrite
  // the original row already in the sheet — only the local copy is updated.
  if (entry) {
    syncEntries([entry]).catch((e) =>
      console.warn("[ReadMate] auto-sync failed", e)
    );
  }

  // Finalize the streamed card.
  sendToTab(tabId, { type: "STREAM_END", term, text: meaning, entryId: savedId });
}

// ---------------------------------------------------------------------------
// Popup <-> background: availability status query
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "GET_AVAILABILITY") {
    getAvailability().then((a) => sendResponse({ availability: a }));
    return true; // async response
  }
  if (msg && msg.type === "OPEN_TRACKER") {
    chrome.tabs.create({ url: chrome.runtime.getURL("vocab.html") });
  }
  if (msg && msg.type === "EXPLAIN_WITH_CONTEXT" && msg.term) {
    (async () => {
      const tabId = _sender && _sender.tab && _sender.tab.id;
      const lang = await getNativeLang();
      if (tabId != null && lang) {
        explainTerm(
          tabId,
          {
            term: msg.term,
            contextSentence: msg.contextSentence || msg.term,
            source: ""
          },
          lang,
          msg.entryId || null
        );
      }
      sendResponse({ ok: true });
    })();
    return true; // async response
  }
  if (msg && msg.type === "SET_LANGUAGE" && msg.code && msg.name) {
    (async () => {
      const lang = { code: msg.code, name: msg.name };
      await chrome.storage.local.set({ nativeLang: lang });
      // If this came from the first-use picker, continue the pending lookup.
      const tabId = _sender && _sender.tab && _sender.tab.id;
      if (tabId != null && pendingByTab.has(tabId)) {
        const req = pendingByTab.get(tabId);
        pendingByTab.delete(tabId);
        explainTerm(tabId, req, lang);
      }
      sendResponse({ ok: true });
    })();
    return true; // async response
  }
  if (msg && msg.type === "SYNC_SHEETS") {
    (async () => {
      const entries = await getEntries();
      const result = await syncEntries(entries);
      sendResponse(result);
    })();
    return true; // async response
  }
  if (msg && msg.type === "PROBE_SHEET") {
    probeSheet().then(sendResponse);
    return true; // async response
  }
});
