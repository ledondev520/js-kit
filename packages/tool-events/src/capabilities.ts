// The one short question an app asks a tool before it relies on it: `TOOL --capabilities`.
import { EVENTS_MAJOR, isRecord, isText, majorOf } from "./reader.js";

export type Capabilities = {
  readonly schema: string;
  readonly schema_version: string;
  readonly tool: string;
  readonly tool_version: string;
  /** The majors of the event rule the tool speaks. */
  readonly events: readonly number[];
  readonly features: readonly string[];
  readonly contract?: string;
  readonly [field: string]: unknown;
};

export type CapabilitiesAnswer = {
  readonly kind: "capabilities";
  readonly capabilities: Capabilities;
};

/** The tool is another one, too new, or broken: a damaged installation. */
export type CapabilitiesFault = {
  readonly kind: "fault";
  readonly code: "TOOL_INCOMPATIBLE";
  readonly message: string;
};

export type CapabilitiesOptions = {
  /** The name the answer must give, such as `example-capabilities`. `null` takes any. */
  readonly schema: string | null;
  readonly contract?: string;
};

export function readCapabilities(text: string, options: CapabilitiesOptions): CapabilitiesAnswer | CapabilitiesFault {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return incompatible("the capabilities answer is not JSON");
  }
  if (!isRecord(answer)) return incompatible("the capabilities answer is not a JSON object");
  const { schema, schema_version, tool, tool_version, events, features, contract }: typeof answer = answer;
  if (!isText(schema) || !isText(schema_version) || !isText(tool) || !isText(tool_version)) {
    return incompatible("the capabilities answer lacks schema, schema_version, tool or tool_version");
  }
  if ((options.schema !== null && schema !== options.schema) || majorOf(schema_version) !== 1) {
    return incompatible(`the tool answers with ${schema} ${schema_version}`);
  }
  if (!isListOf(events, isMajor) || !events.includes(EVENTS_MAJOR)) {
    return incompatible(`the tool does not speak events ${EVENTS_MAJOR}`);
  }
  if (features !== undefined && !isListOf(features, isText)) return incompatible("features is not a list of names");
  if (contract !== undefined && !isText(contract)) return incompatible("contract is not a name");
  if (options.contract !== undefined && contract !== options.contract) {
    return incompatible(`the tool names contract ${contract ?? "none"}, not ${options.contract}`);
  }
  const capabilities: Capabilities = {
    ...answer,
    schema,
    schema_version,
    tool,
    tool_version,
    events,
    features: features ?? [],
    ...(contract === undefined ? {} : { contract }),
  };
  return { kind: "capabilities", capabilities };
}

function incompatible(message: string): CapabilitiesFault {
  return { kind: "fault", code: "TOOL_INCOMPATIBLE", message };
}

function isMajor(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 1;
}

function isListOf<T>(value: unknown, isItem: (item: unknown) => item is T): value is readonly T[] {
  return Array.isArray(value) && value.every((item: unknown): boolean => isItem(item));
}
