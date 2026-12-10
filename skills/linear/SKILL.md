---
name: linear
description: Create, edit, comment on and look up Linear tickets, and create Linear projects. Use when the user asks to file, update, move, label, assign or read a Linear issue, list tickets, queue work for robot-mill agents, or create a Linear project.
---

# Linear

All calls go through `L` (`~/.local/bin/L` → `linear.ts`, Bun, no dependencies). The API key is read from `~/.envs/linear/.env` (`LINEAR_API_KEY=…`), never from this folder.

Team defaults to `KIR` (Kirill Workshop); pass `--team <KEY>` otherwise. States, labels, projects and users are given **by name** (case-insensitive); the CLI resolves ids and fails listing the valid names if one doesn't match.

## Look up before writing

| Command | Output |
|---|---|
| `L teams` / `L states` / `L labels` / `L projects` | valid names to use in flags |
| `L issues [--state S] [--project P] [--label X] [--assignee me] [--query text] [--limit N]` | one line per issue: `ID  state  title  project [labels] assignee  url` |
| `L issue KIR-12` | details, description and comments |

## Write

| Command | Notes |
|---|---|
| `L create --title T [--description D \| --description-file F] [--state S] [--labels a,b] [--project P] [--priority 0-4] [--assignee me\|email\|name] [--parent KIR-1] [--estimate N] [--due YYYY-MM-DD] [--id-only]` | prints `ID  url`; `--id-only` prints just the ID — chain with `id=$(L create … --id-only)`. Never predict an ID |
| `L update KIR-12 [same flags] [--add-labels a,b] [--remove-labels a,b] [--duplicate-of KIR-3]` | `--project none` / `--assignee none` clears; `--duplicate-of` adds the duplicate relation and moves the ticket to Duplicate |
| `L archive KIR-12 [KIR-13 …]` | archives issues (reversible in Linear); bulk: `L archive $(L issues --state Done --limit 250 \| cut -f1)` |
| `L comment KIR-12 "text" \| --body B \| --body-file F` | |
| `L project-create --name N [--teams KIR,..] [--description short] [--content-file F] [--target-date YYYY-MM-DD]` | prints `name  url` |
| `L project-update <name> [--name N] [--description short] [--content-file F] [--target-date YYYY-MM-DD]` | project looked up by name; prints `name  url` |

Priority: `0` none, `1` urgent, `2` high, `3` medium, `4` low. Descriptions and comments are Markdown. For multi-line text write it to a temp file (or pipe it with `--description-file -`) instead of quoting it inline.

Edit the title or description only of tickets you created in this session. Another agent or the user may own an existing ticket: add a comment and ask before changing it.

## Finish

Report each created or changed item as `ID — title — url` (projects: `name — url`).
