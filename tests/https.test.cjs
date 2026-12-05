const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const ts = require("typescript");
const { resolveApiUrl } = require("../config/api-url");
const appConfig = require("../app.config");
const withHttpApi = require("../plugins/withHttpApi");
const root = path.resolve(__dirname, "..");

function withEnv(values, action) {
  const previous = { ...process.env };
  for (const name of ["NODE_ENV", "EAS_BUILD_PROFILE", "EXPO_PUBLIC_API_URL"]) delete process.env[name];
  Object.assign(process.env, values);
  try { return action(); } finally { process.env = previous; }
}

// Compile the actual TypeScript services with the installed TypeScript compiler.
// Only native storage/router/fetch are replaced; no network or real token is used.
function loadServices({ dev = false, url = "https://api.example.test/api", fetch, expoFetch = fetch, storage = {} }) {
  const cache = new Map();
  const sandbox = vm.createContext({
    URL, Response, FormData, atob, fetch, __DEV__: dev,
    process: { env: { EXPO_PUBLIC_API_URL: url } },
  });
  const mocks = {
    "expo/fetch": { fetch: expoFetch },
    "expo-router": { router: { replace() {} } },
    "@/utils/authStorage": storage,
    "../config/api-url": { resolveApiUrl },
  };
  function load(name) {
    if (name in mocks) return mocks[name];
    const filename = path.join(root, "services", `${name.replace(/^\.\//, "")}.ts`);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    });
    const execute = vm.runInContext(`(function(require, module, exports) { ${outputText}\n})`, sandbox);
    execute(load, module, module.exports);
    return module.exports;
  }
  return load;
}

test("development accepts local HTTP, HTTPS and a localhost fallback", () => {
  assert.equal(resolveApiUrl(undefined, true), "http://localhost:8000/api");
  for (const url of ["http://192.168.1.20:8000/api", "http://10.0.2.2:8000/api", "https://api.example.test/api"]) {
    assert.equal(resolveApiUrl(` ${url}/// `, true), url);
  }
});

test("release requires an explicit HTTPS URL", () => {
  assert.equal(resolveApiUrl("https://api.example.test/api/", false), "https://api.example.test/api");
  for (const url of [undefined, "", "http://api.example.test/api", "HTTP://localhost/api", "http://15.229.27.200/api"]) {
    assert.throws(() => resolveApiUrl(url, false), /HTTPS/);
  }
});

test("invalid URLs, other protocols and embedded credentials are rejected", () => {
  for (const url of ["/api", "api.example.test", "https:api.example.test", "ftp://api.example.test/api", "https://user:pass@api.example.test/api", "https://api.example.test/api?key=x", "https://api.example.test/api#x", "https://api.example.test/a b"]) {
    assert.throws(() => resolveApiUrl(url, false));
  }
});

test("Expo refuses HTTP or missing API in preview, production and local release builds", () => {
  for (const values of [{ EAS_BUILD_PROFILE: "preview" }, { EAS_BUILD_PROFILE: "production" }, { NODE_ENV: "production" }]) {
    for (const url of [undefined, "http://localhost:8000/api"]) {
      withEnv({ ...values, ...(url ? { EXPO_PUBLIC_API_URL: url } : {}) }, () => {
        assert.throws(() => appConfig({ config: {} }), /HTTPS/);
      });
    }
    withEnv({ ...values, EXPO_PUBLIC_API_URL: "https://api.example.test/api" }, () => {
      assert.ok(appConfig({ config: {} }));
    });
  }
  withEnv({ EAS_BUILD_PROFILE: "development", EXPO_PUBLIC_API_URL: "http://192.168.1.20:8000/api" }, () => {
    assert.ok(appConfig({ config: {} }));
  });
});

test("runtime uses __DEV__ and rejects a release HTTP URL even without EAS", () => {
  assert.throws(() => loadServices({ url: "http://localhost:8000/api" })("./apiConfig"), /HTTPS/);
  assert.throws(() => loadServices({ url: "" })("./apiConfig"), /HTTPS/);
  assert.equal(loadServices({ dev: true, url: "http://10.0.2.2:8000/api/" })("./apiConfig").BASE_URL, "http://10.0.2.2:8000/api");
});

