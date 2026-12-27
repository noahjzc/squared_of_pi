import fs from "node:fs";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import type Parser from "web-tree-sitter";
import { withParsedFile } from "./ast/parser.js";

export type WowMapFocus = "all" | "aggregates" | "sagas" | "server";

export interface WowMapOptions {
  /** Subdirectory relative to `cwd` (default: "."). */
  path?: string;
  /** Which sections to show: "all" | "aggregates" | "sagas" | "server" (default: "all"). */
  focus?: WowMapFocus;
  /** Case-insensitive aggregate name filter; shows matching aggregate(s) and all related cross-service sagas/processors. */
  aggregate?: string;
  /** Case-insensitive event name filter; traces producers, state sourcing, and cross-service consumers. */
  event?: string;
  /** Case-insensitive command name filter; traces saga dispatchers and aggregate command handlers. */
  command?: string;
  /** Maximum output character budget (default: 16000). */
  maxChars?: number;
}

export interface WowContextInfo {
  name: string;
  className: string;
  description?: string;
  file: string;
  line: number;
}

export interface WowCommandHandler {
  methodName: string;
  commandType: string;
  producedEvents: string[];
  line: number;
}

export interface WowSourcingHandler {
  eventType: string;
  line: number;
}

export interface WowRejection {
  name: string;
  line: number;
}

export interface WowAggregateInfo {
  name: string;
  file: string;
  line: number;
  stateClass?: string;
  stateFile?: string;
  commands: WowCommandHandler[];
  sourcing: WowSourcingHandler[];
  rejections: WowRejection[];
}

export type WowProcessorKind = "Saga" | "Projection" | "Reactor";

export interface WowProcessorHandler {
  trigger: "@OnEvent" | "@OnCommitted" | "@OnRejected" | "@OnSchedule";
  methodName: string;
  inputType: string;
  inputStateType?: string;
  dispatchedCommands: string[];
  line: number;
}

export interface WowProcessorInfo {
  name: string;
  kind: WowProcessorKind;
  file: string;
  line: number;
  handlers: WowProcessorHandler[];
}

export type WowServerComponentKind =
  | "RestController"
  | "HttpClient"
  | "CommandTransformer"
  | "Scheduler";

export interface WowServerEndpoint {
  label: string;
  methodName: string;
  line: number;
}

export interface WowServerComponent {
  name: string;
  kind: WowServerComponentKind;
  basePath?: string;
  file: string;
  line: number;
  entries: WowServerEndpoint[];
}

export interface WowMapResult {
  root: string;
  filesScanned: number;
  contexts: WowContextInfo[];
  aggregates: WowAggregateInfo[];
  processors: WowProcessorInfo[];
  serverComponents: WowServerComponent[];
  truncated: boolean;
  text: string;
}

const DEFAULT_MAX_CHARS = 16_000;
const MAX_FILE_BYTES = 512 * 1024;

const ALWAYS_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  ".gradle",
  "target",
  "dist",
  "generated",
  "test",
  "testFixtures",
  "code-coverage-report",
  ".idea",
  ".vscode",
  ".worktrees",
  ".pi-sessions",
  ".cache",
  "jobs",
  "full-migration",
  "full-migration-repo",
]);

const WOW_MARKER_RE =
  /@(?:BoundedContext|AggregateRoot|Saga|Projection|Reactor|OnCommand|OnSourcing|OnEvent|OnCommitted|OnRejected|OnSchedule|ErrorCode|RestController|CoApi|HttpExchange|Scheduled)\b|\bfun\s+(?:onCommand|onSourcing)\b|\bCommandTransformer\b/;

interface KotlinAnnotation {
  name: string;
  args: string;
  fullText: string;
}

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join("/");
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveSafeTarget(
  cwd: string,
  requestedPath?: string,
): { resolvedCwd: string; targetPath: string; displayRoot: string } {
  const resolvedCwd = fs.realpathSync(path.resolve(cwd));
  const rawRel = requestedPath?.trim() || ".";

  if (path.isAbsolute(rawRel)) {
    throw new Error(`Path must be relative to workspace root: "${rawRel}"`);
  }

  const candidate = path.resolve(resolvedCwd, rawRel);
  if (!isWithinRoot(resolvedCwd, candidate)) {
    throw new Error(`Path escapes workspace root: "${rawRel}"`);
  }

  if (!fs.existsSync(candidate)) {
    throw new Error(`Path does not exist: "${rawRel}"`);
  }

  const realTarget = fs.realpathSync(candidate);
  if (!isWithinRoot(resolvedCwd, realTarget)) {
    throw new Error(`Path symlink escapes workspace root: "${rawRel}"`);
  }

  const relFromCwd = toPosix(path.relative(resolvedCwd, realTarget));
  return {
    resolvedCwd,
    targetPath: realTarget,
    displayRoot: relFromCwd || ".",
  };
}

function loadGitignore(cwd: string): Ignore {
  const ig = ignore();
  const gitignorePath = path.join(cwd, ".gitignore");
  if (fs.existsSync(gitignorePath)) {
    try {
      ig.add(fs.readFileSync(gitignorePath, "utf8"));
    } catch {
      // ignore
    }
  }
  return ig;
}

