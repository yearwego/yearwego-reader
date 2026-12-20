# YearWeGo Reader

Open a YearWeGo backup on your own computer, without the app. You get your Logbook back: where you’re headed, your daily routine, every number you counted, every day’s intention, whether you did it, your answer, and every recording. One button saves all of it as ordinary files.

- **One file.** `dist/yearwego-reader.html` holds everything it needs. Save it anywhere and open it in Safari, Chrome, Firefox, or Edge, even with no internet connection.
- **Your backup stays with you.** The page is built not to send anything over the network. Its Content-Security-Policy (`connect-src 'none'`) makes your browser refuse every fetch, upload, beacon, and socket the page tries, and every WebRTC connection where the browser supports blocking it. The code never navigates away. You can see the policy in your browser’s developer tools, and **How to audit** below shows how to check the rest.
- **Read only.** It never changes your backup.
- **Use a computer.** Your backup and both passphrase steps need more memory than most phones give a web page.

## How to use it

1. Keep two things: your backup file (it ends in `.yearwego.backup.zip`) and your passphrase (eight words with dashes between them).
2. Open `yearwego-reader.html` in a browser on a computer.
3. Choose your backup file, type your passphrase, and select **Open**. Two steps take a few seconds each while your passphrase unlocks the backup and then your words.
4. Read and play your entries, or select **Download everything** for one zip with:
   - `recordings/<date>-<kind>.aac`, every recording as an AAC audio file;
   - `covers/<date>-journey.jpg` and `covers/<date>-milestone.jpg`, each photo you chose as a cover, as a JPEG image;
   - `logbook.md`, everything in words: where you’re headed, your daily routine, every count with each number, its day, and its note, your journeys, every day, newest first, then your weeks and any other recordings, and anything that couldn’t be opened;
   - `logbook.json`, the same as plain JSON.

If something unzipped your backup into two files (`….yearwego.header.json` and `….yearwego.data.encrypted`), choose both at once.

## Check your copy

The SHA-256 of `dist/yearwego-reader.html` for this version is:

<!-- sha256 -->`7d74741d1ffd1a63c4e56cd5b4c2baeafe518f98ef1ab46fb7abab10fcd56b57`<!-- /sha256 -->

On a Mac or Linux: `shasum -a 256 yearwego-reader.html`. On Windows: `certutil -hashfile yearwego-reader.html SHA256`.

A copy saved from an earlier version has an earlier SHA-256. Every published one is in the history of `dist/yearwego-reader.html.sha256` on `main`, with its date: `git log -p --format='%cs %h' -- dist/yearwego-reader.html.sha256`.

## How to audit

You don’t have to take our word for any of this. Everything the page does can be checked.

- **Read the code.** `src/` is about 5,200 lines of TypeScript and 1,400 lines of CSS.
  - `src/core/` (about 3,900 lines) is the reader itself, with no DOM: open the archive, check the manifest, unlock the keys, read the database, decrypt words, numbers, audio, and cover photos, work out your counts and your daily routine, and build the export.
  - `src/ui/` (about 1,300 lines) is the one page: the form, the opening steps, your Logbook, the players, the theme switch, and the download. `src/ui/icons.ts` holds the wordmark and the Lucide icons as SVG path data.
  - The built page carries this code unminified, with its names and layout, so what you read in `src/` is what you’ll find in the file.
- **Rebuild it.** `npm ci && npm run build` makes a byte-for-byte identical `dist/yearwego-reader.html`, with the SHA-256 above.
- **Check the live copy.** `curl -o page.html https://reader.yearwego.com/ && npm run verify -- page.html` compares it with this repository, offline:
  - each WebAssembly blob, decoded, byte for byte against the file in the npm package it came from;
  - that the page holds no other WebAssembly;
  - the whole file’s SHA-256 against `dist/yearwego-reader.html.sha256`;
  - with `--rebuild`, the whole file against a fresh build of this checkout.
- **The two blobs are checked, not read.** libsodium (Argon2id and XChaCha20-Poly1305) and SQLite are compiled to WebAssembly and sit in the page as base64. Decoded, each is identical to a file in its pinned npm package. The same table is in a comment at the top of the page.

<!-- wasm -->
| Package | Version | File | Bytes | SHA-256 of the WebAssembly |
| --- | --- | --- | --- | --- |
| libsodium-sumo | 0.8.4 | `dist/modules-sumo-esm/libsodium-sumo.mjs` (as base64) | 284,995 | `29dd7daf12daec2afdf7b73101e50679bfe9c38861aa1f0de50ae505ccba99bd` |
| sql.js | 1.14.2 | `dist/sql-wasm-browser.wasm` | 658,410 | `38c14f6e379210bc942bdc4ebca44e7bfdb4318ecc1c72ca666a28fdce96670a` |
<!-- /wasm -->

