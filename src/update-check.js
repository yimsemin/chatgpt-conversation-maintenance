// 새 릴리스 확인: 앱을 켤 때 GitHub의 최신 Release 번호를 한 번 읽는다. 보내는 정보는 없고, 실패하면 알림 없이 넘어간다.
// 업데이트 자체는 앱이 하지 않는다. 화면이 에이전트에게 줄 요청문을 보여 준다.
import { APP_VERSION } from "./app-version.js";
import { CONFIG } from "./config.js";
import { updateCheckEnabled } from "./data-dir.js";
import { changelogForScreen } from "./release-notes.js";

let found = null;

const isNewer = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return (x[0] - y[0] || x[1] - y[1] || x[2] - y[2]) > 0;
};

// 지금 버전보다 높은 릴리스일 때만 { version, sections }. 형식이 다른 응답은 null.
function newerRelease(release) {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release?.tag_name || "")?.[1];
  if (!version || !isNewer(version, APP_VERSION)) return null;
  // Release 본문은 CHANGELOG.md 의 해당 절이므로 '업데이트 내역'과 같은 방식으로 읽는다.
  const date = String(release.published_at || "").slice(0, 10);
  return { version, sections: changelogForScreen(`## [${version}] - ${date}\n${release.body || ""}`) };
}

export async function checkForUpdate(appRoot) {
  const url = CONFIG.releaseUrl;
  if (!url || !updateCheckEnabled(appRoot)) return;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { Accept: "application/vnd.github+json" } });
    if (response.ok) found = newerRelease(await response.json());
  } catch {}
}

export const availableUpdate = () => found;
