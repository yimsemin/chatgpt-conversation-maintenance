import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { appStatus } from "./app-status.js";
import { assert } from "./assert.js";
import { withCodexTitlesApi } from "./codex-titles-api.js";
import { sha256, stableJson } from "./content-hash.js";
import { runsDir } from "./data-dir.js";
import { readJson, writeJsonAtomic } from "./fs-json.js";
import { message, translate } from "./i18n.js";
import { acquireLock, lockStatus, releaseLock } from "./maintenance-lock.js";
import { runFiles } from "./run-files.js";
import { isCodexTitle } from "./title-rules.js";
import { APP_ROOT, runId } from "./web-common.js";
import { createJob, jobItem, jobs, publicJob, reportProgress, startAsyncJob } from "./web-jobs.js";

const LIMIT = 30;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = (value) => sha256(stableJson(value));
const read = (path) => existsSync(path) ? readJson(path) : null;
const statePath = (dataDir) => join(dataDir, "codex-titles.json");
const readState = (dataDir) => read(statePath(dataDir)) ?? { id: null, reviewed: {} };
const activeJob = (workspace) => [...jobs.values()].find((job) => job.workspace === workspace && !job.done && job.kind.startsWith("codex-"));

function loadRun(dataDir) {
  const state = readState(dataDir);
  if (!state.id) return { state };
  assert(/^codex-[0-9TZ]+-[a-z0-9._-]+-[a-f0-9]{6}$/i.test(state.id), message("codex.invalidRun"));
  const files = runFiles(join(runsDir(dataDir), state.id));
  const review = readJson(files.review);
  const draft = read(files.decisions);
  assert(review.inventoryHash === digest(review.items) && (!draft || draft.revision === digest(draft.rows)),
    message("codex.invalidRun"));
  return { state, files, review, draft, report: read(files.report) };
}

function readProposal(files, review) {
  try {
    const proposal = read(files.proposal);
    if (!proposal) return {};
    const candidates = new Map(review.items.map((item) => [item.id, item]));
    const rows = new Map();
    const valid = () => proposal.inventoryHash === review.inventoryHash && Array.isArray(proposal.items)
      && proposal.items.length === candidates.size && proposal.items.every(({ id, newTitle }) => {
        const item = candidates.get(id);
        if (!item || rows.has(id) || !(newTitle === null || isCodexTitle(newTitle))) return false;
        rows.set(id, { title: newTitle ?? item.title, included: true });
        return true;
      });
    if (valid()) {
      const selected = Object.fromEntries(rows);
      return { rows: selected, revision: digest(selected) };
    }
  } catch { /* The agent can correct or finish writing the proposal. */ }
  return { invalidProposal: true };
}

function snapshot(thread) {
  assert(thread && ID.test(thread.id) && Number.isFinite(thread.updatedAt), message("codex.unavailable"));
  const name = typeof thread.name === "string" && thread.name.trim() ? thread.name : null;
  const preview = typeof thread.preview === "string" ? thread.preview : "";
  const title = name ?? preview.replace(/\s+/g, " ").trim().slice(0, 160);
  return {
    id: thread.id, title, named: name !== null, preview: preview.slice(0, 320),
    identity: digest([thread.id, thread.createdAt ?? null, name, name ? null : preview]),
    version: digest([thread.id, thread.updatedAt, name, name ? null : preview]),
  };
}

export function codexTitleSession({ workspace, dataDir, locale }) {
  const { state, files, review, draft, report } = loadRun(dataDir);
  const job = activeJob(workspace);
  const lastJob = [...jobs.values()].findLast((entry) => entry.workspace === workspace && entry.kind.startsWith("codex-"));
  const proposal = review?.items.length && !draft ? readProposal(files, review) : {};
  const rows = draft?.rows ?? proposal.rows;
  return {
    app: appStatus(APP_ROOT),
    id: state.id, inventoryHash: review?.inventoryHash, revision: draft?.revision ?? proposal.revision,
    step: job ? (job.kind === "codex-scan" ? "scan" : "apply")
      : report?.finished ? "result" : draft?.approved ? "apply" : rows ? "review"
        : review?.items.length ? "proposal" : review ? "result" : "scan",
    items: review?.items.map(({ id, title }) => ({ id, title })) ?? [],
    rows, results: report?.results ?? [], invalidProposal: proposal.invalidProposal ?? false,
    approvedCount: draft?.approved ? draft.count : null,
    prompt: review?.items.length && !rows ? translate(locale, "prompt.codexTitles", {
      reviewPath: files.review, proposalPath: files.proposal,
      titleFocus: translate(locale, "criteria.titleFocus"),
    }) : null,
    job: job ? publicJob(job) : null,
    error: lastJob?.done && !lastJob.ok ? (lastJob.error?.explain?.titleContent?.key || "codex.unavailable") : null,
  };
}

function lockedJob(ctx, kind, task) {
  const { workspace, dataDir } = ctx;
  const lock = lockStatus({ dataDir });
  assert(!lock.locked || lock.stale, message("error.anotherJobRunning"));
  const job = createJob(kind, workspace, dataDir);
  startAsyncJob(job, kind, async () => {
    acquireLock({ dataDir, runId: job.id });
    try { await task(job); }
    finally { releaseLock({ dataDir }); }
  });
  return { status: 202, value: { jobId: job.id } };
}

