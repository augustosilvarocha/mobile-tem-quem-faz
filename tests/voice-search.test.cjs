const assert = require("node:assert/strict");
const { test } = require("node:test");
const loadTypeScript = require("./load-typescript.cjs");

function runtime(options = {}) {
  const cached = [], logs = [];
  let time = 0;
  class File { exists = options.exists ?? true; size = options.size ?? 100; }
  class FormData { entries = []; append(...args) { this.entries.push(args); } }
  const load = loadTypeScript({ mocks: {
    "expo-file-system": { File }, "react-native": { Platform: { OS: options.platform ?? "android" } },
    "./provider.service": { cacheProviderSearchResult: (...args) => cached.push(args) },
    "../config/api-url": { resolveApiUrl: () => "https://api.example.test/api" },
  }, globals: {
    FormData, fetch: options.fetch ?? (async () => Response.json({ text: "encanador", providers: [] })),
    process: { env: { EXPO_PUBLIC_VOICE_SEARCH_TIMEOUT_MS: "1000", EXPO_PUBLIC_VOICE_METRICS: String(options.metrics ?? false) } },
    performance: { now: () => time }, console: { info: (...args) => logs.push(args) },
  } });
  return { load, cached, logs, advance: (ms) => { time += ms; } };
}

test("voice request uses HTTPS, caches valid providers and sends a cancellable signal", async () => {
  let called;
  const rt = runtime({ fetch: async (url, options) => {
    called = { url, options }; return Response.json({ text: " encanador ", providers: [] });
  } });
  const text = await rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a");
  assert.equal(text, "encanador");
  assert.equal(called.url, "https://api.example.test/api/search/audio/");
  assert.equal(called.options.signal.aborted, false);
  assert.equal(called.options.body.entries[0][1].type, "audio/m4a");
  assert.equal(rt.cached.length, 1);
});

test("server error, detail and nested validation messages are displayed", async () => {
  for (const data of [{ error: "Falha controlada" }, { detail: "Falha controlada" }, { audio: ["Falha controlada"] }]) {
    const rt = runtime({ fetch: async () => Response.json(data, { status: 400 }) });
    await assert.rejects(rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a"),
      (error) => error.code === "validation" && !error.retryable && error.message.includes("Falha controlada"));
    assert.equal(rt.cached.length, 0);
  }
});

test("empty, malformed and non-string transcripts have actionable messages", async () => {
  for (const text of ["", "  ", 123, null]) {
    const rt = runtime({ fetch: async () => Response.json({ text }) });
    await assert.rejects(rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a"),
      (error) => error.message.includes("Grave novamente") && !error.retryable);
  }
  const rt = runtime({ fetch: async () => new Response("<html>failure</html>", { status: 502 }) });
  await assert.rejects(rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a"),
    (error) => error.retryable && !error.message.includes("<html>"));
});

test("missing, empty and oversized files are rejected before upload", async () => {
  for (const options of [{ size: 0 }, { size: 10 * 1024 * 1024 + 1 }, { exists: false }]) {
    let calls = 0;
    const rt = runtime({ ...options, fetch: async () => { calls++; } });
    await assert.rejects(rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a"),
      (error) => error.code === "validation");
    assert.equal(calls, 0);
  }
});

