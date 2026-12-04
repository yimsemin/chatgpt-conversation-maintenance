import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analysisChanges, analysisCounts, mergeAnalysis, packAnalysis, unpackAnalysis } from "./analysis-dataset.js";
import { analysisMessages } from "./analysis-messages.js";
import { collectAnalysisRuns } from "./analysis-runs.js";
import { resolveDataDir } from "./data-dir.js";
import { writeFileAtomic } from "./fs-json.js";
import { formatMessage } from "./i18n.js";

function analyze({ command, source, apply, dataDir, print }) {
  const folder = join(dataDir, "analysis");
  const destination = join(folder, "dataset.zip");
  const lock = join(folder, ".import-lock");
  const incoming = source ? unpackAnalysis(resolve(source)) : null;
  try {
    if (!lstatSync(folder).isDirectory()) throw Object.assign(new Error(), { code: "ANALYSIS_FOLDER" });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (apply) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    try {
      mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      throw Object.assign(error, { code: "ANALYSIS_BUSY" });
    }
  }
  try {
    let saved = { conversations: [], activity: [] };
    let hasSaved = false;
    try {
      saved = unpackAnalysis(destination);
      hasSaved = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const local = mergeAnalysis(saved, collectAnalysisRuns(dataDir));
    if (command === "export") {
      const stamp = new Date().toISOString().slice(0, 10);
      const path = join(folder, `export-${stamp}-${randomUUID()}.zip`);
      writeFileAtomic(path, packAnalysis(local), { flush: true });
      print("exported", { path });
      print("totals", analysisCounts(local));
      return;
    }

    const combined = mergeAnalysis(local, incoming);
    const bytes = packAnalysis(combined);
    if (apply) {
      if (hasSaved && readFileSync(destination).equals(bytes)) print("unchanged", { path: destination });
      else {
        writeFileAtomic(destination, bytes, { flush: true });
        print("imported", { path: destination });
      }
    } else {
      print("preview");
    }
    print("additions", analysisChanges(local, incoming));
    print("totals", analysisCounts(combined));
    if (!apply) print("applyHint");
  } finally {
    if (apply) rmdirSync(lock);
  }
}

function main() {
  let locale = "ko";
  const message = (key, values) => formatMessage(analysisMessages[locale][key], key, values);
  const print = (key, values) => console.log(message(key, values));
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { "data-dir": { type: "string" }, locale: { type: "string" },
        apply: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
    if (values.locale === "en") locale = "en";
    if (values.help) { print("usage"); return; }
    const [command, source] = positionals;
    if ((values.locale && !["ko", "en"].includes(values.locale))
      || !(command === "export" && positionals.length === 1 && !values.apply
        || command === "import" && positionals.length === 2 && source)) {
      throw Object.assign(new Error(), { code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" });
    }
    const dataDir = resolveDataDir({ dataDir: values["data-dir"], create: false });
    analyze({ command, source, apply: values.apply, dataDir, print });
  } catch (error) {
    const code = error.code || error.name || "Error";
    const invalid = code.startsWith("ERR_PARSE_ARGS");
    const key = invalid ? "arguments" : Object.hasOwn(analysisMessages[locale], code) ? code : "fallback";
    console.error(message(key, { code }));
    if (invalid) print("usage");
    process.exitCode = 1;
  }
}

main();
