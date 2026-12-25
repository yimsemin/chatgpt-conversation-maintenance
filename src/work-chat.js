// Work 대화(ChatGPT 작업 모드) 구분과 따로 모을 프로젝트 이름. 화면과 서버가 함께 쓴다.
// Work 대화가 있는 프로젝트는 전용 메모리로 바꿀 수 없어, 이름 끝에 (work)를 붙인 프로젝트로 나눠 모은다.
const WORK_ORIGINS = new Set(["tpp", "flora"]);
const SUFFIX = "(work)";

export const isWorkOrigin = (origin) => WORK_ORIGINS.has(origin);

export const workProjectName = (project) => (project.endsWith(SUFFIX) ? project : `${project}${SUFFIX}`);

// Work 대화 골라내기 범위의 후보: Work 대화이고 아직 따로 모은 프로젝트에 있지 않은 대화.
export const needsWorkMove = (item) => item.isWork === true && workProjectName(item.projectName) !== item.projectName;

// 골라낸 Work 대화를 모두 따로 모으는 제안. 판단할 것이 없어 AI 에이전트 없이 앱이 만들고, 승인은 다른 제안과 같이 검토 화면에서 한다.
export function workProposal(inventory, inventoryDigest, rationale) {
  return {
    version: 1, kind: "classification-proposals", inventoryDigest,
    scope: { candidateCount: inventory.conversations.length },
    items: inventory.conversations.map((item) => ({
      conversationId: item.conversationId, currentTitle: item.title, projectName: item.projectName, reasons: item.reasons,
      suggestedDecision: "keep", suggestedNewTitle: null, confidence: "high", rationale,
      suggestedProjectAction: "manual-move", suggestedProjectName: workProjectName(item.projectName), projectRationale: rationale,
    })),
  };
}