function collectMainKotlinFiles(
  resolvedCwd: string,
  targetPath: string,
  ig: Ignore,
): string[] {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return targetPath.endsWith(".kt") ? [targetPath] : [];
  }

  const files: string[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      const relFromCwd = toPosix(path.relative(resolvedCwd, fullPath));

      if (entry.isDirectory()) {
        if (
          ALWAYS_IGNORED_DIRS.has(entry.name) ||
          entry.name.startsWith("full-migration")
        ) {
          continue;
        }
        if (relFromCwd.includes("/src/test") || relFromCwd.startsWith("src/test")) {
          continue;
        }
        if (relFromCwd && ig.ignores(`${relFromCwd}/`)) continue;
        walk(fullPath);
        continue;
      }

      if (!entry.isFile() || !entry.name.endsWith(".kt")) continue;
      if (relFromCwd && ig.ignores(relFromCwd)) continue;

      try {
        if (fs.statSync(fullPath).size > MAX_FILE_BYTES) continue;
      } catch {
        continue;
      }

      files.push(fullPath);
    }
  }

  walk(targetPath);
  return files;
}

function firstNamedChildOfType(
  node: Parser.SyntaxNode,
  types: readonly string[],
): Parser.SyntaxNode | null {
  for (const child of node.namedChildren) {
    if (types.includes(child.type)) return child;
  }
  return null;
}

function getAnnotations(node: Parser.SyntaxNode): KotlinAnnotation[] {
  const modifiers = firstNamedChildOfType(node, ["modifiers"]);
  if (!modifiers) return [];

  const result: KotlinAnnotation[] = [];
  for (const child of modifiers.namedChildren) {
    if (child.type !== "annotation") continue;
    const text = child.text.trim();
    // Handle @Foo, @Foo(...), @get:Foo(...), @me.ahoo.wow.api.annotation.Foo(...)
    const match = /^@(?:[a-z]+:)?([A-Za-z0-9_.]+)(?:\(([\s\S]*)\))?$/.exec(text);
    if (!match) continue;
    const qualifiedName = match[1]!;
    const simpleName = qualifiedName.split(".").pop() ?? qualifiedName;
    result.push({
      name: simpleName,
      args: match[2]?.trim() ?? "",
      fullText: text,
    });
  }
  return result;
}

function findAnnotation(
  annotations: readonly KotlinAnnotation[],
  name: string,
): KotlinAnnotation | undefined {
  return annotations.find((a) => a.name === name);
}

function extractClassRefs(text: string): string[] {
  const refs: string[] = [];
  const re = /([A-Z][A-Za-z0-9_]*)(?:\s*::\s*class)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = m[1]!;
    if (!refs.includes(name)) refs.push(name);
  }
  return refs;
}

function extractNamedStringArg(args: string, key: string): string | undefined {
  const strRe = new RegExp(`${key}\\s*=\\s*"([^"]*)"`);
  const sm = strRe.exec(args);
  if (sm) return sm[1];

  const identRe = new RegExp(`${key}\\s*=\\s*([A-Za-z0-9_.]+)`);
  const im = identRe.exec(args);
  if (im) return im[1];

  return undefined;
}

