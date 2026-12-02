import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";

import { readJson, writeJsonAtomic } from "../src/fs-json.js";
import { acquireLock, lockStatus, releaseLock } from "../src/maintenance-lock.js";
import { runFiles } from "../src/run-files.js";
import { applyCodexTitles, codexTitleSession, collectCodexTitles, saveCodexTitleDraft } from "../src/web-codex-titles.js";
import { jobs } from "../src/web-jobs.js";
import { withTemp } from "./support/tmp.js";

test("Codex applies only the current approved titles and reconciles an interrupted write", async () => {
  await withTemp("codex-title-test-", async (workspace) => {
    const ctx = { workspace, dataDir: workspace, locale: "en", body: {} };
    const titles = ["Untidy", "Conflicting", "Skipped", "Current title"];
    const threads = titles.map((name, index) => ({
      id: `00000000-0000-0000-0000-00000000000${index}`, name, preview: "A short excerpt", createdAt: 1, updatedAt: 2,
    }));
    const writes = [];
    let loseVerification = true;
    const api = {
      list: async ({ cursor }) => cursor ? { data: threads.slice(2) } : { data: threads.slice(0, 2), nextCursor: "next" },
      read: async (id) => {
        if (writes.length && loseVerification) {
          loseVerification = false;
          throw new Error("interrupted before verifying the write");
        }
        return threads.find((thread) => thread.id === id);
      },
      rename: async (id, name) => {
        writes.push({ id, name });
        threads.find((thread) => thread.id === id).name = name;
      },
    };
    const connect = async (_workspace, task) => task(api);
    const session = () => codexTitleSession(ctx);
    async function finished(response) {
      const job = jobs.get(response.value.jobId);
      const deadline = Date.now() + 5000;
      while (!job.done && Date.now() < deadline) await setTimeout(10);
      assert.ok(job.done, `Codex job ${job.kind} did not finish within 5 seconds`);
      assert.equal(lockStatus(ctx).locked, false);
      return job;
    }

    acquireLock(ctx);
    assert.throws(() => collectCodexTitles(ctx, connect));
    releaseLock(ctx);
    assert.equal((await finished(collectCodexTitles(ctx, connect))).ok, true);
    const files = runFiles(join(workspace, "runs", session().id));
    const { inventoryHash } = readJson(files.review);
    const suggestions = threads.map(({ id }, index) => ({ id, newTitle: index === 3 ? null : "Subject — Suggested rename" }));
    writeJsonAtomic(files.proposal, { inventoryHash: "older", items: suggestions });
    assert.equal(session().step, "proposal");
    assert.equal(session().invalidProposal, true);
    writeJsonAtomic(files.proposal, { inventoryHash, items: suggestions });
    const { id, revision } = session();
    ctx.body = { id, inventoryHash, revision, row: { id: threads[0].id, title: "Subject — User edit", included: true } };
    ctx.body.revision = saveCodexTitleDraft(ctx).revision;
    ctx.body.row = { id: threads[2].id, title: suggestions[2].newTitle, included: false };
    ctx.body.revision = saveCodexTitleDraft(ctx).revision;
    threads[1].name = "Updated outside the review";
    assert.throws(() => applyCodexTitles({ ...ctx, body: { ...ctx.body, revision, count: 2 } }, connect));
    assert.throws(() => applyCodexTitles({ ...ctx, body: { ...ctx.body, count: 3 } }, connect));
    assert.deepEqual(writes, []);

    ctx.body.count = 2;
    assert.equal((await finished(applyCodexTitles(ctx, connect))).ok, false);
    assert.equal(session().step, "apply");
    assert.equal((await finished(applyCodexTitles(ctx, connect))).ok, true);
    assert.deepEqual(writes, [{ id: threads[0].id, name: "Subject — User edit" }]);
    assert.deepEqual(session().results.map(({ status }) => status), ["changed", "conflict", "excluded", "kept"]);
    assert.equal(session().results[1].currentTitle, threads[1].name);
    assert.equal(session().step, "result");
    assert.throws(() => applyCodexTitles(ctx, connect));

    ctx.body = { id };
    assert.equal((await finished(collectCodexTitles(ctx, connect))).ok, true);
    assert.deepEqual(session().items.map(({ id }) => id), [threads[1].id, threads[2].id]);
    for (const [id, job] of jobs) if (job.workspace === workspace) jobs.delete(id);
  });
});
