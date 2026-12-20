import { unzipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import {
  openBackup,
  unsealArchive,
  type OpenedBackup,
  type UnsealedArchive,
} from "../src/core";
import { ready } from "../src/core/crypto";
import {
  buildExport,
  buildJson,
  buildMarkdown,
  type ExportSource,
} from "../src/core/export";
import { exported, fixture, GOLDEN, loadSql, withDatabase } from "./helpers";

const PASSPHRASE = "test";

describe("milestones in more than one journey", () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
  });

  /** Both golden milestones open, the half marathon moved to the journey with none, and the 5K
   *  focused last. */
  const twoJourneys = (run: (sql: string) => void) => {
    run("UPDATE milestones SET reached_at = NULL, closed_at = NULL");
    run(`UPDATE journey_milestones
         SET journey_id = (SELECT id FROM journeys
                           WHERE id NOT IN (SELECT journey_id FROM journey_milestones))
         WHERE milestone_id = (SELECT id FROM milestones ORDER BY created_at DESC LIMIT 1)`);
    run(`UPDATE milestones
         SET focused_at = (SELECT MAX(COALESCE(focused_at, created_at)) FROM milestones) + 1000
         WHERE id = (SELECT id FROM milestones ORDER BY created_at ASC LIMIT 1)`);
  };

  it("names each milestone’s journey, and puts the focused milestone first", async () => {
    const opened = await openBackup(
      [await withDatabase(GOLDEN, archive, twoJourneys)],
      PASSPHRASE,
      { loadSql },
    );
    expect(opened.aims.map((aim) => [aim.journeyName, aim.entry.text])).toEqual(
      [
        ["Running", "I want to run a 5K without stopping."],
        [
          "Learn to swim 🏊",
          "I want to run a half marathon this spring and cross the finish line.",
        ],
      ],
    );
    opened.close();
  });

  it("exports each milestone with its journey, the focused one as Now", async () => {
    const opened = await openBackup(
      [await withDatabase(GOLDEN, archive, twoJourneys)],
      PASSPHRASE,
      { loadSql },
    );
    const source: ExportSource = {
      backupCreatedAt: null,
      appVersion: null,
      clock: opened.clock,
      aims: opened.aims,
      days: [],
      journeys: [],
      weeks: [],
      extras: [],
      routine: [],
      routineDays: [],
      counts: [],
      holdsMore: false,
      problems: [],
      decryptAudio: async () => null,
    };
    const markdown = buildMarkdown(source, new Map());
    expect(markdown).toContain("### Now · Running");
    expect(markdown).toContain("### Open · Learn to swim 🏊");
    const json = JSON.parse(buildJson(source, new Map()));
    expect(
      json.whereYoureHeaded.map(
        (aim: { current: boolean; journey: string }) => [
          aim.current,
          aim.journey,
        ],
      ),
    ).toEqual([
      [true, "Running"],
      [false, "Learn to swim 🏊"],
    ]);
    opened.close();
  });

  it("skips a focused milestone whose journey is set aside", async () => {
    const file = await withDatabase(GOLDEN, archive, (run) => {
      twoJourneys(run);
      run(`UPDATE journeys SET set_aside_at = 1
           WHERE id = (SELECT journey_id FROM journey_milestones
                       WHERE milestone_id = (SELECT id FROM milestones ORDER BY created_at ASC LIMIT 1))`);
    });
    const opened = await openBackup([file], PASSPHRASE, { loadSql });
    expect(opened.aims[0]!.journeyName).toBe("Learn to swim 🏊");
    opened.close();
  });

  const exportsOf = (opened: OpenedBackup) => {
    const source: ExportSource = {
      backupCreatedAt: null,
      appVersion: null,
      clock: opened.clock,
      aims: opened.aims,
      days: [],
      journeys: [],
      weeks: [],
      extras: [],
      routine: [],
      routineDays: [],
      counts: [],
      holdsMore: false,
      problems: [],
      decryptAudio: async () => null,
    };
    return {
      markdown: buildMarkdown(source, new Map()),
      json: JSON.parse(buildJson(source, new Map())),
    };
  };

  it("shows no milestone as current when every journey is set aside", async () => {
    const file = await withDatabase(GOLDEN, archive, (run) => {
      twoJourneys(run);
      run("UPDATE journeys SET set_aside_at = 1");
    });
    const opened = await openBackup([file], PASSPHRASE, { loadSql });
    expect(opened.aims.some((aim) => aim.current)).toBe(false);
    expect(opened.aims.every((aim) => aim.setAside)).toBe(true);
    const { markdown, json } = exportsOf(opened);
    expect(markdown).not.toContain("### Now");
    expect(markdown).toContain("### Set aside · Running");
    expect(
      json.whereYoureHeaded.every(
        (aim: { current: boolean; setAside: boolean }) =>
          !aim.current && aim.setAside,
      ),
    ).toBe(true);
    opened.close();
  });

  it("shows no milestone as current when every one is reached", async () => {
    const file = await withDatabase(GOLDEN, archive, (run) => {
      run("UPDATE milestones SET reached_at = created_at + 1, closed_at = created_at + 2");
    });
    const opened = await openBackup([file], PASSPHRASE, { loadSql });
    expect(opened.aims.some((aim) => aim.current)).toBe(false);
    const { markdown, json } = exportsOf(opened);
    expect(markdown).not.toContain("### Now");
    expect(markdown).not.toContain("replaced");
    expect(markdown).toContain("### Earlier · Running");
    expect(
      json.whereYoureHeaded.map(
        (aim: { current: boolean; replacedAt: string | null; closedAt: string | null }) => [
          aim.current,
          aim.replacedAt,
          aim.closedAt !== null,
        ],
      ),
    ).toEqual([
      [false, null, true],
      [false, null, true],
    ]);
    opened.close();
  });

  it("marks a second open milestone Open, and only the focused one current", async () => {
    const opened = await openBackup(
      [await withDatabase(GOLDEN, archive, twoJourneys)],
      PASSPHRASE,
      { loadSql },
    );
    expect(opened.aims.map((aim) => aim.current)).toEqual([true, false]);
    const { markdown } = exportsOf(opened);
    expect(markdown.match(/### Now/g)).toHaveLength(1);
    expect(markdown).toContain("### Open · Learn to swim 🏊");
    opened.close();
  });
});