function stripNullableAndWhitespace(typeText: string): string {
  return typeText.replace(/\s+/g, " ").trim().replace(/\?$/, "").trim();
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "<" || ch === "(" || ch === "[") depth++;
    else if (ch === ">" || ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseGenericType(typeText: string): { base: string; args: string[] } {
  const clean = stripNullableAndWhitespace(typeText);
  const lt = clean.indexOf("<");
  const gt = clean.lastIndexOf(">");
  if (lt > 0 && gt > lt) {
    const rawBase = clean.slice(0, lt).trim();
    const base = rawBase.split(".").pop() ?? rawBase;
    const inner = clean.slice(lt + 1, gt);
    return { base, args: splitTopLevelCommas(inner) };
  }
  const base = clean.split(".").pop() ?? clean;
  return { base, args: [] };
}

function extractFunctionParams(
  fnNode: Parser.SyntaxNode,
): Array<{ name: string; type: string }> {
  const paramList = firstNamedChildOfType(fnNode, ["function_value_parameters"]);
  if (!paramList) return [];

  const params: Array<{ name: string; type: string }> = [];
  for (const child of paramList.namedChildren) {
    if (child.type !== "parameter") continue;
    const nameNode = firstNamedChildOfType(child, ["simple_identifier"]);
    const typeNode = firstNamedChildOfType(child, [
      "user_type",
      "nullable_type",
      "function_type",
    ]);
    if (nameNode && typeNode) {
      params.push({
        name: nameNode.text.trim(),
        type: stripNullableAndWhitespace(typeNode.text),
      });
    }
  }
  return params;
}

function extractFunctionReturnType(
  fnNode: Parser.SyntaxNode,
  source: string,
): string | null {
  const paramList = firstNamedChildOfType(fnNode, ["function_value_parameters"]);
  const body = firstNamedChildOfType(fnNode, ["function_body"]);
  if (!paramList) return null;

  const endIdx = body ? body.startIndex : fnNode.endIndex;
  const between = source.slice(paramList.endIndex, endIdx);
  const colonIdx = between.indexOf(":");
  if (colonIdx < 0) return null;

  const raw = between.slice(colonIdx + 1).replace(/=\s*$/, "").trim();
  return raw ? stripNullableAndWhitespace(raw) : null;
}

function extractPrimaryConstructorStateType(
  classNode: Parser.SyntaxNode,
): string | undefined {
  const ctor = firstNamedChildOfType(classNode, ["primary_constructor"]);
  if (!ctor) return undefined;
  const params = firstNamedChildOfType(ctor, ["class_parameters"]);
  if (!params) return undefined;

  for (const param of params.namedChildren) {
    if (param.type !== "class_parameter") continue;
    const typeNode = firstNamedChildOfType(param, ["user_type", "nullable_type"]);
    if (!typeNode) continue;
    const { base } = parseGenericType(typeNode.text);
    if (base.endsWith("State") || base.includes("State")) {
      return base;
    }
  }

  // Fallback to first class_parameter type if single-arg constructor
  const classParams = params.namedChildren.filter(
    (c) => c.type === "class_parameter",
  );
  if (classParams.length === 1) {
    const typeNode = firstNamedChildOfType(classParams[0]!, [
      "user_type",
      "nullable_type",
    ]);
    if (typeNode) {
      return parseGenericType(typeNode.text).base;
    }
  }
  return undefined;
}

const WRAPPERS = new Set([
  "Mono",
  "Flux",
  "List",
  "MutableList",
  "Set",
  "Collection",
  "Iterable",
  "Publisher",
  "Array",
  "Sequence",
]);

function unwrapReturnTypes(returnType: string | null): string[] {
  if (!returnType) return [];
  const { base, args } = parseGenericType(returnType);
  if (WRAPPERS.has(base) && args.length > 0) {
    return unwrapReturnTypes(args[0]!);
  }
  if (base === "CommandRequest" && args.length > 0) {
    const inner = parseGenericType(args[0]!).base;
    return inner && inner !== "*" && inner !== "Any" ? [inner] : [];
  }
  if (
    !base ||
    base === "Unit" ||
    base === "Void" ||
    base === "Any" ||
    base === "*"
  ) {
    return [];
  }
  return [base];
}

function extractCommandParamType(
  params: Array<{ name: string; type: string }>,
): string {
  for (const p of params) {
    const { base, args } = parseGenericType(p.type);
    if (base === "Command" && args.length > 0) {
      return parseGenericType(args[0]!).base;
    }
  }
  const first = params[0];
  if (!first) return "(none)";
  return parseGenericType(first.type).base;
}

function extractEventParamType(
  params: Array<{ name: string; type: string }>,
): { eventType: string; stateType?: string } {
  for (const p of params) {
    const { base, args } = parseGenericType(p.type);
    if (base === "StateTypedEvent" && args.length >= 2) {
      return {
        stateType: parseGenericType(args[0]!).base,
        eventType: parseGenericType(args[1]!).base,
      };
    }
    if (
      (base === "DomainEvent" ||
        base === "CommandReceipt" ||
        base === "CommandRejected" ||
        base === "CommandResult") &&
      args.length >= 1
    ) {
      return { eventType: parseGenericType(args[0]!).base };
    }
    if (base === "StateEvent" && args.length >= 1) {
      return {
        stateType: parseGenericType(args[0]!).base,
        eventType: `StateEvent<${parseGenericType(args[0]!).base}>`,
      };
    }
  }
  const first = params[0];
  if (!first) return { eventType: "(none)" };
  return { eventType: parseGenericType(first.type).base };
}

function extractCommandRequestCalls(bodyText: string): string[] {
  const cmds: string[] = [];
  const re = /CommandRequest\.of\s*\(\s*([A-Z][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyText)) !== null) {
    const name = m[1]!;
    if (!cmds.includes(name)) cmds.push(name);
  }
  return cmds;
}

function collectErrorCodes(
  bodyNode: Parser.SyntaxNode | null,
  out: WowRejection[],
): void {
  if (!bodyNode) return;
  for (const member of bodyNode.namedChildren) {
    if (member.type === "property_declaration") {
      const anns = getAnnotations(member);
      if (findAnnotation(anns, "ErrorCode")) {
        const varDecl = firstNamedChildOfType(member, ["variable_declaration"]);
        const ident = varDecl
          ? firstNamedChildOfType(varDecl, ["simple_identifier"])
          : firstNamedChildOfType(member, ["simple_identifier"]);
        if (ident) {
          out.push({
            name: ident.text.trim(),
            line: member.startPosition.row + 1,
          });
        }
      }
    } else if (
      member.type === "object_declaration" ||
      member.type === "companion_object" ||
      member.type === "class_declaration"
    ) {
      const nestedBody = firstNamedChildOfType(member, ["class_body"]);
      collectErrorCodes(nestedBody, out);
    }
  }
}

function extractSourcingFromBody(
  bodyNode: Parser.SyntaxNode | null,
): WowSourcingHandler[] {
  if (!bodyNode) return [];
  const sourcing: WowSourcingHandler[] = [];

  for (const member of bodyNode.namedChildren) {
    if (member.type !== "function_declaration") continue;
    const anns = getAnnotations(member);
    const nameNode = firstNamedChildOfType(member, ["simple_identifier"]);
    const methodName = nameNode?.text ?? "";
    const isSourcing =
      Boolean(findAnnotation(anns, "OnSourcing")) || methodName === "onSourcing";
    if (!isSourcing) continue;

    const params = extractFunctionParams(member);
    const { eventType } = extractEventParamType(params);
    sourcing.push({
      eventType,
      line: member.startPosition.row + 1,
    });
  }
  return sourcing;
}

function extractProcessorHandlers(
  bodyNode: Parser.SyntaxNode | null,
  source: string,
): WowProcessorHandler[] {
  if (!bodyNode) return [];
  const handlers: WowProcessorHandler[] = [];

  for (const member of bodyNode.namedChildren) {
    if (member.type !== "function_declaration") continue;
    const anns = getAnnotations(member);
    const nameNode = firstNamedChildOfType(member, ["simple_identifier"]);
    const methodName = nameNode?.text ?? "handler";

    let trigger: WowProcessorHandler["trigger"] | null = null;
    if (findAnnotation(anns, "OnEvent")) trigger = "@OnEvent";
    else if (findAnnotation(anns, "OnCommitted")) trigger = "@OnCommitted";
    else if (findAnnotation(anns, "OnRejected")) trigger = "@OnRejected";
    else if (findAnnotation(anns, "OnSchedule")) trigger = "@OnSchedule";
    if (!trigger) continue;

    const params = extractFunctionParams(member);
    const { eventType, stateType } =
      trigger === "@OnSchedule"
        ? { eventType: "(schedule)", stateType: undefined }
        : extractEventParamType(params);

    const sendsAnn = findAnnotation(anns, "Sends");
    let dispatchedCommands = sendsAnn ? extractClassRefs(sendsAnn.args) : [];

    if (dispatchedCommands.length === 0) {
      const ret = extractFunctionReturnType(member, source);
      dispatchedCommands = unwrapReturnTypes(ret);
    }
    if (dispatchedCommands.length === 0) {
      const body = firstNamedChildOfType(member, ["function_body"]);
      if (body) {
        dispatchedCommands = extractCommandRequestCalls(body.text);
      }
    }

    handlers.push({
      trigger,
      methodName,
      inputType: eventType,
      ...(stateType ? { inputStateType: stateType } : {}),
      dispatchedCommands,
      line: member.startPosition.row + 1,
    });
  }

  return handlers;
}

function extractFirstStringArg(args: string): string | undefined {
  const m = /"([^"]*)"/.exec(args);
  return m ? m[1] : undefined;
}

