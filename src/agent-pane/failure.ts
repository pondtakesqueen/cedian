// A run that ended in error, said for a person (spec §8.4: inline in the agent pane): what
// happened in one sentence, the one thing to do about it, and the provider's own words kept
// for a "Details" line. cedia sends why (`Failure`: its cause and the provider's error code);
// the receipt's text is the provider's raw message, which can be a whole JSON body with
// account links in it, so only its message is kept.

import type { Failure } from "../protocol/cedia.js";

/** What the failure card's button does: open a settings page, or open the model picker. */
export type FailureAct = "settings-models" | "settings-safety" | "pick-model";

export interface ExplainedFailure {
  /** The badge: a few words. */
  title: string;
  /** What happened and what it means, in one sentence. */
  sentence: string;
  action?: { act: FailureAct; label: string };
  /** The provider's message, cut to its words. */
  detail: string;
}

const PICK = { act: "pick-model", label: "Choose another model" } as const;
const MODELS = { act: "settings-models", label: "Open Models settings" } as const;

export function explainFailure(failure: Failure, raw: string): ExplainedFailure {
  const detail = providerMessage(raw);
  switch (failure.cause) {
    case "privacy":
      return { title: "Blocked by privacy", sentence: "This repo's privacy setting doesn't allow this model to see it.", action: { act: "settings-safety", label: "Open Safety settings" }, detail };
    case "refusal":
      return { title: "Model declined", sentence: "The model declined to answer this. Rephrase it, or try another model.", action: PICK, detail };
    case "empty_reply":
      return { title: "Empty reply", sentence: "The model sent back nothing. Send your message again to retry.", detail };
    case "api_error":
      break;
  }
  switch (failure.code) {
    case "auth":
      return { title: "Sign-in failed", sentence: "The model provider didn't accept the key or sign-in for this model.", action: MODELS, detail };
    case "quota":
      return { title: "Out of quota", sentence: "This model's plan or balance has run out; waiting won't help.", action: PICK, detail };
    case "rate_limit":
      return { title: "Rate limited", sentence: "The provider is limiting requests right now. Wait a minute, or try another model.", action: PICK, detail };
    case "overloaded":
      return { title: "Provider busy", sentence: "The provider is overloaded right now. Wait a minute, or try another model.", action: PICK, detail };
    case "context_length":
      return { title: "Thread too long", sentence: "This thread is longer than the model can read. Start a new thread, or pick a model with a longer context.", action: PICK, detail };
    case "network":
      return { title: "No connection", sentence: "Couldn't reach the model provider. Check the network, then send your message again.", detail };
    case "timeout":
      return { title: "Timed out", sentence: "The provider took too long to answer. Send your message again to retry.", detail };
    case "server":
      return { title: "Provider error", sentence: "The provider had an error on its side. Send your message again to retry.", detail };
    case "bad_request":
      return { title: "Request refused", sentence: "The provider refused the request as sent.", action: PICK, detail };
    default:
      return { title: "Model error", sentence: "The model provider returned an error.", detail };
  }
}

/**
 * The words of a provider's error: the `message` of a JSON body when the text is one (or ends
 * in one), else the text; one line, at most 200 characters.
 */
export function providerMessage(raw: string): string {
  const start = raw.indexOf("{");
  let text = raw;
  if (start >= 0) {
    try {
      const body = JSON.parse(raw.slice(start)) as { error?: { message?: unknown } | string; message?: unknown };
      const message = typeof body.error === "object" ? body.error?.message : body.error ?? body.message;
      if (typeof message === "string") text = message;
    } catch {
      // Not JSON after all: the text as it is.
    }
  }
  // A link in the provider's words can carry an account or workspace id: drop the sentence it is in.
  const sentences = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !/https?:\/\//.test(s));
  text = (kept.length ? kept.join(" ") : sentences.join(" ").replace(/https?:\/\/\S+/g, "")).trim();
  text = withoutIds(text);
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/**
 * `text` with what can name an account taken out, also where it has no link around it: an email,
 * a UUID, a prefixed id (`org-…`, `acct_…`, `wrk_…`, `user_…`, `proj_…`, `sk-…`), and any long
 * token of letters and digits. Each becomes "[id]".
 */
export function withoutIds(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[id]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]")
    .replace(/\b(?:org|acct|account|wrk|ws|user|usr|proj|project|team|sk|key|cus|sub)[-_][A-Za-z0-9_-]{3,}/gi, "[id]")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}\b/g, "[id]");
}