test("timeout bounds an unresponsive fetch, aborts it and ignores late responses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let respond, signal;
  const rt = runtime({ fetch: (_url, options) => { signal = options.signal; return new Promise(resolve => { respond = resolve; }); } });
  const pending = rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a");
  const rejected = assert.rejects(pending, (error) => error.code === "timeout" && error.retryable);
  t.mock.timers.tick(1000);
  await rejected;
  assert.equal(signal.aborted, true);
  respond(Response.json({ text: "late", providers: [] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rt.cached.length, 0);
});

test("user cancellation aborts the request and pre-cancelled attempts never upload", async () => {
  const controller = new AbortController();
  let called = 0;
  const rt = runtime({ fetch: async () => { called++; return new Promise(() => {}); } });
  const service = rt.load("./services/voice-search.service");
  const pending = service.transcribeVoiceSearch("file:///voice.m4a", { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.code === "cancelled");
  await assert.rejects(service.transcribeVoiceSearch("file:///voice.m4a", { signal: controller.signal }),
    (error) => error.code === "cancelled");
  assert.equal(called, 1);
});

test("network failures offer retry and a successful response clears its deadline", async (t) => {
  const failed = runtime({ fetch: async () => { throw new TypeError("private network detail"); } });
  await assert.rejects(failed.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a"),
    (error) => error.code === "network" && error.retryable && !error.message.includes("private"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  const rt = runtime({ fetch: async (_url, options) => { signal = options.signal; return Response.json({ text: "ok" }); } });
  await rt.load("./services/voice-search.service").transcribeVoiceSearch("file:///voice.m4a");
  t.mock.timers.tick(5000);
  assert.equal(signal.aborted, false);
});

const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function sessionFixture(options = {}) {
  const rt = runtime({ metrics: true });
  const { VoiceSearchSession } = rt.load("./services/voiceSearchSession");
  const states = [], transcripts = [], errors = [], recorded = [];
  let stops = 0, restores = 0, requests = 0;
  const deps = {
    platform: "android", prepare: async () => {}, record: (seconds) => recorded.push(seconds),
    stop: async () => { stops++; }, uri: () => "file:///voice.m4a", duration: () => 3000,
    restore: async () => { restores++; },
    transcribe: async () => { requests++; return "encanador"; },
    onState: (state) => states.push(state), onTranscript: (...args) => transcripts.push(args),
    onError: (...args) => errors.push(args), ...options,
  };
  const session = new VoiceSearchSession(deps);
  return { ...rt, session, states, transcripts, errors, recorded,
    stats: () => ({ stops, restores, requests }) };
}

test("recording stops just before the API's 120-second cap and completion only sends once", async () => {
  const rt = sessionFixture();
  await rt.session.start();
  const pending = rt.session.finish();
  rt.session.recordingFinished(false);
  await pending;
  assert.equal(rt.recorded[0], 119);
  assert.equal(rt.stats().requests, 1);
  assert.equal(rt.stats().stops, 1);
  assert.equal(rt.stats().restores, 1);
  assert.equal(rt.session.phase, "idle");
  assert.equal(rt.transcripts.length, 1);
});

test("native automatic stop transcribes without stopping twice", async () => {
  const rt = sessionFixture();
  await rt.session.start();
  rt.session.recordingFinished(false);
  await flush();
  assert.equal(rt.stats().stops, 0);
  assert.equal(rt.stats().requests, 1);
});

test("fallback duration timer stops and sends at the cap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rt = sessionFixture();
  await rt.session.start();
  t.mock.timers.tick(119000);
  await flush();
  assert.equal(rt.stats().stops, 1);
  assert.equal(rt.stats().requests, 1);
});

test("cancel and dispose suppress late navigation and retry uses a new signal", async () => {
  let respond;
  const rt = sessionFixture({ transcribe: () => new Promise(resolve => { respond = resolve; }) });
  await rt.session.start();
  const pending = rt.session.finish();
  await flush();
  rt.session.cancel();
  respond("late");
  await pending;
  assert.equal(rt.transcripts.length, 0);
  assert.equal(rt.session.phase, "idle");
  assert.equal(rt.load("./services/voiceSearchMetrics").getVoiceMeasurements()[0].status, "cancelled");
  rt.session.dispose();
  await rt.session.start();
  assert.equal(rt.recorded.length, 1);
});

test("retry is explicit and recovers from a transient failure", async () => {
  let count = 0;
  const signals = [];
  const rt = sessionFixture({ transcribe: async (_uri, options) => {
    signals.push(options.signal);
    if (++count === 1) {
      const { VoiceSearchError } = rt.load("./services/voice-search.service");
      throw new VoiceSearchError("timeout", "timeout", true);
    }
    return "encanador";
  } });
  await rt.session.start();
  await rt.session.finish();
  assert.equal(count, 1);
  assert.equal(typeof rt.errors[0][1], "function");
  await rt.session.retry();
  assert.equal(count, 2);
  assert.equal(rt.transcripts.length, 1);
  assert.equal(rt.recorded.length, 1);
  assert.notEqual(signals[0], signals[1]);
  assert.equal(signals[1].aborted, false);
});

test("permission failure and native recording errors restore recording state", async () => {
  const denied = sessionFixture({ prepare: async () => { throw new Error("Permita o microfone"); } });
  await denied.session.start();
  assert.equal(denied.session.phase, "idle");
  assert.equal(denied.recorded.length, 0);
  const rt = sessionFixture();
  await rt.session.start();
  rt.session.recordingFinished(true);
  await flush();
  assert.equal(rt.session.phase, "idle");
  assert.equal(rt.stats().restores, 1);
  assert.equal(rt.stats().requests, 0);
});

test("disposing during preparation does not start a recording later", async () => {
  let ready;
  const rt = sessionFixture({ prepare: () => new Promise(resolve => { ready = resolve; }) });
  const preparing = rt.session.start();
  await flush();
  rt.session.dispose();
  ready();
  await preparing;
  assert.equal(rt.recorded.length, 0);
  assert.equal(rt.stats().restores, 1);
});

test("metrics are opt-in, use monotonic durations and never collect speech or identity", () => {
  const off = runtime();
  assert.equal(off.load("./services/voiceSearchMetrics").beginVoiceMeasurement("android", 1000, "manual"), undefined);
  assert.equal(off.logs.length, 0);
  const rt = runtime({ metrics: true });
  const metrics = rt.load("./services/voiceSearchMetrics");
  const id = metrics.beginVoiceMeasurement("android", 1000, "manual");
  rt.advance(10); metrics.markVoiceRequest(id);
  rt.advance(200); metrics.markVoiceResponse(id);
  rt.advance(40); metrics.finishVoiceMeasurement(id, "results");
  metrics.finishVoiceMeasurement(id, "error");
  const result = metrics.getVoiceMeasurements()[0];
  assert.equal(result.request_ms, 200);
  assert.equal(result.until_response_ms, 210);
  assert.equal(result.until_results_ms, 250);
  assert.equal(rt.logs.length, 1);
  assert.equal(result.status, "results");
  assert.deepEqual(Object.keys(result).sort(), ["attempt_id", "started_at", "platform", "trigger", "audio_duration_ms", "timeout_ms", "request_ms", "until_response_ms", "until_results_ms", "elapsed_ms", "status"].sort());
});

test("web recordings upload the recorded blob with a supported filename", async () => {
  let called = 0;
  const rt = runtime({ platform: "web", fetch: async (_url, options) => {
    if (++called === 1) return new Response(new Blob(["real fixture"], { type: "audio/mp4" }));
    assert.equal(options.body.entries[0][2], "voice-search.m4a");
    return Response.json({ text: "encanador" });
  } });
  assert.equal(await rt.load("./services/voice-search.service").transcribeVoiceSearch("blob:local-recording"), "encanador");
  assert.equal(called, 2);
});

test("timing log exporter only keeps validated non-identifying fields", () => {
  const { parseMeasurements, summarize } = require("../scripts/summarize-voice-metrics.cjs");
  const measurement = { attempt_id: "voice-1", started_at: "2026-12-05T12:00:00Z", platform: "android",
    trigger: "manual", audio_duration_ms: 3000, timeout_ms: 180000, request_ms: 200,
    until_response_ms: 220, until_results_ms: 250, elapsed_ms: 250, status: "results",
    transcript: "private speech", phone: "private identity" };
  const line = `[voice-search-metrics] ${JSON.stringify(measurement)}`;
  const parsed = parseMeasurements(`${line}\n${line}\n[voice-search-metrics] invalid`);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.invalid, 1);
  assert.equal(parsed.rows[0].transcript, undefined);
  assert.equal(parsed.rows[0].phone, undefined);
  assert.equal(summarize(parsed.rows).until_results_completed.mean_ms, 250);
  assert.equal(summarize([]).until_results_completed.mean_ms, null);
});

test("recording can restart after a native stop failure", async () => {
  let first = true;
  const rt = sessionFixture({ stop: async () => {
    if (first) { first = false; throw new Error("native stop"); }
  } });
  await rt.session.start();
  await rt.session.finish();
  assert.equal(rt.session.phase, "idle");
  await rt.session.start();
  assert.equal(rt.session.phase, "recording");
  await rt.session.finish();
  assert.equal(rt.transcripts.length, 1);
});
