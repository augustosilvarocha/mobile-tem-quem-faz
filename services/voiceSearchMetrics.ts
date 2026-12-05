import { VOICE_METRICS_ENABLED, VOICE_TIMEOUT_MS } from "../config/voiceSearch";

type Outcome = "results" | "empty" | "error" | "timeout" | "cancelled" | "abandoned";
type Measurement = {
  attempt_id: string; started_at: string; platform: string;
  trigger: "manual" | "automatic" | "retry";
  audio_duration_ms: number; timeout_ms: number;
  request_ms?: number; until_response_ms?: number; until_results_ms?: number;
  elapsed_ms?: number; status?: Outcome;
};
const records = new Map<string, { value: Measurement; start: number; requestStart?: number }>();
let sequence = 0;
const now = () => globalThis.performance?.now() ?? Date.now();

export function beginVoiceMeasurement(platform: string, duration: number, trigger: Measurement["trigger"]) {
  if (!VOICE_METRICS_ENABLED) return undefined;
  const id = `voice-${++sequence}`;
  records.set(id, { start: now(), value: {
    attempt_id: id, started_at: new Date().toISOString(), platform, trigger,
    audio_duration_ms: duration, timeout_ms: VOICE_TIMEOUT_MS,
  } });
  if (records.size > 100) records.delete(records.keys().next().value!);
  return id;
}

export function markVoiceRequest(id?: string) {
  const record = id ? records.get(id) : undefined;
  if (record && !record.value.status) record.requestStart = now();
}

export function markVoiceResponse(id?: string) {
  const record = id ? records.get(id) : undefined;
  if (!record || record.value.status) return;
  const time = now();
  record.value.until_response_ms = time - record.start;
  if (record.requestStart !== undefined) record.value.request_ms = time - record.requestStart;
}

export function finishVoiceMeasurement(id: string | undefined, status: Outcome) {
  const record = id ? records.get(id) : undefined;
  if (!record || record.value.status) return;
  record.value.status = status;
  record.value.elapsed_ms = now() - record.start;
  if (status === "results" || status === "empty") record.value.until_results_ms = record.value.elapsed_ms;
  // Opt-in local diagnostic: no query, transcript, URI, hostname, user or token.
  console.info("[voice-search-metrics]", JSON.stringify(record.value));
}

export function getVoiceMeasurements(): Measurement[] {
  return [...records.values()].map(({ value }) => ({ ...value }));
}
