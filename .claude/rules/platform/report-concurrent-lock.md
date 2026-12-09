---
name: report-concurrent-lock
description: /4wings/report holds a per-user lock that client aborts never release; runReport waits in /4wings/last-report instead of re-sending the report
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

**How to apply:** every `/4wings/report` goes through `runReport`
(`features/_reports/shared/running-report.ts`), used by the vessels report and activity downloads:

- It aborts the request itself at `REPORT_REQUEST_TIMEOUT_MS` (90 s), before Cloudflare's 524 at
  100 s, so a timeout is ours and never guessed from the browser's `TypeError` message.
- After that timeout, or a 429 with `currentReportUrl` (`getIsConcurrentReportError`), it polls
  `/4wings/last-report` and returns a finished result whose `x-last-report-uri` matches the full
  query (`getIsSameReportQuery`). It sends the report again only when the slot is not `running`.
- A slot read that fails (network, 5xx) means "check again", never "nothing running": sending then
  could start the report over.
- Aborting the thunk's signal stops only our polling. The vessels hook aborts the previous request
  when it sends a new one; asking again for the same query just waits for it (429, then the slot).
- Waiting state lives inside the thunk (`waitingFor` / `hadTimeoutError` only drive the UI). Don't
  add component timers or a retry counter in Redux for it.

## Cancel (prepared, disabled as of 2026-12-09)

Only the server can stop a report. `cancelRunningReport` calls `DELETE /4wings/last-report` (not
deployed yet), then the caller aborts its polling, so the emptied slot is not read as "nothing
running" and the report is not sent again. The buttons (vessels waiting screen,
`DownloadActivityError`) render disabled until `REPORT_CANCEL_ENABLED` is set to `true`. Aborting
the request alone frees nothing: never offer a cancel that skips the `DELETE`.

The tiler answers a second report with 429 (lock mode). If it ever switches to "newest report
wins", every start cancels the running report: add a confirm before sending then.

See [[platform-testing]] for running the specs that cover this
(`features/_reports/shared/running-report.test.ts`).