const HTTP_MAPPING_VERBS: Record<string, string> = {
  GetMapping: "GET",
  PostMapping: "POST",
  PutMapping: "PUT",
  DeleteMapping: "DELETE",
  PatchMapping: "PATCH",
  RequestMapping: "REQUEST",
  GetExchange: "GET",
  PostExchange: "POST",
  PutExchange: "PUT",
  DeleteExchange: "DELETE",
  PatchExchange: "PATCH",
  HttpExchange: "HTTP",
};

function hasSuperType(
  classNode: Parser.SyntaxNode,
  superTypeName: string,
): boolean {
  const re = new RegExp(`\\b${superTypeName}\\b`);
  for (const child of classNode.namedChildren) {
    if (
      child.type === "delegation_specifier" ||
      child.type === "delegation_specifiers"
    ) {
      if (re.test(child.text)) return true;
    }
  }
  return false;
}

function extractHttpEndpoints(
  bodyNode: Parser.SyntaxNode | null,
): WowServerEndpoint[] {
  if (!bodyNode) return [];
  const endpoints: WowServerEndpoint[] = [];

  for (const member of bodyNode.namedChildren) {
    if (member.type !== "function_declaration") continue;
    const anns = getAnnotations(member);
    const nameNode = firstNamedChildOfType(member, ["simple_identifier"]);
    const methodName = nameNode?.text ?? "endpoint";

    for (const ann of anns) {
      const verb = HTTP_MAPPING_VERBS[ann.name];
      if (!verb) continue;
      const route =
        extractNamedStringArg(ann.args, "value") ??
        extractNamedStringArg(ann.args, "path") ??
        extractNamedStringArg(ann.args, "url") ??
        extractFirstStringArg(ann.args) ??
        "";
      endpoints.push({
        label: route ? `${verb} ${route}` : verb,
        methodName,
        line: member.startPosition.row + 1,
      });
      break;
    }
  }

  return endpoints;
}

function extractScheduledEntries(
  bodyNode: Parser.SyntaxNode | null,
): WowServerEndpoint[] {
  if (!bodyNode) return [];
  const entries: WowServerEndpoint[] = [];

  for (const member of bodyNode.namedChildren) {
    if (member.type !== "function_declaration") continue;
    const anns = getAnnotations(member);
    const sched = findAnnotation(anns, "Scheduled");
    if (!sched) continue;
    const nameNode = firstNamedChildOfType(member, ["simple_identifier"]);
    const methodName = nameNode?.text ?? "scheduled";
    const cron =
      extractNamedStringArg(sched.args, "cron") ??
      extractNamedStringArg(sched.args, "fixedDelay") ??
      extractNamedStringArg(sched.args, "fixedRate");
    entries.push({
      label: cron ? `@Scheduled(${cron})` : "@Scheduled",
      methodName,
      line: member.startPosition.row + 1,
    });
  }

  return entries;
}

function extractCommandTransformerBeans(
  bodyNode: Parser.SyntaxNode | null,
  source: string,
): WowServerEndpoint[] {
  if (!bodyNode) return [];
  const entries: WowServerEndpoint[] = [];

  for (const member of bodyNode.namedChildren) {
    if (member.type !== "function_declaration") continue;
    const ret = extractFunctionReturnType(member, source);
    if (!ret || !/\bCommandTransformer\b/.test(ret)) continue;
    const anns = getAnnotations(member);
    if (!findAnnotation(anns, "Bean")) continue;
    const nameNode = firstNamedChildOfType(member, ["simple_identifier"]);
    const methodName = nameNode?.text ?? "transformer";
    entries.push({
      label: "CommandTransformer",
      methodName,
      line: member.startPosition.row + 1,
    });
  }

  return entries;
}