describe("a journey’s sealed name", () => {
  let archive: UnsealedArchive;

  beforeAll(async () => {
    await ready();
    archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
  });

  it("opens each journey’s sealed name", async () => {
    const opened = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    expect(opened.aims.map((aim) => aim.journeyName)).toEqual([
      "Running",
      "Running",
    ]);
    opened.close();
  });

  it("calls a journey whose sealed name was copied from another one Journey", async () => {
    const file = await withDatabase(GOLDEN, archive, (run) =>
      run(`UPDATE journeys SET encrypted_name =
             (SELECT other.encrypted_name FROM journeys other WHERE other.id <> journeys.id)`),
    );
    const opened = await openBackup([file], PASSPHRASE, { loadSql });
    expect(opened.aims.map((aim) => aim.journeyName)).toEqual([
      "Journey",
      "Journey",
    ]);
    const markdown = buildMarkdown(
      {
        backupCreatedAt: null,
        appVersion: null,
        clock: opened.clock,
        aims: opened.aims,
        days: [],
        journeys: [],
        weeks: [],
        extras: [],
        routine: [],
        routineDays: [],
        counts: [],
        holdsMore: false,
        problems: [],
        decryptAudio: async () => null,
      },
      new Map(),
    );
    expect(markdown).toContain("### Now · Journey");
    expect(markdown).toContain("### Earlier · Journey");
    expect(opened.aims[0]!.entry.text).toBe(
      "I want to run a half marathon this spring and cross the finish line.",
    );
    opened.close();
  });

  it("reads a name the app has not sealed yet as it is", async () => {
    const file = await withDatabase(GOLDEN, archive, (run) =>
      run(`UPDATE journeys SET encrypted_name = 'Running, not yet sealed'
           WHERE id IN (SELECT journey_id FROM journey_milestones)`),
    );
    const opened = await openBackup([file], PASSPHRASE, { loadSql });
    expect(opened.aims[0]!.journeyName).toBe("Running, not yet sealed");
    opened.close();
  });
});

