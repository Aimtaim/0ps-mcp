// Shared wire contract. Keep the gateway and device copies identical so
// either package can be built independently. Validate both ends.
export const BUNDLE_TOOLS = ["list_directory", "get_file_info", "read_file", "search_files", "search_file_contents",
  "git_status", "git_diff", "git_log", "health_check", "get_environment", "get_system_resources",
  "parser_status", "classify_document"] as const;
type Name = typeof BUNDLE_TOOLS[number];
export type ReadTask = { tool: Name; path?: string; cwd?: string; stat?: true; staged?: boolean; offset?: number; limit?: number;
  pattern?: string; query?: string; extensions?: string[]; focus?: string[] };
function invalid(): never {
  throw Object.assign(new Error("Invalid read_bundle. Use 2–5 independent reads. Files need path, Git needs cwd and git_diff needs stat:true."), {code:"BAD_ARGS"});
}
function text(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length <= max && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v);
}
export function parseReadTasks(tasks: unknown): ReadTask[] {
  if (!Array.isArray(tasks) || tasks.length < 2 || tasks.length > 5) invalid();
  let scans = 0, classifications = 0;
  const singletons = new Set<Name>();
  return Array.from(tasks, (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    const v = value as Record<string,unknown>;
    const tool = v.tool as Name;
    if (!Object.hasOwn(v,"tool") || !BUNDLE_TOOLS.includes(tool)) invalid();
    const task: ReadTask = {tool};
    function checked() {
      // Reject nested tasks, overrides and scope fields.
      if (Object.keys(v).some(k => !Object.hasOwn(task,k))) invalid();
      return task;
    }
    const git = tool === "git_status" || tool === "git_diff" || tool === "git_log";
    if (git || tool === "health_check" || tool === "get_environment" ||
        tool === "get_system_resources" || tool === "parser_status") {
      if (singletons.has(tool)) invalid();
      singletons.add(tool);
      if (!git) return checked();
      if (!Object.hasOwn(v,"cwd") || !text(v.cwd,1024)) invalid();
      task.cwd = v.cwd;
      if (tool === "git_diff") {
        if (!Object.hasOwn(v,"stat") || v.stat !== true) invalid();
        task.stat = true;
        if (Object.hasOwn(v,"staged")) {
          if (typeof v.staged !== "boolean") invalid();
          task.staged = v.staged;
        }
      }
      const log = tool === "git_log";
      const n = Object.hasOwn(v,"limit") ? v.limit : log ? 3 : 4000;
      if (typeof n !== "number" || !Number.isSafeInteger(n) ||
          n < (log ? 1 : 1000) || n > (log ? 10 : 8000)) invalid();
      task.limit = n;
      return checked();
    }
    if (!Object.hasOwn(v,"path") || !text(v.path,1024)) invalid();
    task.path = v.path;
    if (tool === "classify_document") {
      if (++classifications > 1) invalid();
      return checked();
    }
    if (tool === "search_files" || tool === "search_file_contents") {
      if (++scans > 1) invalid();
      const key = tool === "search_files" ? "pattern" : "query";
      const q = v[key];
      if (!Object.hasOwn(v,key) || !text(q,256)) invalid();
      task[key] = q;
      if (Object.hasOwn(v, "focus")) {
        const terms = v.focus;
        if (!Array.isArray(terms) || !terms.length || terms.length > 8 ||
            !Array.from(terms).every(t => text(t, 64)) ||
            (tool === "search_file_contents" && q.toLowerCase().length > 96)) invalid();
        task.focus = [...terms];
      }
      if (Object.hasOwn(v,"extensions")) {
        const a = v.extensions;
        if (!Array.isArray(a) || !a.length || a.length > 12 ||
            !a.every(x => typeof x === "string" && /^\.?[a-zA-Z0-9_-]{1,16}$/.test(x))) invalid();
        task.extensions = [...a];
      }
    }
    if (tool !== "get_file_info") {
      for (const k of ["offset","limit"] as const) {
        if (!Object.hasOwn(v,k)) continue;
        const n = v[k];
        const max = k === "offset" ? 100_000 : tool === "read_file" ? 100 : 20;
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n < (k === "offset" ? 0 : 1) || n > max) invalid();
        task[k] = n;
      }
      task.limit ??= tool === "read_file" ? 40 : 10;
    }
    return checked();
  });
}
