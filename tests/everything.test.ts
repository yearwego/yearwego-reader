import { beforeAll, describe, expect, it } from 'vitest';
import { everyEntry, openBackup, unsealArchive, type OpenedBackup, type UnsealedArchive } from '../src/core';
import { ready } from '../src/core/crypto';
import { exported, fixture, GOLDEN, GOLDEN_ANDROID, GOLDEN_PHOTOS, innerFiles, loadSql, withDatabase } from './helpers';

const PASSPHRASE = 'test';

type Run = (sql: string) => void;

const RUNNING = `(SELECT journey_id FROM journey_milestones LIMIT 1)`;
const OLDEST_AIM_SESSION = `(SELECT id FROM sessions WHERE flow = 'aim' ORDER BY created_at ASC LIMIT 1)`;
const NEWEST_AIM_SESSION = `(SELECT id FROM sessions WHERE flow = 'aim' ORDER BY created_at DESC LIMIT 1)`;
const NEWEST_MILESTONE = `(SELECT id FROM milestones ORDER BY created_at DESC LIMIT 1)`;
const sessionOf = (recordingType: string) =>
  `(SELECT session_id FROM recordings WHERE recording_type_id = '${recordingType}')`;

/** The day's proud answer becomes the Running journey's why, recorded in an aim session. */
const giveRunningAWhy = (run: Run) => {
  run(`UPDATE recordings SET recording_type_id = 'why', prompt_key = 'journey.why', session_id = ${OLDEST_AIM_SESSION}
       WHERE recording_type_id = 'celebration'`);
  run(`UPDATE journeys SET why_recording_id = (SELECT id FROM recordings WHERE recording_type_id = 'why')
       WHERE id = ${RUNNING}`);
};

/** The day's "what got in the way" becomes the reason the Running journey was set aside. */
const setRunningAside = (run: Run) => {
  run(`UPDATE recordings SET recording_type_id = 'set_aside', prompt_key = 'journey.setAside',
       session_id = ${OLDEST_AIM_SESSION} WHERE recording_type_id = 'fail_reason'`);
  run(`UPDATE journeys SET set_aside_at = 1793500000000,
       set_aside_recording_id = (SELECT id FROM recordings WHERE recording_type_id = 'set_aside')
       WHERE id = ${RUNNING}`);
};

/** The day with an answer of what got in the way becomes a week: its two takes are the week's two. */
const makeAWeek = (run: Run) => {
  const session = sessionOf('fail_reason');
  run(`UPDATE recordings SET recording_type_id = 'reflection', prompt_key = 'week.stoodOut'
       WHERE recording_type_id = 'goal' AND session_id = ${session}`);
  run(`UPDATE recordings SET recording_type_id = 'hardest_part', prompt_key = 'week.hardest'
       WHERE recording_type_id = 'fail_reason'`);
  run(`UPDATE sessions SET flow = 'week' WHERE id = ${sessionOf('hardest_part')}`);
};

/** The newest milestone said again: the third day's spoken intention becomes its new take, and
 *  the first take is left behind. */
const sayTheMilestoneAgain = (run: Run) => {
  const third = `(SELECT id FROM sessions WHERE flow = 'core' ORDER BY created_at ASC LIMIT 1 OFFSET 2)`;
  run(`UPDATE recordings SET prompt_key = 'aim.want', session_id = ${NEWEST_AIM_SESSION}
       WHERE recording_type_id = 'goal' AND session_id = ${third}`);
  run(`UPDATE milestones SET recording_id = (SELECT id FROM recordings WHERE session_id = ${NEWEST_AIM_SESSION}
         ORDER BY created_at DESC LIMIT 1)
       WHERE id = ${NEWEST_MILESTONE}`);
};

/** The proud answer kept as an extra take. */
const keepAnExtraTake = (run: Run) => {
  run(`UPDATE recordings SET recording_type_id = 'other', prompt_key = NULL WHERE recording_type_id = 'celebration'`);
};

const HALF_MARATHON = 'I want to run a half marathon this spring and cross the finish line.';
const PROUD = 'Ran the whole thing without stopping.';

function idsIn(backup: OpenedBackup): string[] {
  return everyEntry(backup).map(({ entry }) => entry.recordingId);
}

