// @bun
// src/workflow-ops.ts
var TEMPLATE_PATTERN = /\{\{([^}]+)\}\}/g;
function parseWorkflowValue(value) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error("Workflow values must be JSON serializable.");
  }
  const parsed = JSON.parse(serialized);
  return parsed;
}
function parseWorkflowRecord(value) {
  const parsed = parseWorkflowValue(value);
  if (!isWorkflowRecord(parsed)) {
    throw new Error("Workflow values must be JSON objects.");
  }
  return parsed;
}
function getPathValue(bag, path) {
  const trimmed = path.trim();
  if (!trimmed) {
    return;
  }
  const parts = trimmed.split(".").filter(Boolean);
  let current = { input: bag.input, steps: bag.steps };
  for (const part of parts) {
    if (!isWorkflowRecord(current)) {
      return;
    }
    current = current[part];
  }
  return current;
}
function requireTemplateValue(bag, path) {
  const value = getPathValue(bag, path);
  if (value === undefined) {
    throw new Error(`Missing workflow data at ${path}. Check the referenced step output or run input.`);
  }
  return value;
}
function resolveTemplateString(template, bag) {
  return template.replace(TEMPLATE_PATTERN, (_match, rawPath) => {
    const value = requireTemplateValue(bag, rawPath.trim());
    if (value === undefined || value === null) {
      return "";
    }
    const stringValue = readString(value);
    if (stringValue !== null) {
      return stringValue;
    }
    return JSON.stringify(value) ?? "";
  });
}
function resolveWorkflowValue(value, bag) {
  const stringValue = readString(value);
  if (stringValue !== null) {
    if (!stringValue.includes("{{")) {
      return stringValue;
    }
    if (stringValue.match(/^\{\{[^}]+\}\}$/)) {
      const inner = stringValue.slice(2, -2).trim();
      return requireTemplateValue(bag, inner);
    }
    return resolveTemplateString(stringValue, bag);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => resolveWorkflowValue(entry, bag));
  }
  if (isWorkflowRecord(value)) {
    const resolved = {};
    for (const [key, entry] of Object.entries(value)) {
      resolved[key] = resolveWorkflowValue(entry, bag);
    }
    return resolved;
  }
  return value;
}
function executeCompare(input) {
  const left = input.left;
  const right = input.right;
  if (input.op === "eq") {
    const ok = deepEqual(left, right);
    const result = { left, ok, right };
    if (!ok) {
      result.diff = { left, right };
    }
    return result;
  }
  if (input.op === "near") {
    const leftNum = toNumber(left);
    const rightNum = toNumber(right);
    const tolerance = input.tolerance ?? 0;
    if (leftNum === null || rightNum === null) {
      return {
        diff: { left, reason: "non-numeric", right },
        left,
        ok: false,
        right
      };
    }
    const ok = Math.abs(leftNum - rightNum) <= tolerance;
    return {
      diff: ok ? undefined : { delta: leftNum - rightNum, left, right },
      left,
      ok,
      right
    };
  }
  const ok = containsValue(left, right);
  return {
    diff: ok ? undefined : { left, right },
    left,
    ok,
    right
  };
}
function executeAssert(input) {
  const actual = getPathValue(input.bag, input.path);
  const expected = resolveWorkflowValue(input.expected, input.bag);
  const ok = deepEqual(actual, expected);
  return { actual, expected, ok };
}
function buildReceiptBag(input, stepOutputs) {
  return {
    input,
    steps: stepOutputs
  };
}
function collectTemplateRefs(value) {
  const refs = [];
  const visit = (current) => {
    const stringValue = readString(current);
    if (stringValue !== null) {
      for (const match of stringValue.matchAll(TEMPLATE_PATTERN)) {
        refs.push(match[1]?.trim() ?? "");
      }
      return;
    }
    if (Array.isArray(current)) {
      for (const entry of current) {
        visit(entry);
      }
      return;
    }
    if (isWorkflowRecord(current)) {
      for (const entry of Object.values(current)) {
        visit(entry);
      }
    }
  };
  visit(value);
  return refs.filter(Boolean);
}
var WORKFLOW_STEP_KINDS = [
  "tool",
  "compare",
  "assert",
  "template",
  "agent",
  "summarize"
];
var AGENT_FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
var WORKFLOW_COMPARE_OPS = ["eq", "near", "contains"];
function validateWorkflowSteps(steps, allowedTools) {
  if (steps.length === 0) {
    throw new Error("Workflow must include at least one step.");
  }
  const seenStepIds = new Set;
  const priorStepIds = new Set;
  const agentFields = new Map;
  let summarizeCount = 0;
  for (const [index, step] of steps.entries()) {
    const record = asStepRecord(step, index);
    const id = readStepId(record, index);
    const kind = readStepKind(record, id);
    if (seenStepIds.has(id)) {
      throw new Error(`Duplicate workflow step id: ${id}`);
    }
    seenStepIds.add(id);
    if (kind === "summarize") {
      if (index !== steps.length - 1) {
        throw new Error("Summarize step must be the last step. Use an agent step for analysis in the middle of a workflow.");
      }
      summarizeCount += 1;
      readRequiredStepString(record, "prompt", `Summarize step ${id}`, {
        alias: "instruction"
      });
      continue;
    }
    if (kind === "tool") {
      const tool = readRequiredStepString(record, "tool", `Tool step ${id}`, {
        label: "a tool name"
      });
      if (!allowedTools.has(tool)) {
        throw new Error(`Tool step ${id} references unknown tool: ${tool}`);
      }
      if (!isWorkflowRecord(record.input)) {
        throw new Error(`Tool step ${id} requires an input object. Use input, not args; use {} for tools without arguments.`);
      }
    }
    if (kind === "compare") {
      const opValue = record.op;
      const op = readString(opValue);
      if (op === null || !isWorkflowCompareOp(op)) {
        throw new Error(`Compare step ${id} has invalid op: ${String(opValue)}. Use ${WORKFLOW_COMPARE_OPS.join(" | ")}.`);
      }
      if (!("left" in record) || record.left === undefined) {
        throw new Error(`Compare step ${id} is missing left.`);
      }
      if (!("right" in record) || record.right === undefined) {
        throw new Error(`Compare step ${id} is missing right.`);
      }
    }
    if (kind === "agent") {
      readRequiredStepString(record, "prompt", `Agent step ${id}`);
      agentFields.set(id, readAgentFields(record.fields, id));
    }
    if (kind === "assert") {
      readRequiredStepString(record, "path", `Assert step ${id}`);
    }
    if (record.onFail !== undefined) {
      const isCheck = kind === "compare" || kind === "assert";
      if (!(isCheck && (record.onFail === "fail" || record.onFail === "skip"))) {
        throw new Error(isCheck ? `Step ${id} has invalid onFail: ${String(record.onFail)}. Use fail | skip.` : `Step ${id} cannot use onFail. Only compare and assert steps can.`);
      }
    }
    if (kind === "template") {
      readRequiredStepString(record, "template", `Template step ${id}`, {
        label: "template text"
      });
    }
    const refs = collectTemplateRefs(record);
    for (const ref of refs) {
      validateTemplateRef(ref, priorStepIds, id, agentFields);
    }
    priorStepIds.add(id);
  }
  if (summarizeCount === 0) {
    throw new Error("Workflow must end with a summarize step.");
  }
}
function asStepRecord(step, index) {
  const record = JSON.parse(JSON.stringify(step));
  if (!isWorkflowRecord(record)) {
    throw new Error(`Step ${index + 1} must be an object.`);
  }
  return record;
}
function readStepId(step, index) {
  const id = readString(step.id)?.trim() ?? "";
  if (!id) {
    throw new Error(`Step ${index + 1} is missing an id.`);
  }
  return id;
}
function readStepKind(step, id) {
  const kind = readString(step.kind)?.trim() ?? "";
  if (!kind) {
    if (readString(step.type)?.trim()) {
      throw new Error(`Step ${id} uses type; use kind instead (${WORKFLOW_STEP_KINDS.join(" | ")}).`);
    }
    throw new Error(`Step ${id} is missing kind (${WORKFLOW_STEP_KINDS.join(" | ")}).`);
  }
  if (!isWorkflowStepKind(kind)) {
    throw new Error(`Step ${id} has invalid kind: ${kind}. Use ${WORKFLOW_STEP_KINDS.join(" | ")}.`);
  }
  return kind;
}
function readString(value) {
  return value === String(value) ? value : null;
}
function isWorkflowRecord(value) {
  return value instanceof Object && !Array.isArray(value);
}
function isWorkflowStepKind(value) {
  return WORKFLOW_STEP_KINDS.some((kind) => kind === value);
}
function isWorkflowCompareOp(value) {
  return WORKFLOW_COMPARE_OPS.some((op) => op === value);
}
function readRequiredStepString(step, key, prefix, options) {
  const value = readString(step[key])?.trim() ?? "";
  if (value) {
    return value;
  }
  const alias = options?.alias;
  if (alias && readString(step[alias])?.trim()) {
    throw new Error(`${prefix} uses ${alias}; use ${key} instead.`);
  }
  throw new Error(`${prefix} is missing ${options?.label ?? key}.`);
}
function readAgentFields(value, id) {
  if (!isWorkflowRecord(value) || Object.keys(value).length === 0) {
    throw new Error(`Agent step ${id} requires fields: an object of output keys, e.g. { "decision": "act | ignore" }.`);
  }
  for (const [key, note] of Object.entries(value)) {
    if (!AGENT_FIELD_PATTERN.test(key)) {
      throw new Error(`Agent step ${id} has invalid field name: ${key}. Use letters, digits, and _.`);
    }
    if (readString(note) === null) {
      throw new Error(`Agent step ${id} field ${key} must describe its value as text.`);
    }
  }
  return new Set(Object.keys(value));
}
function parseAgentReply(reply, fields, stepId) {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  let parsed;
  try {
    parsed = start === -1 ? undefined : JSON.parse(reply.slice(start, end + 1));
  } catch {
    parsed = undefined;
  }
  if (!isWorkflowRecord(parsed)) {
    throw new Error(`Agent step ${stepId} did not reply with a JSON object.`);
  }
  const record = parsed;
  const missing = Object.keys(fields).find((key) => record[key] === undefined);
  if (missing) {
    throw new Error(`Agent step ${stepId} reply is missing field: ${missing}`);
  }
  return Object.fromEntries(Object.keys(fields).map((key) => [key, record[key]]));
}
function validateTemplateRef(ref, priorStepIds, currentStepId, agentFields) {
  if (ref.startsWith("input.")) {
    return;
  }
  if (ref.startsWith("steps.")) {
    const [, stepId] = ref.split(".");
    if (!stepId) {
      throw new Error(`Invalid template reference: ${ref}`);
    }
    if (stepId === currentStepId) {
      throw new Error(`Step ${currentStepId} cannot reference its own output (${ref}).`);
    }
    if (!priorStepIds.has(stepId)) {
      throw new Error(`Step ${currentStepId} references unknown step in template: ${ref}`);
    }
    const field = ref.split(".")[2];
    const declared = agentFields.get(stepId);
    if (field && declared && !declared.has(field)) {
      throw new Error(`Step ${currentStepId} references ${ref}, but agent step ${stepId} declares only: ${[...declared].join(", ")}`);
    }
    return;
  }
  throw new Error(`Invalid template reference: ${ref}`);
}
function containsValue(haystack, needle) {
  const haystackString = readString(haystack);
  const needleString = readString(needle);
  if (haystackString !== null && needleString !== null) {
    return haystackString.includes(needleString);
  }
  if (Array.isArray(haystack)) {
    return haystack.some((entry) => deepEqual(entry, needle));
  }
  return false;
}
function toNumber(value) {
  const numberValue = Number(value);
  if (value === numberValue && Number.isFinite(numberValue)) {
    return numberValue;
  }
  const stringValue = readString(value);
  if (stringValue !== null && stringValue.trim()) {
    const parsed = Number(stringValue);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function deepEqual(left, right) {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!(Array.isArray(left) && Array.isArray(right))) {
      return false;
    }
    if (left.length !== right.length) {
      return false;
    }
    return left.every((entry, index) => deepEqual(entry, right[index]));
  }
  if (!(isWorkflowRecord(left) && isWorkflowRecord(right))) {
    return false;
  }
  const leftRecord = left;
  const rightRecord = right;
  const keys = new Set([
    ...Object.keys(leftRecord),
    ...Object.keys(rightRecord)
  ]);
  for (const key of keys) {
    if (!deepEqual(leftRecord[key], rightRecord[key])) {
      return false;
    }
  }
  return true;
}

