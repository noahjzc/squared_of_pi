import type Parser from "web-tree-sitter";
import { type SupportedLanguage, withParsedFile } from "./parser.js";

export type SymbolKind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "object"
  | "struct"
  | "trait"
  | "impl"
  | "variable";

export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  signature: string;
  startLine: number;
  endLine: number;
  exported?: boolean;
  children?: CodeSymbol[];
}

const MAX_SIGNATURE_LEN = 120;

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncateSignature(text: string): string {
  const clean = collapseWhitespace(text);
  if (clean.length <= MAX_SIGNATURE_LEN) return clean;
  return `${clean.slice(0, MAX_SIGNATURE_LEN - 3).trimEnd()}...`;
}

/**
 * Extracts a compact single-line header signature from a declaration node by slicing
 * source text from `startIndex` up to the start of its body node (if present).
 */
function headerSignature(
  node: Parser.SyntaxNode,
  source: string,
  bodyNode?: Parser.SyntaxNode | null,
  prefix = "",
): string {
  let raw: string;
  if (bodyNode && bodyNode.startIndex > node.startIndex) {
    raw = source.slice(node.startIndex, bodyNode.startIndex);
    // Strip trailing ':' (Python) or '{' if included
    raw = raw.replace(/[:{]\s*$/, "");
  } else {
    const firstLine = source.slice(node.startIndex, node.endIndex).split("\n")[0] ?? "";
    raw = firstLine.replace(/[{;]\s*$/, "");
  }
  const combined = prefix ? `${prefix} ${raw}` : raw;
  return truncateSignature(combined);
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

function extractTsJsClassChildren(
  bodyNode: Parser.SyntaxNode | null,
  source: string,
): CodeSymbol[] {
  if (!bodyNode) return [];
  const children: CodeSymbol[] = [];

  for (const member of bodyNode.namedChildren) {
    if (
      member.type === "method_definition" ||
      member.type === "abstract_method_signature"
    ) {
      const nameNode = member.childForFieldName("name");
      if (!nameNode) continue;
      const body = member.childForFieldName("body");
      children.push({
        name: nameNode.text,
        kind: "method",
        signature: headerSignature(member, source, body),
        startLine: member.startPosition.row + 1,
        endLine: member.endPosition.row + 1,
      });
    } else if (
      member.type === "public_field_definition" ||
      member.type === "field_definition"
    ) {
      const nameNode = member.childForFieldName("name");
      const valueNode = member.childForFieldName("value");
      if (
        nameNode &&
        valueNode &&
        (valueNode.type === "arrow_function" ||
          valueNode.type === "function_expression" ||
          valueNode.type === "function")
      ) {
        const fnBody = valueNode.childForFieldName("body");
        children.push({
          name: nameNode.text,
          kind: "method",
          signature: headerSignature(member, source, fnBody),
          startLine: member.startPosition.row + 1,
          endLine: member.endPosition.row + 1,
        });
      }
    }
  }

  return children;
}

function extractTsJsInterfaceChildren(
  bodyNode: Parser.SyntaxNode | null,
  source: string,
): CodeSymbol[] {
  if (!bodyNode) return [];
  const children: CodeSymbol[] = [];

  for (const member of bodyNode.namedChildren) {
    if (member.type === "method_signature") {
      const nameNode = member.childForFieldName("name");
      if (!nameNode) continue;
      children.push({
        name: nameNode.text,
        kind: "method",
        signature: truncateSignature(member.text.replace(/[;,]\s*$/, "")),
        startLine: member.startPosition.row + 1,
        endLine: member.endPosition.row + 1,
      });
    }
  }

  return children;
}

function extractTsJsDeclaration(
  node: Parser.SyntaxNode,
  source: string,
  exported: boolean,
): CodeSymbol[] {
  const prefix = exported ? "export" : "";

  switch (node.type) {
    case "function_declaration":
    case "generator_function_declaration": {
      const nameNode = node.childForFieldName("name");
      if (!nameNode) return [];
      const body = node.childForFieldName("body");
      return [
        {
          name: nameNode.text,
          kind: "function",
          signature: headerSignature(node, source, body, prefix),
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          ...(exported ? { exported: true } : {}),
        },
      ];
    }

    case "class_declaration":
    case "abstract_class_declaration": {
      const nameNode = node.childForFieldName("name");
      if (!nameNode) return [];
      const body = node.childForFieldName("body");
      const children = extractTsJsClassChildren(body, source);
      return [
        {
          name: nameNode.text,
          kind: "class",
          signature: headerSignature(node, source, body, prefix),
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          ...(exported ? { exported: true } : {}),
          ...(children.length > 0 ? { children } : {}),
        },
      ];
    }

    case "interface_declaration": {
      const nameNode = node.childForFieldName("name");
      if (!nameNode) return [];
      const body = node.childForFieldName("body");
      const children = extractTsJsInterfaceChildren(body, source);
      return [
        {
          name: nameNode.text,
          kind: "interface",
          signature: headerSignature(node, source, body, prefix),
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          ...(exported ? { exported: true } : {}),
          ...(children.length > 0 ? { children } : {}),
        },
      ];
    }

    case "type_alias_declaration": {
      const nameNode = node.childForFieldName("name");
      if (!nameNode) return [];
      return [
        {
          name: nameNode.text,
          kind: "type",
          signature: headerSignature(node, source, null, prefix),
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          ...(exported ? { exported: true } : {}),
        },
      ];
    }

    case "enum_declaration": {
      const nameNode = node.childForFieldName("name");
      if (!nameNode) return [];
      const body = node.childForFieldName("body");
      return [
        {
          name: nameNode.text,
          kind: "enum",
          signature: headerSignature(node, source, body, prefix),
          startLine: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          ...(exported ? { exported: true } : {}),
        },
      ];
    }

    case "lexical_declaration":
    case "variable_declaration": {
      const results: CodeSymbol[] = [];
      const kindKw = node.children[0]?.text ?? "const";
      for (const decl of node.namedChildren) {
        if (decl.type !== "variable_declarator") continue;
        const nameNode = decl.childForFieldName("name");
        const valueNode = decl.childForFieldName("value");
        if (!nameNode || nameNode.type !== "identifier") continue;

        const isFn =
          valueNode?.type === "arrow_function" ||
          valueNode?.type === "function_expression" ||
          valueNode?.type === "function";

        if (!exported && !isFn) continue;

        const fnBody = isFn ? valueNode?.childForFieldName("body") : null;
        const sigPrefix = [prefix, kindKw].filter(Boolean).join(" ");
        results.push({
          name: nameNode.text,
          kind: isFn ? "function" : "variable",
          signature: isFn
            ? headerSignature(decl, source, fnBody, sigPrefix)
            : headerSignature(decl, source, null, sigPrefix),
          startLine: decl.startPosition.row + 1,
          endLine: decl.endPosition.row + 1,
          ...(exported ? { exported: true } : {}),
        });
      }
      return results;
    }

    default:
      return [];
  }
}

function extractTsJsSymbols(
  root: Parser.SyntaxNode,
  source: string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];

  for (const child of root.namedChildren) {
    if (child.type === "export_statement") {
      const decl = child.childForFieldName("declaration");
      if (decl) {
        symbols.push(...extractTsJsDeclaration(decl, source, true));
      }
    } else {
      symbols.push(...extractTsJsDeclaration(child, source, false));
    }
  }

  return symbols;
}

function extractPythonNode(
  node: Parser.SyntaxNode,
  source: string,
  asMethod: boolean,
): CodeSymbol | null {
  let target = node;
  if (node.type === "decorated_definition") {
    const inner = node.childForFieldName("definition");
    if (!inner) return null;
    target = inner;
  }

  if (target.type === "function_definition") {
    const nameNode = target.childForFieldName("name");
    if (!nameNode) return null;
    const body = target.childForFieldName("body");
    return {
      name: nameNode.text,
      kind: asMethod ? "method" : "function",
      signature: headerSignature(target, source, body),
      startLine: target.startPosition.row + 1,
      endLine: target.endPosition.row + 1,
    };
  }

  if (target.type === "class_definition") {
    const nameNode = target.childForFieldName("name");
    if (!nameNode) return null;
    const body = target.childForFieldName("body");
    const children: CodeSymbol[] = [];
    if (body) {
      for (const stmt of body.namedChildren) {
        const childSym = extractPythonNode(stmt, source, true);
        if (childSym) children.push(childSym);
      }
    }
    return {
      name: nameNode.text,
      kind: "class",
      signature: headerSignature(target, source, body),
      startLine: target.startPosition.row + 1,
      endLine: target.endPosition.row + 1,
      ...(children.length > 0 ? { children } : {}),
    };
  }

  return null;
}

function extractPythonSymbols(
  root: Parser.SyntaxNode,
  source: string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  for (const child of root.namedChildren) {
    const sym = extractPythonNode(child, source, false);
    if (sym) symbols.push(sym);
  }
  return symbols;
}

function extractKotlinBodyChildren(
  bodyNode: Parser.SyntaxNode | null,
  source: string,
): CodeSymbol[] {
  if (!bodyNode) return [];
  const children: CodeSymbol[] = [];
  for (const member of bodyNode.namedChildren) {
    if (member.type === "function_declaration") {
      const sym = extractKotlinNode(member, source, true);
      if (sym) children.push(sym);
    } else if (
      member.type === "class_declaration" ||
      member.type === "object_declaration" ||
      member.type === "companion_object"
    ) {
      const sym = extractKotlinNode(member, source, false);
      if (sym) children.push(sym);
    }
  }
  return children;
}

function extractKotlinNode(
  node: Parser.SyntaxNode,
  source: string,
  asMethod: boolean,
): CodeSymbol | null {
  if (node.type === "class_declaration") {
    const nameNode = firstNamedChildOfType(node, [
      "type_identifier",
      "simple_identifier",
    ]);
    if (!nameNode) return null;
    const body = firstNamedChildOfType(node, ["class_body", "enum_class_body"]);
    const header = headerSignature(node, source, body);
    const kind: SymbolKind = /\binterface\b/.test(header)
      ? "interface"
      : /\benum\s+class\b/.test(header)
        ? "enum"
        : "class";
    const children = extractKotlinBodyChildren(body, source);
    return {
      name: nameNode.text,
      kind,
      signature: header,
      startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...(children.length > 0 ? { children } : {}),
    };
  }

  if (node.type === "object_declaration") {
    const nameNode = firstNamedChildOfType(node, [
      "type_identifier",
      "simple_identifier",
    ]);
    if (!nameNode) return null;
    const body = firstNamedChildOfType(node, ["class_body"]);
    const children = extractKotlinBodyChildren(body, source);
    return {
      name: nameNode.text,
      kind: "object",
      signature: headerSignature(node, source, body),
      startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...(children.length > 0 ? { children } : {}),
    };
  }

  if (node.type === "companion_object") {
    const nameNode = firstNamedChildOfType(node, [
      "type_identifier",
      "simple_identifier",
    ]);
    const body = firstNamedChildOfType(node, ["class_body"]);
    const children = extractKotlinBodyChildren(body, source);
    return {
      name: nameNode?.text ?? "Companion",
      kind: "object",
      signature: headerSignature(node, source, body),
      startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...(children.length > 0 ? { children } : {}),
    };
  }

  if (node.type === "function_declaration") {
    const nameNode = firstNamedChildOfType(node, ["simple_identifier"]);
    if (!nameNode) return null;
    const body = firstNamedChildOfType(node, ["function_body"]);
    return {
      name: nameNode.text,
      kind: asMethod ? "method" : "function",
      signature: headerSignature(node, source, body),
      startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
    };
  }

  if (node.type === "type_alias") {
    const nameNode = firstNamedChildOfType(node, [
      "type_identifier",
      "simple_identifier",
    ]);
    if (!nameNode) return null;
    return {
      name: nameNode.text,
      kind: "type",
      signature: headerSignature(node, source, null),
      startLine: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
    };
  }

  return null;
}

function extractKotlinSymbols(
  root: Parser.SyntaxNode,
  source: string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  for (const child of root.namedChildren) {
    const sym = extractKotlinNode(child, source, false);
    if (sym) symbols.push(sym);
  }
  return symbols;
}

function extractJavaBodyChildren(
  bodyNode: Parser.SyntaxNode | null,
  source: string,
): CodeSymbol[] {
  if (!bodyNode) return [];
  const children: CodeSymbol[] = [];
  for (const member of bodyNode.namedChildren) {
    if (
      member.type === "method_declaration" ||
      member.type === "constructor_declaration"
    ) {
      const nameNode = member.childForFieldName("name");
      if (!nameNode) continue;
      const body = member.childForFieldName("body");
      children.push({
        name: nameNode.text,
        kind: "method",
        signature: headerSignature(member, source, body),
        startLine: member.startPosition.row + 1,
        endLine: member.endPosition.row + 1,
      });
    } else if (
      member.type === "class_declaration" ||
      member.type === "interface_declaration" ||
      member.type === "enum_declaration" ||
      member.type === "record_declaration"
    ) {
      const sym = extractJavaType(member, source);
      if (sym) children.push(sym);
    }
  }
  return children;
}

function extractJavaType(
  node: Parser.SyntaxNode,
  source: string,
): CodeSymbol | null {
  const nameNode = node.childForFieldName("name");
  if (!nameNode) return null;
  const body = node.childForFieldName("body");
  const kind: SymbolKind =
    node.type === "interface_declaration"
      ? "interface"
      : node.type === "enum_declaration"
        ? "enum"
        : "class";
  const children = extractJavaBodyChildren(body, source);
  return {
    name: nameNode.text,
    kind,
    signature: headerSignature(node, source, body),
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    ...(children.length > 0 ? { children } : {}),
  };
}

function extractJavaSymbols(
  root: Parser.SyntaxNode,
  source: string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  for (const child of root.namedChildren) {
    if (
      child.type === "class_declaration" ||
      child.type === "interface_declaration" ||
      child.type === "enum_declaration" ||
      child.type === "record_declaration"
    ) {
      const sym = extractJavaType(child, source);
      if (sym) symbols.push(sym);
    }
  }
  return symbols;
}

function extractGoSymbols(
  root: Parser.SyntaxNode,
  source: string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  for (const child of root.namedChildren) {
    if (child.type === "function_declaration" || child.type === "method_declaration") {
      const nameNode = child.childForFieldName("name");
      if (!nameNode) continue;
      const body = child.childForFieldName("body");
      symbols.push({
        name: nameNode.text,
        kind: child.type === "method_declaration" ? "method" : "function",
        signature: headerSignature(child, source, body),
        startLine: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
      });
    } else if (child.type === "type_declaration") {
      for (const spec of child.namedChildren) {
        if (spec.type !== "type_spec") continue;
        const nameNode = spec.childForFieldName("name");
        const typeNode = spec.childForFieldName("type");
        if (!nameNode) continue;
        const kind: SymbolKind =
          typeNode?.type === "struct_type"
            ? "struct"
            : typeNode?.type === "interface_type"
              ? "interface"
              : "type";
        symbols.push({
          name: nameNode.text,
          kind,
          signature: headerSignature(spec, source, null, "type"),
          startLine: spec.startPosition.row + 1,
          endLine: spec.endPosition.row + 1,
        });
      }
    }
  }
  return symbols;
}

function extractRustSymbols(
  root: Parser.SyntaxNode,
  source: string,
): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  for (const child of root.namedChildren) {
    if (child.type === "function_item") {
      const nameNode = child.childForFieldName("name");
      if (!nameNode) continue;
      const body = child.childForFieldName("body");
      symbols.push({
        name: nameNode.text,
        kind: "function",
        signature: headerSignature(child, source, body),
        startLine: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
      });
    } else if (
      child.type === "struct_item" ||
      child.type === "enum_item" ||
      child.type === "trait_item" ||
      child.type === "type_item"
    ) {
      const nameNode = child.childForFieldName("name");
      if (!nameNode) continue;
      const body = child.childForFieldName("body");
      const kind: SymbolKind =
        child.type === "struct_item"
          ? "struct"
          : child.type === "enum_item"
            ? "enum"
            : child.type === "trait_item"
              ? "trait"
              : "type";
      symbols.push({
        name: nameNode.text,
        kind,
        signature: headerSignature(child, source, body),
        startLine: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
      });
    } else if (child.type === "impl_item") {
      const typeNode = child.childForFieldName("type");
      const body = child.childForFieldName("body");
      const children: CodeSymbol[] = [];
      if (body) {
        for (const item of body.namedChildren) {
          if (item.type === "function_item") {
            const fnName = item.childForFieldName("name");
            if (!fnName) continue;
            const fnBody = item.childForFieldName("body");
            children.push({
              name: fnName.text,
              kind: "method",
              signature: headerSignature(item, source, fnBody),
              startLine: item.startPosition.row + 1,
              endLine: item.endPosition.row + 1,
            });
          }
        }
      }
      symbols.push({
        name: typeNode?.text ?? "impl",
        kind: "impl",
        signature: headerSignature(child, source, body),
        startLine: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
        ...(children.length > 0 ? { children } : {}),
      });
    }
  }
  return symbols;
}

export function extractSymbolsFromTree(
  language: SupportedLanguage,
  tree: Parser.Tree,
  source: string,
): CodeSymbol[] {
  const root = tree.rootNode;
  switch (language) {
    case "typescript":
    case "tsx":
    case "javascript":
      return extractTsJsSymbols(root, source);
    case "python":
      return extractPythonSymbols(root, source);
    case "kotlin":
      return extractKotlinSymbols(root, source);
    case "java":
      return extractJavaSymbols(root, source);
    case "go":
      return extractGoSymbols(root, source);
    case "rust":
      return extractRustSymbols(root, source);
  }
}

export async function extractSymbols(
  filePath: string,
  source: string,
): Promise<{ language: SupportedLanguage; symbols: CodeSymbol[] } | null> {
  return withParsedFile(filePath, source, ({ language, tree }) => ({
    language,
    symbols: extractSymbolsFromTree(language, tree, source),
  }));
}
