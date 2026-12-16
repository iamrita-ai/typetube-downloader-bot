# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 1.x | ✅ |

## Reporting a vulnerability

Please **do not** open a public issue for security problems. Report privately through
GitHub's **Security → Report a vulnerability** on this repository, or message the
maintainer directly. Include:

* the affected component (engine, uploader, webhook layer, docs),
* reproduction steps,
* impact assessment (what an attacker gains).

You can expect an acknowledgement within 72 hours and a fix or mitigation within 14 days
for confirmed issues.

## Hardening built in

* **Secrets** — `BOT_TOKEN` and `TYPETUBE_API_KEY` are `pydantic.SecretStr`; they never
  appear in logs, `/stats`, error messages or the landing page.
* **Webhook authenticity** — every request is checked against
  `X-Telegram-Bot-Api-Secret-Token`; the app refuses to boot in webhook mode without a
  public URL, and generates a random secret when one is not supplied.
* **Owner-only backend data** — every privileged handler re-checks
  `from_user.id == OWNER_ID` at the top, not at the router level alone.
* **No arbitrary paths** — downloads land in a per-job UUID workspace under `WORK_DIR`;
  filenames are sanitised before they leave the bot.
* **No shell interpolation** — `ffmpeg`/`ffprobe` are invoked with argument lists
  (`subprocess.run([...])`), never a shell string.
* **Resource limits** — file size and duration are checked before and during download;
  concurrency, cooldown and daily quota are enforced server-side.
* **Data minimisation** — the JSON store keeps counters and format prefs only. No links,
  no titles, no media. Workspaces are deleted in `finally`.

## Operator checklist

- [ ] Keep `.env` at `chmod 600`; never commit it (git-ignored by default).
- [ ] Set a strong `WEBHOOK_SECRET` and the same value on any front door.
- [ ] Keep the Bot API server (`--local`) bound to `127.0.0.1`.
- [ ] Update dependencies monthly (`dependabot` is configured).
- [ ] Run the bot with a non-root user (the Dockerfile already does).
- [ ] Rotate your bot token immediately if it ever appears in a screenshot, log or issue.

## Out of scope

* Content the bot is asked to download — operators are responsible for respecting
  copyright and platform terms.
* Third-party service outages (TypeTube, YouTube, yt-dlp upstream breakage).
* Misconfiguration of the hosting platform (open ports, shared secrets in dashboards).
