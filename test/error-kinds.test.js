import test from "node:test";
import assert from "node:assert/strict";
import { KIND, httpFailureKind, isTransientFailure, withKind } from "../src/error-kinds.js";
import { explainError } from "../src/errors.js";

// 자동 재개 여부와 오류 안내는 문구가 아니라 오류 종류 코드로 정한다(번역·문구 수정이 동작을 바꾸지 않게).
test("error kinds govern retries and recovery, with text fallback for untyped errors", () => {
  for (const kind of [KIND.relayDown, KIND.relayTimeout, KIND.relayReplaced]) {
    assert.equal(isTransientFailure(withKind(new Error("임의의 문구"), kind)), true);
  }
  assert.equal(isTransientFailure(new Error("사용자가 작업을 중단했습니다")), false);
  assert.equal(isTransientFailure(withKind(new Error("Project not found: Project 429"), KIND.projectNotFound)), false);
  assert.equal(isTransientFailure(new Error("ChatGPT returned HTTP 503")), true);
  assert.equal(explainError("임의의 문구", null, KIND.relayTimeout).titleContent.key, "error.timeout.title");
  assert.equal(explainError("임의의 문구", null, KIND.relayDown).actionContent.key, "error.relayDown.action");
  assert.equal(explainError("임의의 문구", null, KIND.staleTitle).recovery, "rescan");
  assert.equal(isTransientFailure(withKind(new Error("임의의 문구"), httpFailureKind(429))), true);
  assert.equal(isTransientFailure(withKind(new Error("HTTP 503 in response body"), httpFailureKind(404))), false);
  assert.equal(explainError("Remote title does not match", null, httpFailureKind(404)).recovery, undefined);
  assert.equal(explainError("Backup title does not match abc").recovery, "rescan");
  assert.equal(explainError("ChatGPT update failed: HTTP 429").titleContent.key, "error.limited.title");
  assert.equal(explainError("ChatGPT page relay timed out: getConversation").titleContent.key, "error.timeout.title");
  assert.equal(explainError("ChatGPT relay page is not connected").actionContent.key, "error.relayDown.action");
  assert.equal(explainError("Uncertain in-progress receipt actions require manual review: a").actionContent.key, "error.uncertainWrite.action");
  assert.equal(explainError("", { key: "error.cancelled.title" }).actionContent.key, "error.cancelled.action");
});
