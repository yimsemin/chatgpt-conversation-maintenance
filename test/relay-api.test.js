import assert from "node:assert/strict";
import test from "node:test";
import { createPacer, createRelayApi, createRelayBroker } from "../src/relay-api.js";
import { createRelayTrace } from "../src/relay-trace.js";
import { RELAY_VERSION } from "../src/app-version.js";
import { translate } from "../src/i18n.js";
import { describeRelay } from "../src/session.js";
import { validateRelayVersion } from "../src/remote-relay.js";

test("relay adapter preserves no-retry semantics for ambiguous writes", async () => {
  let calls = 0;
  const broker = { request: async () => { calls++; return { ok: false, status: 500, data: null, contentType: "application/json" }; } };
  const api = createRelayApi({ broker, requestDelayMs: 0, maxRetries: 3, sleep: async () => {} });
  await api.createProject({ name: "프로젝트" });
  assert.equal(calls, 1);
  await api.moveConversation("11111111-1111-4111-8111-111111111111", `g-p-${"a".repeat(32)}`);
  assert.equal(calls, 2);
});

test("getConversation tries can cap the read retries (599 is retried up to that many attempts)", async () => {
  let calls = 0;
  const broker = { request: async () => { calls++; return { ok: false, status: 599, data: null, contentType: "application/json" }; } };
  const api = createRelayApi({ broker, requestDelayMs: 0, maxRetries: 8, sleep: async () => {} });
  const result = await api.getConversation("11111111-1111-4111-8111-111111111111", { tries: 4 });
  assert.equal(result.status, 599);
  assert.equal(calls, 4);
  calls = 0;
  await api.getConversation("11111111-1111-4111-8111-111111111111");
  assert.equal(calls, 9, "the default keeps 8 retries after the first attempt");
});

test("writes keep the fixed delay but follow the pacer once a 429 raised it; reads follow the pacer alone", async () => {
  const slept = [];
  const requests = [];
  let clock = 0;
  let throttle = false;
  const now = () => clock;
  const sleep = async (ms) => { slept.push(ms); clock += ms; };
  const broker = { request: async ({ op }) => {
    requests.push({ op, at: clock });
    if (throttle) { throttle = false; return { ok: false, status: 429 }; }
    return { ok: true, status: 200, data: { success: true }, contentType: "application/json" };
  } };
  const pacer = createPacer({ min: 300, start: 600, max: 1600, now });
  const api = createRelayApi({ broker, requestDelayMs: 1000, pacer, now, sleep });
  await api.moveConversation("11111111-1111-4111-8111-111111111111", `g-p-${"a".repeat(32)}`);
  await api.listConversations();
  assert.equal(slept[0], 1000, "a write waits at least the fixed delay");
  assert.ok(slept[1] > 0 && slept[1] < 1000, "a read only waits the pacing delay");

  throttle = true;
  const start = clock;
  await api.listConversations();
  assert.deepEqual(requests.slice(-2), [
    { op: "listConversations", at: start },
    { op: "listConversations", at: start + 5000 },
  ], "a 429 retries the read after backoff");

  // 서버가 대기 시간을 알려 주면 재시도하지 않는 쓰기 뒤의 다음 요청까지 그만큼 기다린다.
  const limited = createRelayApi({ requestDelayMs: 0, now, sleep, broker: { request: async ({ op }) => {
    requests.push({ op, at: clock });
    return op === "moveConversation" ? { ok: false, status: 429, retryAfter: "90" } : { ok: true, status: 200, data: {} };
  } } });
  const writeAt = clock;
  await limited.moveConversation("11111111-1111-4111-8111-111111111111", `g-p-${"a".repeat(32)}`);
  await limited.listConversations();
  assert.deepEqual(requests.slice(-2).map(({ at }) => at - writeAt), [0, 90000]);

  throttle = true;
  const cancelled = new Error("job cancelled during cooldown");
  const interrupted = createRelayApi({ broker, pacer, now, sleep: async () => { throw cancelled; } });
  await assert.rejects(() => interrupted.listConversations(), { message: cancelled.message });
  assert.equal(pacer.current(), 1600, "the pacing delay stays within its cap");
  const limitedAt = clock;
  const nextJob = createRelayApi({ broker, requestDelayMs: 1000, pacer, now, sleep });
  await nextJob.moveConversation("11111111-1111-4111-8111-111111111111", `g-p-${"a".repeat(32)}`);
  assert.deepEqual(requests.at(-1), { op: "moveConversation", at: limitedAt + 5000 }, "the next job inherits the actual 429 cooldown");
  assert.ok(slept.at(-1) > 1000, "after throttling pacing can exceed the write delay");
});

