# Changelog

Changes you can see in the YearWeGo Reader, newest first. Each released version of `dist/yearwego-reader.html` gets its own heading, with the SHA-256 listed in the README for that version.

## Unreleased

### Added

- Shows your daily routine: its steps, the goals and names they had, and each day you did it.
- Counts lists every count with every number, its day, and its note.
- Milestones you keep up say Ongoing, and others show the date you’re aiming for.
- Each day names the journey it was for.
- The page and the download list anything in the backup that couldn’t be opened, and say when a backup holds something from a newer app.
- Shows your journeys, each with why it matters and, when you set it aside, why. A journey with no milestone yet shows too.
- Shows Your week: what stood out, and what feels hardest to start.
- Other recordings lists any take not shown elsewhere, such as an earlier take of a milestone you said again. The download saves all of these, as audio and in words.
- Backups from the app’s journeys build show each milestone’s journey, and Where you’re headed is the milestone the app was working on. The download names each milestone’s journey too, with the others still open marked Open.
- Shows the photos you chose as covers in backups from the newest YearWeGo builds. Each milestone shows its own photo, or its journey’s, placed as you placed it in the app. The download saves each photo once, as a JPEG under `covers/`, and names it beside its milestone.
- Each milestone shows its counts, such as books read or a mile time, with the total or the latest reading, where it started, and its goal, in all or for each week or month. The download lists every count and each number entered, with the day, whether it came from a check-in, and the note you wrote beside it.

### Changed

- In the download, each count’s numbers are under Counts, and `logbook.json` is version 2.
- Opens backups from the newest YearWeGo builds, which encrypt the backup a piece at a time and keep each encrypted value in one piece with what it needs to open.
- Backups made with YearWeGo test builds up to 1.0.0 (20) no longer open. Make a new backup in the app.

- Shows each journey’s name in backups from the newest YearWeGo builds, where every name is encrypted under its journey’s own key.

- Your passphrase opens a backup however you type the gaps between the words: spaces, long dashes, a full stop, or a line break, and with capitals, as the app accepts.

- The browser tab shows the YearWeGo Y mark, the same icon as yearwego.com, in place of a plain green ring.

- The page asks your browser not to translate it.
- Leaving the page closes your backup. Back or Forward returns to the first screen.
- On a computer set to a different time zone from your phone, days and times follow the time zone your backup was made in. The page and the download say which time zone they use.
- After Download everything, the page says your browser is saving the file, and to check your downloads when it finishes.
- In `logbook.md`, characters such as `*`, `#`, `<`, and `[` in your words and names show as you wrote them instead of turning into formatting, and every line of an entry stays inside its quote.
- The page’s policy also blocks WebRTC in browsers that support it, and the page no longer carries Vite’s module-preload helper.

### Removed

- The step that asked for an earlier passphrase. Every backup the reader opens keeps the key to your words under the passphrase you typed, so when that key is missing or won’t open, the reader says the backup is damaged.

### Fixed

- Opens large backups. A year of recordings or more used to stop with “Part of this backup is damaged”.
- When the computer runs out of memory, the reader says so, instead of calling the backup damaged or the passphrase wrong.
- `npm ci && npm run build` makes the published page byte for byte again, as the README promises. The last page was built beside another copy of the repository and named that copy’s packages in three comments, so its SHA-256 differed from a clean build. Every pull request now runs the same check.
- Each answer shows the question it answered: after “I did it” in the app, How did you do it?, What are you glad you did?, What did you learn?, or How did it go?, and a journey’s why, its reason for being set aside, and the weekly look’s two questions.
- A backup file that didn’t finish copying or downloading is called incomplete, with what to do next.
- Choosing one of a backup’s two unzipped files, or dropping the folder that holds them, says to choose both.
- When your browser can’t read the file, the reader says so, and Download everything stops instead of leaving recordings out.
- When the computer runs out of memory during the passphrase step, or while the Logbook opens, the page says so and suggests closing other tabs.
- A backup made by a newer YearWeGo whose tables this reader doesn’t know asks you to look for a newer copy of the reader.
- Opening another backup while Download everything is working stops the download.
- Where you’re headed shows the milestone you’re working on, and nothing when none is open. Other open milestones are marked Still open, and the download no longer calls a reached milestone replaced.
- A milestone whose journey name can’t be read is shown under “Journey”, as the app does.
- A recording with no words in it says “No words were heard.” instead of “Not transcribed.”
- An answer after “I did it” is captioned by the question it answered, such as What you learned, as in the app.
- A count with numbers that couldn’t be read says so, and no longer shows a total of 0 when none could.
- Download everything saves every journey’s cover photo, including one no milestone shows.
- In the download, a recording that was cut short says so, and a file that didn’t pass its check is named by the file you got.
- Opening a backup keeps going while you use another tab.
- Playing a recording pauses any other that is playing.
- If your browser can’t play a recording, the page says so and points to Download everything.
- Keyboard and screen-reader focus stays in place after an error, a recording that won’t play, and Open another backup. The Where you’re headed label is darker in the light theme.

## 2026-11-12

### Added

- The reader is online at reader.yearwego.com. The site serves the same file as `dist/yearwego-reader.html`, byte for byte.
- A Light, Dark, and System switch in the footer.
- The wordmark links to yearwego.com.

### Changed

- A new look that matches yearwego.com and the app: yearwego.com’s fonts, a drop area for your backup, a button to show your passphrase, and a checklist of each step while your backup opens.
- Your Logbook looks like it does in the app, with a player for each recording.

## 1.0.0 — 2026-10-30

### Added

- Open a YearWeGo backup on your own computer, offline, with your passphrase. Read your Logbook, play your recordings, and download everything as one zip.
- The license texts of the reader and every library it bundles, under **Licenses** at the foot of the page.
- `npm run verify` checks that a saved copy of the reader matches this source. The page ships unminified so you can read it.