describe('every finished recording', () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
  });

  const open = async (...changes: ((run: Run) => void)[]) =>
    openBackup(
      [await withDatabase(GOLDEN, archive, (run) => changes.forEach((change) => change(run)))],
      PASSPHRASE,
      { loadSql },
    );

  it('shows a journey’s why and its set-aside reason', async () => {
    const backup = await open(giveRunningAWhy, setRunningAside);
    const running = backup.journeys.find((journey) => journey.name === 'Running')!;
    expect(running.why?.question).toBe('Why does it matter to you?');
    expect(running.why?.text).toBe(PROUD);
    expect(running.why?.audioInBackup).toBe(true);
    expect(running.setAsideReason?.question).toBe('Why are you setting it aside?');
    expect(running.setAsideReason?.text).not.toBeNull();
    expect(running.setAsideAt).toBe(1793500000000);
    expect(backup.journeys.at(-1)).toBe(running);
    expect(backup.days.every((day) => day.answer === null)).toBe(true);
    expect(backup.extras).toEqual([]);
    backup.close();
  });

  it('lists a journey with no milestone', async () => {
    const backup = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    expect(backup.journeys.map((journey) => journey.name)).toContain('Learn to swim 🏊');
    const files = await exported(backup);
    const markdown = new TextDecoder().decode(files['logbook.md']);
    expect(markdown).toContain('## Journeys');
    expect(markdown).toContain('### Learn to swim 🏊');
    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    expect(json.journeys).toHaveLength(2);
    expect(json.weeks).toEqual([]);
    expect(json.otherRecordings).toEqual([]);
    expect(markdown).not.toContain('## Your weeks');
    expect(markdown).not.toContain('## Other recordings');
    backup.close();
  });

  it('shows a week’s two answers', async () => {
    const backup = await open(makeAWeek);
    expect(backup.weeks).toHaveLength(1);
    expect(backup.weeks[0]!.stoodOut?.question).toBe('What stood out this week?');
    expect(backup.weeks[0]!.hardest?.question).toBe('What feels hardest to start?');
    expect(backup.weeks[0]!.stoodOut?.text).not.toBeNull();
    expect(backup.weeks[0]!.hardest?.text).not.toBeNull();
    expect(backup.days).toHaveLength(3);
    const markdown = new TextDecoder().decode((await exported(backup))['logbook.md']);
    expect(markdown).toContain('## Your weeks');
    expect(markdown).toContain('**What stood out this week?**');
    backup.close();
  });

  it('keeps an earlier take of a milestone said again, and an extra take', async () => {
    const backup = await open(sayTheMilestoneAgain, keepAnExtraTake);
    expect(backup.extras.map((entry) => [entry.question, entry.text])).toEqual([
      [null, PROUD],
      ['I want…', HALF_MARATHON],
    ]);
    const ids = idsIn(backup);
    expect(new Set(ids).size).toBe(ids.length);
    const markdown = new TextDecoder().decode((await exported(backup))['logbook.md']);
    expect(markdown).toContain('## Other recordings');
    expect(markdown).toContain('**Extra take**');
    backup.close();
  });

  it('saves every finished recording', async () => {
    const file = await withDatabase(GOLDEN, archive, (run) => {
      giveRunningAWhy(run);
      makeAWeek(run);
      sayTheMilestoneAgain(run);
    });
    const reshaped = await unsealArchive([file], PASSPHRASE);
    const inner = await innerFiles(reshaped);
    const SQL = await loadSql();
    const db = new SQL.Database(inner[Object.keys(inner).find((path) => path.endsWith('.yearwego.backup.db'))!]);
    const spoken = db.exec(`SELECT count(*) FROM recordings WHERE status_id = 'done' AND src IS NOT NULL`)[0]!
      .values[0]![0];
    const done = db.exec(`SELECT count(*) FROM recordings WHERE status_id = 'done'`)[0]!.values[0]![0];
    db.close();

    const backup = await openBackup([file], PASSPHRASE, { loadSql });
    expect(idsIn(backup)).toHaveLength(Number(done));
    const files = await exported(backup);
    const recordings = Object.keys(files).filter((name) => name.startsWith('recordings/'));
    expect(recordings).toHaveLength(Number(spoken));
    expect(recordings.some((name) => name.endsWith('-why.aac'))).toBe(true);
    expect(recordings.some((name) => name.endsWith('-extra.aac'))).toBe(true);

    const markdown = new TextDecoder().decode(files['logbook.md']);
    for (const { entry } of everyEntry(backup)) {
      if (entry.text) expect(markdown).toContain(entry.text.split('\n')[0]);
    }
    const json = JSON.parse(new TextDecoder().decode(files['logbook.json']));
    expect(json.journeys.find((journey: { name: string }) => journey.name === 'Running').why.recording).toMatch(
      /-why\.aac$/,
    );
    expect(json.weeks[0].hardestToStart.question).toBe('What feels hardest to start?');
    expect(json.otherRecordings[0].recordingType).toBe('goal');
    backup.close();
  });

  it('reads the same journeys from an Android archive', async () => {
    const android = await openBackup([fixture(GOLDEN_ANDROID)], PASSPHRASE, { loadSql });
    const iphone = await openBackup([fixture(GOLDEN_PHOTOS)], PASSPHRASE, { loadSql });
    expect(android.journeys.map((journey) => journey.name)).toEqual(iphone.journeys.map((journey) => journey.name));
    expect(android.journeys).toHaveLength(2);
    android.close();
    iphone.close();
  });
});
