import { type ParamNode } from "./types.ts";
import { parameterValue } from "./paths.ts";

export { type ParamContent } from "./types.ts";

/** Locate named placeholders without interpreting supplied values as template source. */
export function placeholders(text: string) {
  return text.matchAll(/\{\{\s*(?<conditional>\??)([\w$.-]+)(?:\s*:\s*(?<type>[\w]+))?\s*\}\}/g);
}

/** Explicit attribute types describe inputs; conditional syntax controls omission. */
export function attributeParamType(match: RegExpExecArray, whole: boolean): "string" | "number" | "boolean" {
  if ((match.groups!.conditional || match.groups!.type) && !whole) throw new Error("Typed and conditional parameters require a whole attribute value.");
  const type = match.groups!.type ?? (match.groups!.conditional ? "boolean" : "string");
  if (type !== "string" && type !== "number" && type !== "boolean") throw new Error(`Unknown parameter type: ${type}`);
  return type;
}

/** Script and stylesheet content require explicit permission for substitution. */
export function validateContentParams(node: ParamNode): void {
  if (typeof node === "string") return;
  const [tag, attrs, ...children] = node;
  if (tag.toLowerCase() !== "script" && tag.toLowerCase() !== "style") return;
  const permission = attrs["unsafe-content-params"];
  if (permission !== undefined && permission !== false) return;
  function hasParams(nodes: readonly ParamNode[]): boolean {
    for (const child of nodes) {
      if (typeof child === "string") {
        if (!placeholders(child).next().done) return true;
      } else {
        const [tag, , ...children] = child;
        if (tag === "$comment" || tag === "$cdata") continue;
        if (hasParams(children)) return true;
      }
    }
    return false;
  }
  if (hasParams(children)) throw new Error(`Content parameters in <${tag}> require unsafe-content-params.`);
}

/** Substitute parameters in JSONML, preserving the original reusable template. */
export function fillTemplate(nodes: Iterable<ParamNode>, params: readonly object[]): ParamNode[] {
  function value(name: string): unknown {
    return parameterValue(params, name);
  }

  function textParts(text: string): ParamNode[] {
    const result: ParamNode[] = [];
    let position = 0;
    for (const match of placeholders(text)) {
      if (match.groups!.conditional || match.groups!.type) throw new Error("Typed and conditional parameters require an attribute value.");
      if (match.index > position) result.push(text.slice(position, match.index));
      const supplied = value(match[2]);
      if (typeof supplied === "string") result.push(supplied);
      else if (Array.isArray(supplied)) {
        const tuple = typeof supplied[0] === "string" && supplied[1] && typeof supplied[1] === "object" && !Array.isArray(supplied[1]);
        if (tuple) result.push(supplied as unknown as ParamNode);
        else result.push(...(supplied as ParamNode[]));
      } else throw new Error(`Content parameter ${match[2]} must be text or JSONML.`);
      position = match.index + match[0].length;
    }
    if (position < text.length) result.push(text.slice(position));
    return result;
  }

  function attribute(name: string, text: string): string | undefined | ((event: never) => void) {
    const matches = [...placeholders(text)];
    if (name.startsWith("on") && name.length > 2 && (matches.length !== 1 || matches[0][0] !== text)) {
      throw new Error(`Event attribute ${name} requires a whole-attribute parameter.`);
    }
    if (matches.length === 1 && matches[0][0] === text) {
      const supplied = value(matches[0][2]);
      const callable = name === "$init" || (name.startsWith("on") && name.length > 2);
      const match = matches[0];
      if (callable && (match.groups!.conditional || match.groups!.type))
        throw new Error(`Callable attribute ${name} cannot use a type annotation or condition.`);
      if (callable && typeof supplied === "function") return supplied as (event: never) => void;
      if (!callable && (match.groups!.conditional || match.groups!.type)) {
        attributeParamType(match, true);
        if (match.groups!.conditional && !supplied) return undefined;
        return match.groups!.conditional && typeof supplied === "boolean" ? "" : String(supplied);
      }
      if (!callable && typeof supplied === "string") return supplied;
      throw new Error(`Attribute parameter ${matches[0][2]} must be ${callable ? "callable" : "a string"}.`);
    }
    let result = "";
    let position = 0;
    for (const match of matches) {
      attributeParamType(match, false);
      const supplied = value(match[2]);
      if (typeof supplied !== "string") throw new Error(`Embedded attribute parameter ${match[2]} must be a string.`);
      result += text.slice(position, match.index) + supplied;
      position = match.index + match[0].length;
    }
    return result + text.slice(position);
  }

  function expand(node: ParamNode): ParamNode[] {
    if (typeof node === "string") return textParts(node);
    validateContentParams(node);
    const [tag, attrs, ...children] = node;
    if (tag === "$comment" || tag === "$cdata") return [node];
    const resolved = Object.fromEntries(
      Object.entries(attrs).map(([name, supplied]) => [name, name !== "ref" && typeof supplied === "string" ? attribute(name, supplied) : supplied]),
    );
    // Embedded templates own a separate parameter scope, populated later.
    return [[tag, resolved, ...(tag === "template" ? children : children.flatMap(expand))]];
  }

  const result: ParamNode[] = [];
  for (const node of nodes) result.push(...expand(node));
  return result;
}
