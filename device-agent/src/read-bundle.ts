import { parseReadTasks, type ReadTask } from "./read-bundle-input.js";
import { DEFAULT_PERMISSION_RULES, permissionDecision } from "./permissions.js";
import { fingerprint } from "./context.js";
import { err } from "./guard.js";
import type { ToolContext } from "./tools.js";
import { createToolScheduler } from "./scheduler.js";

// Share a separate queue across all bundles. Parent calls already occupy agent slots.
const gitReads = createToolScheduler(3);
type Execute = (tool: string, args: Record<string,unknown>, scope: ToolContext) => Promise<unknown>;
type Item = {index: number; tool: ReadTask["tool"]} &
  ({ok:true; result:unknown} | {ok:false; error:{code:string}; result?:unknown});

export async function runReadBundle(input:unknown, ctx:ToolContext, execute:Execute) {
  const tasks = parseReadTasks(input);
  const mode = ctx.localPermissionMode ?? ctx.permissionMode ?? "ask";
  const system = mode === "system-bypass" && ctx.permissionMode === "system-bypass" &&
    ctx.scopes?.includes("system-read");
  if (!ctx.scopes?.includes("read") && !system) throw err("FORBIDDEN","Read grant required");
  // Never grant access to secret files or the local-only profile through a bundle.
  const child: ToolContext = { permissionMode: ctx.permissionMode,
    scopes: system ? ["read","system-read"] : ["read"] };
  // Finish the normal local approvals for every target before performing any read.
  for (const {tool,...args} of tasks) {
    const decision = permissionDecision(mode, ctx.permissionRules ?? DEFAULT_PERMISSION_RULES, tool);
    if (decision.category !== "read" || decision.action === "deny")
      throw err("PERMISSION_DENIED","Read denied");
    if (decision.action === "ask" && !(await ctx.confirmTool?.(tool,args,decision.reason)))
      throw err("PERMISSION_REQUIRED","Local approval required");
  }
  const deadline = Date.now() + 8000;
  const classification = tasks.find(t => t.tool === "classify_document");
  const shared = classification && tasks.some(t => t.tool === "read_file" && t.path === classification.path)
    ? {} : undefined;
  async function read(task: ReadTask, index: number): Promise<Item> {
    const {tool,...args} = task;
    try {
      if (Date.now() >= deadline) throw err("TIMEOUT","Bundle time budget exhausted");
      // Only derived cache identity passes to a confirmed search. Never spread
      // parent scopes, elevated grants, caller arguments or callbacks into child.
      const search = tool === "search_file_contents" && (ctx.adaptiveSearch || ctx.searchMisses) && ctx.focusOwner
        ? { ...child, adaptiveSearch: ctx.adaptiveSearch, searchMisses: ctx.searchMisses, deviceId: ctx.deviceId,
            focusOwner: fingerprint(["bundle",ctx.focusOwner,mode,ctx.permissionRules,ctx.scopes,ctx.searchPlatform]), focusSession: ctx.focusSession,
            searchPlatform: ctx.searchPlatform }
        : child;
      const scope = tool === "get_environment" ? {...child, deviceId:ctx.deviceId, name:ctx.name}
        : tool === "health_check" ? {...child, connection:ctx.connection}
        : tool === "classify_document" || tool === "read_file"
          ? {...child, bundleDeadline:deadline, bundleDocument:task.path === classification?.path ? shared : undefined}
          : task.cwd || tool === "parser_status" ? {...child, bundleDeadline:deadline} : search;
      const result = await execute(tool,args,scope);
      if (scope.bundleDeadline && Date.now() >= scope.bundleDeadline)
        throw err("TIMEOUT","Bundle time budget exhausted");
      if (Buffer.byteLength(JSON.stringify(result),"utf8") > 12 * 1024)
        throw err("TOO_LARGE","Use a smaller window");
      if (tool === "health_check" && (result as {ok:boolean}).ok === false)
        return {index,tool,ok:false,error:{code:"UNHEALTHY"},result};
      return {index,tool,ok:true,result};
    } catch (e) {
      const code = (e as {code?:string})?.code;
      return {index,tool,ok:false,error:{code: code && /^[A-Z_]{1,40}$/.test(code) ? code : "ERROR"}};
    }
  }
  const schedule = (task: ReadTask,index: number) => task.cwd
    ? gitReads.schedule([], () => read(task,index)) : read(task,index);
  // Only pure Git requests fan out. Preserve input order and avoid parallel scans or OCR.
  const results: Item[] = [];
  if (tasks.every(t => t.cwd)) results.push(...await Promise.all(tasks.map(schedule)));
  else for (const [i,task] of tasks.entries()) results.push(await schedule(task,i));
  const succeeded = results.filter(r=>r.ok).length;
  return {ok:succeeded>0, partial:succeeded>0 && succeeded<tasks.length, succeeded, results};
}