function analyzeKotlinTree(
  tree: Parser.Tree,
  source: string,
  relFile: string,
  contexts: WowContextInfo[],
  aggregates: WowAggregateInfo[],
  statesByName: Map<string, { file: string; sourcing: WowSourcingHandler[] }>,
  processors: WowProcessorInfo[],
  serverComponents: WowServerComponent[],
): void {
  const root = tree.rootNode;

  for (const child of root.namedChildren) {
    if (
      child.type !== "class_declaration" &&
      child.type !== "object_declaration"
    ) {
      continue;
    }

    const anns = getAnnotations(child);
    const nameNode = firstNamedChildOfType(child, [
      "type_identifier",
      "simple_identifier",
    ]);
    if (!nameNode) continue;
    const className = nameNode.text.trim();
    const line = child.startPosition.row + 1;
    const body = firstNamedChildOfType(child, ["class_body"]);

    const bcAnn = findAnnotation(anns, "BoundedContext");
    if (bcAnn) {
      const ctxName =
        extractNamedStringArg(bcAnn.args, "name") ?? className;
      const description = extractNamedStringArg(bcAnn.args, "description");
      contexts.push({
        name: ctxName,
        className,
        ...(description ? { description } : {}),
        file: relFile,
        line,
      });
    }

    if (findAnnotation(anns, "AggregateRoot")) {
      const stateClass = extractPrimaryConstructorStateType(child);
      const commands: WowCommandHandler[] = [];
      const rejections: WowRejection[] = [];
      const selfSourcing = extractSourcingFromBody(body);

      if (body) {
        for (const member of body.namedChildren) {
          if (member.type !== "function_declaration") continue;
          const mAnns = getAnnotations(member);
          const mNameNode = firstNamedChildOfType(member, ["simple_identifier"]);
          const methodName = mNameNode?.text ?? "onCommand";
          const onCmdAnn = findAnnotation(mAnns, "OnCommand");
          const isCmd = Boolean(onCmdAnn) || methodName === "onCommand";
          if (!isCmd) continue;

          const params = extractFunctionParams(member);
          const commandType = extractCommandParamType(params);

          let producedEvents = onCmdAnn ? extractClassRefs(onCmdAnn.args) : [];
          if (producedEvents.length === 0) {
            const ret = extractFunctionReturnType(member, source);
            producedEvents = unwrapReturnTypes(ret);
          }

          commands.push({
            methodName,
            commandType,
            producedEvents,
            line: member.startPosition.row + 1,
          });
        }
        collectErrorCodes(body, rejections);
      }

      aggregates.push({
        name: className,
        file: relFile,
        line,
        ...(stateClass ? { stateClass } : {}),
        commands,
        sourcing: selfSourcing,
        rejections,
      });
      continue;
    }

    let processorKind: WowProcessorKind | null = null;
    if (findAnnotation(anns, "Saga")) processorKind = "Saga";
    else if (findAnnotation(anns, "Projection")) processorKind = "Projection";
    else if (findAnnotation(anns, "Reactor")) processorKind = "Reactor";

    if (processorKind) {
      const handlers = extractProcessorHandlers(body, source);
      processors.push({
        name: className,
        kind: processorKind,
        file: relFile,
        line,
        handlers,
      });
      continue;
    }

    // Server-layer components
    if (findAnnotation(anns, "RestController")) {
      const reqMap = findAnnotation(anns, "RequestMapping");
      const basePath = reqMap
        ? (extractNamedStringArg(reqMap.args, "value") ??
          extractNamedStringArg(reqMap.args, "path") ??
          extractFirstStringArg(reqMap.args))
        : undefined;
      serverComponents.push({
        name: className,
        kind: "RestController",
        ...(basePath ? { basePath } : {}),
        file: relFile,
        line,
        entries: extractHttpEndpoints(body),
      });
      continue;
    }

    const coApiAnn = findAnnotation(anns, "CoApi");
    const httpExAnn = findAnnotation(anns, "HttpExchange");
    if (coApiAnn || httpExAnn) {
      const basePath =
        (coApiAnn &&
          (extractNamedStringArg(coApiAnn.args, "baseUrl") ??
            extractNamedStringArg(coApiAnn.args, "serviceId") ??
            extractFirstStringArg(coApiAnn.args))) ||
        (httpExAnn &&
          (extractNamedStringArg(httpExAnn.args, "url") ??
            extractFirstStringArg(httpExAnn.args))) ||
        undefined;
      serverComponents.push({
        name: className,
        kind: "HttpClient",
        ...(basePath ? { basePath } : {}),
        file: relFile,
        line,
        entries: extractHttpEndpoints(body),
      });
      continue;
    }

    const isDirectTransformer = hasSuperType(child, "CommandTransformer");
    const transformerBeans = extractCommandTransformerBeans(body, source);
    if (isDirectTransformer || transformerBeans.length > 0) {
      serverComponents.push({
        name: className,
        kind: "CommandTransformer",
        file: relFile,
        line,
        entries: transformerBeans,
      });
    }

    const scheduledEntries = extractScheduledEntries(body);
    if (scheduledEntries.length > 0) {
      serverComponents.push({
        name: className,
        kind: "Scheduler",
        file: relFile,
        line,
        entries: scheduledEntries,
      });
    }

    // State class (non-AggregateRoot class containing @OnSourcing / onSourcing)
    const sourcing = extractSourcingFromBody(body);
    if (sourcing.length > 0) {
      statesByName.set(className, { file: relFile, sourcing });
    }
  }
}

function formatAggregateBlock(agg: WowAggregateInfo): string {
  const lines: string[] = [];
  const stateLabel = agg.stateClass ? ` (state: ${agg.stateClass})` : "";
  lines.push(`### ${agg.name}${stateLabel} [${agg.file}:L${agg.line}]`);

  if (agg.commands.length > 0) {
    lines.push("Commands:");
    for (const cmd of agg.commands) {
      const evStr =
        cmd.producedEvents.length > 0 ? cmd.producedEvents.join(" | ") : "?";
      lines.push(`  - ${cmd.commandType} -> ${evStr} (L${cmd.line})`);
    }
  }

  if (agg.sourcing.length > 0) {
    const srcHeader = agg.stateFile
      ? `State Sourcing [${agg.stateFile}]:`
      : "State Sourcing:";
    const items = agg.sourcing.map((s) => `${s.eventType} (L${s.line})`);
    lines.push(`${srcHeader} ${items.join(", ")}`);
  }

  if (agg.rejections.length > 0) {
    const items = agg.rejections.map((r) => `${r.name} (L${r.line})`);
    lines.push(`Rejections: ${items.join(", ")}`);
  }

  return lines.join("\n");
}

