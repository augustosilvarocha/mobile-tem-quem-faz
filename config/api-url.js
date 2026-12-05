// Shared by Expo config and the runtime bundle. Never infer production from a URL.
function resolveApiUrl(value, isDevelopment) {
  const raw = (value || "").trim();
  if (!raw && !isDevelopment) {
    throw new Error("EXPO_PUBLIC_API_URL deve ser configurada com HTTPS para producao.");
  }
  const candidate = raw || "http://localhost:8000/api";
  if (!/^https?:\/\//i.test(candidate)) {
    throw new Error("EXPO_PUBLIC_API_URL deve ser uma URL absoluta HTTP ou HTTPS.");
  }
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("EXPO_PUBLIC_API_URL deve ser uma URL absoluta HTTP ou HTTPS.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname || url.username || url.password || url.search || url.hash ||
    /[\\\s]/.test(candidate)
  ) {
    throw new Error("EXPO_PUBLIC_API_URL invalida: use HTTP ou HTTPS sem credenciais ou parametros.");
  }
  if (!isDevelopment && url.protocol !== "https:") {
    throw new Error("EXPO_PUBLIC_API_URL exige HTTPS em producao.");
  }
  return url.toString().replace(/\/+$/, "");
}

function isDevelopmentBuild(environment) {
  return environment.NODE_ENV !== "production" &&
    (!environment.EAS_BUILD_PROFILE || environment.EAS_BUILD_PROFILE === "development");
}

module.exports = { resolveApiUrl, isDevelopmentBuild };
