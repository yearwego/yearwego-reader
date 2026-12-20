import {
  A_COUNT,
  answerLabel,
  byDate,
  CHECK_IN_QUESTION,
  countLine,
  countTotal,
  coverPhotoPosition,
  dailyGoal,
  dayStepValue,
  entryValue,
  HOLDS_MORE,
  longDay,
  outcomeWords,
  pastGoalLine,
  ReaderError,
  routineLines,
  shortDay,
  stepName,
  unlockBackup,
  unsealArchive,
  zoneSentence,
  type Aim,
  type ArchiveFile,
  type AudioResult,
  type Count,
  type DateGroup,
  type Day,
  type Entry,
  type Journey,
  type OpenedBackup,
  type ProgressStep,
  type RoutineDay,
  type RoutineStep,
  type Week,
} from '../core';
import licenses from 'virtual:licenses';
import { h, nextPaint } from './dom';
import { icon, wordmark } from './icons';
import { loadSqlInBrowser } from './sql-browser';
import './styles.css';

const STEPS: { label: string; note: string }[] = [
  { label: 'Reading your backup', note: '' },
  { label: 'Unlocking your backup with your passphrase', note: 'This takes a few seconds.' },
  { label: 'Checking every file in your backup', note: '' },
  { label: 'Opening your Logbook', note: '' },
  { label: 'Unlocking your words and recordings', note: 'This takes a few seconds more.' },
];

const STEP_INDEX: Record<ProgressStep, number> = {
  reading: 0,
  'unlocking-backup': 1,
  checking: 2,
  'opening-database': 3,
  'unlocking-words': 4,
  'reading-words': 4,
  done: STEPS.length,
};

const PROBLEM_TEXT: Record<string, string> = {
  'manifest-missing': 'The list of files is missing.',
  'manifest-unreadable': 'The list of files can’t be read.',
  'manifest-hash': 'The list of files doesn’t match its own check.',
  'entry-missing': 'A file is missing:',
  'entry-size': 'A file is shorter or longer than it should be:',
  'entry-checksum': 'A file doesn’t match its check:',
  'entry-unlisted': 'A file isn’t on the list:',
};

const FOLDER_MESSAGE = 'That’s a folder. Open it and choose the two files inside, both at once.';

const top = document.getElementById('top')!;
const app = document.getElementById('app')!;
const footer = document.getElementById('footer')!;
const blobUrls: string[] = [];
const photoUrls = new Map<string, string>();
let opened: OpenedBackup | null = null;
let visit = 0;
let stopPlayback: (() => void) | null = null;

function isProbablyPhone(): boolean {
  const userAgent = navigator.userAgent;
  if (/iPhone|iPod|Android.+Mobile|Windows Phone/i.test(userAgent)) return true;
  return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
}

function messageFor(error: unknown): string {
  if (error instanceof ReaderError) return error.message;
  return 'Something went wrong while opening this backup. Reload the page and try again.';
}

function clearBlobUrls() {
  stopPlayback?.();
  stopPlayback = null;
  for (const url of blobUrls.splice(0)) URL.revokeObjectURL(url);
  photoUrls.clear();
}

function releaseBlobUrl(url: string) {
  URL.revokeObjectURL(url);
  const index = blobUrls.indexOf(url);
  if (index !== -1) blobUrls.splice(index, 1);
}

