import {Reply,ReaderReply,type ClarifyRequest} from "../state/clarification.js";
import {
  CodexExecutionSchema,
  PlanSchema,
  ReviewSchema,
  type CodexExecution,
  type Plan,
  type Review,
  type WorkspaceSnapshot,
} from "../state/schemas.js";
import type {
  AgyAdapter,
  CodexAdapter,
  CodexExecuteRequest,
  PlanRequest,
  ReviewRequest,
  Verifier,
  VerifyOutcome,
  VerifyRequest,
} from "./types.js";

export type DryRunScenario = "approve" | "revise" | "escalate";

export interface MockAgyAdapterOptions {
  onClarify?: (input:ClarifyRequest)=>unknown;
  onReadRequirement?: (input:ClarifyRequest)=>unknown;
  scenario?: DryRunScenario;
  onPlan?: (input: PlanRequest) => Promise<Plan> | Plan;
  onReview?: (input: ReviewRequest) => Promise<Review> | Review;
}

export class MockAgyAdapter implements AgyAdapter {
  async readRequirement(input:ClarifyRequest) {
    return ReaderReply.parse(this.options.onReadRequirement
      ? await this.options.onReadRequirement(input):{status:"needs_user"});
  }
  async clarify(input:ClarifyRequest) {
    if(this.options.onClarify)return Reply.parse(await this.options.onClarify(input));
    if(!input.interview.decisions.length)return Reply.parse({kind:"ask",question:{
      topic:"Outcome",text:"What observable result should be verified?",required:true,options:[],
      recommendedId:null,rationale:"Define the acceptance criterion.",fileRefs:[]}});
    return Reply.parse({kind:"ready",spec:{objective:input.task,inScope:[input.task],outOfScope:[],
      constraints:[],assumptions:[],dependencies:[],edgeCases:[],openQuestions:[],conflicts:[],
      acceptanceCriteria:input.interview.decisions.map((d,i)=>({id:"AC"+(i+1),source:d.id,
        text:d.text,verification:"Verify this behavior in CI"}))}});
  }
  readonly name = "MockAgyAdapter";
  readonly planCalls: PlanRequest[] = [];
  readonly reviewCalls: ReviewRequest[] = [];
  private readonly scenario: DryRunScenario;

  constructor(private readonly options: MockAgyAdapterOptions = {}) {
    this.scenario = options.scenario ?? "revise";
  }

  async plan(input: PlanRequest): Promise<Plan> {
    this.planCalls.push(input);
    if (this.options.onPlan) {
      return PlanSchema.parse(await this.options.onPlan(input));
    }

    return PlanSchema.parse({
      steps: [
        `Inspect target module for task: ${input.task}`,
        "Implement requested behavior strictly within allowedFiles",
        "Add/update unit tests covering acceptance criteria",
      ],
      allowedFiles: ["src/example.ts", "tests/example.test.ts"],
      acceptanceCriteria: [
        "Typecheck and unit tests pass cleanly",
        "No files modified outside allowedFiles",
      ],
    });
  }

  async review(input: ReviewRequest): Promise<Review> {
    this.reviewCalls.push(input);
    if (this.options.onReview) {
      const result=await this.options.onReview(input);
      return input.partId?result:ReviewSchema.parse(result);
    }

    if(input.partId)return {partId:input.partId,decision:"APPROVE",issues:[],instructions:"Mock part checked"};
    if (!input.verifyResult.passed) {
      return ReviewSchema.parse({
        decision: "REVISE",
        issues: [`Verification failed: ${input.verifyResult.summary}`],
        instructions:
          input.verifyResult.rawErrorTail ||
          "Fix the failing verification checks and retry.",
      });
    }

    if (this.scenario === "approve") {
      return ReviewSchema.parse({
        decision: "APPROVE",
        issues: [],
        instructions: "All acceptance criteria satisfied on iteration 1.",
      });
    }

    if (this.scenario === "revise") {
      if (input.iteration < 2) {
        return ReviewSchema.parse({
          decision: "REVISE",
          issues: ["Edge case for empty input is not covered yet."],
          instructions:
            "Handle empty input gracefully in src/example.ts and add a regression test in tests/example.test.ts.",
        });
      }
      return ReviewSchema.parse({
        decision: "APPROVE",
        issues: [],
        instructions: "Revision addressed all review issues.",
      });
    }

    // scenario === "escalate": keep returning REVISE until human guidance unlocks a higher iteration
    if (input.iteration <= 2) {
      return ReviewSchema.parse({
        decision: "REVISE",
        issues: [`Iteration ${input.iteration} still needs human architectural clarification.`],
        instructions: "Refine implementation according to acceptance criteria.",
      });
    }

    return ReviewSchema.parse({
      decision: "APPROVE",
      issues: [],
      instructions: "Approved after incorporating human escalation guidance.",
    });
  }
}

export interface MockCodexAdapterOptions {
  onExecute?: (
    input: CodexExecuteRequest
  ) => Promise<CodexExecution> | CodexExecution;
}

export class MockCodexAdapter implements CodexAdapter {
  readonly name = "MockCodexAdapter";
  readonly calls: CodexExecuteRequest[] = [];

  constructor(private readonly options: MockCodexAdapterOptions = {}) {}

  async execute(input: CodexExecuteRequest): Promise<CodexExecution> {
    this.calls.push(input);
    if (this.options.onExecute) {
      return CodexExecutionSchema.parse(await this.options.onExecute(input));
    }

    const note = input.humanGuidance
      ? `Applied human guidance: ${input.humanGuidance}`
      : input.reviewFeedback
        ? `Addressed review feedback: ${input.reviewFeedback.instructions}`
        : `Implemented initial plan for: ${input.task}`;

    return CodexExecutionSchema.parse({
      status: "COMPLETED",
      summary: `[mock iter ${input.iteration}] ${note}`,
      modifiedFiles: [...input.plan.allowedFiles],
    });
  }
}

export interface MockVerifierOptions {
  scenario?: DryRunScenario;
  onCaptureBaseline?: (repoPath: string) => Promise<WorkspaceSnapshot> | WorkspaceSnapshot;
  onVerify?: (input: VerifyRequest) => Promise<VerifyOutcome> | VerifyOutcome;
}

export class MockVerifier implements Verifier {
  readonly baselineCalls: string[] = [];
  readonly verifyCalls: VerifyRequest[] = [];

  constructor(private readonly options: MockVerifierOptions = {}) {}

  async captureBaseline(repoPath: string): Promise<WorkspaceSnapshot> {
    this.baselineCalls.push(repoPath);
    if (this.options.onCaptureBaseline) {
      return this.options.onCaptureBaseline(repoPath);
    }
    return {
      headCommit: "mock-head-sha",
      entries: {},
    };
  }

  async verify(input: VerifyRequest): Promise<VerifyOutcome> {
    this.verifyCalls.push(input);
    if (this.options.onVerify) {
      return this.options.onVerify(input);
    }

    const diff = [
      `diff --git a/${input.plan.allowedFiles[0]} b/${input.plan.allowedFiles[0]}`,
      `--- a/${input.plan.allowedFiles[0]}`,
      `+++ b/${input.plan.allowedFiles[0]}`,
      "@@ -1,2 +1,4 @@",
      `+// mock change at iteration ${input.iteration}`,
    ].join("\n");

    return {
      diff,
      verifyResult: {
        passed: true,
        exitCode: 0,
        summary: `Mock verify passed (iteration ${input.iteration})`,
        rawErrorTail: "",
        outOfScopeFiles: [],
      },
    };
  }
}
