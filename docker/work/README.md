# work — open issues and PRs across the fleet repos

`https://work.$HOMELAB_DOMAIN`: one page that shows what is waiting on you, what
agents are building, what is up next and what is blocked, across every repo in
ai-tools `fleet/board.yml`. It reads GitHub live on every load (and on
Refresh), and an open page refreshes itself every 2 minutes while the tab is
visible, so nothing runs on a schedule. The browser keeps its last load and
draws it at once on the next visit, marked "updating", until GitHub answers;
all searches run in parallel, so that takes about 2 to 3 seconds. It replaces the
GitHub Projects board, which needed the `fleet-board` Action and its Actions
minutes to stay in sync (#384, ai-tools#109). Issue: #386.

```mermaid
flowchart LR
  B[Browser on LAN / tailnet] -- "GET /work/*, /platform/*, /assets/*" --> C[Caddy]
  B -- "POST /api/graphql" --> C
  C -- "files: docker/work/site, dashboard/assets" --> B
  C -- "POST /graphql + read-only token" --> G[api.github.com]
```

**There is no container.** Caddy serves `site/` and adds the token to one
route. The browser never sees the token, and the token is read-only, which is
what makes the route read-only: GitHub refuses a mutation from it.

**Other websites cannot use the route.** Because Caddy adds the token, a page
on some other site, open in a browser on the LAN or tailnet, could otherwise
POST a query here and read private repos' issues (GitHub answers any origin).
So the route takes only `Content-Type: application/json` (which makes a
browser ask first, and that preflight gets a 405), refuses a browser `Origin`
other than `https://<domain>` (the home origin) with a 403, and strips GitHub's
`Access-Control-*` headers. Keep all three if you touch the block.

**Where it lives (homelab#461).** Work is `https://<domain>/work/`, one of four
first-party pages on the home origin (Home, Work, Ideas, Status)
inside the design system's platform shell: a thin top bar, a left rail of the
pages (behind the page's name on a phone), one search box for every page, and the app-grid button for third-party
apps. The shell is static markup in `site/index.html` (identical on all four
pages, checked by `docker/dashboard/tests/shell.test.mjs`) and
`/platform/shell.js` (in `docker/dashboard/site/platform/`) brings it to life.
Refresh sits in the bar's page-actions slot. `work.<domain>` is a 308 to
`/work/`, keeping the query string.

Caddy serves this folder with `handle_path /work/*`, so Work's own files use
**relative** paths (`data.js`, `app.js`); an absolute `/app.js` would be the home
page's. Its styles are all shared: `/platform/page.css`. One origin is what lets the browser cross-fade
between pages (`@view-transition`, from the vendored `platform-shell.css`, off
under reduced motion), keep the bar and rail still, share one copy of the
stylesheet, tokens and font, and prerender the next page on hover. This page's
layout follows the main area's width (`@container page`), not the screen's,
because the rail takes 15rem of a desktop. Ideas links to
`?q=<name>`, which finds that project.

## What it shows

The title, a find box, and four lists to pick from (homelab#535): **Needs you**,
**Being built**, **Ready** and **On hold**. Status follows the fleet standard's
table ("Status, priority and blocked" in brignano/ai-tools `fleet/README.md`),
computed from labels in `site/data.js` (shared with the home page and search,
which load it as `/work-data.js`; `site/app.js` draws the page):

| Labels | List | Says |
|---|---|---|
| `needs:anthony` | Needs you | Ready to merge for a PR with green checks. On a PR that closes listed issues, one of their rows carries it, once |
| `agent:working` + an open PR that closes it | Being built | In review, or checks failing |
| `agent:working`, no PR | Being built | Building, or stalled after 24h with no activity |
| open PR, not held | Being built | In review, draft or checks failing |
| `blocked` / `agent:pause` / `lead` | On hold | Blocked, with its `Blocked by` line; paused; or someone who asked for a site |
| no `## Decisions` (filed since 2026-11-02), a `Release plan:`, a bot or outsider | On hold | Not decided yet, a release plan, or who suggested it |
| anything else | Ready | "Do first" for p1, and its size |

Needs you is the home page's cards (`/platform/asks.js`): the question in one
plain sentence and answers to copy into the Build project. In the other lists a
row opens in place with what it's about, its number and a link to GitHub. Being
built is newest activity first; the rest by priority, then oldest. Anything
untouched for 30 days says so.

**Copy to start it** copies `build <repo>#N` for the Build project. A real
one-tap start is #387. **Find** searches every list; a project's name puts that
project first.

life, people and ideas are never shown: the page drops anything outside
`board.yml` `repos:` (and anything under `never:`). The token is never
granted life or people. It does reach the ideas ledger's repo, because the
Ideas page shares it, so this route can read that repo on the LAN and tailnet.

## Setup (once)

1. Create a **fine-grained** token at
   https://github.com/settings/personal-access-tokens/new:
   - Repository access: **Only select repositories**, the repos in
     `board.yml` `repos:` (ai-tools included), plus the ideas ledger's repo for
     the Ideas page (docker/ideas/). Never life or people.
   - Permissions, all **Read-only**: Contents, Issues, Pull requests, Commit
     statuses. Metadata is added automatically.
2. On CT 100, add it to `docker/proxy/.env`:
   ```sh
   READ_GITHUB_TOKEN=github_pat_...   # shared with the Ideas page
   ```
3. Recreate Caddy so it reads the new variable and mount:
   ```sh
   hl-ssh -t "cd /root/homelab && claude '/deploy proxy'"
   ```
   The home page needs nothing more: Caddy serves it from the repo.

When a repo joins the fleet, add it to the token too (GitHub settings, the same
token, Repository access). `board.yml` alone is not enough: the page lists the
repo, but GitHub returns nothing from a repo the token cannot see.

## Changing the page

`site/` is plain HTML, CSS and JS with no build step. Caddy mounts it
read-only, so a merged change is live on the next `git pull`; no restart.
Styles come only from the design system tokens (`/assets/design-tokens.css`,
the dashboard's vendored copy). Never type a colour.

To try it without a token, serve `site/` with any static server and stub
`/api/graphql`; `tests/screenshots.mjs` does exactly that with demo data and
writes phone and desktop screenshots.

## If it breaks

| What you see | Why | Fix |
|---|---|---|
| "GitHub refused the token (401)" | `READ_GITHUB_TOKEN` unset, expired or revoked | New token, update `.env`, `/deploy proxy` |
| "Could not read fleet/board.yml" | Token lacks Contents: read on ai-tools | Add ai-tools to the token |
| A repo is listed but always empty | Token was not granted that repo | Add it to the token |
| No "checks passing" words | Token lacks Commit statuses: read | Add the permission |
| 403 "Request forbidden by administrative rules" | No User-Agent reached GitHub (Caddy block lost its `header_up User-Agent`); only server-side callers like curl hit it | Restore it; `/deploy proxy` |
| Lists empty, no error | A search query lost its `is:issue` / `is:pr` (GitHub returns nothing without one) | Restore it |

## Linking to one status

`https://<domain>/work/?status=you` (or `doing`, `next`, `held`) opens the page on
that status across every repo. The home page's "All" links do this. The older
`/work/#you` form still works.
