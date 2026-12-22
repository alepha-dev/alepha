# Export

An export takes a project's quests, epics and folios out of Lore as plain
files, each kind in the one format that suits it: quests and epics as CSV
tables, for a spreadsheet, and folios as Markdown, readable in any editor and
searchable with `grep`. Easy to hand to another tool or keep as an archive.

An export is built in the background, so a large project never times out. It
belongs to the member who asked for it: nobody else can download it, and it
expires after a day. You run one export at a time in a project: starting a
second while yours is still building is refused until it finishes.

## From Settings

In **Settings ▸ General**, the **Export** card sits under the **Data**
heading, above the danger zone, in every project: one with Remember alone
exports its folios. Press **Export** to open the export form.

1. Pick what to take in **What to export**, a list holding **Quests (CSV)**,
   **Epics (CSV)** and **Folios (Markdown)**, all selected to start with. A
   kind you cannot read in this project is not offered.
2. Narrow it if you want: **Updated since** keeps only what changed after a
   date.
3. Press **Export**. The button reads **Exporting…** while the file is built,
   then your browser saves it and the form closes. The file's name stays
   beside the card's button, to download it again while it lasts.

Several kinds come as one zip: `quests.csv`, `epics.csv` and the folios'
files, with a `manifest.json`. Quests or epics alone come as their CSV file,
`acme-2026-12-09-quests.csv`; folios alone as a zip of their files.

## From an epic

On an epic's page, the **⋮** menu has **Export**: it saves the epic with its
quests and the folios it files, as one zip.

## From the quest list

Select quests in the list, then press **Export** in the bar at the bottom of
the page: it saves those quests, and only those, as one zip.

## What the zip holds

An epic's or a selection's export, and the command line's (below), write
every kind as Markdown:

```
acme-2026-12-09.zip
├── manifest.json
├── quests/
│   ├── Q1.md
│   └── Q2.md
├── epics/
│   └── E1.md
└── folios/
    ├── F3.md
    ├── F4.csv
    └── F3/
        └── diagram.png
```

From Settings, quests and epics are `quests.csv` and `epics.csv` instead:
one line per quest (number, title, status, priority, size, area, release, who
created, accepted and completed it and when, objectives, description), and
one line per epic (number, title, status, release, the epic it depends on,
its quests and how many are done, its dates, description).

- **A quest** is `quests/Q<n>.md`: its fields as YAML frontmatter (status,
  priority, area, tags, epic, release, who created, accepted and completed it,
  and when), then its description, its objectives as a checklist (a waived one
  says why), its completion note and its comments.
- **An epic** is `epics/E<n>.md`: its fields as frontmatter, its description,
  then its quests and folios as references, `[[#Q12]]` and `[[#F3]]`, which
  resolve to the files beside it.
- **A folio** is `folios/F<n>.md`, the same Markdown its own **Export** menu
  gives. A table or a calendar is `folios/F<n>.csv`. Its attachments sit in
  `folios/F<n>/`, and the links to them point there.
- **`manifest.json`** says what the zip is: the project, the kinds and filters
  asked for, when and by whom, how many of each kind it holds, and what was
  left out.

Every frontmatter value is written as JSON, which YAML reads unchanged: a
title holding a colon, a leading `#` or a line break comes back exactly as it
was.

## What is left out

An export holds only what you could read in Lore yourself, and it says what it
skipped:

- **Protected folios** are never exported: their content is encrypted, and
  Lore cannot read it. Each one is named in the manifest's `leftOut`.
- **An attachment whose file record is gone** is named there too. One whose
  bytes cannot be read stops the whole export, which then reads failed: run it
  again, or leave folios out.
- **Email addresses** appear only when you may see the project's members. Any
  other reader gets each person's public name instead.

## From the command line

`lore export` starts an export, waits for it, and saves the file:

```bash
lore export -p acme                          # everything you may read
lore export -p acme --quests --status completed   # the completed quests
lore export -p acme --quests --format csv -o quests.csv
lore export -p acme --since 2026-11-01 -o backups/
```

`--quests`, `--epics` and `--folios` pick the kinds; none of them means every
kind you may read. Every kind is Markdown there, unless `--format csv` takes
the quests alone as a table, and `--format native` writes each kind in its own
format, as Settings does. `--status` takes a quest's status as Lore spells it:
`draft`, `todo`, `in_progress`, `review`, `on_hold`, `landing`, `completed` or
`shelved`. `--epic`, `--status`, `--area`, `--tag` and `--since`
narrow it, and `-o` names a file or a directory. Two shorter forms export one
thing:

```bash
lore epic export 12 -p acme        # E12.zip: the epic, its quests and folios
lore folio export 3 --md -p acme   # F3.md, or F3.zip with its attachments
```

Every flag is listed in the [CLI reference](/lore/docs/reference-cli).