// src/workflow-runner.ts
class WorkflowRunner {
  workflowService;
  agentService;
  constructor(workflowService, agentService) {
    this.workflowService = workflowService;
    this.agentService = agentService;
  }
  async run(workflowId, runtimeInput = {}) {
    const workflow = await this.workflowService.get(workflowId);
    if (!workflow) {
      throw new Error("Workflow not found.");
    }
    if (!workflow.enabled) {
      return { error: "Workflow is disabled.", skipped: true };
    }
    const orgId = workflow.orgId?.trim();
    if (!orgId) {
      throw new Error("Workflow organization is missing.");
    }
    const run = await this.workflowService.createRun(workflowId, runtimeInput);
    try {
      const output = await this.executeWorkflow(orgId, workflow, run.id, runtimeInput);
      const completedRun = await this.workflowService.completeRun(run.id, workflowId, output === null ? { skipped: true } : { output });
      if (completedRun.status === "failed") {
        return {
          error: completedRun.error ?? "Workflow run failed.",
          runId: run.id,
          status: "failed"
        };
      }
      if (output === null) {
        return { runId: run.id, status: "skipped" };
      }
      return {
        output: completedRun.output ?? output,
        runId: run.id,
        status: "completed"
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.workflowService.completeRun(run.id, workflowId, {
        error: message
      });
      return { error: message, runId: run.id, status: "failed" };
    }
  }
  async executeWorkflow(orgId, workflow, runId, runtimeInput) {
    const stepOutputs = {};
    const bag = () => buildReceiptBag(runtimeInput, stepOutputs);
    for (const [position, step] of workflow.steps.entries()) {
      if (step.kind === "summarize") {
        continue;
      }
      let failure;
      const stepRecord = await this.workflowService.createRunStep(runId, step, position);
      try {
        const result = await this.executeDataStep(step, bag(), {
          orgId,
          profileId: workflow.profileId,
          runId,
          workflowId: workflow.id
        });
        const filtered = Boolean(result.error) && (step.kind === "compare" || step.kind === "assert") && step.onFail === "skip";
        await this.workflowService.updateRunStep(runId, stepRecord.id, {
          error: filtered ? undefined : result.error,
          input: result.input,
          output: result.output,
          status: filtered ? "skipped" : result.error ? "failed" : "completed"
        });
        if (filtered) {
          return null;
        }
        if (result.error) {
          failure = result.error;
        } else {
          stepOutputs[step.id] = result.output;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.workflowService.updateRunStep(runId, stepRecord.id, {
          error: message,
          status: "failed"
        });
        throw new Error(message);
      }
      if (failure) {
        throw new Error(failure);
      }
    }
    const summarizeStep = workflow.steps.find((step) => step.kind === "summarize");
    if (!summarizeStep || summarizeStep.kind !== "summarize") {
      throw new Error("Workflow summarize step is missing.");
    }
    const summarizeRecord = await this.workflowService.createRunStep(runId, summarizeStep, workflow.steps.length - 1);
    try {
      const output = await this.agentService.runWorkflowSummarize(orgId, workflow.profileId, summarizeStep.prompt, bag());
      await this.workflowService.updateRunStep(runId, summarizeRecord.id, {
        input: { prompt: summarizeStep.prompt },
        output: { output },
        status: "completed"
      });
      return output;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.workflowService.updateRunStep(runId, summarizeRecord.id, {
        error: message,
        status: "failed"
      });
      throw new Error(message);
    }
  }
  async executeDataStep(step, bag, context) {
    if (step.kind === "tool") {
      const input = parseWorkflowRecord(resolveWorkflowValue(parseWorkflowValue(step.input), bag));
      const output = await this.agentService.executeTool(context.profileId, step.tool, input, context.runId, context.workflowId);
      const toolError = readToolError(output);
      return toolError ? { error: toolError, input, output } : { input, output };
    }
    if (step.kind === "compare") {
      const left = resolveWorkflowValue(step.left, bag);
      const right = resolveWorkflowValue(step.right, bag);
      const result = executeCompare({
        left: parseWorkflowValue(left),
        op: step.op,
        right: parseWorkflowValue(right),
        tolerance: step.tolerance
      });
      const input = { left, op: step.op, right };
      if (!result.ok) {
        return {
          error: `Compare step ${step.id} failed: ${JSON.stringify(result)}`,
          input,
          output: result
        };
      }
      return { input, output: result };
    }
    if (step.kind === "assert") {
      const result = executeAssert({
        bag,
        expected: parseWorkflowValue(step.expected),
        path: step.path
      });
      const input = { expected: result.expected, path: step.path };
      if (!result.ok) {
        return {
          error: `Assert step ${step.id} failed: expected ${JSON.stringify(result.expected)}, got ${JSON.stringify(result.actual)}`,
          input,
          output: result
        };
      }
      return { input, output: result };
    }
    if (step.kind === "agent") {
      const prompt = [
        resolveTemplateString(step.prompt, bag),
        "",
        "Reply with only one JSON object and no other text. Use exactly these keys:",
        ...Object.entries(step.fields).map(([key, note]) => `- ${key}: ${note}`)
      ].join(`
`);
      const reply = await this.agentService.runWorkflowSummarize(context.orgId, context.profileId, prompt, bag);
      const input = { fields: step.fields, prompt };
      try {
        return { input, output: parseAgentReply(reply, step.fields, step.id) };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
          input,
          output: reply
        };
      }
    }
    if (step.kind === "template") {
      const output = resolveTemplateString(step.template, bag);
      return { input: { template: step.template }, output };
    }
    throw new Error("Unsupported workflow step kind.");
  }
}
function readToolError(output) {
  if (!(output instanceof Object) || Array.isArray(output)) {
    return null;
  }
  const record = parseWorkflowRecord(output);
  const error = record.error;
  if (error === undefined || error === null || error !== String(error) || !error.trim()) {
    return null;
  }
  return Object.keys(record).length === 1 ? error : null;
}

// src/workflow-service.ts
import { Database } from "bun:sqlite";
function validateWorkflowInput(input) {
  const name = input.name?.trim() ?? "";
  if (!name) {
    throw new Error("Workflow name is required.");
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    throw new Error("Workflow steps are required.");
  }
}

class WorkflowService {
  orgId;
  db;
  constructor(path, orgId) {
    this.orgId = orgId;
    this.db = new Database(path, { strict: true });
    if (path !== ":memory:") {
      this.db.exec("PRAGMA synchronous = EXTRA");
    }
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  }
  close() {
    this.db.close();
  }
  async listForOrg() {
    return this.db.query("SELECT data FROM workflows ORDER BY rowid DESC").all().map((row) => JSON.parse(row.data));
  }
  async get(id) {
    const row = this.db.query("SELECT data FROM workflows WHERE id = ?").get(id);
    return row ? JSON.parse(row.data) : null;
  }
  async create(input, profileId, allowedTools) {
    validateWorkflowInput(input);
    validateWorkflowSteps(input.steps, allowedTools);
    const now = new Date().toISOString();
    const workflow = {
      ...input,
      createdAt: now,
      description: input.description?.trim() || input.name.trim(),
      enabled: input.enabled ?? true,
      id: `workflow_${crypto.randomUUID()}`,
      name: input.name.trim(),
      orgId: this.orgId,
      profileId,
      steps: input.steps.map((step) => ({ ...step, id: step.id.trim() })),
      updatedAt: now,
      version: 1
    };
    this.db.query("INSERT INTO workflows VALUES (?, ?)").run(workflow.id, JSON.stringify(workflow));
    return workflow;
  }
  async update(id, input, allowedTools) {
    const existing = await this.get(id);
    if (!existing) {
      throw new Error("Workflow not found.");
    }
    const workflow = {
      ...existing,
      ...input,
      id,
      orgId: this.orgId,
      updatedAt: new Date().toISOString(),
      version: existing.version + 1
    };
    validateWorkflowInput(workflow);
    validateWorkflowSteps(workflow.steps, allowedTools);
    this.db.query("UPDATE workflows SET data = ? WHERE id = ?").run(JSON.stringify(workflow), id);
    return workflow;
  }
  async delete(id) {
    this.expireRuns();
    return this.db.transaction(() => {
      if (this.db.query("SELECT id FROM runs WHERE workflow_id = ? AND lease_until IS NOT NULL").get(id)) {
        throw new Error("Workflow is running.");
      }
      return this.db.query("DELETE FROM workflows WHERE id = ?").run(id).changes > 0;
    }).immediate();
  }
  expireRuns() {
    this.db.transaction(() => {
      const expired = this.db.query("SELECT id, data FROM runs WHERE lease_until < ?").all(Date.now());
      for (const row of expired) {
        const data = {
          ...JSON.parse(row.data),
          completedAt: new Date().toISOString(),
          error: "Workflow execution was interrupted.",
          status: "failed"
        };
        this.db.query("UPDATE runs SET data = ?, lease_until = NULL WHERE id = ?").run(JSON.stringify(data), row.id);
      }
    }).immediate();
  }
  async listRuns(workflowId) {
    this.expireRuns();
    return this.db.query("SELECT data FROM runs WHERE workflow_id = ? ORDER BY rowid DESC LIMIT 20").all(workflowId).map((row) => {
      const run = JSON.parse(row.data);
      return { ...run, steps: this.steps(run.id) };
    });
  }
  steps(runId) {
    return this.db.query("SELECT data FROM steps WHERE run_id = ? ORDER BY position").all(runId).map((row) => JSON.parse(row.data));
  }
  async getRun(workflowId, runId) {
    this.expireRuns();
    const row = this.db.query("SELECT data FROM runs WHERE workflow_id = ? AND id = ?").get(workflowId, runId);
    return row ? { ...JSON.parse(row.data), steps: this.steps(runId) } : null;
  }
  async deleteRun(workflowId, runId) {
    this.expireRuns();
    return this.db.query("DELETE FROM runs WHERE id = ? AND workflow_id = ? AND lease_until IS NULL").run(runId, workflowId).changes > 0;
  }
  async createRun(workflowId, input) {
    this.expireRuns();
    const run = {
      completedAt: null,
      error: null,
      id: `wfrun_${crypto.randomUUID()}`,
      input,
      output: null,
      startedAt: new Date().toISOString(),
      status: "running",
      workflowId
    };
    this.db.transaction(() => {
      if (this.db.query("SELECT id FROM runs WHERE workflow_id = ? AND lease_until IS NOT NULL").get(workflowId)) {
        throw new Error("Workflow is already running.");
      }
      this.db.query("INSERT INTO runs VALUES (?, ?, ?, ?)").run(run.id, workflowId, JSON.stringify(run), Date.now() + 300000);
      this.db.query("UPDATE workflows SET data = json_set(data, '$.lastRunAt', ?) WHERE id = ?").run(run.startedAt, workflowId);
    }).immediate();
    return run;
  }
  async createRunStep(runId, step, position) {
    const record = {
      completedAt: null,
      error: null,
      id: `wfstep_${crypto.randomUUID()}`,
      input: null,
      kind: step.kind,
      output: null,
      runId,
      startedAt: new Date().toISOString(),
      status: "running",
      stepId: step.id
    };
    this.db.query("INSERT INTO steps VALUES (?, ?, ?, ?)").run(record.id, runId, position, JSON.stringify(record));
    return record;
  }
  async updateRunStep(runId, id, result) {
    const record = this.steps(runId).find((step) => step.id === id);
    if (!record) {
      throw new Error("Workflow run step not found.");
    }
    this.db.query("UPDATE steps SET data = ? WHERE id = ? AND run_id = ?").run(JSON.stringify({
      ...record,
      ...result,
      completedAt: new Date().toISOString()
    }), id, runId);
  }
  async completeRun(id, workflowId, result) {
    const row = this.db.query("SELECT data FROM runs WHERE id = ? AND workflow_id = ?").get(id, workflowId);
    if (!row) {
      throw new Error("Workflow run not found.");
    }
    const { skipped, ...fields } = result;
    const run = {
      ...JSON.parse(row.data),
      ...fields,
      completedAt: new Date().toISOString(),
      status: result.error ? "failed" : skipped ? "skipped" : "completed"
    };
    const { changes } = this.db.query("UPDATE runs SET data = ?, lease_until = NULL WHERE id = ? AND lease_until IS NOT NULL").run(JSON.stringify(run), id);
    if (!changes) {
      const stored = this.db.query("SELECT data FROM runs WHERE id = ?").get(id);
      if (!stored) {
        throw new Error("Workflow run not found.");
      }
      return { ...JSON.parse(stored.data), steps: this.steps(id) };
    }
    return { ...run, steps: this.steps(id) };
  }
  importLegacy(workflows) {
    return this.db.transaction(() => {
      if (this.db.query("SELECT value FROM metadata WHERE key = 'legacy_imported'").get()) {
        return { imported: 0 };
      }
      let imported = 0;
      for (const { workflow, runs } of workflows) {
        if (workflow.orgId !== this.orgId) {
          throw new Error("Workflow organization mismatch.");
        }
        const inserted = this.db.query("INSERT OR IGNORE INTO workflows VALUES (?, ?)").run(workflow.id, JSON.stringify(workflow));
        if (!inserted.changes) {
          continue;
        }
        imported++;
        for (const run of runs) {
          if (run.workflowId !== workflow.id) {
            throw new Error("Workflow run mismatch.");
          }
          const { steps = [], ...data } = run;
          if (data.status === "running") {
            Object.assign(data, {
              completedAt: new Date().toISOString(),
              error: "Run interrupted before import.",
              status: "failed"
            });
          }
          this.db.query("INSERT INTO runs VALUES (?, ?, ?, NULL)").run(run.id, workflow.id, JSON.stringify(data));
          for (const [position, step] of steps.entries()) {
            this.db.query("INSERT INTO steps VALUES (?, ?, ?, ?)").run(step.id, run.id, position, JSON.stringify(step));
          }
        }
      }
      this.db.query("INSERT INTO metadata VALUES ('legacy_imported', 'true')").run();
      return { imported };
    }).immediate();
  }
}

// src/actions.ts
async function run(input, context) {
  if (!context.databasePath) {
    throw new Error("Workflow database is unavailable.");
  }
  const service = new WorkflowService(context.databasePath, context.orgId);
  const host = context.host;
  try {
    if (context.actionKey === "database") {
      return input.table ? await host({ op: "workflow_database", table: input.table }) : await host({ op: "workflow_database" });
    }
    if (context.actionKey === "profiles") {
      return await host({ op: "profiles" });
    }
    if (context.actionKey === "import_legacy") {
      const legacy = await host({ op: "legacy_workflows" });
      return parseWorkflowValue(await service.importLegacy(legacy));
    }
    if (context.actionKey === "list_workflows") {
      return parseWorkflowValue(await service.listForOrg());
    }
    const existing = input.workflowId ? await service.get(input.workflowId) : null;
    if (input.workflowId && !existing) {
      throw new Error("Workflow not found.");
    }
    if (context.actionKey === "get_workflow") {
      return parseWorkflowValue(existing);
    }
    if (context.actionKey === "runs") {
      return parseWorkflowValue(await service.listRuns(input.workflowId));
    }
    if (context.actionKey === "get_run") {
      return parseWorkflowValue(await service.getRun(input.workflowId, input.runId));
    }
    if (context.actionKey === "delete_run") {
      return {
        deleted: await service.deleteRun(input.workflowId, input.runId)
      };
    }
    if (context.actionKey === "delete_workflow") {
      return { deleted: await service.delete(input.workflowId) };
    }
    const profileId = input.agentId || existing?.profileId || context.profileId;
    const profiles = await host({ op: "profiles" });
    const agentId = profileId || profiles.find((profile) => profile.isDefault)?.id;
    if (!(agentId && profiles.some((profile) => profile.id === agentId))) {
      throw new Error("Profile not found.");
    }
    if (context.actionKey === "tools") {
      return await host({ agentId, op: "tools" });
    }
    const runner = new WorkflowRunner(service, {
      executeTool: (id, name, args, runId, workflowId) => host({
        agentId: id,
        input: args,
        name,
        op: "execute_tool",
        runId,
        workflowId
      }),
      runWorkflowSummarize: async (_org, id, prompt, bag) => host({ agentId: id, bag, op: "summarize", prompt })
    });
    if (context.actionKey === "test_step") {
      const started = Date.now();
      try {
        const steps = input.steps ?? [];
        const index = steps.findIndex((entry) => entry.id === input.stepId);
        const step = steps[index];
        if (!step || step.kind === "summarize") {
          throw new Error("Choose a tool, compare, assert, template, or agent step.");
        }
        const earlier = steps.slice(0, index);
        const tools = await host({ agentId, op: "tools" });
        validateWorkflowSteps([
          ...earlier,
          step,
          { id: "__try_summary", kind: "summarize", prompt: "-" }
        ], new Set([
          ...tools.map((tool) => tool.name),
          ...earlier.flatMap((entry) => entry.kind === "tool" ? [entry.tool] : [])
        ]));
        const [latest] = existing ? await service.listRuns(existing.id) : [];
        const outputs = Object.fromEntries((latest?.steps ?? []).filter((receipt) => receipt.status === "completed").map((receipt) => [
          receipt.stepId,
          parseWorkflowValue(receipt.output)
        ]));
        const result = await runner.executeDataStep(step, buildReceiptBag(input.input ?? parseWorkflowRecord(latest?.input ?? {}), outputs), {
          orgId: context.orgId,
          profileId: agentId,
          runId: `test_${crypto.randomUUID()}`,
          workflowId: existing?.id ?? "draft"
        });
        return { ...result, durationMs: Date.now() - started };
      } catch (error) {
        return {
          durationMs: Date.now() - started,
          error: error instanceof Error ? error.message : String(error)
        };
      }
    }
    if (context.actionKey === "create_workflow" || context.actionKey === "update_workflow") {
      const tools = await host({ agentId, op: "tools" });
      const allowed = new Set(tools.map((tool) => tool.name));
      const changes = { profileId: agentId };
      for (const key of ["name", "description", "steps", "enabled"]) {
        if (input[key] !== undefined) {
          Object.assign(changes, { [key]: input[key] });
        }
      }
      if (context.actionKey === "create_workflow") {
        if (!(changes.name && changes.steps)) {
          throw new Error("Workflow name and steps are required.");
        }
        const request = {
          ...changes,
          description: changes.description ?? changes.name,
          name: changes.name,
          steps: changes.steps
        };
        return parseWorkflowValue(await service.create(request, agentId, allowed));
      }
      return parseWorkflowValue(await service.update(input.workflowId, changes, allowed));
    }
    if (context.actionKey === "run_workflow") {
      const result = await runner.run(input.workflowId, input.input ?? {});
      if (result.skipped) {
        throw new Error(result.error ?? "Workflow run skipped.");
      }
      const completed = await service.getRun(input.workflowId, result.runId);
      return {
        ...result,
        name: existing.name,
        run: completed,
        status: result.status,
        workflowId: existing.id
      };
    }
    throw new Error("Unknown workflow action.");
  } finally {
    service.close();
  }
}
export {
  run
};