/** Each file is read a slice at a time as it opens, never loaded whole. */
function readFiles(list: FileList): ArchiveFile[] {
  return [...list].map((file) => ({ name: file.name, blob: file }));
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function errorLine(message: string): HTMLElement {
  const line = h('p', { class: 'form-error', role: 'alert' });
  setError(line, message);
  return line;
}

function setError(line: HTMLElement, message: string) {
  line.replaceChildren();
  if (message) line.append(icon('alert'), h('span', {}, message));
}

function renderTop(...right: Node[]) {
  top.replaceChildren(
    h(
      'div',
      { class: 'brand' },
      // A new tab, so following it never closes an open backup; the address carries nothing.
      h(
        'a',
        {
          class: 'brand-link',
          href: 'https://yearwego.com/',
          target: '_blank',
          rel: 'noopener noreferrer',
          'aria-label': 'YearWeGo, opens yearwego.com in a new tab',
        },
        wordmark(),
      ),
      h('span', { class: 'brand-divider' }),
      h('span', { class: 'eyebrow' }, 'Reader'),
    ),
    ...right,
  );
}

function offlineNote(): HTMLElement {
  return h('p', { class: 'offline-note' }, icon('lock'), h('span', {}, 'Works offline. Nothing leaves this computer.'));
}

const footerText = h('p', {});

/** The page footer: a line about the page, the theme switch, and the licenses. Built once. */
function renderFooter() {
  const choices: { value: 'light' | 'dark' | 'system'; label: string; glyph: 'sun' | 'moon' | 'monitor' }[] = [
    { value: 'light', label: 'Light', glyph: 'sun' },
    { value: 'dark', label: 'Dark', glyph: 'moon' },
    { value: 'system', label: 'System', glyph: 'monitor' },
  ];
  const buttons = choices.map((choice) =>
    h('button', { type: 'button', 'aria-label': choice.label, 'aria-pressed': String(choice.value === 'system') }, icon(choice.glyph)),
  );
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      const value = choices[index]!.value;
      if (value === 'system') delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = value;
      buttons.forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
    });
  });

  const body = h(
    'div',
    { class: 'licenses-body', id: 'licenses', hidden: true },
    h(
      'p',
      {},
      'YearWeGo Reader and the libraries, fonts, and icons built into this page, each with its license. sql.js includes SQLite, which is in the public domain.',
    ),
    ...licenses.map((notice) =>
      h(
        'section',
        {},
        h('h3', {}, `${notice.title} ${notice.version}`),
        h('p', { class: 'meta' }, notice.license),
        h('pre', {}, notice.text),
      ),
    ),
  );
  const toggle = h(
    'button',
    { type: 'button', class: 'licenses-toggle', 'aria-expanded': 'false', 'aria-controls': 'licenses' },
    'Licenses',
    icon('chevronDown'),
  );
  toggle.addEventListener('click', () => {
    const open = body.hidden;
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  });

  footer.replaceChildren(
    h(
      'div',
      { class: 'footer-row' },
      footerText,
      h(
        'div',
        { class: 'footer-controls' },
        h('div', { class: 'theme-switch', role: 'group', 'aria-label': 'Theme' }, ...buttons),
        toggle,
      ),
    ),
    body,
  );
}

/** A password field with a show or hide button inside it. */
function passphraseField(id: string, labelText: string, hintText: string) {
  const input = h('input', {
    type: 'password',
    id,
    autocomplete: 'off',
    autocapitalize: 'none',
    spellcheck: 'false',
    'aria-describedby': `${id}-hint`,
  });
  const show = h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Show passphrase', 'aria-pressed': 'false' }, icon('eye'));
  show.addEventListener('click', () => {
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    show.setAttribute('aria-pressed', String(visible));
    show.replaceChildren(icon(visible ? 'eyeOff' : 'eye'));
  });
  const field = h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', for: id }, labelText),
    h('span', { class: 'hint', id: `${id}-hint` }, hintText),
    h('div', { class: 'input-wrap' }, input, show),
  );
  return { field, input, show };
}

