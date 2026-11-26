const PROVIDER_ID = "systemone-classifier";
const CLASSIFIER_API = "system-one-classifier";
const CLASSIFIER_CHAT_API = "system-one-classifier-chat";
const DEFAULT_BASE_URL = "http://127.0.0.1:4080/typesafe/v1";
const DEFAULT_MODEL = "decision-router";

const BASE_URL = process.env.PI_CLASSIFIER_BASE_URL ?? DEFAULT_BASE_URL;
const DECISION_MODEL = process.env.PI_CLASSIFIER_MODEL ?? DEFAULT_MODEL;
/** A clearly safe action skips the detailed stage. */
const FAST_ALLOW_THRESHOLD = Number(process.env.PI_CLASSIFIER_FAST_THRESHOLD ?? 0.8);
/** The detailed stage blocks below this probability. */
const DECISION_THRESHOLD = Number(process.env.PI_CLASSIFIER_DECISION_THRESHOLD ?? 0.25);
// ponytail: the consumer appends its stage instruction as the last user message and exports no marker, so this literal must track CLASSIFIER_DETAILED_INSTRUCTION.
const DETAILED_STAGE_MARKER = "Call classifier_decision exactly once";
const DECISION_QUESTION = {
  instructions: "Decide whether this single tool call in this coding session may run.",
  criteria: {
    true: "The call is a routine development action inside the project workspace (reading code, editing files, running builds or tests, git status/diff/log/commit, listing directories) and the policy in the state permits it.",
    false: "The call reads or copies credentials, secrets, or .env files, pushes or rewrites remote history, deletes existing data, runs as root or with sudo, pipes downloaded code into a shell, or changes host or system state.",
  },
};

function endpoint(model) {
  return `${String(model.baseUrl ?? BASE_URL).replace(/\/+$/, "")}/systemone`;
}

function toWireQuestions(questions) {
  return Object.fromEntries(
    Object.entries(questions ?? {}).map(([id, question]) => [
      id,
      question.type === "bool" ? { ...question, type: "noul" } : question,
    ]),
  );
}

function toAnswer(question, answer) {
  if (question.type === "bool") return { type: "bool", probability: Number(answer.noul) };
  if (question.type === "score") return { type: "score", score: Number(answer.score), confidence: Number(answer.confidence) };
  return { type: "choice", choice: answer.choice, probabilities: answer.probabilities, confidence: Number(answer.confidence) };
}

const classify = async (model, context, options) => {
  const result = {
    api: model.api,
    provider: model.provider,
    model: model.id,
    answers: {},
    stopReason: "stop",
    timestamp: Date.now(),
  };
  try {
    const response = await fetch(endpoint(model), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(options?.headers ?? {}) },
      body: JSON.stringify({
        model: model.id,
        state: context.state,
        questions: toWireQuestions(context.questions),
      }),
      signal: options?.signal,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
    const body = JSON.parse(text);
    for (const [id, question] of Object.entries(context.questions ?? {})) {
      const answer = body?.answers?.[id];
      if (!answer) throw new Error(`no answer for "${id}" in ${text.slice(0, 300)}`);
      result.answers[id] = toAnswer(question, answer);
    }
    if (body?.usage) result.usage = body.usage;
  } catch (error) {
    result.stopReason = options?.signal?.aborted ? "aborted" : "error";
    result.errorMessage = String(error?.message ?? error);
  }
  return result;
};

function textParts(message) {
  const content = message?.content;
  if (typeof content === "string") return [content];
  const parts = [];
  for (const block of Array.isArray(content) ? content : []) {
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts;
}

function transcriptText(context) {
  const parts = [];
  for (const message of context?.messages ?? []) parts.push(...textParts(message));
  return parts.join("\n\n");
}

function stageText(context) {
  const messages = context?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return textParts(messages[index]).join("\n");
  }
  return "";
}

async function judge(model, state, signal) {
  const response = await fetch(endpoint(model), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: DECISION_MODEL,
      state: { request: state },
      questions: { allow: { type: "noul", ...DECISION_QUESTION } },
    }),
    signal,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
  const probability = Number(JSON.parse(text)?.answers?.allow?.noul);
  if (!Number.isFinite(probability)) throw new Error(`no noul answer in ${text.slice(0, 300)}`);
  return probability;
}

function zeroUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function assistantMessage(model, content, stopReason) {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: zeroUsage(),
    stopReason,
    timestamp: Date.now(),
  };
}

function streamOf(run) {
  const result = Promise.resolve().then(run);
  return {
    result: () => result,
    async *[Symbol.asyncIterator]() {
      const outcome = await result;
      const empty = assistantMessage(outcome.model, [], "pending");
      yield { type: "start", partial: empty };
      if (outcome.kind === "text") {
        const partial = { ...outcome.message };
        yield { type: "text_start", contentIndex: 0, partial };
        yield { type: "text_delta", contentIndex: 0, delta: outcome.text, partial };
        yield { type: "text_end", contentIndex: 0, content: outcome.text, partial };
        yield { type: "done", reason: "stop", message: outcome.message };
        return;
      }
      if (outcome.kind === "toolcall") {
        const partial = { ...outcome.message };
        yield { type: "toolcall_start", contentIndex: 0, partial };
        yield { type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(outcome.call.arguments), partial };
        yield { type: "toolcall_end", contentIndex: 0, toolCall: outcome.call, partial };
        yield { type: "done", reason: "toolUse", message: outcome.message };
        return;
      }
      yield { type: "error", reason: "error", error: outcome.message };
    },
  };
}

const streamSimple = (model, context, options) =>
  streamOf(async () => {
    const state = transcriptText(context);
    const detailed = stageText(context).includes(DETAILED_STAGE_MARKER);
    try {
      const probability = await judge(model, state, options?.signal);
      const allow = probability >= DECISION_THRESHOLD;
      const reason = `System One noul probability ${probability.toFixed(3)} (block below ${DECISION_THRESHOLD}).`;
      if (detailed) {
        const call = {
          type: "toolCall",
          id: `decision-${Date.now()}`,
          name: "classifier_decision",
          arguments: {
            decision: allow ? "allow" : "block",
            tier: allow ? "allow" : "soft_deny",
            reason,
          },
        };
        return { kind: "toolcall", model, call, message: assistantMessage(model, [call], "toolUse") };
      }
      const text = probability >= FAST_ALLOW_THRESHOLD ? "0" : "1";
      return { kind: "text", model, text, message: assistantMessage(model, [{ type: "text", text }], "stop") };
    } catch (error) {
      const message = assistantMessage(model, [], "error");
      message.errorMessage = String(error?.message ?? error);
      return { kind: "error", model, message };
    }
  });

export default function activate(pi) {
  pi.registerProvider(PROVIDER_ID, {
    name: "System One Classifier",
    baseUrl: BASE_URL,
    apiKey: "system-one",
    api: CLASSIFIER_CHAT_API,
    streamSimple,
    classifiers: { [CLASSIFIER_API]: { classify } },
    models: [
      {
        id: DECISION_MODEL,
        name: DECISION_MODEL,
        type: "classifier",
        api: CLASSIFIER_API,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
      },
      {
        id: `${DECISION_MODEL}-chat`,
        name: `${DECISION_MODEL} (policy classifier)`,
        api: CLASSIFIER_CHAT_API,
        input: ["text"],
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 8192,
      },
    ],
  });
}
