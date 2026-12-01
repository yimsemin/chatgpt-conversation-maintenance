import { withKind } from "./error-kinds.js";
import { localizedError } from "./i18n.js";

export function assert(condition, message, kind = null) {
  if (condition) return;
  const error = message?.key ? localizedError(message) : new Error(message);
  throw kind ? withKind(error, kind) : error;
}