function formatProcessorBlock(proc: WowProcessorInfo): string {
  const lines: string[] = [];
  lines.push(`### [${proc.kind}] ${proc.name} [${proc.file}:L${proc.line}]`);
  if (proc.handlers.length === 0) {
    lines.push("  (no @OnEvent/@OnCommitted/@OnRejected/@OnSchedule handlers)");
  } else {
    for (const h of proc.handlers) {
      const stateHint = h.inputStateType ? `[${h.inputStateType}] ` : "";
      const cmds =
        h.dispatchedCommands.length > 0
          ? ` -> [${h.dispatchedCommands.join(", ")}]`
          : "";
      lines.push(
        `  - ${h.trigger} ${stateHint}${h.inputType}${cmds} (L${h.line})`,
      );
    }
  }
  return lines.join("\n");
}

function formatServerComponentBlock(comp: WowServerComponent): string {
  const lines: string[] = [];
  const baseHint = comp.basePath ? ` (${comp.basePath})` : "";
  lines.push(`### [${comp.kind}] ${comp.name}${baseHint} [${comp.file}:L${comp.line}]`);
  if (comp.entries.length > 0) {
    for (const e of comp.entries) {
      lines.push(`  - ${e.label} -> ${e.methodName} (L${e.line})`);
    }
  }
  return lines.join("\n");
}

function topServiceSegment(relFile: string): string {
  return relFile.split("/")[0] ?? "";
}

const SINGLE_SERVICE_MODULES = new Set([
  "domain",
  "server",
  "api",
  "src",
  "client",
]);

function filterContextsForMatchedFiles(
  contexts: readonly WowContextInfo[],
  matchedFiles: readonly string[],
): WowContextInfo[] {
  if (contexts.length === 0) return [];
  const matchedTopDirs = new Set(matchedFiles.map(topServiceSegment));
  return contexts.filter((ctx) => {
    const seg = topServiceSegment(ctx.file);
    return SINGLE_SERVICE_MODULES.has(seg) || matchedTopDirs.has(seg);
  });
}

function formatEventTrace(
  eventFilter: string,
  aggregates: readonly WowAggregateInfo[],
  processors: readonly WowProcessorInfo[],
): {
  blocks: string[];
  matchedAggs: WowAggregateInfo[];
  matchedProcs: WowProcessorInfo[];
} {
  const matches = (name: string) => name.toLowerCase().includes(eventFilter);
  const producerLines: string[] = [];
  const sourcingLines: string[] = [];
  const consumerLines: string[] = [];
  const matchedAggSet = new Set<WowAggregateInfo>();
  const matchedProcSet = new Set<WowProcessorInfo>();

  for (const agg of aggregates) {
    for (const cmd of agg.commands) {
      const hitEvents = cmd.producedEvents.filter(matches);
      if (hitEvents.length > 0) {
        matchedAggSet.add(agg);
        producerLines.push(
          `- [${agg.name}] ${cmd.commandType} -> ${cmd.producedEvents.join(" | ")} [${agg.file}:L${cmd.line}]`,
        );
      }
    }
    for (const src of agg.sourcing) {
      if (matches(src.eventType)) {
        matchedAggSet.add(agg);
        const targetFile = agg.stateFile ?? agg.file;
        const label = agg.stateClass ?? agg.name;
        sourcingLines.push(
          `- [${label}] ${src.eventType} [${targetFile}:L${src.line}]`,
        );
      }
    }
  }

  for (const proc of processors) {
    for (const h of proc.handlers) {
      if (matches(h.inputType)) {
        matchedProcSet.add(proc);
        const stateHint = h.inputStateType ? `[${h.inputStateType}] ` : "";
        const cmds =
          h.dispatchedCommands.length > 0
            ? ` -> [${h.dispatchedCommands.join(", ")}]`
            : "";
        consumerLines.push(
          `- [${proc.kind}] ${proc.name}: ${h.trigger} ${stateHint}${h.inputType}${cmds} [${proc.file}:L${h.line}]`,
        );
      }
    }
  }

  const blocks: string[] = [];
  if (producerLines.length > 0) {
    blocks.push(`## Producers (${producerLines.length})\n${producerLines.join("\n")}`);
  }
  if (sourcingLines.length > 0) {
    blocks.push(
      `## State Sourcing (${sourcingLines.length})\n${sourcingLines.join("\n")}`,
    );
  }
  if (consumerLines.length > 0) {
    blocks.push(
      `## Consumers — Cross-Service Sagas & Processors (${consumerLines.length})\n${consumerLines.join("\n")}`,
    );
  }
  if (blocks.length === 0) {
    blocks.push(`(no producers, state sourcing, or consumers matched event "${eventFilter}")`);
  }

  return {
    blocks,
    matchedAggs: Array.from(matchedAggSet),
    matchedProcs: Array.from(matchedProcSet),
  };
}

