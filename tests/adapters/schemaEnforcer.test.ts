import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SchemaValidationError,
  extractJsonCandidate,
  runWithSchemaRetry,
  toStrictJsonSchema,
} from "../../src/adapters/schemaEnforcer.js";
import { SubprocessExecutionError } from "../../src/adapters/subprocess.js";
import { PlanSchema, ReviewSchema } from "../../src/state/schemas.js";

describe("toStrictJsonSchema", () => {
  it("converts PlanSchema (containing .transform on allowedFiles) using io: input with strict object constraints", () => {
    const jsonSchema = toStrictJsonSchema(PlanSchema);
    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.required).toEqual(
      expect.arrayContaining(["steps", "allowedFiles", "acceptanceCriteria"])
    );
    const props = jsonSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.allowedFiles?.type).toBe("array");
  });

  it("enforces additionalProperties: false and complete required arrays recursively on nested objects", () => {
    const NestedSchema = z.object({
      outer: z.object({
        name: z.string(),
        count: z.number(),
      }),
      tags: z.array(z.string()),
    });

    const jsonSchema = toStrictJsonSchema(NestedSchema);
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.required).toEqual(expect.arrayContaining(["outer", "tags"]));

    const outer = (jsonSchema.properties as Record<string, Record<string, unknown>>).outer;
    expect(outer?.additionalProperties).toBe(false);
    expect(outer?.required).toEqual(expect.arrayContaining(["name", "count"]));
  });
});

describe("extractJsonCandidate", () => {
  it("extracts from direct object, raw json string, markdown fence, and surrounding prose", () => {
    expect(extractJsonCandidate({ a: 1 })).toEqual({ a: 1 });
    expect(extractJsonCandidate('{"a": 2}')).toEqual({ a: 2 });
    expect(
      extractJsonCandidate("Here is the JSON:\n```json\n{\"a\": 3}\n```\nDone.")
    ).toEqual({ a: 3 });
    expect(
      extractJsonCandidate('Thinking... {"draft": true} Final output: {"a": 4, "nested": {"b": 5}} thanks')
    ).toEqual({ a: 4, nested: { b: 5 } });
  });
});

describe("runWithSchemaRetry", () => {
  it("retries up to 2 times on JSON/Zod failure with formatted feedback and succeeds on 3rd attempt", async () => {
    const feedbacks: Array<string | undefined> = [];
    const responses = [
      "not valid json at all",
      JSON.stringify({ decision: "INVALID", issues: [], instructions: "" }),
      JSON.stringify({
        decision: "APPROVE",
        issues: [],
        instructions: "Looks good",
      }),
    ];

    const result = await runWithSchemaRetry({
      schema: ReviewSchema,
      maxRetries: 2,
      invoke: async (attempt, retryFeedback) => {
        feedbacks.push(retryFeedback);
        return responses[attempt]!;
      },
    });

    expect(result).toEqual({
      decision: "APPROVE",
      issues: [],
      instructions: "Looks good",
    });
    expect(feedbacks).toHaveLength(3);
    expect(feedbacks[0]).toBeUndefined();
    expect(feedbacks[1]).toMatch(/JSON|parse/i);
    expect(feedbacks[2]).toMatch(/decision/i);
  });

  it("throws SchemaValidationError after exhausting 2 retries (3 attempts)", async () => {
    let calls = 0;
    await expect(
      runWithSchemaRetry({
        schema: ReviewSchema,
        maxRetries: 2,
        invoke: async () => {
          calls++;
          return '{"decision": "WRONG"}';
        },
      })
    ).rejects.toThrow(SchemaValidationError);
    expect(calls).toBe(3);
  });

  it("does NOT retry non-schema infrastructure errors like SubprocessExecutionError", async () => {
    let calls = 0;
    await expect(
      runWithSchemaRetry({
        schema: ReviewSchema,
        maxRetries: 2,
        invoke: async () => {
          calls++;
          throw new SubprocessExecutionError("codex timed out", {
            command: "codex",
            exitCode: null,
            timedOut: true,
            aborted: false,
            stderr: "",
          });
        },
      })
    ).rejects.toThrow(SubprocessExecutionError);
    expect(calls).toBe(1);
  });
});
