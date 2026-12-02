import { $, ask, fill, h } from "/assets/dom.js";
import { t } from "/assets/language.js";
import { fail, post } from "/assets/net.js";
import { item, reviewTitleInput } from "/assets/panel-review.js";
import { progressBlock } from "/assets/progress.js";
import { refreshSession } from "/assets/session-client.js";
import { S } from "/assets/state.js";
import { isCodexTitle } from "/assets/shared/title-rules.js";

let panelKey;
const identity = ({ id, inventoryHash, revision }) => ({ id, inventoryHash, revision });
const button = (label, onclick, ghost = false) => h("button", {
  type: "button", class: ghost ? "btn ghost" : "btn", onclick,
}, label);

async function submit(action, body, control) {
  control.disabled = true;
  try {
    await post(`/maintenance/codex/${action}`, body);
    await refreshSession();
  } catch (error) {
    fail(error);
  } finally {
    control.disabled = false;
  }
}

function collectionPanel(session, label = t("scan.collectButton")) {
  const scope = h("select", { id: "codex-scope" },
    h("option", { value: "recent", text: t("codex.recent") }),
    h("option", { value: "project", text: t("codex.thisProject") }));
  const reviewed = h("input", { type: "checkbox" });
  const collect = button(label, async (event) => {
    const control = event.currentTarget;
    if (session.items.length && session.step !== "result" && !await ask({
      title: t("codex.recollect"), lines: [t("codex.recollectNote")], ok: t("scan.collectButton"),
    })) return;
    await submit("collect", { id: session.id, thisProject: scope.value === "project", includeReviewed: reviewed.checked }, control);
  });
  return h("div", {},
    h("div", { class: "row" }, h("label", { for: "codex-scope", text: t("codex.scope") }), scope),
    h("label", { class: "check" }, reviewed, t("codex.includeReviewed")),
    h("p", { class: "muted small", text: t("codex.collectionHelp") }),
    h("div", { class: "row" }, collect));
}

function titleProposalPanel(session) {
  const copy = button(t("codex.copyPrompt"), async () => {
    try { await navigator.clipboard.writeText(session.prompt); copy.textContent = t("proposal.copied"); }
    catch (error) { fail(error); }
  });
  return h("div", {},
    h("p", { text: t("codex.proposalHelp") }),
    session.invalidProposal ? h("p", { class: "callout bad", role: "alert", text: t("codex.invalidProposal") }) : null,
    h("textarea", { rows: "5", readonly: true, "aria-label": t("codex.copyPrompt") }, session.prompt),
    h("div", { class: "row" }, copy),
    recollectPanel(session));
}

function recollectPanel(session) {
  return h("details", {},
    h("summary", { text: t("codex.recollect") }),
    h("div", { class: "body" }, collectionPanel(session)));
}

