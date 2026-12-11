import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { describeRemoteRequest } from "../src/remote-ops.js";

const bookmarklet = readFileSync(new URL("../public/bookmarklet.html", import.meta.url), "utf8");
const script = bookmarklet.match(/<script>([\s\S]+?)<\/script>/)[1].replace("__BOOKMARKLET_MESSAGES__", "[]");
const ORIGIN = "http://127.0.0.1:8523";

function generatedBookmarklet(source) {
  let href;
  const document = { getElementById: () => ({ setAttribute: (name, value) => { if (name === "href") href = value; } }) };
  new Function("location", "document", source)({ origin: ORIGIN }, document);
  return href;
}

// 북마클릿 실행기가 실제로 보내는 요청이 앱이 허용한 op 계약(describeRemoteRequest)과 같은지, 토큰이 페이지 밖으로 나가지 않는지 실행해 확인한다.
test("the generated bookmarklet survives newline stripping and honors the remote request and token contracts", async () => {
  // r8: executor 의 라인 주석이 줄바꿈을 없앤 뒤 나머지 코드를 삼켜 북마클릿이 열리지 않았다.
  const withComment = script.replace(/(function executor\([^)]*\) \{)/, "$1\n    // test comment");
  assert.throws(() => generatedBookmarklet(withComment), /라인 주석/);
  const href = generatedBookmarklet(script);
  assert.match(href, /^javascript:/);
  const code = href.slice("javascript:".length).replace(/\r?\n\s*/g, " ");

  const TOKEN = "test-token-not-real";
  const CID = "11111111-1111-4111-8111-111111111111";
  const PID = `g-p-${"a".repeat(32)}`;
  const calls = [];
  const posted = [];
  let listener;
  let heartbeat;
  const chatgpt = { origin: "https://chatgpt.com" };
  const popup = { closed: false, focus() {}, postMessage: (message) => posted.push(message) };
  const fakeWindow = {
    open: (target, name) => { assert.deepEqual([target, name], [ORIGIN, "chatgptMaintenance"]); return popup; },
    addEventListener: (type, fn) => { if (type === "message") listener = fn; },
    removeEventListener() {},
  };
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null, headers: options.headers || {} });
    const data = url === "/api/auth/session" ? { accessToken: TOKEN, account: { id: "acct" } } : {};
    return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify(data), json: async () => data };
  };
  const run = new Function("location", "window", "alert", "fetch", "setInterval", "clearInterval", code);
  run(chatgpt, fakeWindow, assert.fail, fakeFetch, (callback) => { heartbeat = callback; return 1; }, () => {});
  heartbeat();
  assert.equal(posted[0].type, "chatgpt-relay-v2-ready");

  const operations = [
    { op: "getConversation", params: { id: CID } },
    { op: "listConversations", params: { offset: 100, limit: 100, archived: false } },
    { op: "listProjects", params: { cursor: "next", limit: 20 } },
    { op: "listProjectConversations", params: { projectId: PID, cursor: "", limit: 50 } },
    { op: "createProject", params: { name: "새 프로젝트", instructions: "" } },
    { op: "moveConversation", params: { id: CID, projectId: PID } },
    { op: "patchConversation", params: { id: CID, body: { title: "제목 — 결과" } } },
  ];
  for (const [index, operation] of operations.entries()) {
    calls.length = 0;
    listener({ origin: ORIGIN, source: popup, data: { type: "chatgpt-relay-v2-request", id: String(index), ...operation } });
    assert.equal(posted.at(-1).type, "chatgpt-relay-v2-ack");
    await new Promise((resolve) => setImmediate(resolve));
    const expected = describeRemoteRequest(operation);
    const backend = calls.filter((call) => call.url !== "/api/auth/session");
    assert.equal(backend.length, 1, `${operation.op} makes one backend request`);
    assert.deepEqual({ method: backend[0].method, path: backend[0].url, body: backend[0].body }, expected, operation.op);
    assert.equal(backend[0].headers.Authorization, `Bearer ${TOKEN}`);
  }
  listener({ origin: ORIGIN, source: popup, data: { type: "chatgpt-relay-v2-request", id: "acct", op: "accountInfo", params: {} } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posted.find((message) => message.id === "acct" && message.type === "chatgpt-relay-v2-result").result.data.accountId, "acct");
  assert.equal(JSON.stringify(posted).includes(TOKEN), false, "the access token is never posted to the app window");
  calls.length = 0;
  listener({ origin: ORIGIN, source: popup, data: { type: "chatgpt-relay-v2-request", id: "unsupported", op: "unsupported", params: {} } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(posted.at(-1).id, "unsupported");
  assert.equal(posted.at(-1).result.ok, false);
  assert.deepEqual(calls, []);
  fakeWindow.__CHATGPT_MAINTENANCE_RELAY__?.stop?.();
});
