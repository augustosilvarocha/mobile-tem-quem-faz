import { VOICE_RECORDING_SECONDS } from "../config/voiceSearch";
import { VoiceSearchError } from "./voice-search.service";
import { beginVoiceMeasurement, finishVoiceMeasurement } from "./voiceSearchMetrics";

type Phase = "idle" | "preparing" | "recording" | "processing";
type Dependencies = {
  prepare: () => Promise<void>; record: (seconds: number) => void; stop: () => Promise<void>;
  uri: () => string | null; duration: () => number; restore: () => Promise<void>;
  transcribe: (uri: string, options: { signal: AbortSignal; measurementId?: string }) => Promise<string>;
  onState: (phase: Phase) => void; onTranscript: (text: string, measurementId?: string) => void;
  onError: (message: string, retry?: () => void, recordAgain?: () => void) => void;
  platform: string;
};

export class VoiceSearchSession {
  phase: Phase = "idle";
  private generation = 0;
  private active = true;
  private controller?: AbortController;
  private limitTimer?: ReturnType<typeof setTimeout>;
  private measurementId?: string;
  private lastUri?: string;
  private nativeWork: Promise<void> = Promise.resolve();
  constructor(private readonly deps: Dependencies) {}
  activate() { this.active = true; }
  private state(phase: Phase) { this.phase = phase; if (this.active) this.deps.onState(phase); }
  private async restore() { try { await this.deps.restore(); } catch { /* Preserve the original outcome. */ } }

  async start() {
    if (!this.active || this.phase !== "idle") return;
    const generation = ++this.generation;
    this.lastUri = undefined;
    this.state("preparing");
    try {
      const previous = this.nativeWork;
      const preparing = (async () => {
        await previous;
        await this.deps.prepare();
        if (!this.active || generation !== this.generation) { await this.restore(); return false; }
        return true;
      })();
      this.nativeWork = preparing.then(() => {}, () => {});
      if (!await preparing || !this.active || generation !== this.generation) return;
      this.state("recording");
      this.deps.record(VOICE_RECORDING_SECONDS);
      // Native callbacks may change phase synchronously inside record().
      if ((this.phase as Phase) === "recording") {
        this.limitTimer = setTimeout(() => { void this.finish(false, "automatic"); }, VOICE_RECORDING_SECONDS * 1000);
      }
    } catch (error) {
      await this.restore();
      if (this.active && generation === this.generation) {
        this.state("idle");
        this.deps.onError(error instanceof Error ? error.message : "Não foi possível iniciar a gravação. Tente novamente.");
      }
    }
  }

  async finish(alreadyStopped = false, trigger: "manual" | "automatic" = "manual") {
    if (!this.active || this.phase !== "recording") return;
    this.state("processing");
    clearTimeout(this.limitTimer);
    const generation = this.generation;
    this.controller = new AbortController();
    this.measurementId = beginVoiceMeasurement(this.deps.platform, this.deps.duration(), trigger);
    const stopping = (async () => {
      try { if (!alreadyStopped) await this.deps.stop(); }
      finally { await this.restore(); }
    })();
    this.nativeWork = stopping.catch(() => {});
    try {
      await stopping;
      if (!this.active || generation !== this.generation) return;
      const uri = this.deps.uri();
      if (!uri) throw new VoiceSearchError("Não foi possível localizar o áudio. Grave novamente.", "validation");
      this.lastUri = uri;
      await this.send(uri, generation);
    } catch (error) { this.failed(error, generation); }
  }

  private async send(uri: string, generation: number) {
    const text = await this.deps.transcribe(uri, { signal: this.controller!.signal, measurementId: this.measurementId });
    if (!this.active || generation !== this.generation) return;
    this.controller = undefined;
    this.state("idle");
    this.deps.onTranscript(text, this.measurementId);
  }

  private failed(error: unknown, generation: number) {
    if (!this.active || generation !== this.generation) return;
    this.controller = undefined;
    this.state("idle");
    const failure = error instanceof VoiceSearchError ? error :
      new VoiceSearchError("Não foi possível concluir a busca. Grave novamente ou digite o serviço.", "transcription");
    finishVoiceMeasurement(this.measurementId, failure.code === "timeout" ? "timeout" : "error");
    if (failure.code === "cancelled") return;
    this.deps.onError(failure.message, failure.retryable && this.lastUri ? () => { void this.retry(); } : undefined,
      () => { void this.start(); });
  }

  async retry() {
    if (!this.active || this.phase !== "idle" || !this.lastUri) return;
    const generation = ++this.generation;
    this.controller = new AbortController();
    this.measurementId = beginVoiceMeasurement(this.deps.platform, this.deps.duration(), "retry");
    this.state("processing");
    try { await this.send(this.lastUri, generation); }
    catch (error) { this.failed(error, generation); }
  }

  cancel() {
    if (this.phase !== "processing") return;
    ++this.generation;
    this.controller?.abort();
    this.controller = undefined;
    finishVoiceMeasurement(this.measurementId, "cancelled");
    this.state("idle");
  }

  async toggle() {
    if (this.phase === "processing") this.cancel();
    else if (this.phase === "recording") await this.finish();
    else if (this.phase === "idle") await this.start();
  }

  recordingFinished(hasError: boolean) {
    if (!this.active || this.phase !== "recording") return;
    if (!hasError) { void this.finish(true, "automatic"); return; }
    clearTimeout(this.limitTimer);
    this.nativeWork = this.restore();
    this.state("idle");
    this.deps.onError("A gravação foi interrompida. Confira o microfone e grave novamente.", undefined,
      () => { void this.start(); });
  }

  dispose() {
    this.active = false;
    ++this.generation;
    clearTimeout(this.limitTimer);
    this.controller?.abort();
    if (this.phase === "processing") finishVoiceMeasurement(this.measurementId, "abandoned");
    if (this.phase === "recording") this.nativeWork = this.deps.stop().catch(() => {}).then(() => this.restore());
    this.phase = "idle";
  }
}