function renderStart() {
  visit += 1;
  clearBlobUrls();
  opened?.close();
  opened = null;
  document.title = 'YearWeGo Reader';
  renderTop(offlineNote());
  footerText.textContent = 'YearWeGo Reader. It only reads backups and never changes them.';

  const phone = isProbablyPhone();

  // The real file input stays in the page for keyboards and screen readers; the labels open it.
  const fileInput = h('input', {
    type: 'file',
    id: 'backup-file',
    class: 'file-input visually-hidden',
    accept: '.zip,.json,.encrypted',
    multiple: true,
    'aria-describedby': 'backup-file-hint',
  });
  const dropzone = h(
    'div',
    { class: 'dropzone' },
    h('span', { class: 'dropzone-icon' }, icon('upload')),
    h('span', { class: 'dropzone-text' }, 'Drop your backup here, or'),
    h('label', { class: 'button compact outline choose', for: 'backup-file' }, 'Choose file'),
    h('span', { class: 'hint', id: 'backup-file-hint' }, 'It ends in ', h('span', { class: 'mono' }, '.yearwego.backup.zip'), '.', ' If it was unzipped into two files, choose both.'),
  );
  const fileName = h('span', { class: 'file-name' });
  const fileRow = h(
    'div',
    { class: 'file-row', hidden: true },
    icon('archive'),
    fileName,
    h('label', { class: 'text-button change', for: 'backup-file' }, 'Change'),
  );
  const showFiles = () => {
    const files = fileInput.files ? [...fileInput.files] : [];
    fileName.textContent = files.map((file) => file.name).join(', ');
    fileRow.hidden = files.length === 0;
    dropzone.hidden = files.length > 0;
  };
  fileInput.addEventListener('change', showFiles);

  const passphrase = passphraseField(
    'passphrase',
    'Your passphrase',
    'The words you saved when you made the backup, with the dashes between them.',
  );
  const openButton = h('button', { type: 'submit', class: 'button' }, 'Open');
  const error = errorLine('');

  const form = h(
    'form',
    { novalidate: true },
    h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'backup-file' }, 'Your backup file'), fileInput, dropzone, fileRow),
    passphrase.field,
    h('div', { class: 'field' }, openButton, error),
  );

  const panel = h('div', { class: 'panel' }, form);
  for (const target of [panel]) {
    target.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('dragging');
    });
    target.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
    target.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('dragging');
      if (!event.dataTransfer || event.dataTransfer.files.length === 0 || openButton.disabled) return;
      const items = Array.from(event.dataTransfer.items);
      if (items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
        setError(error, FOLDER_MESSAGE);
        return;
      }
      fileInput.files = event.dataTransfer.files;
      showFiles();
      passphrase.input.focus();
    });
  }

  const eyebrow = h('span', { class: 'eyebrow' }, 'Open a backup');
  const heading = h('h1', { class: 'display', tabindex: '-1' }, 'Open your YearWeGo backup.');
  const lede = h(
    'p',
    { class: 'lede' },
    'See your Logbook, play your recordings, and save everything as ordinary files. This page works offline, and your backup and passphrase stay on this computer.',
  );
  const how = h(
    'ol',
    { class: 'how' },
    ...['Choose your backup file.', 'Type your passphrase.', 'Read, play, or save it all.'].map((text, index) =>
      h('li', {}, h('span', { 'aria-hidden': 'true' }, String(index + 1)), h('span', {}, text)),
    ),
  );
  const computerNote = phone
    ? null
    : h(
        'p',
        { class: 'computer-note' },
        icon('laptop'),
        h('span', {}, 'Use a computer. Your backup and both passphrase steps need more memory than most phones give a web page.'),
      );
  const intro = h('section', { class: 'intro' }, eyebrow, heading, lede, how, computerNote);

  const showOpening = () => {
    eyebrow.textContent = 'Opening';
    heading.textContent = 'Unlocking your backup.';
    lede.textContent = 'This takes a few seconds. Keep this tab open.';
    how.hidden = true;
  };
  const showForm = () => {
    eyebrow.textContent = 'Open a backup';
    heading.textContent = 'Open your YearWeGo backup.';
    lede.textContent =
      'See your Logbook, play your recordings, and save everything as ordinary files. This page works offline, and your backup and passphrase stay on this computer.';
    how.hidden = false;
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setError(error, '');
    passphrase.input.removeAttribute('aria-invalid');
    if (!fileInput.files || fileInput.files.length === 0) {
      setError(error, 'Choose your backup file first.');
      fileInput.focus();
      return;
    }
    if (!passphrase.input.value) {
      setError(error, 'Enter your passphrase.');
      passphrase.input.focus();
      return;
    }

    const progress = openingView(fileName.textContent ?? '');
    form.hidden = true;
    panel.append(progress.view);
    showOpening();

    const mine = visit;
    try {
      const files = readFiles(fileInput.files);
      const archive = await unsealArchive(files, passphrase.input.value, progress.onProgress);
      if (mine !== visit) return;
      const backup = await unlockBackup(archive, { loadSql: loadSqlInBrowser, onProgress: progress.onProgress });
      if (mine !== visit) {
        backup.close();
        return;
      }
      passphrase.input.value = '';
      opened = backup;
      renderLogbook(backup);
    } catch (caught) {
      if (mine !== visit) return;
      progress.view.remove();
      form.hidden = false;
      showForm();
      setError(error, messageFor(caught));
      if (caught instanceof ReaderError && caught.code === 'wrong-passphrase') {
        passphrase.input.setAttribute('aria-invalid', 'true');
        passphrase.input.focus();
      } else {
        fileInput.focus();
      }
    }
  });

  const children: (Node | null)[] = [
    phone
      ? h(
          'div',
          { class: 'phone-note', role: 'alert' },
          icon('laptop'),
          h(
            'p',
            {},
            h('strong', {}, 'Use a computer.'),
            h('span', {}, 'Your backup and both passphrase steps need more memory than most phones give a web page.'),
          ),
        )
      : null,
    h('div', { class: 'start' }, intro, panel),
  ];
  app.replaceChildren(...children.filter((child): child is Node => child !== null));
}

type Progress = { view: HTMLElement; onProgress: (step: ProgressStep) => Promise<void> };

/** The file, the steps of opening it with the current one marked, and the disabled button. */
function openingView(names: string): Progress {
  const items = STEPS.map((step, index) => {
    const mark = h('span', { class: 'progress-mark' }, h('span', { 'aria-hidden': 'true' }, String(index + 1)));
    const note = h('span', { class: 'progress-note', hidden: true }, step.note);
    const item = h('li', {}, mark, h('span', { class: 'progress-text' }, h('span', {}, step.label), note));
    return { item, mark, note, step, index };
  });
  const announcer = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  const view = h(
    'div',
    { class: 'panel-steps' },
    h('div', { class: 'file-row locked' }, icon('archive'), h('span', { class: 'file-name' }, names)),
    h('ol', { class: 'progress' }, ...items.map(({ item }) => item)),
    announcer,
    h('button', { type: 'button', class: 'button', disabled: true }, 'Opening…'),
  );
  const onProgress = async (step: ProgressStep) => {
    const at = STEP_INDEX[step];
    for (const { item, mark, note, index } of items) {
      item.classList.toggle('done', index < at);
      item.classList.toggle('current', index === at);
      note.hidden = index !== at || !note.textContent;
      if (index < at) mark.replaceChildren(icon('check'));
      else if (index === at) mark.replaceChildren(icon('spinner'));
      else mark.replaceChildren(h('span', { 'aria-hidden': 'true' }, String(index + 1)));
    }
    const current = STEPS[at];
    if (current) announcer.textContent = `${current.label}…`;
    await nextPaint();
  };
  return { view, onProgress };
}

