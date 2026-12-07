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
and `questions/`. Offline use needs HTTPS (or localhost).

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

The browser test uses a temporary copy with sample questions. It uses installed
Chrome; set `BROWSER_CHANNEL=chromium` for Playwright's own browser, and
`SHOTS=./shots` to save screenshots.

## Fonts

IBM Plex Sans Arabic, SIL Open Font License (`assets/fonts/`).
