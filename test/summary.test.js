import assert from "node:assert/strict";
import test from "node:test";

import { buildResultReport, buildReviewSummary, reportMarkdown } from "../src/summary.js";

const catalog = {
  projects: [{ projectName: "A" }, { projectName: "B" }, { projectName: "Empty" }],
  conversations: [
    { conversationId: "1", title: "가 — 결과", projectName: "A" },
    { conversationId: "2", title: "나 — 결과", projectName: "A" },
    { conversationId: "3", title: "다 — 결과", projectName: "B" },
    { conversationId: "4", title: "라 — 결과", projectName: null },
  ],
};

const rows = [
  { conversationId: "1", title: "가 — 결과", currentProject: "A", decision: "delete", why: "잡음", confidence: "high" },
  { conversationId: "2", title: "나 — 결과", currentProject: "A", decision: "keep", project: "B", confidence: "medium", newTitle: "나 — 새 결과" },
  { conversationId: "3", title: "다 — 결과", currentProject: "B", decision: "keep", project: null, confidence: "low" },
  { conversationId: "4", title: "라 — 결과", currentProject: null, decision: "keep", project: "New", confidence: "high" },
];

test("review and result reports track changes, per-project counts and manual steps", () => {
  const summary = buildReviewSummary({ catalog, rows });
  assert.deepEqual(summary.totals, { candidates: 4, keep: 3, delete: 1, undecided: 0, trashed: 0, marked: 0 });
  assert.equal(summary.changes.move, 2);
  assert.equal(summary.changes.rename, 1);
  assert.equal(summary.changes.remove, 1);
  assert.deepEqual(summary.changes.newProjects, ["New"]);
  const byName = Object.fromEntries(summary.projects.map((p) => [p.name, p]));
  assert.equal(byName.A.after, 0);
  assert.equal(byName.B.after, 2);
  assert.equal(byName.New.isNew, true);
  assert.deepEqual(summary.emptyProjects.sort(), ["A", "Empty"]);
  assert.equal(summary.exceptions.lowConfidence.length, 1);

  const after = {
    projects: [{ projectName: "A" }, { projectName: "B" }, { projectName: "Empty" }, { projectName: "New" }],
    conversations: [
      { conversationId: "2", projectName: "B" }, { conversationId: "3", projectName: "B" },
      { conversationId: "4", projectName: "New" },
    ],
  };
  const report = buildResultReport({ catalogBefore: catalog, catalogAfter: after, rows });
  assert.deepEqual(report.mismatches, []);
  assert.deepEqual(report.todo.deleteEmptyProjects, ["A", "Empty"]);
  assert.equal(report.todo.removeFromProject.length, 1);
  assert.equal(report.details.moves.length, 2);
  assert.deepEqual(report.details.renames.map(({ from, to }) => [from, to]), [["나 — 결과", "나 — 새 결과"]]);
  assert.ok(reportMarkdown(report).includes("나 — 결과 → 나 — 새 결과"));
});

test("trash moves, permanent deletions and manual deletion candidates are tracked separately", () => {
  const trashRows = [
    { conversationId: "1", title: "가 — 결과", currentProject: "A", decision: "keep", project: "Park", trashed: true, why: "저가치" },
    { conversationId: "2", title: "나 — 결과", currentProject: "A", decision: "delete", why: "잡음" },
    { conversationId: "3", title: "다 — 결과", currentProject: "B", decision: "keep", project: "B", marked: true, why: "잡담" },
  ];
  const summary = buildReviewSummary({ catalog, rows: trashRows });
  assert.equal(summary.totals.trashed, 1);
  assert.equal(summary.totals.delete, 1);
  assert.equal(summary.changes.move, 0);
  assert.equal(summary.totals.marked, 1);
  assert.equal(summary.changes.remove, 0);
  const byName = Object.fromEntries(summary.projects.map((p) => [p.name, p]));
  assert.equal(byName.Park.after, 1);
  assert.equal(byName.A.after, 0);
  assert.equal(byName.B.after, 1);
  const after = { projects: [...catalog.projects, { projectName: "Park" }], conversations: [
    { ...catalog.conversations[0], projectName: "Park" }, ...catalog.conversations.slice(2),
  ] };
  const report = buildResultReport({ catalogBefore: catalog, catalogAfter: after, rows: trashRows });
  assert.deepEqual(report.todo.deleteYourself.map(({ title }) => title), ["다 — 결과"]);
});

test("projects the scan did not read have unknown counts and only a delta", () => {
  const partial = { scope: { complete: false }, projects: [{ projectName: "Read", conversationCount: 1 }, { projectName: "Unread", conversationCount: null }],
    conversations: [{ conversationId: "1", title: "가 — 결과", projectName: "Read" }] };
  const moved = [{ conversationId: "1", title: "가 — 결과", currentProject: "Read", decision: "keep", project: "Unread", confidence: "high" }];
  const summary = buildReviewSummary({ catalog: partial, rows: moved });
  const byName = Object.fromEntries(summary.projects.map((p) => [p.name, p]));
  assert.deepEqual([byName.Read.before, byName.Read.after, byName.Read.delta], [1, 0, -1]);
  assert.deepEqual([byName.Unread.before, byName.Unread.after, byName.Unread.delta], [null, null, 1]);
  assert.deepEqual(summary.emptyProjects, ["Read"], "an unread project is never reported as empty");
  assert.equal(summary.changes.newProjects.length, 0);
});
