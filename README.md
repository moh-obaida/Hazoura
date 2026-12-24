# حزورة (Hazoura)

Arabic riddle and knowledge flashcards for families. A static site: no build step,
no backend, no accounts, no tracking, no runtime dependencies. It installs as an app
and works offline.

## The question collection is not written yet

`questions/` holds one example riddle. The other seven category files are empty.

## Run it

```bash
npm run serve
```

Then open http://localhost:4173/. Any static host works: upload `index.html`,
`manifest.webmanifest`, `sw.js`, `favicon.svg`, `assets/`, `styles/`, `scripts/`
`admin/` and `questions/`. Offline use needs HTTPS (or localhost).

## What is saved, and where

Progress is saved after every action in the browser's IndexedDB (database
`hazoura`): the current card and whether its answer is open, history, a shuffled
queue for each filter, favorites and appearance. The appearance is also copied to
LocalStorage so the first paint has the right colours.

It stays in that browser on that web address. It does not sync between devices,
and the browser can still delete it (clearing site data, or low disk space).

## Manage questions: `/admin/`

Open http://localhost:4173/admin/ (or `/admin/` on the live site) to add, edit,
delete, search, bulk edit, import and export.

### Import many questions

Download the Excel template on the admin page, write one question per row, then
choose استيراد or drop the file on the page. JSON, ZIP and pasted JSON work too.

- Only السؤال and الإجابة are required. Blank category or level is chosen at
  import time.
- Column names, categories and levels may be in Arabic or English.
- A preview shows what will be added, updated or skipped, by row number, before
  anything is saved.
- `.xls` and `.csv` are not read: save as `.xlsx`.

**Changes there are saved only in that browser.** They show up in the cards on the
same device at once. To publish them for everyone:

1. In the admin page choose تصدير, then the whole collection (ZIP).
2. Unzip it over this folder, so it replaces `questions/`.
3. Run `npm run validate`, then commit and redeploy.

Once the published files contain a change, the admin page stops listing it as
unpublished. A category over 2 MiB is exported as several files; if one later
shrinks, the validator points out leftover files to delete.

There is no password because there is nothing to protect: anyone can open
`/admin/`, and they can only change their own browser's copy. Publishing straight
from the page would need a server with real sign-in.

## Add questions

Append to the category file in `questions/`. No code changes.

```json
{
  "id": "riddle-000002",
  "question": "ما الشيء الذي له أسنان ولا يعض؟",
  "answer": "المشط",
  "category": "riddles",
  "difficulty": "easy"
}
```

- `id`: unique across all files, like `logic-000001`. Never reuse or renumber an id:
  history and favorites are stored by id.
- `category`: must match the file's entry in `questions/index.json`.
- `difficulty`: `easy`, `medium` or `hard`.
- `explanation`, `source`: optional. `source` is required for `islamic`.

A new category is one more file plus one line in `questions/index.json`.
A large one can list several files: `"files": ["general.json", "general-2.json"]`.

Then check:

```bash
npm run validate
```

The validator finds broken structure, duplicate ids, empty fields, wrong categories
and duplicate questions (ignoring harakat and hamza spelling), and lists
near-duplicates to review. **It cannot tell whether an answer is true.** Every
question needs a person to check it, religious ones especially.

A device that already saved the site shows new questions from its second visit after you publish them.

## Change the app

After editing any app file (not questions), refresh the offline version number, or
installed copies will keep the old files:

```bash
npm run stamp
```

## Test

```bash
npm test
```

```bash
npm install && npm run test:e2e
```

The browser tests (cards, persistence, admin) use a temporary copy with sample
questions. They use installed Chrome; set `BROWSER_CHANNEL=chromium` for Playwright's own browser, and
`SHOTS=./shots` to save screenshots.

## Fonts

IBM Plex Sans Arabic, SIL Open Font License (`assets/fonts/`).
