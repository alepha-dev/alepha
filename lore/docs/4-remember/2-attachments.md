# Attachments

A quest or a folio can carry files: a screenshot, a log, a CSV of measurements,
an HTML mockup someone will open. In the browser you paste or drop the file.
From a terminal, and for an agent, one command does it:
`lore attachments push`.

A file worth finding on its own, or used by more than one text, is better filed
as [a folio](/lore/docs/remember-folios#files), with its own number and path.

## On a quest

Open the quest. Its **Attachments** section takes files three ways:

- click **Attach** and pick one or several files;
- drag files onto the section;
- paste a screenshot with `Ctrl+V` or `⌘V`, anywhere on the page.

Any type of file is accepted, up to 10 MB each. Each file shows as a chip on
the quest: click it to preview an image or a text file, or to open anything
else. There is nothing more to do: a file attached to a quest is listed on the
quest.

## On a folio

In the browser, a file pasted or dropped in a folio's text becomes
[a folio of its own](/lore/docs/remember-folios#files) beside it. A folio can
also carry files that belong to that text only: the ones pushed to it from the
command line, by you or an agent. They are listed under **Files**, on the
**Links** tab of the inspector, where each can be renamed or deleted.

**Pushing a file to a folio places it. It does not put it in the text.** It has
to be referenced from the body, as an image or as a link:

```markdown
![Latency after the fix](assets/chart.png)
[The raw measurements](assets/latency.csv)
```

Use `![...]` for an image and `[...]` for anything else. **Copy markdown
reference** on a file's row puts the reference on your clipboard. A file
nothing references is a file nobody finds.

Renaming a file from the tab updates the references to it in that folio.
Deleting one does not: a reference to a deleted file stops resolving.

⚠️ **The name a file is stored under is not always the one you sent.** A folio
adds a suffix to a name already taken on it, so a second `chart.png` lands as
`chart (1).png`. Copy the reference from the tab instead of composing one from
the filename.

⚠️ **An encrypted folio refuses attachments.** Its content is encrypted in the
browser, so Lore can neither see the reference nor update it on a rename, and
a plain file must not sit beside encrypted content. The editor offers no upload
there.

## From the command line

```bash
lore attachments push <file> --project <slug> --quest <number>
lore attachments push <file> --project <slug> --folio <number>
lore attachments push <file> --project <slug> --run <id>
```

```bash
lore attachments push ./chart.png --project acme --quest 1208
```

One file per call. A shell loop covers the rest:

```bash
for f in ./out/*.png; do
  lore attachments push "$f" --project acme --folio 12
done
```

| Flag          | Meaning                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `--project`   | The project's slug, as it appears in Lore's URLs. Falls back to `LORE_PROJECT`. A numeric project id works too. |
| `--quest`     | The quest's number: the one in its URL and in `#Q1208`, written bare.                                           |
| `--folio`     | The folio's number, written bare.                                                                               |
| `--run`       | A use case run's id, as `lore usecase run record` prints it: the file is evidence of that run.                  |
| `--criterion` | With `--run`: the criterion the file shows, `C2`.                                                               |
| `--step`      | With `--run`: the scenario step the file shows.                                                                 |
| `--name`      | Store the file under a different name. Defaults to its name on disk.                                            |
| `--type`      | Override the media type. Defaults to a guess from the extension.                                                |

Exactly one of `--quest`, `--folio` and `--run` is required.

The command needs a credential, like every `lore` command: `lore login` on a
machine with a browser, or `LORE_API_KEY` in CI. See
[Connecting an agent](/lore/docs/agents-connecting).

Quests and folios take files up to 10 MB each, and a use case run up to 50 MB.

For a folio, the command prints the reference to paste into the body:

```txt
reference: assets/chart.png
```

⚠️ **Read the reference the command prints.** It carries the name the file was
stored under, which a folio may have suffixed, as above. An encrypted folio
refuses the push.

To read files back, `lore attachments pull` downloads one, from a folio by its
name or its number, from a quest by its name, into the current directory or to
`--out`:

```bash
lore attachments pull chart.png --project acme --folio 12
lore attachments pull chart.png --project acme --quest 1208 --out ./before/
lore folio attachment list F12
```

`lore quest get` lists a quest's attachments with their ids. A folio's files
are renamed and deleted with `lore folio attachment rename` and
`lore folio attachment delete`. The full list is in
[The lore CLI](/lore/docs/reference-cli).

## From an agent

⚠️ **The MCP tools do not carry the file.** `quest_attachment_add` and
`folio_attachment_add` upload nothing: each checks that the target exists and
can take a file, then returns the filled-in `lore attachments push` line for
the agent to run in a shell. MCP is a poor pipe for a file of any size, and the
command streams it.

⚠️ **The agent's MCP session does not sign the shell in.** The command needs
its own credential, `lore login` or `LORE_API_KEY`. The tool says so in what it
returns, because a command failing on a missing key one step after a tool that
worked reads as a broken CLI.

Reading is done over MCP. `quest_attachment_get` returns an image inline,
decodes a text file (HTML, plain text, CSV, Markdown, JSON), and answers with a
note naming the file for anything else. `folio_attachment_list` lists a
folio's files, each with the `lore attachments pull` line that downloads it,
and `folio_attachment_rename` and `folio_attachment_delete` manage them.
See [MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Folios](/lore/docs/remember-folios): the notes these files illustrate.
- [Quests](/lore/docs/plan-quests): where a screenshot explains the work.
- [The lore CLI](/lore/docs/reference-cli): install it and sign in.
