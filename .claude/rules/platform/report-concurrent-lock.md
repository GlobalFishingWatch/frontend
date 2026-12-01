---
name: report-concurrent-lock
description: /4wings/report holds a per-user lock that client aborts never release; retries must read /4wings/last-report instead of re-sending the report
paths:
  - 'apps/platform/features/_reports/shared/running-report*.ts'
  - 'apps/platform/features/_reports/tabs/activity/report-vessels-request*.ts'
  - 'apps/platform/features/_reports/tabs/activity/reports-activity.slice.ts'
  - 'apps/platform/features/_reports/tabs/activity/ReportActivity.tsx'
  - 'apps/platform/features/_map/download/downloadActivity.slice.ts'
  - 'apps/platform/features/_map/download/DownloadActivity*.tsx'
---

# One report per user, and aborting the request does not stop it

`/v3/4wings/report` (vessels reports **and** activity downloads, in every tab, device and API token
of a user) takes the Redis lock `report-{user.Type}-{user.ID}`. A second report while it is held gets
a 429. Facts from the tiler and gateway code, collected 2026-11-27:

- **The lock is freed only when the report finishes** (success or error), or by its 30 min TTL if the
  instance dies. The tiler runs the report on `context.WithoutCancel`. A client abort, a Cloudflare
  524 or a gateway 5xx therefore stops nothing: the report keeps running for up to ~15 min (ClickHouse
  `max_execution_time` and the Cloud Run timeout are both 900 s; the gateway also times out at 900 s).
- **One shared result slot.** `/4wings/last-report` holds the user's last started report, and starting
  any report wipes it. Every state answers HTTP 200; a body with a `status` key is never a result
  (`"running"`, a number for a failure, the string `"500"` for a stale heartbeat). 404 means nothing is
  stored. The `x-last-report-uri` header says whose report it is.
- **Only the tiler's 429 is "already running".** It always carries
  `messages[0].metadata.currentReportUrl` (the tiler's relative RequestURI). The gateway's own 429s on
  this route (`Blocked user`, the anonymous per-IP `Too many requests`) carry none.

**Why:** the vessels report used to retry by re-sending `/4wings/report`. Once the running report
finished, that request started the same report over, for another 15 minutes, because it wiped the
stored result. It also retried only once, and then left an empty placeholder with no way out.

**How to apply:**

- While waiting, poll `/4wings/last-report` and reuse a finished result whose `x-last-report-uri`
  matches your full query (`getIsSameReportQuery` in `features/_reports/shared/running-report.ts`).
  Re-send the report only when the slot is not `running`.
- Treat a 429 as concurrent only with `currentReportUrl` present (`getIsConcurrentReportError`).
- Don't add a client-side "cancel" for reports: aborting the request frees nothing on the server.
  A browser-side cancel and its store listener were built and removed on 2026-12-01 for this reason.

## Changing (agreed 2026-12-01): newest report wins

The backend team will make a new report **cancel** the user's running one instead of answering 429.
Starting a report then has a side effect, so every start goes through `checkBeforeStartingReport`
(`features/_reports/shared/running-report.ts`), from both the vessels report and the three activity
download dialogs:

- same query already running → wait for it (re-sending would cancel it and start it over);
- any other running report → `window.confirm` before replacing it;
- nothing running → start.

The warning is enabled per environment in `REPORT_REPLACES_RUNNING_ENVS` (same file). Add an
environment only after the tiler change is deployed there; until then a second report still gets the
429 above. Rewrite this note once every environment has it.

See [[platform-testing]] for running the unit and integration specs that cover this.