test("real Expo manifest mod denies cleartext in main/release, regardless of URL", async () => {
  for (const url of ["http://localhost:8000/api", "https://api.example.test/api", ""]) {
    const config = withEnv({ EXPO_PUBLIC_API_URL: url }, () => withHttpApi({}));
    const result = await config.mods.android.manifest({
      modRequest: {},
      modResults: { manifest: { application: [{ $: { "android:name": ".MainApplication", "android:usesCleartextTraffic": "true" } }] } },
    });
    const application = result.modResults.manifest.application[0].$;
    assert.equal(application["android:usesCleartextTraffic"], "false");
    assert.equal(application["android:networkSecurityConfig"], undefined);
    const ios = await config.mods.ios.infoPlist({ modRequest: {}, modResults: {} });
    assert.equal(ios.modResults.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  }
  const config = JSON.parse(readFileSync(path.join(root, "app.json"), "utf8")).expo;
  assert.ok(config.plugins.includes("./plugins/withHttpApi.js"));
  assert.equal(config.ios.infoPlist?.NSAppTransportSecurity?.NSAllowsArbitraryLoads, undefined);
  const eas = JSON.parse(readFileSync(path.join(root, "eas.json"), "utf8"));
  for (const profile of ["preview", "production"]) {
    const url = eas.build[profile].env?.EXPO_PUBLIC_API_URL;
    if (url) assert.match(url, /^https:\/\//);
    assert.notEqual(eas.build[profile].developmentClient, true);
  }
});

test("iOS release denies ATS exceptions while development retains local networking", async () => {
  for (const profile of ["preview", "production", "development"]) {
    const config = withEnv({ EAS_BUILD_PROFILE: profile }, () => withHttpApi({}));
    const result = await config.mods.ios.infoPlist({
      modRequest: {},
      modResults: { NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: true,
        NSExceptionDomains: { "example.test": { NSExceptionAllowsInsecureHTTPLoads: true } },
      } },
    });
    const ats = result.modResults.NSAppTransportSecurity;
    assert.equal(ats.NSAllowsArbitraryLoads, false);
    assert.equal(ats.NSAllowsArbitraryLoadsInMedia, false);
    assert.equal(ats.NSAllowsArbitraryLoadsInWebContent, false);
    assert.equal(ats.NSAllowsLocalNetworking, profile === "development");
    if (profile !== "development") assert.equal(Object.keys(ats.NSExceptionDomains).length, 0);
  }
});

test("authenticated API methods and native uploads send Bearer over HTTPS", async () => {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ ok: true });
  };
  const api = loadServices({ fetch: request })("./api");
  await api.api("/users/me/", "test-access");
  await api.apiPost("/providers/", {}, "test-access");
  await api.apiPatch("/users/me/", {}, "test-access");
  await api.apiDelete("/portfolios/1/", "test-access");
  await api.apiUpload("/providers/1/", new FormData(), { accessToken: "test-access" });
  assert.equal(calls.length, 5);
  for (const { url, init } of calls) {
    assert.match(url, /^https:\/\/api\.example\.test\/api\//);
    assert.equal(init.headers.Authorization, "Bearer test-access");
  }
});

test("401 renewal and the authenticated retry also use HTTPS", async () => {
  const calls = [];
  let saved;
  const request = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/auth/token/refresh/")) return Response.json({ access: "test-new-access" });
    return calls.length === 1 ? Response.json({}, { status: 401 }) : Response.json({ id: 1 });
  };
  const api = loadServices({ fetch: request, storage: {
    getAccessToken: async () => "test-old-access",
    getRefreshToken: async () => "test-refresh",
    saveTokens: async (...args) => { saved = args; },
  } })("./api");
  await api.api("/users/me/", "test-old-access");
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ url }) => url.startsWith("https://")));
  assert.equal(JSON.parse(calls[1].init.body).refresh, "test-refresh");
  assert.equal(calls[2].init.headers.Authorization, "Bearer test-new-access");
  assert.ok(saved);
});

test("development authenticated requests preserve local HTTP", async () => {
  let called;
  const api = loadServices({ dev: true, url: "http://192.168.1.20:8000/api", fetch: async (url) => {
    called = url;
    return Response.json({});
  } })("./api");
  await api.api("/users/me/", "test-local-token");
  assert.equal(called, "http://192.168.1.20:8000/api/users/me/");
});
