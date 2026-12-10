# Running reports: waiting, polling and cancel

How the vessels report and activity downloads run `/4wings/report`, wait for it and cancel it. The
code lives in [`running-report.ts`](./running-report.ts); the backend facts behind it are in
`.claude/rules/platform/report-concurrent-lock.md`.

## Backend constraints

- **One report per user.** `/4wings/report` takes a per-user lock. A second report while it is held
  gets a `429` whose `messages[0].metadata.currentReportUrl` names the running report. The gateway's
  own `429`s (blocked token, anonymous rate limit) carry no metadata.
- **Aborting the request stops nothing.** The tiler runs the report on `context.WithoutCancel`, for
  up to 15 min, and stores the result in the user's single slot, `/4wings/last-report`.
- **One shared slot.** Vessels reports and downloads, in any tab or device, share it. The
  `x-last-report-uri` header says whose report is there. A body with a `status` key is never a
  result: `"running"`, a number (failed) or `"500"` (stale heartbeat). `404` means nothing stored.
- **Only `DELETE /4wings/last-report` stops a report.** `204` cancelled, `404` nothing in progress.
  The slot is emptied and the cancelled request answers `409`. A report reading a BigQuery dataset is
  only marked as cancelled: it keeps the lock until it ends and stores no result.

## 1. `runReport`: shared by both callers

```mermaid
flowchart TD
  RR["runReport(query, responseType = 'json', signal, onWaiting)<br/>deadline = now + 16 min"] --> SEND

  SEND["sendReport: GET /4wings/report<br/>aborted by us after 90 s"]
  SEND -- "result (parsed JSON or Blob)" --> DONE["return result"]
  SEND -- "our 90 s timeout,<br/>or 429 with currentReportUrl" --> OW
  SEND -- "any other error" --> FAIL["throw parsed error"]

  OW["onWaiting(running query)"] --> POLL

  POLL["waitForOwnReport<br/>every 10 s: GET /4wings/last-report"] --> Q{"slot answer"}
  Q -- "network error, 5xx,<br/>or status running (any report)" --> POLL
  Q -- "404, another report's result,<br/>or ours with a stale heartbeat" --> RESEND["send ours again"]
  Q -- "ours, failed" --> FAIL2["throw status + message<br/>never re-sent"]
  Q -- "ours, result" --> DONE
  POLL -- "past the deadline" --> TL["throw REPORT_TOOK_TOO_LONG_CODE"]
  RESEND --> SEND

  ABORT(["signal aborted"]) -.-> STOP["polling stops<br/>the server report keeps running"]
```

- **The 90 s timeout is ours,** set below Cloudflare's 524 at 100 s, so a timeout is never guessed
  from the browser's `TypeError` message.
- **A failed slot read means "check again",** never "nothing running": sending then could start the
  report over.
- **A finished report of ours is never re-sent.** Re-sending would wipe the stored result and run it
  again for up to 15 min.

## 2. Cancel: `cancelRunningReport`

```mermaid
flowchart LR
  C["cancelRunningReport"] --> D["DELETE /4wings/last-report"]
  D -- 204 --> OK["cancelled: slot emptied, lock freed,<br/>cancelled request answers 409"]
  D -- 404 --> NONE["nothing in progress: treated as done"]
  D -- "other error" --> THROW["throw: callers log a warning"]
  OK -. "BigQuery dataset" .-> BQ["only marked: keeps the lock<br/>until it ends, stores no result"]
```

The emptied slot answers `404`, which the polling loop reads as "nothing running, send ours". The two
callers use that on purpose in opposite ways:

| Cancelling                      | Polling                         | Why                                              |
| ------------------------------- | ------------------------------- | ------------------------------------------------ |
| Our own report                  | aborted **before** the `DELETE` | A poll in between would send it again            |
| Another report holding the lock | **kept**                        | The next poll reads `404` and sends ours at once |

## 3. Vessels report

```mermaid
flowchart TD
  CLICK["See vessels, or reportLoadVessels"] --> DFR["dispatchFetchReport<br/>(useFetchReportVessel)"]
  DFR --> SAME{"same query in flight?"}
  SAME -- yes --> NOOP["nothing: progress untouched"]
  SAME -- no --> AB["abort the previous request<br/>record the workspace URL"]
  AB --> TH["fetchReportVesselsThunk<br/>startedAt from the pending meta"]
  TH --> RR["runReport, json (diagram 1)"]
  RR -- onWaiting --> WS["reportVesselsWaiting(query)"]
  WS --> ISW{"whose report runs?"}
  ISW -- ours --> MOWN["'Large reports can take up to 15 minutes…'<br/>+ Cancel report"]
  ISW -- another --> MOTH["'You have another report running…'<br/>+ link to its workspace<br/>+ Cancel other report"]
  RR -- entries --> OK["Finished: data stored"]
  RR -- "took too long" --> TL["'Taking longer than expected' + Try again"]
  RR -- "other error" --> ERR["error UI (413, 422, auth, generic)"]

  MOWN --> CF["cancelFetchReport<br/>1. abort(REPORT_CANCELLED_CODE)<br/>2. cancelRunningReport"]
  CF --> CANCELLED["'Report cancelled.' + See vessels"]
  MOTH --> CO["cancelOtherReport<br/>cancelRunningReport only, polling kept"]
  CO --> NEXT["next poll reads 404: ours is sent"]
  NEXT --> RR
  UNMOUNT(["view unmounts"]) -.-> IDLE["aborted: status Idle,<br/>fetched again on return"]
```

- The waiting state lives in the thunk. `waitingFor` only drives the UI; there are no component
  timers and no retry counter.
- Asking again for a query already in flight does nothing. After an abort, asking for the same query
  gets a `429` and waits in the slot, so the server report is never started over.

## 4. Activity download

```mermaid
flowchart TD
  BTN["Download button (3 dialogs)"] --> TH["downloadActivityThunk<br/>one at a time, own AbortController"]
  TH --> RR["runReport, blob (diagram 1)"]
  RR -- onWaiting --> W["hadTimeoutError = true<br/>the dialog can close, the thunk keeps going"]
  RR -- Blob --> SAVE["saveAs(blob, 'area - dates.zip / .json')"]
  RR -- error --> ERR["status Error"]

  W --> UI["DownloadActivityError:<br/>'This is taking more than expected, please wait'<br/>+ Cancel download"]
  UI --> CD["cancelDownloadActivityThunk<br/>1. abort the download<br/>2. cancelRunningReport"]
  CD --> AB["status Aborted"]
```

## Tests

[`running-report.test.ts`](./running-report.test.ts) covers the loop with fake timers: timeout then
slot, `429` for another report then re-send, failed slot reads, a failed report, the 16 min deadline,
abort, the vessels waiting, cancelled and unmount states, and the download save and cancel paths.