function formatCommandTrace(
  commandFilter: string,
  aggregates: readonly WowAggregateInfo[],
  processors: readonly WowProcessorInfo[],
): {
  blocks: string[];
  matchedAggs: WowAggregateInfo[];
  matchedProcs: WowProcessorInfo[];
} {
  const matches = (name: string) => name.toLowerCase().includes(commandFilter);
  const dispatcherLines: string[] = [];
  const handlerLines: string[] = [];
  const matchedAggSet = new Set<WowAggregateInfo>();
  const matchedProcSet = new Set<WowProcessorInfo>();

  for (const proc of processors) {
    for (const h of proc.handlers) {
      if (h.dispatchedCommands.some(matches)) {
        matchedProcSet.add(proc);
        const stateHint = h.inputStateType ? `[${h.inputStateType}] ` : "";
        dispatcherLines.push(
          `- [${proc.kind}] ${proc.name}: ${h.trigger} ${stateHint}${h.inputType} -> [${h.dispatchedCommands.join(", ")}] [${proc.file}:L${h.line}]`,
        );
      }
    }
  }

  for (const agg of aggregates) {
    for (const cmd of agg.commands) {
      if (matches(cmd.commandType)) {
        matchedAggSet.add(agg);
        const evStr =
          cmd.producedEvents.length > 0 ? cmd.producedEvents.join(" | ") : "?";
        handlerLines.push(
          `- [${agg.name}] ${cmd.commandType} -> ${evStr} [${agg.file}:L${cmd.line}]`,
        );
      }
    }
  }

  const blocks: string[] = [];
  if (dispatcherLines.length > 0) {
    blocks.push(
      `## Dispatchers — Sagas & Processors (${dispatcherLines.length})\n${dispatcherLines.join("\n")}`,
    );
  }
  if (handlerLines.length > 0) {
    blocks.push(
      `## Handlers — AggregateRoots (${handlerLines.length})\n${handlerLines.join("\n")}`,
    );
  }
  if (blocks.length === 0) {
    blocks.push(`(no dispatchers or handlers matched command "${commandFilter}")`);
  }

  return {
    blocks,
    matchedAggs: Array.from(matchedAggSet),
    matchedProcs: Array.from(matchedProcSet),
  };
}

