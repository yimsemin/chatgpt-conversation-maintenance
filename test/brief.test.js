import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withTemp } from "./support/tmp.js";

import { buildBrief, nextAction } from "../src/brief.js";

const NOW = () => Date.parse("2026-09-24T00:00:00.000Z");

test("brief hands the run from the agent to the user after a proposal and respects a live lock", async () => {
  await withTemp("brief-", (root) => {
    const runDir = join(root, "data", "runs", "run-1");
    const scope = { kind: "project", projectNames: ["A"] };
    mkdirSync(runDir, { recursive: true });
    mkdirSync(join(root, ".local"));
    writeFileSync(join(root, ".local", "maintenance-web.json"), JSON.stringify({
      version: 1, runDir, phase: "awaiting-proposal", result: { scope },
    }));
    writeFileSync(join(runDir, "inventory.json"), JSON.stringify({
      counts: { candidates: 3 }, source: { mode: "scope", scope },
    }));
    writeFileSync(join(runDir, "review.json"), "{}");

    const before = buildBrief({ appRoot: root, now: NOW });
    assert.equal(before.run.candidates, 3);
    assert.equal(before.run.hasReview, true);
    assert.equal(before.next.actor, "agent");
    const proposalPath = join(runDir, "proposal.json");
    assert.ok(before.next.text.includes(proposalPath));
    assert.equal(nextAction({ lock: { locked: true, stale: false }, run: before.run }).actor, "user");

    writeFileSync(proposalPath, "{}");
    const after = buildBrief({ appRoot: root, now: NOW });
    assert.equal(after.next.actor, "user");
  });
});
