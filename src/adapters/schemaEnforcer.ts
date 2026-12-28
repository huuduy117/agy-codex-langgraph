import { z } from "zod";

export class SchemaValidationError extends Error {
  readonly attempts: number;
  readonly issues: string[];
  readonly rawPreview: string;

  constructor(
    message: string,
    details: { attempts: number; issues: string[]; rawPreview: string }
  ) {
    super(message);
    this.name = "SchemaValidationError";
    this.attempts = details.attempts;
    this.issues = details.issues;
    this.rawPreview = details.rawPreview;
  }
}

class SchemaParseAttemptError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[]) {
    super(message);
    this.name = "SchemaParseAttemptError";
    this.issues = issues;
  }
}

function enforceStrictObjectSchema(node: unknown): void {
  if (!node || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      enforceStrictObjectSchema(item);
    }
    return;
  }

  const record = node as Record<string, unknown>;

  if (
    record.type === "object" ||
    (record.properties && typeof record.properties === "object")
  ) {
    record.additionalProperties = false;
    if (record.properties && typeof record.properties === "object") {
      const props = record.properties as Record<string, unknown>;
      record.required = Object.keys(props);
      for (const propSchema of Object.values(props)) {
        enforceStrictObjectSchema(propSchema);
      }
    }
  }

  if (record.items) {
    enforceStrictObjectSchema(record.items);
  }
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(record[key])) {
      enforceStrictObjectSchema(record[key]);
    }
  }
  for (const defKey of ["$defs", "definitions"] as const) {
    const defs = record[defKey];
    if (defs && typeof defs === "object") {
      for (const defSchema of Object.values(defs as Record<string, unknown>)) {
        enforceStrictObjectSchema(defSchema);
      }
    }
  }
}

export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema, { io: "input" }) as Record<
    string,
    unknown
  >;
  enforceStrictObjectSchema(jsonSchema);
  return jsonSchema;
}

function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          results.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return results;
}

export function extractJsonCandidate(raw: unknown): unknown {
  if (raw !== null && typeof raw === "object") {
    return raw;
  }

  if (typeof raw !== "string") {
    throw new SchemaParseAttemptError(
      `Expected JSON string or object, received ${typeof raw}`,
      [`Output type was ${typeof raw}, expected valid JSON object.`]
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new SchemaParseAttemptError("Agent returned empty output.", [
      "Output was empty; expected a valid JSON object.",
    ]);
  }

  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Fall through to markdown fence / balanced JSON extraction
  }

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const fencedBlocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    if (match[1]) {
      fencedBlocks.push(match[1].trim());
    }
  }

  for (let i = fencedBlocks.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(fencedBlocks[i]!) as unknown;
    } catch {
      // Try earlier block
    }
  }

  const balanced = extractBalancedJsonObjects(trimmed);
  for (let i = balanced.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(balanced[i]!) as unknown;
    } catch {
      // Try earlier balanced object
    }
  }

  throw new SchemaParseAttemptError(
    "Failed to parse valid JSON from agent output.",
    ["Could not parse a valid JSON object from output."]
  );
}

function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const loc = issue.path.length > 0 ? issue.path.join(".") : "<root>";
    return `${loc}: ${issue.message}`;
  });
}

function previewRaw(raw: unknown): string {
  const str = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
  return str.length > 1000 ? `${str.slice(0, 1000)}...[truncated]` : str;
}

export interface SchemaRetryOptions<T> {
  schema: z.ZodType<T>;
  maxRetries?: number;
  invoke: (attempt: number, retryFeedback?: string) => Promise<unknown>;
  extractCandidate?: (raw: unknown) => unknown;
}

export async function runWithSchemaRetry<T>(
  options: SchemaRetryOptions<T>
): Promise<T> {
  const maxRetries = options.maxRetries ?? 2;
  const extract = options.extractCandidate ?? extractJsonCandidate;
  let retryFeedback: string | undefined;
  let lastIssues: string[] = [];
  let lastRaw: unknown = "";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    // Infrastructure errors (timeout, non-zero exit, abort) propagate immediately without retry.
    const raw = await options.invoke(attempt, retryFeedback);
    lastRaw = raw;

    try {
      const candidate = extract(raw);
      const parsed = options.schema.safeParse(candidate);
      if (parsed.success) {
        return parsed.data;
      }
      lastIssues = formatZodIssues(parsed.error);
    } catch (err) {
      if (err instanceof SchemaParseAttemptError) {
        lastIssues = err.issues;
      } else {
        throw err;
      }
    }

    retryFeedback = [
      `Your previous response failed JSON schema validation (attempt ${attempt + 1}/${maxRetries + 1}):`,
      ...lastIssues.map((issue) => `- ${issue}`),
      "Return ONLY a single valid JSON object strictly matching the required schema.",
    ].join("\n");
  }

  throw new SchemaValidationError(
    `Schema validation failed after ${maxRetries + 1} attempts: ${lastIssues.join("; ")}`,
    {
      attempts: maxRetries + 1,
      issues: lastIssues,
      rawPreview: previewRaw(lastRaw),
    }
  );
}