- **What your browser blocks.** The Content-Security-Policy refuses every fetch, upload, beacon, and socket (`connect-src 'none'`), every WebRTC connection where the browser supports blocking it (`webrtc 'block'`), anything loaded from elsewhere, including images, fonts, and frames (`default-src 'none'`), and every form submission (`form-action 'none'`). The page’s fonts are built into the file and allowed only from there (`font-src data:`).
- **What it can’t block.** No Content-Security-Policy can stop a script from sending the tab to another address, which could carry data in the URL. So the reader is written never to navigate or open a window. In a browser that doesn’t support `webrtc 'block'`, the policy can’t stop a WebRTC connection either, so the page holds none. To check both, run `grep -rnE "location|window\.open|\.click\(|history\.|fetch\(|XMLHttpRequest|RTCPeerConnection|dns-prefetch|preconnect" src/ dist/yearwego-reader.html`:
  - the one `.click()` is **Download everything**, on a link to a `blob:` address the page made itself, so it saves a file and goes nowhere;
  - the one `location` is sql.js reading its own address, never changing it;
  - `allocation` is a word in an error check and in its comment;
  - the two `fetch(` are sql.js’s loaders for when it isn’t handed its WebAssembly, and the two `XMLHttpRequest` are libsodium’s and sql.js’s loaders for web workers. The page never runs them, since both libraries are handed their WebAssembly directly, and `connect-src 'none'` would refuse them;
  - there is no `RTCPeerConnection`, `dns-prefetch`, or `preconnect`.

  The one link is the YearWeGo wordmark at the top, to `https://yearwego.com/`. It is a plain link you click, written into the page, never built from your backup. It opens in a new tab, so your open backup stays where it is, and `rel="noreferrer"` with the page’s `no-referrer` policy keeps it from saying where you came from. `grep -n "href:" src/ui/main.ts` finds it, beside the `blob:` download link.

- **What the page can’t see.** The page asks your browser not to translate it. That is a request, and a browser may not honour it when you ask for a translation yourself. If you translate the page, or text you have selected, by hand, most browsers send that text to their translation service (Firefox translates on your computer). An extension that reads pages, such as a translator or a grammar checker, can read this one, and so can a browser assistant that summarises the open page or reads it aloud. No page can detect or refuse these. To keep a backup to yourself, don’t translate the page, and open it in a private window: in most browsers extensions stay off there unless you have allowed them.

## The format

`spec/v1.md` describes every layer of a backup: the zip, the header, the key stretching (Argon2id), the encryption (XChaCha20-Poly1305), the database tables, and the audio container. `spec/vectors.json` holds known-answer test vectors. Both are copies; the source of truth lives with the app and changes in the same change as the format. To check them against the app’s, run `YEARWEGO_APP_DIR=<path to the app> npx vitest run tests/spec-copy.test.ts`.

## Build and verify

Requires Node 22.18 or newer.

```sh
npm ci
npm test        # vectors and golden archives
npm run build   # type-checks, builds dist/yearwego-reader.html, and writes its SHA-256 here
npm run verify -- dist/yearwego-reader.html   # checks a built page; add --rebuild to compare with a fresh build
```

- `src/core/` is the reader itself and `src/ui/` the one page (see **How to audit**).
- `scripts/` builds the page: license notices, the WebAssembly table, and `verify`.
- `tests/` runs the core in Node against `spec/vectors.json` and the archives in `fixtures/`.
- `fixtures/` holds golden archives made by the app’s own backup code with made-up entries and the passphrase `TEST`. They contain no one’s real data.
- `netlify.toml` publishes the committed `dist/` to reader.yearwego.com as is, with no build on Netlify. To update the live page, rebuild and commit `dist/`.
- Every pull request runs the type check, the tests, and `verify --rebuild` on a clean checkout (`.github/workflows/ci.yml`), so a committed page that a fresh build doesn’t reproduce fails the check.

Pinned libraries: libsodium.js (sumo build, for Argon2id), sql.js (SQLite in WebAssembly), and fflate (zip). The page uses yearwego.com’s fonts, Newsreader, IBM Plex Sans, and Space Mono (latin subsets from Fontsource, SIL Open Font License), and Lucide icons (ISC). The build reads each library’s own license file and puts the texts in the page, under **Licenses** at the foot, and in a comment at the top of the file; it fails if anything bundled has no license notice.

## License

MIT. See `LICENSE`.