/** Replaces a player with a sentence, and moves focus to it when focus was in the player or nowhere. */
function playerMessage(container: HTMLElement, text: string) {
  const active = document.activeElement;
  const hadFocus = !active || active === document.body || container.contains(active);
  const message = h('p', { class: 'meta', role: 'status', tabindex: '-1' }, text);
  container.replaceChildren(message);
  if (hadFocus) message.focus();
}

/** A play button with the recording's length; it decrypts and opens a player only when pressed. */
function playerFor(backup: OpenedBackup, entry: Entry, label: string): HTMLElement | null {
  if (!entry.audioPath) return null;
  const container = h('div', {});
  if (!entry.audioInBackup) {
    container.append(h('p', { class: 'meta' }, 'This recording isn’t in the backup.'));
    return container;
  }
  const length = entry.durationMs ? clock(entry.durationMs / 1000) : '';

  const showChip = () => {
    const button = h(
      'button',
      { type: 'button', 'aria-label': length ? `Play ${label}, ${length}` : `Play ${label}` },
      h('span', { class: 'play-chip-circle' }, icon('play')),
    );
    button.addEventListener('click', () => {
      button.disabled = true;
      void openPlayer();
    });
    container.replaceChildren(h('div', { class: 'play-chip' }, button, length ? h('span', { class: 'duration' }, length) : null));
    return button;
  };

  const openPlayer = async () => {
    let result: AudioResult;
    try {
      result = await backup.decryptAudio(entry);
    } catch (caught) {
      playerMessage(container, messageFor(caught));
      return;
    }
    if (!result.ok) {
      playerMessage(container, 'This recording is damaged and can’t be played.');
      return;
    }
    if (result.audio.bytes.length === 0) {
      playerMessage(container, 'This recording was cut short before any sound was saved.');
      return;
    }
    stopPlayback?.();
    const url = URL.createObjectURL(new Blob([result.audio.bytes as BlobPart], { type: result.audio.mimeType }));
    blobUrls.push(url);
    const audio = h('audio', { src: url, preload: 'auto' });
    const toggle = h('button', { type: 'button', class: 'player-toggle', 'aria-label': `Pause ${label}` }, icon('pause'));
    const scrubber = h('input', {
      type: 'range',
      class: 'scrubber',
      min: '0',
      max: entry.durationMs ? String(entry.durationMs / 1000) : '0',
      step: '0.1',
      value: '0',
      'aria-label': `Position in ${label}`,
    });
    const time = h('span', { class: 'player-time' }, `0:00 / ${length || '0:00'}`);
    const close = h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close the player' }, icon('close'));

    const total = () => (Number.isFinite(audio.duration) ? audio.duration : (entry.durationMs ?? 0) / 1000);
    const paint = () => {
      const end = total();
      scrubber.max = String(end);
      scrubber.value = String(audio.currentTime);
      scrubber.style.setProperty('--progress', end > 0 ? `${(audio.currentTime / end) * 100}%` : '0%');
      time.textContent = `${clock(audio.currentTime)} / ${clock(end)}`;
    };
    const showPlaying = (playing: boolean) => {
      toggle.replaceChildren(icon(playing ? 'pause' : 'play'));
      toggle.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} ${label}`);
    };

    const stop = () => {
      audio.pause();
      if (stopPlayback === stop) stopPlayback = null;
    };

    audio.addEventListener('timeupdate', paint);
    audio.addEventListener('loadedmetadata', paint);
    audio.addEventListener('play', () => {
      if (stopPlayback && stopPlayback !== stop) stopPlayback();
      stopPlayback = stop;
      showPlaying(true);
    });
    audio.addEventListener('pause', () => showPlaying(false));
    audio.addEventListener('ended', () => showPlaying(false));
    audio.addEventListener('error', () => {
      if (!audio.isConnected) return;
      stop();
      releaseBlobUrl(url);
      playerMessage(
        container,
        'This browser can’t play this recording. Download everything saves it as a file you can play in another app.',
      );
    });
    toggle.addEventListener('click', () => {
      if (audio.paused) void audio.play().catch(() => {});
      else audio.pause();
    });
    scrubber.addEventListener('input', () => {
      audio.currentTime = Number(scrubber.value);
      paint();
    });

    close.addEventListener('click', () => {
      stop();
      releaseBlobUrl(url);
      showChip().focus();
    });
    stopPlayback = stop;

    container.replaceChildren(h('div', { class: 'player' }, toggle, scrubber, time, close), audio);
    if (!result.audio.complete) {
      container.append(h('p', { class: 'meta' }, 'This recording was cut short. Here’s everything that was saved.'));
    }
    void audio.play().catch(() => showPlaying(false));
    toggle.focus();
  };

  showChip();
  return container;
}

function wordsFor(entry: Entry, className = 'words'): HTMLElement {
  if (entry.text) return h('p', { class: className }, entry.text);
  if (entry.textProblem === 'unreadable') return h('p', { class: 'missing' }, 'These words couldn’t be read.');
  if (entry.textProblem === 'no-words') return h('p', { class: 'missing' }, 'No words were heard.');
  return h('p', { class: 'missing' }, 'Not transcribed. Play the recording to hear it.');
}

// The cover's shape in the reader; the page sets it in CSS too (`.cover-photo`).
const COVER_ASPECT = 16 / 9;

/** A milestone's own photo, or its journey's, filling a banner placed as the app placed it. */
function coverPhotoFor(aim: Aim): HTMLElement | null {
  const photo = aim.photo;
  if (!photo) return null;
  const whose = photo.of === 'journey' ? 'The journey’s cover photo' : 'Cover photo';
  if (!photo.jpeg) return h('p', { class: 'missing' }, `${whose} couldn’t be opened.`);
  let url = photoUrls.get(photo.id);
  if (!url) {
    url = URL.createObjectURL(new Blob([photo.jpeg as BlobPart], { type: 'image/jpeg' }));
    blobUrls.push(url);
    photoUrls.set(photo.id, url);
  }
  const { x, y } = coverPhotoPosition(photo, COVER_ASPECT);
  return h('img', { class: 'cover-photo', src: url, alt: whose, style: `object-position: ${x}% ${y}%` });
}

/** A milestone's counts, one line each, and the goals each had before. */
function countsFor(aim: Aim): HTMLElement | null {
  if (aim.counts.length === 0) return null;
  return h(
    'ul',
    { class: 'counts', 'aria-label': 'Counts' },
    ...aim.counts.flatMap((count) => [
      h('li', {}, countLine(count)),
      ...[...count.pastGoals].reverse().map((past) => h('li', {}, pastGoalLine(count, past, (day) => shortDay(day)))),
    ]),
  );
}

/** “Ongoing”, or the day a milestone aims for. */
function aimsFor(backup: OpenedBackup, aim: Aim): HTMLElement | null {
  if (aim.ongoingAt !== null) return h('p', { class: 'open-line' }, 'Ongoing');
  if (aim.aimFor === null) return null;
  return h('p', { class: 'open-line' }, `Aim for ${backup.clock.shortDate(aim.aimFor)}`);
}

function currentAimCard(backup: OpenedBackup, aim: Aim | undefined, anySaved: boolean): HTMLElement {
  const label = h('h2', { class: 'aim-label', id: 'aim-label' }, icon('navigation'), 'Where you’re headed');
  if (!aim) {
    const empty = anySaved ? 'No milestone is open.' : 'Nothing saved here.';
    return h('article', { class: 'aim-card', 'aria-labelledby': 'aim-label' }, label, h('p', { class: 'missing' }, empty));
  }
  return h(
    'article',
    { class: 'aim-card', 'aria-labelledby': 'aim-label' },
    label,
    coverPhotoFor(aim),
    aim.journeyName ? h('p', { class: 'caption' }, aim.journeyName) : null,
    wordsFor(aim.entry),
    playerFor(backup, aim.entry, `where you’re headed, set ${backup.clock.longDate(aim.createdAt)}`),
    aimsFor(backup, aim),
    countsFor(aim),
  );
}

/** Why a milestone that isn’t the current one is still unreached; null once it is reached or closed. */
function openStatus(aim: Aim): string | null {
  if (aim.reachedAt !== null || aim.closedAt !== null) return null;
  if (aim.setAside) return 'Journey set aside';
  return aim.ongoingAt === null ? 'Still open' : null;
}

function earlierAimCard(backup: OpenedBackup, aim: Aim): HTMLElement {
  const status = openStatus(aim);
  const isOpen = aim.reachedAt === null && aim.closedAt === null;
  const kind = isOpen ? 'Open milestone' : 'Where you were headed';
  return h(
    'article',
    { class: 'entry-card' },
    coverPhotoFor(aim),
    h('p', { class: 'caption' }, `${aim.journeyName ?? kind} · ${backup.clock.shortDate(aim.createdAt)}`),
    wordsFor(aim.entry),
    playerFor(backup, aim.entry, `${kind.toLowerCase()}, set ${backup.clock.longDate(aim.createdAt)}`),
    countsFor(aim),
    aimsFor(backup, aim),
    aim.reachedAt ? h('p', { class: 'reached' }, `Reached ${backup.clock.shortDate(aim.reachedAt)}`) : null,
    status ? h('p', { class: 'open-line' }, status) : null,
  );
}

function railRow(node: HTMLElement, card: HTMLElement, links: { prev: boolean; next: boolean }): HTMLElement {
  const rail = h('div', { class: 'rail', 'aria-hidden': 'true' }, node);
  rail.classList.toggle('has-prev', links.prev);
  rail.classList.toggle('has-next', links.next);
  const row = h('div', { class: 'rail-row' }, rail, card);
  row.classList.toggle('has-next', links.next);
  return row;
}

const capitalised = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function stepRow(step: RoutineStep): HTMLElement {
  const name = step.kind === 'count' ? (step.count.name ?? A_COUNT) : null;
  if (step.kind === 'count') {
    return h(
      'li',
      {},
      h(
        'div',
        { class: 'step' },
        h('span', { class: 'step-name' }, name),
        h('span', { class: 'step-value' }, capitalised(dailyGoal(step.count, step))),
      ),
      ...[...step.count.routineGoals]
        .reverse()
        .map((past) => h('p', { class: 'was' }, pastGoalLine(step.count, past, (day) => shortDay(day)))),
    );
  }
  const isMilestone = step.kind === 'milestone';
  return h(
    'li',
    { class: 'step' },
    h(
      'span',
      { class: isMilestone ? 'step-name step-milestone' : 'step-name' },
      stepName({ step, name: isMilestone ? step.milestone.entry.text : null }),
    ),
    isMilestone ? h('span', { class: 'step-value' }, 'Milestone') : null,
  );
}

/** The daily routine as it is now. */
function routineCard(steps: RoutineStep[]): HTMLElement {
  return h(
    'article',
    { class: 'entry-card', 'aria-labelledby': 'routine-label' },
    h('ol', { class: 'routine' }, ...steps.map(stepRow)),
  );
}

function numberRow(count: Count, entry: Count['entries'][number]): HTMLElement {
  return h(
    'li',
    {},
    h('span', { class: 'number-day' }, shortDay(entry.day)),
    h('span', { class: 'number-value' }, entryValue(count, entry)),
    h('span', { class: 'number-from' }, entry.fromCheckIn ? 'From your check-in' : 'Added by hand'),
    entry.note ? h('span', { class: 'number-note' }, entry.note) : null,
    entry.noteUnreadable ? h('span', { class: 'number-note' }, 'Its note couldn’t be read') : null,
  );
}

/** A count's numbers, closed at first. The rows are made when it opens, so years of them don't slow the page. */
function everyNumber(count: Count): HTMLElement | null {
  if (count.entries.length === 0) return null;
  const rows = h('ul', { class: 'numbers-list' });
  const label = `Every number (${count.entries.length.toLocaleString('en-US')})`;
  const details = h(
    'details',
    { class: 'numbers' },
    h('summary', {}, label, h('span', { class: 'visually-hidden' }, ` in ${count.name ?? A_COUNT}`), icon('chevronDown')),
    rows,
  );
  details.addEventListener(
    'toggle',
    () => rows.replaceChildren(...[...count.entries].reverse().map((entry) => numberRow(count, entry))),
    { once: true },
  );
  return details;
}

function countCard(count: Count): HTMLElement {
  return h(
    'article',
    { class: 'entry-card' },
    h('h3', { class: 'caption' }, count.name ?? A_COUNT),
    h('p', { class: 'count-total' }, countTotal(count)),
    ...routineLines(count, (day) => shortDay(day)).map((line) => h('p', { class: 'was' }, line)),
    everyNumber(count),
  );
}

function routineDayRow(routine: RoutineDay): HTMLElement {
  const steps = routine.steps.map((each) =>
    h(
      'li',
      { class: 'step' },
      h('span', { class: each.done ? 'mark done' : 'mark' }, each.done ? icon('check') : null),
      h(
        'span',
        { class: each.step.kind === 'milestone' ? 'step-name step-milestone' : 'step-name' },
        stepName(each),
        h('span', { class: 'visually-hidden' }, each.done ? ', done' : ', not done'),
      ),
      h('span', { class: 'step-value' }, dayStepValue(each)),
    ),
  );
  return railRow(
    h('span', { class: 'node-ring' }),
    h(
      'div',
      { class: 'entry-card' },
      h('p', { class: 'caption' }, `Daily routine · ${routine.done} of ${routine.steps.length} done`),
      h('ul', { class: 'routine routine-day' }, ...steps),
    ),
    { prev: false, next: false },
  );
}

/** A date's routine, then what was said that day. */
function dateCard(backup: OpenedBackup, { day, routine, days }: DateGroup): HTMLElement {
  const date = longDay(day);
  return h(
    'article',
    { class: 'day', 'aria-label': date },
    h('h3', { class: 'day-label' }, date),
    routine ? routineDayRow(routine) : null,
    ...days.map((each) => h('div', {}, ...dayRows(backup, each))),
  );
}

function dayRows(backup: OpenedBackup, day: Day): HTMLElement[] {
  const date = backup.clock.longDate(day.createdAt);
  const journey = backup.aims.find((aim) => aim.id === day.milestoneId)?.journeyName;
  const answered = day.outcome === 'did-it' || day.outcome === 'didnt';
  const rows: HTMLElement[] = [];

  if (day.intention) {
    const openLine = answered ? null : h('p', { class: 'open-line' }, outcomeWords(day.outcome));
    rows.push(
      railRow(
        h('span', { class: 'node-ring' }),
        h(
          'div',
          { class: 'entry-card' },
          h(
            'p',
            { class: 'caption' },
            ['Intention', journey, backup.clock.timeOfDay(day.intention.createdAt)].filter(Boolean).join(' · '),
          ),
          wordsFor(day.intention),
          playerFor(backup, day.intention, `intention, ${date}`),
          openLine,
        ),
        { prev: false, next: answered },
      ),
    );
  }

  if (answered) {
    const outcome = h('span', { class: 'visually-hidden' }, `${CHECK_IN_QUESTION} ${outcomeWords(day.outcome)}. `);
    const caption = day.answer
      ? h('p', { class: 'caption' }, outcome, `${answerLabel(day.answer)} · ${backup.clock.timeOfDay(day.answer.createdAt)}`)
      : h('p', { class: 'caption' }, outcome, outcomeWords(day.outcome));
    rows.push(
      railRow(
        h('span', { class: 'node-glyph' }, icon(day.outcome === 'did-it' ? 'check' : 'sprout')),
        h(
          'div',
          { class: 'entry-card' },
          caption,
          day.answer ? wordsFor(day.answer) : null,
          day.answer ? playerFor(backup, day.answer, `answer, ${date}`) : null,
        ),
        { prev: day.intention !== null, next: false },
      ),
    );
  }

  return rows;
}

/** A take's caption, words, and player. The spoken label names the kind and the date, never the person's words. */
function takeRows(backup: OpenedBackup, entry: Entry | null, label: string): (HTMLElement | null)[] {
  if (!entry) return [];
  const spoken = `${label.charAt(0).toLowerCase()}${label.slice(1)}, ${backup.clock.longDate(entry.createdAt)}`;
  return [
    h('p', { class: 'caption' }, `${label} · ${backup.clock.shortDate(entry.createdAt)}`),
    wordsFor(entry),
    playerFor(backup, entry, spoken),
  ];
}

function journeyCard(backup: OpenedBackup, journey: Journey): HTMLElement {
  return h(
    'article',
    { class: 'entry-card' },
    h('p', { class: 'caption' }, journey.name ?? 'Journey'),
    journey.setAsideAt === null ? null : h('p', { class: 'meta' }, `Set aside ${backup.clock.shortDate(journey.setAsideAt)}`),
    ...takeRows(backup, journey.why, 'Why it matters'),
    ...takeRows(backup, journey.setAsideReason, 'Why you set it aside'),
  );
}

function weekCard(backup: OpenedBackup, week: Week): HTMLElement {
  const date = backup.clock.longDate(week.createdAt);
  return h(
    'article',
    { class: 'day week', 'aria-label': date },
    h('h3', { class: 'day-label' }, date),
    h(
      'div',
      { class: 'entry-card' },
      ...takeRows(backup, week.stoodOut, 'What stood out this week'),
      ...takeRows(backup, week.hardest, 'What feels hardest to start'),
    ),
  );
}

function extraCard(backup: OpenedBackup, entry: Entry): HTMLElement {
  const label = (entry.question ?? 'Extra take').replace(/\?$/, '');
  return h('article', { class: 'entry-card extra' }, ...takeRows(backup, entry, label));
}

function problemsNotice(backup: OpenedBackup): HTMLElement | null {
  const { integrity, couldNotOpen, holdsMore } = backup;
  if (integrity.ok && couldNotOpen.length === 0 && !holdsMore) return null;
  const list = (lines: string[]) => h('ul', {}, ...lines.map((line) => h('li', {}, line)));
  const checks = integrity.ok
    ? []
    : [
        h('p', {}, 'Some of this backup didn’t pass its checks. Everything that could be opened is shown below.'),
        list(
          integrity.problems.map((problem) => `${PROBLEM_TEXT[problem.kind] ?? problem.kind} ${problem.path ?? ''}`.trim()),
        ),
      ];
  const unopened =
    couldNotOpen.length === 0
      ? []
      : [
          h('p', {}, 'Some of this backup couldn’t be opened. Everything else is shown below.'),
          list(couldNotOpen.map((each) => each.shown)),
        ];
  return h(
    'div',
    { class: 'problems', role: 'note' },
    icon('warning'),
    h('div', {}, ...checks, ...unopened, holdsMore ? h('p', {}, HOLDS_MORE) : null),
  );
}

function renderLogbook(backup: OpenedBackup) {
  document.title = 'Your Logbook · YearWeGo Reader';
  footerText.textContent = 'Everything here stays on this computer. Close this page when you’re done.';
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });

  const made = backup.info.createdAt ? Date.parse(backup.info.createdAt) : Number.NaN;
  const downloadButton = h('button', { type: 'button', class: 'button compact' }, icon('download'), 'Download everything');
  downloadButton.addEventListener('click', async () => {
    downloadButton.disabled = true;
    status.textContent = 'Putting your recordings and words into one file…';
    await nextPaint();
    try {
      const file = await backup.exportAll();
      if (opened !== backup) return;
      const url = URL.createObjectURL(file);
      const stamp = backup.clock.day(Number.isNaN(made) ? Date.now() : made);
      const link = h('a', { href: url, download: `yearwego-logbook-${stamp}.zip` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      status.textContent = `Your browser is saving yearwego-logbook-${stamp}.zip. Check your downloads when it finishes.`;
    } catch (caught) {
      if (opened !== backup) return;
      status.textContent =
        caught instanceof ReaderError ? caught.message : 'That file couldn’t be made. Close other tabs and try again.';
    } finally {
      downloadButton.disabled = false;
    }
  });
  const anotherButton = h('button', { type: 'button', class: 'button compact outline' }, 'Open another backup');
  anotherButton.addEventListener('click', () => {
    renderStart();
    app.querySelector('h1')?.focus();
  });
  renderTop(h('div', { class: 'topbar-actions' }, anotherButton, downloadButton));

  const current = backup.aims.find((aim) => aim.current);
  const earlier = backup.aims.filter((aim) => aim !== current);
  const heading = h('h1', { class: 'display', tabindex: '-1' }, 'Your Logbook');

  const head = h(
    'section',
    { class: 'logbook-head' },
    Number.isNaN(made) ? null : h('p', { class: 'eyebrow' }, `Backup made ${backup.clock.longDate(made)}`),
    heading,
    h(
      'p',
      { class: 'lede' },
      [...backup.aims, ...backup.journeys].some((owner) => owner.photo?.jpeg)
        ? 'Download everything saves one zip file with every recording as an .aac audio file, each cover photo as a .jpg image, every day, count, and number in words (logbook.md), and the same in JSON (logbook.json).'
        : 'Download everything saves one zip file with every recording as an .aac audio file, every day, count, and number in words (logbook.md), and the same in JSON (logbook.json).',
    ),
    h('p', { class: 'meta' }, zoneSentence(backup.clock)),
    status,
    problemsNotice(backup),
  );

  const aims = h(
    'aside',
    { class: 'aims' },
    currentAimCard(backup, current, backup.aims.length > 0),
    backup.routine.length > 0 ? h('h2', { class: 'earlier-label', id: 'routine-label' }, 'Daily routine') : null,
    backup.routine.length > 0 ? routineCard(backup.routine) : null,
    backup.counts.length > 0 ? h('h2', { class: 'earlier-label' }, 'Counts') : null,
    ...backup.counts.map(countCard),
    earlier.length > 0 ? h('h2', { class: 'earlier-label' }, 'Earlier') : null,
    ...earlier.map((aim) => earlierAimCard(backup, aim)),
    backup.journeys.length > 0 ? h('h2', { class: 'earlier-label' }, 'Journeys') : null,
    ...backup.journeys.map((journey) => journeyCard(backup, journey)),
  );
  const dates = byDate(backup);
  const days = h(
    'section',
    { 'aria-labelledby': 'days-title' },
    h('h2', { class: 'section-title', id: 'days-title' }, 'Days'),
    dates.length === 0 ? h('p', { class: 'meta' }, 'No days in this backup.') : null,
    ...dates.map((group) => dateCard(backup, group)),
    backup.weeks.length > 0 ? h('h2', { class: 'section-title' }, 'Your weeks') : null,
    ...backup.weeks.map((week) => weekCard(backup, week)),
    backup.extras.length > 0 ? h('h2', { class: 'section-title' }, 'Other recordings') : null,
    ...backup.extras.map((entry) => extraCard(backup, entry)),
  );

  app.replaceChildren(head, h('div', { class: 'columns' }, aims, days));
  heading.focus();
}

renderFooter();
renderStart();

// A page the browser keeps for Back or Forward comes back at the first screen, with nothing open.
window.addEventListener('pagehide', renderStart);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) renderStart();
});
