# 📖 ReadMate

**Reading in English? Select any word or phrase to get its meaning in English + your language, powered by Chrome's on-device AI — and it's auto-saved to your personal vocabulary.**

No accounts. No API keys. No server. Everything runs on your own computer.

[![Downloads](https://img.shields.io/github/downloads/anandajinny/readmate/total?label=downloads&color=2774AE)](https://github.com/anandajinny/readmate/releases)
[![Latest release](https://img.shields.io/github/v/release/anandajinny/readmate?color=2774AE)](https://github.com/anandajinny/readmate/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

---

## Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/anandajinny/readmate/main/docs/popup.png" alt="Instant meaning popup while reading" width="820">
  <br><em>Select a word while reading → instant English + your-language meaning (works on PDFs too).</em>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/anandajinny/readmate/main/docs/vocabulary.png" alt="Personal vocabulary page" width="820">
  <br><em>Every lookup is auto-saved to your personal Vocabulary (search, review, delete).</em>
</p>

## What it does

- **Select → right-click → instant meaning.** Highlight any word or phrase on a web page, right-click **"Explain … with ReadMate"**, and a small popup shows the meaning in **English + your chosen language**.
- **Context-aware.** On normal web pages it reads the surrounding sentence and defines the word *as used* in that context.
- **Auto-saves** every lookup to a personal vocabulary list (search, review, delete).
- **Repeat tracking** — a ×N badge shows how many times you've met a word.
- **Google Sheets backup** (optional) — sync your words to your own sheet.
- **On-device AI** — uses Chrome's built-in Gemini Nano. Nothing leaves your machine.

## Requirements

- **Google Chrome 138+** (desktop only — not mobile).
- A reasonably capable computer (roughly **16 GB+ RAM**, or a GPU with **4 GB+ VRAM**).
- The first lookup downloads the AI model once (a few minutes). If your device isn't supported, ReadMate tells you clearly.

## Install

### Option A — from a Release (recommended for sharing)
1. Download **`readmate.zip`** from the [latest release](https://github.com/anandajinny/readmate/releases/latest).
2. Unzip it → you get a `readmate-extension` folder.
3. Open `chrome://extensions`, turn on **Developer mode** (top-right).
4. Click **Load unpacked** and select the `readmate-extension` folder.

### Option B — from source
```bash
git clone https://github.com/anandajinny/readmate.git
```
Then `chrome://extensions` → Developer mode → **Load unpacked** → select the cloned folder.

## First use

The first time, ReadMate asks **which language** you want translations in (Korean, Chinese, Japanese, Spanish, Vietnamese, French, Thai). Pick once — you can change it later from the toolbar popup. Then just select a word and right-click.

## Google Sheets backup (optional)

Open the **Vocabulary** page → click the **ⓘ** button → follow the steps to connect a Google Sheet. Each person uses their **own** Google account (via a small Apps Script). After that, new words auto-sync to your sheet.

## Privacy

- The AI runs **on your device** (Gemini Nano). Your reading and words are **not** sent to any server.
- Saved words live only in your browser. The Google Sheets backup (if you set it up) goes to **your own** Google Drive.

## Known limitations

- **Accuracy:** the on-device model is small, so uncommon words, idioms, and figurative senses can be wrong. When a meaning looks off, paste the sentence into **"Explain in context"** for a better result.
- **PDFs:** Chrome's PDF viewer only exposes the *selected* text, not the surrounding sentence — so context-dependent meanings (and collocations like *based on* vs *based in*) may be guessed. Use **"Explain in context"** on PDFs.
- **First lookup after a long idle** can be slow (the model reloads into memory); follow-ups are fast.

## License

[MIT](LICENSE)
