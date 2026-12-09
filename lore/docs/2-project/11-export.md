# Export

An export takes a project's quests, epics and folios out of Lore as plain
files: Markdown in a zip, readable in any editor, searchable with `grep`, and
easy to hand to another tool or keep as an archive. Quests can also leave as a
single CSV file, for a spreadsheet.

An export is built in the background, so a large project never times out. It
belongs to the member who asked for it: nobody else can download it, and it
expires after a day. You run one export at a time in a project: a second waits
until the first is done.

## From Settings

In **Settings ▸ General**, the **Export** card sits under the **Data**
heading, above the danger zone, in every project: one with Remember alone
exports its folios.

1. Tick what to take: **Quests**, **Epics** and **Folios**. A kind you cannot
   read in this project is not offered.
2. Pick the **Format**: **Markdown** for a zip of files, or **CSV** for the
   quests alone as one table.
3. Narrow it if you want: **Quest status** keeps only the quests in the
   statuses you pick, and **Updated since** only what changed after a date.
4. Press **Export**. The button reads **Exporting…** while the file is built,
   then your browser saves it. The file's name stays beside the button, to
   download it again while it lasts.

## From an epic

On an epic's page, the **⋮** menu has **Export**: it saves the epic with its
quests and the folios it files, as one zip.

## From the quest list

Select quests in the list, then press **Export** in the bar at the bottom of
the page: it saves those quests, and only those, as one zip.

## What the zip holds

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
kind you may read. `--status` takes a quest's status as Lore spells it:
`draft`, `todo`, `in_progress`, `on_hold`, `completed` or `shelved`. `--epic`, `--status`, `--area`, `--tag` and `--since`
narrow it, and `-o` names a file or a directory. Two shorter forms export one
thing:

```bash
lore epic export 12 -p acme        # E12.zip: the epic, its quests and folios
lore folio export 3 --md -p acme   # F3.md, or F3.zip with its attachments
```

Every flag is listed in the [CLI reference](/lore/docs/reference-cli).
