import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { DynamicToolNamespace } from "./local-mcp-bridge";

export interface OllamaTool {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}

interface ToolTarget {
  readonly namespace: string;
  readonly tool: string;
  readonly inputSchema: unknown;
}

export interface OllamaToolSet {
  readonly tools: OllamaTool[];
  readonly targets: ReadonlyMap<string, ToolTarget>;
}

export const NO_OLLAMA_TOOLS: OllamaToolSet = { tools: [], targets: new Map() };

export function ollamaToolCall(
  tools: OllamaToolSet,
  name: string,
  value: unknown,
): { readonly target: ToolTarget | undefined; readonly args: DynamicRecord } {
  const target = ollamaToolTarget(tools, name);
  return { target, args: schemaArguments(toolArguments(value), target?.inputSchema) };
}

export function ollamaToolSet(namespaces: readonly DynamicToolNamespace[]): OllamaToolSet {
  const seen = new Map<string, number>();
  for (const namespace of namespaces)
    for (const tool of namespace.tools) seen.set(tool.name, (seen.get(tool.name) ?? 0) + 1);
  const tools: OllamaTool[] = [];
  const targets = new Map<string, ToolTarget>();
  for (const namespace of namespaces)
    for (const tool of namespace.tools) {
      const plain = (seen.get(tool.name) ?? 0) > 1 ? `${namespace.name}_${tool.name}` : tool.name;
      const name = plain.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 64);
      if (targets.has(name)) continue;
      targets.set(name, { namespace: namespace.name, tool: tool.name, inputSchema: tool.inputSchema });
      tools.push({
        type: "function",
        function: { name, description: tool.description ?? "", parameters: tool.inputSchema },
      });
    }
  return { tools, targets };
}

function ollamaToolTarget(tools: OllamaToolSet, name: string): ToolTarget | undefined {
  const direct = tools.targets.get(name);
  if (direct) return direct;
  const spoken = name.replace(/^(?:functions[._]|mcp__)/u, "");
  for (const target of tools.targets.values())
    for (const separator of [".", "__", "_", "/", ":"])
      if (spoken === `${target.namespace}${separator}${target.tool}`) return target;
  return undefined;
}

function schemaArguments(args: DynamicRecord, schema: unknown): DynamicRecord {
  const properties = isDynamicRecord(schema) && isDynamicRecord(schema.properties) ? schema.properties : null;
  if (!properties) return args;
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
      return [key, isString(value) && isDynamicRecord(property) ? typedArgument(value, property.type) : value];
    }),
  );
}

type TypedArgument = string | number | boolean | DynamicRecord | readonly DynamicRecord[string][];

function typedArgument(text: string, type: DynamicRecord[string]): TypedArgument {
  if (!isString(type) || !["array", "object", "boolean", "number", "integer"].includes(type)) return text;
  let parsed: DynamicRecord[string];
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (type === "array") return Array.isArray(parsed) ? parsed : text;
  if (type === "object") return isDynamicRecord(parsed) ? parsed : text;
  if (type === "boolean") return typeof parsed === "boolean" ? parsed : text;
  if (typeof parsed !== "number") return text;
  return type === "number" || Number.isInteger(parsed) ? parsed : text;
}

export function toolArguments(value: unknown): DynamicRecord {
  if (isDynamicRecord(value)) return value;
  if (!isString(value)) return {};
  try {
    const parsed = JSON.parse(value);
    return isDynamicRecord(parsed) ? parsed : { input: value };
  } catch {
    return { input: value };
  }
}