export function collectCodexTitles(ctx, connect = withCodexTitlesApi) {
  const { workspace, dataDir, body } = ctx;
  const previous = loadRun(dataDir);
  assert((body.id ?? null) === previous.state.id && (!previous.draft?.approved || previous.report?.finished),
    message("codex.stale"));
  return lockedJob(ctx, "codex-scan", async (job) => {
    const items = await connect(workspace, async (api) => {
      const candidates = new Map();
      const cursors = new Set();
      let cursor;
      do {
        assert(!job.cancelled, message("error.cancelled.title"));
        const response = await api.list({ limit: LIMIT, cursor, ...(body.thisProject === true ? { cwd: workspace } : {}) });
        assert(Array.isArray(response.data), message("codex.unavailable"));
        for (const thread of response.data) {
          if (thread.ephemeral) continue;
          const item = snapshot(thread);
          if (body.includeReviewed === true || previous.state.reviewed[item.id] !== item.version) {
            candidates.set(item.id, item);
            if (candidates.size === LIMIT) break;
          }
        }
        cursor = response.nextCursor;
        assert(!cursor || !cursors.has(cursor), message("codex.unavailable"));
        cursors.add(cursor);
      } while (cursor && candidates.size < LIMIT);
      return [...candidates.values()];
    });
    const files = runFiles(join(runsDir(dataDir), `codex-${runId()}`));
    writeJsonAtomic(files.review, { inventoryHash: digest(items), items });
    writeJsonAtomic(statePath(dataDir), { ...previous.state, id: basename(files.dir) });
    jobItem(job, "listActive", { title: message("log.listReadCount", { count: items.length }) });
  });
}

function activeReview(ctx) {
  const run = loadRun(ctx.dataDir);
  assert(run.review && run.state.id === ctx.body.id && run.review.inventoryHash === ctx.body.inventoryHash
    && !run.draft?.approved && !activeJob(ctx.workspace), message("codex.stale"));
  const proposal = run.draft ? {} : readProposal(run.files, run.review);
  const rows = run.draft?.rows ?? proposal.rows;
  const revision = run.draft?.revision ?? proposal.revision;
  assert(rows && revision === ctx.body.revision, message("codex.stale"));
  return { ...run, rows, revision };
}

export function saveCodexTitleDraft(ctx) {
  const { files, rows } = activeReview(ctx);
  const { id, title, included } = ctx.body.row ?? {};
  assert(Object.hasOwn(rows, id) && typeof title === "string" && title.length <= 500 && typeof included === "boolean",
    message("codex.invalidRun"));
  rows[id] = { title, included };
  const revision = digest(rows);
  writeJsonAtomic(files.decisions, { rows, revision });
  return { revision };
}

export function applyCodexTitles(ctx, connect = withCodexTitlesApi) {
  const { workspace, dataDir, body } = ctx;
  let run = loadRun(dataDir);
  assert(run.review && run.state.id === body.id && run.review.inventoryHash === body.inventoryHash
    && !run.report?.finished, message("codex.stale"));
  let approved = run.draft;
  if (!approved?.approved) {
    run = activeReview(ctx);
    const selected = run.review.items.filter(({ id }) => run.rows[id].included);
    const changed = selected.filter(({ id, title }) => run.rows[id].title !== title);
    assert(changed.every(({ id }) => isCodexTitle(run.rows[id].title)), message("codex.invalidTitles"));
    assert(body.count === changed.length, message("codex.stale"));
    approved = { rows: run.rows, revision: run.revision, approved: true, count: changed.length };
  } else {
    assert(body.revision === approved.revision && body.count === approved.count, message("codex.stale"));
  }
  return lockedJob(ctx, "codex-apply", async (job) => {
    writeJsonAtomic(run.files.decisions, approved);
    const report = run.report ?? { results: [], finished: false };
    const remaining = run.review.items.filter((item) => !report.results.some((result) => result.id === item.id));
    const apply = async (api) => {
      for (const item of remaining) {
        assert(!job.cancelled, message("error.cancelled.title"));
        const row = approved.rows[item.id];
        await recordTitleResult({ run, report, item, row, api, job, dataDir });
      }
    };
    if (remaining.some(({ id }) => approved.rows[id].included)) await connect(workspace, apply);
    else await apply(null);
    writeJsonAtomic(run.files.report, { ...report, finished: true });
  });
}

async function recordTitleResult({ run, report, item, row, api, job, dataDir }) {
  const { id, title, identity } = item;
  const result = { id, title, newTitle: row.title, status: "excluded" };
  const thread = row.included ? await api.read(id) : null;
  if (row.included && thread === null) result.status = "missing";
  else if (row.included) {
    let current = snapshot(thread);
    assert(current.id === id, message("codex.unavailable"));
    const recovering = report.pending === id;
    const alreadyRenamed = recovering && current.named && current.title === row.title;
    if (current.identity !== identity && !alreadyRenamed) {
      result.status = "conflict";
      result.currentTitle = current.title;
    } else if (row.title === title) {
      result.status = "kept";
    } else {
      if (!alreadyRenamed) {
        report.pending = id;
        writeJsonAtomic(run.files.report, report);
        // A failed write may have reached Codex. Read back once and leave the
        // pending entry in place if verification cannot establish the result.
        try { await api.rename(id, row.title); } catch {}
        current = snapshot(await api.read(id));
        assert(current.id === id && current.named && current.title === row.title, message("codex.unverified"));
      }
      result.status = "changed";
    }
    if (result.status === "kept" || result.status === "changed") {
      const version = result.status === "kept" ? item.version : current.version;
      run.state.reviewed[id] = version;
      writeJsonAtomic(statePath(dataDir), run.state);
    }
  }
  delete report.pending;
  report.results.push(result);
  writeJsonAtomic(run.files.report, report);
  const logTitle = item.named ? title : message("codex.untitled");
  if (result.status === "changed") jobItem(job, "rename", { title: logTitle, to: row.title });
  else jobItem(job, "skip", { title: logTitle, reason: message(`codex.${result.status}`) });
  reportProgress(job, { phase: "codexTitles", index: report.results.length, total: run.review.items.length });
}
