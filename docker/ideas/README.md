# ideas — the idea ledger beside Work

`https://$HOMELAB_DOMAIN/ideas/` (the old `ideas.` and `work.<domain>/ideas/`
addresses redirect there): every idea in the ledger, in five lists: New, Ready
to move, Written up, Building and Archive. It is one of four first-party pages
on the home origin, inside the design system's platform shell (homelab#461),
with the same find box and rows as Work (`/platform/page.css`). It reads the
ledger live on every load, every five minutes while open, and on Refresh; the
browser keeps its last load, draws it at once on the next visit and says how old
it is until the new one arrives.

**Sorting (homelab#535).** "Sort N new ideas" shows the new ones one at a time:
Keep, Park or Archive, with Undo. The page can only read, so it ends in one text
to paste to Claude, who files them in the ledger. What was picked stays in this
browser (`ideas.sort.v1`, by title) until the idea leaves New.

```mermaid
flowchart LR
  B[Browser on LAN / tailnet] -- "GET /ideas/*, /platform/*, /assets/*" --> C[Caddy]
  B -- "GET /api/ledger.json" --> C
  C -- "files: docker/ideas/site at /ideas/, dashboard/site/platform, dashboard/assets" --> B
  C -- "GET /repos/$IDEAS_LEDGER_REPO/contents/$IDEAS_LEDGER_PATH + read-only token" --> G[api.github.com]
```

**There is no container.** Caddy serves `site/` and answers one route by
reading one file from GitHub with a token it holds. The browser never sees
the token, the repo or the path, and cannot choose what is read: the path is
fixed in `.env`. The route is GET only, refuses a browser `Origin` other than
`https://<domain>` (the home origin) with a 403, and strips GitHub's `Access-Control-*`
headers, so another site open in a browser on the LAN cannot read it.

The token is **shared with Work**: `READ_GITHUB_TOKEN` in `docker/proxy/.env`,
read-only, covering the fleet repos and the ledger's repo. Work's route runs
any GraphQL query, so on the LAN and tailnet it can read the ledger's repo too;
that was Anthony's call (one token to manage). The compose file still accepts
the per-page names (`WORK_GITHUB_TOKEN`, `IDEAS_GITHUB_TOKEN`) if you ever
want them split again: set those and leave `READ_GITHUB_TOKEN` unset.

## ledger.json

The ledger's build writes this file into its repo. An array of ideas, or
`{ "ideas": [...] }`, each:

| Field | Meaning |
|---|---|
| `title`, `summary` | What it is |
| `stage` | `inbox`, `proposals`, `accepted` (shown with proposals), `building` or `archive` |
| `cls` | Kind: Income, Quality of life, People, Public good, Craft or Unclassified. A leading emoji is dropped |
| `ev` | Proof grade `E0`-`E4` (or `""`). The page shows words, never the code: just an idea, researched, someone wants it, someone committed, proven |
| `tone` | `good` puts a new or written-up idea under Ready to move. `side`, `bet`, `park` and `none` aren't shown: the verdict says it in words |
| `verdict` | "Where it stands" |
| `repo` (optional) | The fleet repo it is being built in. The idea shows under Building, with a "See its work" link to that project on Work |
| `url` (optional) | Its page on github.com, for "Open on GitHub" |

The page stays in step with the file: no field is read from anywhere else.

## Setup (once)

1. Reuse Work's: add the ledger's repo to `READ_GITHUB_TOKEN`
   (docker/work/README.md, Setup). It needs **Contents: Read-only**.
2. On CT 100, `docker/proxy/.env` needs:
   ```sh
   READ_GITHUB_TOKEN=github_pat_...
   IDEAS_LEDGER_REPO=<owner>/<repo>
   IDEAS_LEDGER_PATH=ledger.json
   ```
3. Recreate Caddy so it reads the new variables and mount:
   ```sh
   hl-ssh -t "cd /root/homelab && claude '/deploy proxy'"
   ```

Until all three are set, or until the ledger's build writes `ledger.json`, the
page says which one is missing instead of showing nothing.

## Tests

```sh
node docker/ideas/tests/screenshots.mjs [outdir]
```

Demo ledger, stubbed route, no network: opens every list and row, finds, sorts
the new ideas to the end, follows the links from Home and search, checks the
error states and the old copy, and writes screenshots in light and dark.