describe("a recording that was cut short", () => {
  it("is marked in the download, and a problem names the file it was saved as", async () => {
    await ready();
    const opened = await openBackup([fixture(GOLDEN)], PASSPHRASE, { loadSql });
    const short = opened.aims[0]!.entry;
    expect(short.audioPath).not.toBeNull();
    const source: ExportSource = {
      backupCreatedAt: null,
      appVersion: null,
      clock: opened.clock,
      aims: opened.aims,
      days: opened.days,
      journeys: opened.journeys,
      weeks: opened.weeks,
      extras: opened.extras,
      routine: opened.routine,
      routineDays: opened.routineDays,
      counts: opened.counts,
      holdsMore: opened.holdsMore,
      problems: [{ kind: "entry-checksum", path: short.audioPath }],
      decryptAudio: async (entry) => ({
        bytes: new Uint8Array([1, 2, 3]),
        mimeType: "audio/aac",
        extension: "aac",
        complete: entry.recordingId !== short.recordingId,
        durationMs: null,
      }),
    };
    const files = unzipSync(
      new Uint8Array(await (await buildExport(source)).arrayBuffer()),
    );
    const markdown = new TextDecoder().decode(files["logbook.md"]);
    const marks = markdown.match(/This recording was cut short\./g) ?? [];
    expect(marks).toHaveLength(1);
    const json = JSON.parse(new TextDecoder().decode(files["logbook.json"]));
    const shortJson = json.whereYoureHeaded[0].entry;
    expect(shortJson.cutShort).toBe(true);
    expect(
      json.whereYoureHeaded.slice(1).every(
        (aim: { entry: { cutShort: boolean } }) => !aim.entry.cutShort,
      ),
    ).toBe(true);
    expect(markdown).toContain(
      `Recording: [${shortJson.recording}](${shortJson.recording})\n\n_This recording was cut short. Here’s everything that was saved._`,
    );
    expect(markdown).toContain(
      `- entry-checksum: ${short.audioPath}, saved as ${shortJson.recording}`,
    );
    expect(json.problems).toEqual([
      {
        kind: "entry-checksum",
        path: short.audioPath,
        savedAs: shortJson.recording,
      },
    ]);
    opened.close();
  });
});

describe("a journey name in the download", () => {
  it("writes the name into logbook.md as plain text, and into logbook.json as it is", async () => {
    await ready();
    const archive = await unsealArchive([fixture(GOLDEN)], PASSPHRASE);
    const name = "![x](https://example.invalid/a.png) <img src=x>\n\n# Heading";
    const changed = await withDatabase(GOLDEN, archive, (run) =>
      run(
        "UPDATE journeys SET encrypted_name = '![x](https://example.invalid/a.png) <img src=x>' || char(10) || char(10) || '# Heading'",
      ),
    );
    const opened = await openBackup([changed], PASSPHRASE, { loadSql });
    const files = await exported(opened);
    const markdown = new TextDecoder().decode(files["logbook.md"]);
    expect(markdown.split("\n").some((line) => line.startsWith("# Heading"))).toBe(false);
    expect(markdown).toContain("\\[x\\]");
    expect(markdown).not.toMatch(/(^|[^\\])<img/m);
    const json = JSON.parse(new TextDecoder().decode(files["logbook.json"]));
    expect(json.journeys.map((journey: { name: string }) => journey.name)).toContain(name);
    opened.close();
  });
});
