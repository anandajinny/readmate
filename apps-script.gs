/**
 * ReadMate — Google Sheets sync endpoint.
 *
 * SETUP (each user does this once, in their OWN Google account):
 * 1. Create a new Google Sheet (this is where your words will land).
 * 2. Extensions → Apps Script.
 * 3. Delete any sample code, paste THIS whole file, and Save.
 * 4. Deploy → New deployment → type "Web app".
 *      - Execute as:   Me (your account)
 *      - Who has access: Anyone
 *    Click Deploy, authorize when asked.
 * 5. Copy the "Web app" URL (it ends with /exec).
 * 6. In the extension's Vocabulary page, click ⓘ and paste that URL.
 *
 * The extension POSTs {entries:[...]} here. Rows are de-duped by id, so
 * re-syncing is safe and never creates duplicates.
 */

var SHEET_NAME = "Vocab";
var HEADER = ["ID", "Term", "Context", "Meaning", "Source", "Date", "Occurrence"];

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);

    if (sheet.getLastRow() === 0) {
      sheet.appendRow(HEADER);
    }

    var payload = JSON.parse(e.postData.contents);
    var entries = payload.entries || [];

    // Collect existing ids (column A) to avoid duplicates.
    var existing = {};
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        existing[ids[i][0]] = true;
      }
    }

    var rows = [];
    var added = 0;
    var skipped = 0;
    for (var j = 0; j < entries.length; j++) {
      var en = entries[j];
      if (!en || !en.id || existing[en.id]) {
        skipped++;
        continue;
      }
      rows.push([
        en.id,
        en.term || "",
        en.contextSentence || "",
        en.meaning || "",
        en.source || "",
        en.date || "",
        en.occurrence || ""
      ]);
      existing[en.id] = true;
      added++;
    }

    if (rows.length) {
      sheet
        .getRange(sheet.getLastRow() + 1, 1, rows.length, HEADER.length)
        .setValues(rows);
    }

    return json({
      ok: true,
      added: added,
      skipped: skipped,
      url: ss.getUrl(),
      tabUrl: ss.getUrl() + "#gid=" + sheet.getSheetId()
    });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Lets you open the /exec URL in a browser to confirm it's deployed,
// and lets the extension discover the spreadsheet's link (and the Vocab tab).
function doGet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  return json({
    ok: true,
    message: "ReadMate endpoint is live.",
    url: ss.getUrl(),
    tabUrl: ss.getUrl() + "#gid=" + sheet.getSheetId()
  });
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
