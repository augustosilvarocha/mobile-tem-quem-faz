const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

module.exports = function loadTypeScript({ mocks = {}, globals = {} } = {}) {
  const root = path.resolve(__dirname, "..");
  const cache = new Map();
  const context = vm.createContext({
    AbortController, URL, Response, Blob, FormData, performance, console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    process: { env: { EXPO_PUBLIC_API_URL: "https://api.example.test/api" } },
    __DEV__: false, ...globals,
  });
  function load(specifier, parent = path.join(root, "entry.ts")) {
    if (specifier in mocks) return mocks[specifier];
    let file = specifier.startsWith("@/") ? path.join(root, specifier.slice(2)) : path.resolve(path.dirname(parent), specifier);
    if (!fs.existsSync(file)) file += ".ts";
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: file,
    });
    vm.runInContext(`(function(require, module, exports) { ${outputText}\n})`, context)(
      (name) => load(name, file), module, module.exports
    );
    return module.exports;
  }
  return load;
};