test("a disconnected relay is waited for without using up retries, and the wait is reported once", async () => {
  const CID = "11111111-1111-4111-8111-111111111111";
  let connected = false; let polls = 0; let calls = 0;
  const events = [];
  const broker = {
    status: () => ({ connected }),
    request: async () => {
      calls += 1;
      if (!connected) { const error = new Error("ChatGPT relay page is not connected"); error.relayDown = true; throw error; }
      return { ok: true, status: 200, data: {}, contentType: "application/json" };
    },
  };
  const api = createRelayApi({ broker, requestDelayMs: 0, maxRetries: 1, relayPollMs: 1,
    sleep: async () => { polls += 1; if (polls === 3) connected = true; },
    onRelayDown: () => events.push("down"), onRelayUp: () => events.push("up") });
  const result = await api.getConversation(CID);
  assert.equal(result.ok, true);
  assert.deepEqual(events, ["down", "up"]);
  assert.equal(calls, 2, "one failed attempt while down, then the real request; the single retry was not consumed");

  // 연결이 끝내 돌아오지 않으면 무한정 기다리지 않는다.
  let clock = 0;
  const stuck = createRelayApi({ broker: { status: () => ({ connected: false }), request: broker.request }, requestDelayMs: 0, relayWaitMaxMs: 50, relayPollMs: 10,
    now: () => clock, sleep: async (ms) => { clock += ms; } });
  connected = false;
  await assert.rejects(stuck.getConversation(CID), /waited too long/);
});

test("invalid page results reject immediately and clear the pending operation", async () => {
  const broker = createRelayBroker({ timeoutMs: 1000 });
  const clientId = "11111111-1111-4111-8111-111111111111";
  broker.connect(clientId);
  const response = broker.request({ op: "accountInfo", params: {} });
  const next = broker.next(clientId);
  const outcome = broker.complete(clientId, next.request.id, {
    ok: true, status: 200, data: { accountId: "invalid" }, contentType: "application/json",
  });
  assert.deepEqual(outcome, { accepted: false, reason: "invalid-result" });
  await assert.rejects(response, /Account response is invalid/);
  assert.equal(broker.status().pending, 0);
});

test("a late result is ignored instead of breaking the relay loop", async () => {
  const broker = createRelayBroker({ timeoutMs: 5 });
  const clientId = "11111111-1111-4111-8111-111111111111";
  broker.connect(clientId);
  const response = broker.request({ op: "accountInfo", params: {} });
  const next = broker.next(clientId);
  await assert.rejects(response, /timed out/);
  // 시간 초과 뒤 도착한 결과는 400 이 아니라 무시로 처리돼야 한다.
  assert.deepEqual(broker.complete(clientId, next.request.id, {
    ok: true, status: 200, data: { accountId: clientId }, contentType: "application/json",
  }), { accepted: false, reason: "not-pending" });
});

test("a stale owner's takeover fails its pending work at once", async () => {
  let clock = 0;
  const broker = createRelayBroker({ timeoutMs: 60000, livenessMs: 1000, now: () => clock });
  const first = "11111111-1111-4111-8111-111111111111";
  const second = "22222222-2222-4222-8222-222222222222";
  broker.connect(first);
  const response = broker.request({ op: "accountInfo", params: {} });
  clock = 2000;
  assert.deepEqual(broker.connect(second), { connected: true });
  await assert.rejects(response, /client was replaced/);
  assert.equal(broker.status().pending, 0);
  assert.equal(broker.next(second).request, null);
});

test("an invalid operation fails at once instead of entering backoff", async () => {
  let retries = 0;
  const broker = createRelayBroker({ timeoutMs: 60000 });
  broker.connect("11111111-1111-4111-8111-111111111111");
  const api = createRelayApi({ broker, requestDelayMs: 0, sleep: async () => {}, onRetry: () => { retries++; } });
  await assert.rejects(api.getConversation("not-a-conversation-id"), /Conversation ID is invalid/);
  assert.equal(retries, 0);
  assert.deepEqual(broker.trace.list().map((event) => event.stage), ["connect", "op-rejected"]);
});