function titleReviewPanel(session) {
  const rows = structuredClone(session.rows);
  let revision = session.revision;
  let pending = Promise.resolve();
  const errors = new Set();
  const summary = h("p", { class: "small", role: "status" });
  const guidance = h("p", { class: "small callout bad", hidden: true, text: t("codex.invalidTitles") });
  let confirming = false;
  const apply = button("", async () => {
    if (confirming) return;
    confirming = true;
    await pending;
    try {
      if (errors.size || totals().invalid) return;
      const count = totals().changed;
      if (!await ask({ title: apply.textContent, lines: [t("codex.applyNote")], ok: t("review.applyStart") })) return;
      await submit("apply", { ...identity(session), revision, count }, apply);
    } finally { confirming = false; update(); }
  });
  function totals() {
    let changed = 0;
    let kept = 0;
    let excluded = 0;
    let invalid = 0;
    for (const { id, title } of session.items) {
      const row = rows[id];
      if (!row.included) excluded++;
      else if (row.title === title) kept++;
      else {
        changed++;
        if (!isCodexTitle(row.title)) invalid++;
      }
    }
    return { changed, kept, excluded, invalid };
  }
  let saving = 0;
  function update() {
    const counts = totals();
    summary.textContent = saving ? t("codex.saving") : errors.size ? t("codex.saveFailed") : t("codex.reviewCounts", counts);
    apply.textContent = counts.changed ? t("codex.applyCount", { count: counts.changed }) : t("codex.confirmReview");
    apply.disabled = Boolean(errors.size || counts.invalid);
    guidance.hidden = !counts.invalid;
  }
  function save(id, row) {
    rows[id] = row;
    saving++;
    update();
    pending = pending.then(async () => {
      try {
        ({ revision } = await post("/maintenance/codex/draft", { ...identity(session), revision, row: { id, ...row } }));
        errors.delete(id);
      } catch (error) {
        errors.add(id);
        fail(error);
      } finally {
        saving--;
        update();
      }
    });
  }
  const changes = [];
  const unchanged = [];
  for (const { id, title } of session.items) {
    const row = rows[id];
    const checkbox = h("input", { type: "checkbox", checked: row.included });
    const field = reviewTitleInput(row.title, {
      maxlength: 500, disabled: !row.included,
      onchange: () => {
        field.value = field.value.trim();
        field.classList.toggle("invalid", field.value !== title && !isCodexTitle(field.value));
        if (field.value !== rows[id].title || errors.has(id)) save(id, { title: field.value, included: checkbox.checked });
      },
    });
    const keep = button(t("review.keepCurrentTitle"), () => {
      field.value = title;
      field.classList.remove("invalid");
      keep.disabled = true;
      save(id, { title, included: true });
    }, true);
    keep.disabled = !checkbox.checked || field.value === title;
    field.addEventListener("input", () => { keep.disabled = field.value === title; });
    const card = item(title || t("codex.untitled"), h("div", { class: "row" },
      h("label", { class: "codex-title-editor" }, t("review.newTitleLabel"), field), keep),
      h("label", { class: "check" }, checkbox, t("codex.includeInReview")));
    card.classList.toggle("off", !checkbox.checked);
    field.classList.toggle("invalid", row.included && row.title !== title && !isCodexTitle(row.title));
    checkbox.addEventListener("change", () => {
      field.disabled = !checkbox.checked;
      keep.disabled = !checkbox.checked || field.value === title;
      card.classList.toggle("off", !checkbox.checked);
      save(id, { title: field.value.trim(), included: checkbox.checked });
    });
    (row.title === title ? unchanged : changes).push(card);
  }
  // Blur commits the focused input before the apply click. Do not proceed until it is saved.
  update();
  return h("div", {},
    h("p", { class: "muted", text: t("codex.reviewHelp") }),
    changes.length ? h("div", {}, changes) : null,
    unchanged.length ? h("details", {}, h("summary", { text: t("codex.keptCount", { count: unchanged.length }) }),
      h("div", { class: "body" }, unchanged)) : null,
    guidance,
    h("div", { class: "applybar row" }, summary, apply),
    recollectPanel(session));
}

function titleResultPanel(session) {
  if (!session.items.length) return h("div", {},
    h("p", { text: t("codex.empty") }), collectionPanel(session));
  const changed = session.results.filter((result) => result.status === "changed");
  const conflicts = session.results.filter(({ status }) => status === "conflict" || status === "missing");
  const kept = session.results.filter((result) => result.status === "kept").length;
  const excluded = session.results.filter((result) => result.status === "excluded").length;
  return h("div", {},
    h("p", { text: t("codex.resultCounts", { changed: changed.length, conflicts: conflicts.length, kept, excluded }) }),
    ...conflicts.map(({ title, currentTitle, status }) => item(title || t("codex.untitled"),
      t(status === "missing" ? "codex.missing" : "codex.conflictDetail", { title: currentTitle || t("codex.untitled") }))),
    changed.length ? h("details", {}, h("summary", { text: t("codex.changedCount", { count: changed.length }) }),
      h("div", { class: "body" }, changed.map(({ title, newTitle }) => item(title || t("codex.untitled"), newTitle)))) : null,
    collectionPanel(session, t("codex.newCollection")));
}

export function resetCodexPanel() { panelKey = null; }

export function renderCodexPanel() {
  const session = S.codexSession;
  const key = JSON.stringify([session?.id, session?.step, session?.job?.id, session?.invalidProposal, session?.error, S.codexError]);
  if (key === panelKey) return;
  panelKey = key;
  S.live = [];
  const step = session?.step || "scan";
  const now = session?.job ? t(step === "scan" ? "codex.collecting" : "codex.applying") : t(`codex.step.${step}`);
  fill($("now"), h("div", {}, h("p", { class: "headline", text: now }),
    session?.items.length && ["proposal", "review"].includes(step)
      ? h("p", { class: "sub", text: t("codex.candidates", { count: session.items.length }) }) : null));
  const panel = $("panel");
  if (!session) {
    fill(panel, h("p", { class: "muted", text: t(S.codexError ? "app.checkServerRunning" : "app.connectingServer") }));
    return;
  }
  let content;
  if (session.job) content = progressBlock(session.job.kind, () => S.codexSession?.job);
  else if (step === "scan") content = collectionPanel(session);
  else if (step === "proposal") content = titleProposalPanel(session);
  else if (step === "review") content = titleReviewPanel(session);
  else if (step === "apply") content = button(t("codex.resume"), (event) =>
    submit("apply", { ...identity(session), count: session.approvedCount }, event.currentTarget));
  else content = titleResultPanel(session);
  fill(panel, session.error && !session.job ? h("p", { class: "callout bad", role: "alert", text: t(session.error) }) : null, content);
}
