# scripts/life — the calendar for Life sessions (read-only)

Claude in the cloud (the Life project, claude.ai chats) can't reach the
tailnet-only calendar MCP, and the calendar's public Cloudflare endpoint was
retired (#330). So a Life session starts Remote Control on `docker (homelab)` as
the unprivileged `life` user, and runs one script.

| Script | Prints | Reads through |
|--------|--------|---------------|
| `./calendar [YYYY-MM-DD] [DAYS]` | events: title, start, end, location | `mcp-calendar` container, same code and Home Assistant read as the calendar MCP |

It runs inside that container, so the Home Assistant token never reaches the
session or the output.

The budget scripts (`budget`, `budget-set`, #416) were removed with Actual Budget
in #455: budgeting moved to Claude's personal finance feature.

## Lock-down

A folder `.claude/settings.json` did **not** hold. On 2026-11-03 a session started
in this folder ran `docker ps` with no prompt, and Docker access is root. So the
limit is the operating system's (Ansible role `docker_lxc`, `tasks/life.yml`):

- Life sessions run as a `life` Linux user in no group (not docker, not sudo), with
  no password.
- `life` can run exactly one thing: `life-calendar`, a root-owned wrapper that
  `sudo`s `scripts/life/calendar`, and one sudoers line allows only that. The
  script validates its own arguments and runs inside the `mcp-calendar` container.
- Its session folder `/srv/life-session` and the settings in it are root-owned, so
  it can't edit them; the settings allow only the wrapper and refuse the rest
  (`dontAsk`). That is the second layer, not the first.

Worst case for a misbehaving Life session: it prints your calendar. It can't read
`/root`, any `.env`, or Docker.

## Using it

1. One-time setup on CT 100 (after this is merged and pulled): run the Ansible
   playbook (`docker_lxc` role), then sign `life` in once:
   `su - life`, `cd /srv/life-session && claude`, sign in, `/exit`, and run the
   playbook again so the `claude-rc-life` service starts.
   Also run `cd /srv/life-session && claude remote-control` once as `life` and
   answer `y` to "Enable Remote Control?", then Ctrl+C: the service has no keyboard,
   so without that answer it restarts in a loop. Needed again after a rebuild.
   Run the playbook with `claude-rc-life` stopped if it changes `life`'s UID.
2. In the Life project, start Remote Control on the box's `life` session and ask
   for the calendar.
3. A scheduled or unattended Life routine can't use this. That's the accepted
   tradeoff of keeping everything private.

## Check it by hand

```bash
# as root on CT 100:
/root/homelab/scripts/life/calendar     # next 7 days
# as the life user (this is what a Life session runs):
su - life -c 'life-calendar'
su - life -c 'life-budget'              # must be "command not found" after #455
su - life -c 'docker ps'                # must be refused
```
