export const VOICE_MAX_SECONDS = 120;
// Leave one second for encoder/container rounding and native scheduling at the API boundary.
export const VOICE_RECORDING_SECONDS = VOICE_MAX_SECONDS - 1;
export const VOICE_MAX_BYTES = 10 * 1024 * 1024;

// Operational safeguard, not measured latency or a promise of response time.
const configuredTimeout = Number(process.env.EXPO_PUBLIC_VOICE_SEARCH_TIMEOUT_MS);
export const VOICE_TIMEOUT_MS = Number.isFinite(configuredTimeout) && configuredTimeout >= 1000 && configuredTimeout <= 600000
  ? configuredTimeout : 180000;
export const VOICE_METRICS_ENABLED = process.env.EXPO_PUBLIC_VOICE_METRICS === "true";