export async function generateWowMap(
  cwd: string,
  options: WowMapOptions = {},
): Promise<WowMapResult> {
  const { resolvedCwd, targetPath, displayRoot } = resolveSafeTarget(
    cwd,
    options.path,
  );
  const focus: WowMapFocus = options.focus ?? "all";
  const aggregateFilter = options.aggregate?.trim().toLowerCase() || undefined;
  const eventFilter = options.event?.trim().toLowerCase() || undefined;
  const commandFilter = options.command?.trim().toLowerCase() || undefined;
  const maxChars = Math.max(1_000, options.maxChars ?? DEFAULT_MAX_CHARS);

  const ig = loadGitignore(resolvedCwd);
  const ktFiles = collectMainKotlinFiles(resolvedCwd, targetPath, ig);

  const contexts: WowContextInfo[] = [];
  const aggregates: WowAggregateInfo[] = [];
  const statesByName = new Map<
    string,
    { file: string; sourcing: WowSourcingHandler[] }
  >();
  const processors: WowProcessorInfo[] = [];
  const serverComponents: WowServerComponent[] = [];

  for (const filePath of ktFiles) {
    let source: string;
    try {
      source = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    if (!WOW_MARKER_RE.test(source)) continue;

    // Fast substring pre-filter when tracing a specific event or command without aggregate filter
    if (!aggregateFilter) {
      if (eventFilter && !commandFilter && !source.toLowerCase().includes(eventFilter)) {
        continue;
      }
      if (commandFilter && !eventFilter && !source.toLowerCase().includes(commandFilter)) {
        continue;
      }
    }

    const relFile = toPosix(path.relative(resolvedCwd, filePath));
    try {
      await withParsedFile(filePath, source, ({ tree }) => {
        analyzeKotlinTree(
          tree,
          source,
          relFile,
          contexts,
          aggregates,
          statesByName,
          processors,
          serverComponents,
        );
      });
    } catch {
      // skip unparseable file
    }
  }

  // Link external *State classes onto their matching @AggregateRoot
  for (const agg of aggregates) {
    const stateKey = agg.stateClass ?? `${agg.name}State`;
    const matchedState = statesByName.get(stateKey);
    if (matchedState) {
      agg.stateClass = stateKey;
      agg.stateFile = matchedState.file;
      if (agg.sourcing.length === 0) {
        agg.sourcing = matchedState.sourcing;
      }
    }
  }

  aggregates.sort((a, b) => a.name.localeCompare(b.name));
  processors.sort((a, b) => a.name.localeCompare(b.name));
  serverComponents.sort((a, b) =>
    a.kind !== b.kind
      ? a.kind.localeCompare(b.kind)
      : a.name.localeCompare(b.name),
  );

  // Dedicated event / command cross-service trace modes
  if (eventFilter || commandFilter) {
    const out: string[] = [];
    const modeLabel = eventFilter
      ? `event="${options.event?.trim()}"`
      : `command="${options.command?.trim()}"`;
    out.push(`# Wow V10 Trace (${modeLabel}): ${displayRoot}`);

    const trace = eventFilter
      ? formatEventTrace(eventFilter, aggregates, processors)
      : formatCommandTrace(commandFilter!, aggregates, processors);

    const matchedFiles = [
      ...trace.matchedAggs.map((a) => a.file),
      ...trace.matchedProcs.map((p) => p.file),
    ];
    const relevantContexts = filterContextsForMatchedFiles(
      contexts,
      matchedFiles,
    );
    for (const ctx of relevantContexts) {
      const desc = ctx.description ? ` — ${ctx.description}` : "";
      out.push(
        `Context: ${ctx.name} (${ctx.className})${desc} [${ctx.file}:L${ctx.line}]`,
      );
    }
    out.push(`Scanned ${ktFiles.length} main .kt files`);

    let charLen = out.join("\n").length;
    let truncated = false;
    const budget = maxChars - 120;

    for (const block of trace.blocks) {
      if (charLen + block.length + 2 > budget) {
        const remaining = Math.max(200, budget - charLen - 2);
        out.push("");
        out.push(block.slice(0, remaining));
        truncated = true;
        break;
      }
      out.push("");
      out.push(block);
      charLen += block.length + 2;
    }

    if (truncated) {
      out.push("");
      out.push(
        `... [truncated at ${maxChars} chars; narrow with path="<service>" or a more specific name]`,
      );
    }

    return {
      root: displayRoot,
      filesScanned: ktFiles.length,
      contexts: relevantContexts,
      aggregates: trace.matchedAggs,
      processors: trace.matchedProcs,
      serverComponents: [],
      truncated,
      text: out.join("\n"),
    };
  }

  let filteredAggs = aggregates;
  let filteredProcs = processors;
  let filteredServer = serverComponents;

  if (aggregateFilter) {
    filteredAggs = aggregates.filter(
      (a) =>
        a.name.toLowerCase().includes(aggregateFilter) ||
        (a.stateClass?.toLowerCase().includes(aggregateFilter) ?? false),
    );

    const relatedTokens = new Set<string>([aggregateFilter]);
    for (const agg of filteredAggs) {
      relatedTokens.add(agg.name.toLowerCase());
      if (agg.stateClass) relatedTokens.add(agg.stateClass.toLowerCase());
      for (const cmd of agg.commands) {
        relatedTokens.add(cmd.commandType.toLowerCase());
        for (const ev of cmd.producedEvents) {
          relatedTokens.add(ev.toLowerCase());
        }
      }
      for (const s of agg.sourcing) {
        relatedTokens.add(s.eventType.toLowerCase());
      }
    }

    filteredProcs = processors.filter((p) => {
      if (p.name.toLowerCase().includes(aggregateFilter)) return true;
      for (const h of p.handlers) {
        if (relatedTokens.has(h.inputType.toLowerCase())) return true;
        if (h.inputStateType && relatedTokens.has(h.inputStateType.toLowerCase())) {
          return true;
        }
        for (const cmd of h.dispatchedCommands) {
          if (relatedTokens.has(cmd.toLowerCase())) return true;
        }
      }
      return false;
    });

    filteredServer = serverComponents.filter(
      (c) =>
        c.name.toLowerCase().includes(aggregateFilter) ||
        (c.basePath?.toLowerCase().includes(aggregateFilter) ?? false) ||
        c.entries.some((e) => e.methodName.toLowerCase().includes(aggregateFilter)),
    );
  }

  const isFilteredMode = Boolean(aggregateFilter) || focus === "server";
  const matchedFilesForContexts = [
    ...(focus === "all" || focus === "aggregates"
      ? filteredAggs.map((a) => a.file)
      : []),
    ...(focus === "all" || focus === "sagas"
      ? filteredProcs.map((p) => p.file)
      : []),
    ...(focus === "all" || focus === "server"
      ? filteredServer.map((s) => s.file)
      : []),
  ];
  const visibleContexts = isFilteredMode
    ? filterContextsForMatchedFiles(contexts, matchedFilesForContexts)
    : contexts;

  const out: string[] = [];
  out.push(`# Wow V10 Domain Map: ${displayRoot}`);
  if (visibleContexts.length > 0) {
    for (const ctx of visibleContexts) {
      const desc = ctx.description ? ` — ${ctx.description}` : "";
      out.push(
        `Context: ${ctx.name} (${ctx.className})${desc} [${ctx.file}:L${ctx.line}]`,
      );
    }
  }
  out.push(
    `Summary: ${aggregates.length} aggregates, ${processors.length} sagas/processors, ${serverComponents.length} server components (scanned ${ktFiles.length} main .kt files)`,
  );

  let charLen = out.join("\n").length;
  let truncated = false;
  const footerReserve = 120;
  const budget = maxChars - footerReserve;

  const appendBlock = (block: string): boolean => {
    if (charLen + block.length + 2 > budget) {
      truncated = true;
      return false;
    }
    out.push("");
    out.push(block);
    charLen += block.length + 2;
    return true;
  };

  if (focus === "all" || focus === "aggregates") {
    if (filteredAggs.length > 0) {
      appendBlock(`## Aggregates (${filteredAggs.length}/${aggregates.length})`);
      for (const agg of filteredAggs) {
        if (!appendBlock(formatAggregateBlock(agg))) break;
      }
    }
  }

  if (!truncated && (focus === "all" || focus === "sagas")) {
    if (filteredProcs.length > 0) {
      appendBlock(
        `## Sagas & Processors (${filteredProcs.length}/${processors.length})`,
      );
      for (const proc of filteredProcs) {
        if (!appendBlock(formatProcessorBlock(proc))) break;
      }
    }
  }

  if (!truncated && (focus === "all" || focus === "server")) {
    if (filteredServer.length > 0) {
      appendBlock(
        `## Server Layer (${filteredServer.length}/${serverComponents.length})`,
      );
      for (const comp of filteredServer) {
        if (!appendBlock(formatServerComponentBlock(comp))) break;
      }
    }
  }

  if (
    aggregates.length === 0 &&
    processors.length === 0 &&
    serverComponents.length === 0 &&
    contexts.length === 0
  ) {
    out.push("");
    out.push(
      "(no Wow V10 @AggregateRoot / @Saga / @Projection / @Reactor / Server components found)",
    );
  }

  if (truncated) {
    out.push("");
    out.push(
      `... [truncated at ${maxChars} chars; narrow with aggregate="<name>", focus="aggregates"|"sagas"|"server", or path="..."]`,
    );
  }

  return {
    root: displayRoot,
    filesScanned: ktFiles.length,
    contexts: visibleContexts,
    aggregates: filteredAggs,
    processors: filteredProcs,
    serverComponents: filteredServer,
    truncated,
    text: out.join("\n"),
  };
}
