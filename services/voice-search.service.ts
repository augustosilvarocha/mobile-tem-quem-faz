import { File } from "expo-file-system";
import { Platform } from "react-native";
import { BASE_URL } from "./apiConfig";
import { cacheProviderSearchResult, type Provider } from "./provider.service";
import { VOICE_MAX_BYTES, VOICE_TIMEOUT_MS } from "../config/voiceSearch";
import { markVoiceRequest, markVoiceResponse } from "./voiceSearchMetrics";

export class VoiceSearchError extends Error {
  constructor(message: string, public readonly code: "validation" | "network" | "timeout" | "cancelled" | "transcription",
    public readonly retryable = false) {
    super(message);
    this.name = "VoiceSearchError";
  }
}

function firstMessage(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value)) return firstMessage(value[0]);
  if (value && typeof value === "object") return firstMessage(Object.values(value)[0]);
}

function responseMessage(data: Record<string, unknown> | null) {
  return firstMessage(data?.error) || firstMessage(data?.detail) || firstMessage(data?.audio)
    || firstMessage(data?.file) || firstMessage(data?.non_field_errors);
}

export async function transcribeVoiceSearch(audioUri: string, options: {
  signal?: AbortSignal; measurementId?: string;
} = {}) {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => {
      controller.abort();
      reject(new VoiceSearchError("Busca cancelada.", "cancelled"));
    };
    if (options.signal?.aborted) { cancel(); return; }
    options.signal?.addEventListener("abort", cancel, { once: true });
    timeout = setTimeout(() => {
      controller.abort();
      reject(new VoiceSearchError("A busca demorou mais que o limite de espera. Verifique sua conexão e tente novamente.", "timeout", true));
    }, VOICE_TIMEOUT_MS);
  });
  const checkCancelled = () => {
    if (controller.signal.aborted) throw new VoiceSearchError("Busca cancelada.", "cancelled");
  };
  const request = async () => {
    checkCancelled();
    const uriName = audioUri.split("/").pop()?.split("?")[0] || "";
    const filename = uriName.includes(".") ? uriName : "voice-search.m4a";
    const extension = filename.split(".").pop()?.toLowerCase() ?? "m4a";
    const mime: Record<string, string> = {
      m4a: "audio/m4a", mp4: "audio/mp4", aac: "audio/aac", mp3: "audio/mpeg",
      wav: "audio/wav", webm: "audio/webm", ogg: "audio/ogg", "3gp": "audio/3gpp",
    };
    const formData = new FormData();
    if (Platform.OS === "web") {
      const blob = await (await fetch(audioUri, { signal: controller.signal })).blob();
      if (!blob.size) throw new VoiceSearchError("O áudio está vazio. Grave novamente.", "validation");
      if (blob.size > VOICE_MAX_BYTES) throw new VoiceSearchError("O áudio deve ter no máximo 10 MiB. Grave uma mensagem mais curta.", "validation");
      const webExtension = blob.type.includes("ogg") ? "ogg" : blob.type.includes("mp4") ? "m4a" : "webm";
      formData.append("audio", blob, `voice-search.${webExtension}`);
    } else {
      let exists: boolean, size: number;
      try { const file = new File(audioUri); exists = file.exists; size = file.size; }
      catch { throw new VoiceSearchError("Não foi possível ler o áudio. Grave novamente.", "validation"); }
      if (!exists || !Number.isFinite(size) || size <= 0) throw new VoiceSearchError("O áudio está vazio ou indisponível. Grave novamente.", "validation");
      if (size > VOICE_MAX_BYTES) throw new VoiceSearchError("O áudio deve ter no máximo 10 MiB. Grave uma mensagem mais curta.", "validation");
      formData.append("audio", { uri: audioUri, name: filename, type: mime[extension] || "audio/m4a" } as any);
    }
    checkCancelled();
    markVoiceRequest(options.measurementId);
    const response = await fetch(`${BASE_URL}/search/audio/`, {
      method: "POST", headers: { Accept: "application/json" }, body: formData, signal: controller.signal,
    });
    const body = await response.text();
    checkCancelled();
    markVoiceResponse(options.measurementId);
    let data: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch { /* Empty/invalid responses are handled below. */ }
    if (!response.ok) {
      const message = responseMessage(data) || "Não foi possível transcrever o áudio.";
      throw new VoiceSearchError(`${message} ${response.status === 400 || response.status === 413
        ? "Grave uma mensagem de até 2 minutos e 10 MiB. Você também pode digitar o serviço."
        : "Tente novamente, grave outra mensagem ou digite o serviço."}`,
      response.status < 500 ? "validation" : "transcription", response.status >= 500 || [408, 429].includes(response.status));
    }
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    if (!text) throw new VoiceSearchError("Não foi possível entender o áudio. Grave novamente, fale perto do microfone ou digite o serviço.", "transcription");
    checkCancelled();
    if (Array.isArray(data?.providers)) cacheProviderSearchResult(text, data.providers as Provider[]);
    return text;
  };
  try {
    return await Promise.race([interrupted, request()]);
  } catch (error) {
    if (error instanceof VoiceSearchError) throw error;
    throw new VoiceSearchError("Não foi possível conectar à busca por voz. Verifique sua conexão e tente novamente ou digite o serviço.", "network", true);
  } finally {
    clearTimeout(timeout);
    if (cancel) options.signal?.removeEventListener("abort", cancel);
  }
}