// 유지관리 창이 둘이면, 새 창이 릴레이를 빼앗게 두면 밀려난 창이 페이지 하트비트로 루프를
// 다시 시작해 서로를 무한히 밀어낸다(2026-09-12 실측). 먼저 연결한 창이 소유한다.
test("a second window is refused instead of stealing the relay", async () => {
  let clock = 0;
  const broker = createRelayBroker({ timeoutMs: 60000, livenessMs: 30000, now: () => clock });
  const owner = "11111111-1111-4111-8111-111111111111";
  const intruder = "22222222-2222-4222-8222-222222222222";
  assert.deepEqual(broker.connect(owner), { connected: true });
  clock = 1000;
  assert.deepEqual(broker.connect(intruder), { connected: false, reason: "relay-owned" });
  // 소유 창의 작업은 그대로 살아 있어야 한다.
  const pending = broker.request({ op: "accountInfo", params: {} });
  assert.equal(broker.next(owner).request.op, "accountInfo");
  assert.throws(() => broker.next(intruder), /not connected/);
  broker.disconnect(owner);
  await assert.rejects(pending, /disconnected/);
  assert.equal(broker.trace.list().some((event) => event.stage === "connect-refused"), true);
});

test("a window that cannot deliver a waiting request loses the relay to the window that asks for it", async () => {
  let clock = 0;
  const broker = createRelayBroker({ timeoutMs: 120000, livenessMs: 120000, stuckMs: 20000, now: () => clock });
  const stuck = "11111111-1111-4111-8111-111111111111";
  const active = "22222222-2222-4222-8222-222222222222";
  broker.connect(stuck);
  const first = broker.request({ op: "accountInfo", params: {} });
  first.catch(() => {});
  clock = 10000;
  assert.deepEqual(broker.connect(active), { connected: false, reason: "relay-owned" }, "not yet stuck");
  clock = 25000;
  assert.deepEqual(broker.connect(active), { connected: true });
  await assert.rejects(first, /replaced/);
  assert.equal(broker.trace.list().some((event) => /stuck; taken over/.test(event.note || "")), true);
  // 새 소유 창이 일을 받는다.
  const second = broker.request({ op: "accountInfo", params: {} });
  assert.equal(broker.next(active).request.op, "accountInfo");
  second.catch(() => {});
  broker.disconnect(active);
});

test("the trace keeps only fixed diagnostic fields, refuses unknown stages and caps its buffer", () => {
  const trace = createRelayTrace({ now: () => 1000 });
  const event = trace.record("post-to-page", {
    op: "listConversations",
    requestId: "abcdef01-2345-6789-abcd-ef0123456789",
    clientId: "11111111-2222-3333-4444-555555555555",
    status: 200,
    elapsedMs: 42,
  });
  assert.equal(event.requestId, "abcdef01");
  assert.equal(event.clientId, "11111111");
  assert.equal(event.op, "listConversations");
  assert.equal(event.status, 200);

  assert.equal(trace.record("exfiltrate", { op: "x" }), null);
  const odd = trace.record("loop-error", { note: { secret: "token" }, status: "200" });
  assert.equal(odd.note, null);
  assert.equal(odd.status, null);

  const capped = createRelayTrace({ max: 3 });
  for (let index = 0; index < 10; index++) capped.record("enqueue", { op: "accountInfo" });
  assert.equal(capped.list().length, 3);
  assert.equal(capped.list().at(-1).seq, 10);
});

test("relay connection accepts the same major.minor and rejects anything else", () => {
  assert.doesNotThrow(() => validateRelayVersion(RELAY_VERSION));
  const [major, minor] = RELAY_VERSION.slice("relay-".length).split(".");
  assert.doesNotThrow(() => validateRelayVersion(`relay-${major}.${minor}.99`));
  assert.throws(() => validateRelayVersion(`relay-${major}.${Number(minor) + 1}.0`), /version mismatch/);
  assert.throws(() => validateRelayVersion("relay-0.0.1"), /version mismatch/);
  assert.throws(() => validateRelayVersion(undefined), /version mismatch/);

  // 2026-12-25: 업데이트 전에 열어 둔 정리 창에 "연결 끊김"만 보여, 옛 북마클릿을 눌러도 빠져나올 수 없었다.
  const broker = createRelayBroker();
  assert.equal(broker.status().outdated, false);
  broker.refuseOutdated();
  assert.equal(describeRelay(broker.status(), "en").label, translate("en", "app.bookmarkletOutdated"));
  broker.connect("11111111-2222-4333-8444-555555555555");
  assert.equal(broker.status().outdated, false);
  assert.equal(describeRelay(broker.status(), "en").level, "ok");
});
