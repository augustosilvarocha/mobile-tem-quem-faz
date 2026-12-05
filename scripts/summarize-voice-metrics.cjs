// Local opt-in timing logs -> CSV/summary. Speech, transcripts and identity are never exported.
const fs = require("node:fs");
const path = require("node:path");
const fields = ["attempt_id", "started_at", "platform", "trigger", "audio_duration_ms", "timeout_ms",
  "request_ms", "until_response_ms", "until_results_ms", "elapsed_ms", "status"];

function parseMeasurements(log) {
  const rows = new Map();
  let invalid = 0;
  for (const line of log.split(/\r?\n/)) {
    const marker = "[voice-search-metrics]";
    const index = line.indexOf(marker);
    if (index < 0) continue;
    try {
      const data = JSON.parse(line.slice(index + marker.length).trim().replace(/\u001b\[[0-9;]*m/g, ""));
      if (!/^voice-\d+$/.test(data.attempt_id) || !Number.isFinite(Date.parse(data.started_at)) ||
        !["android", "ios", "web"].includes(data.platform) ||
        !["manual", "automatic", "retry"].includes(data.trigger) ||
        !["results", "empty", "error", "timeout", "cancelled", "abandoned"].includes(data.status)) throw new Error();
      const row = Object.fromEntries(fields.filter(field => data[field] !== undefined).map(field => [field, data[field]]));
      for (const key of fields.filter(field => field.endsWith("_ms"))) {
        if (row[key] !== undefined && (typeof row[key] !== "number" || !Number.isFinite(row[key]) || row[key] < 0)) throw new Error();
      }
      if (typeof row.elapsed_ms !== "number" || typeof row.audio_duration_ms !== "number" || typeof row.timeout_ms !== "number") throw new Error();
      rows.set(`${row.started_at}:${row.attempt_id}`, row);
    } catch { invalid++; }
  }
  return { rows: [...rows.values()], invalid };
}

function stats(values) {
  values = values.filter(value => typeof value === "number").sort((a, b) => a - b);
  const n = values.length;
  return { n, mean_ms: n ? values.reduce((sum, value) => sum + value, 0) / n : null,
    median_ms: n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null };
}

function summarize(rows) {
  const complete = rows.filter(row => row.status === "results" || row.status === "empty");
  return {
    total: rows.length, completed: complete.length,
    by_status: Object.fromEntries(["results", "empty", "error", "timeout", "cancelled", "abandoned"].map(
      status => [status, rows.filter(row => row.status === status).length])),
    request_completed: stats(complete.map(row => row.request_ms)),
    until_results_completed: stats(complete.map(row => row.until_results_ms)),
    scope: "Device measurements; includes network/navigation and approximate UI readiness, not physical display latency.",
  };
}

if (require.main === module) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("Uso: node scripts/summarize-voice-metrics.cjs entrada.log pasta_nova_saida");
    process.exitCode = 1;
  } else if (fs.existsSync(output)) {
    console.error("A pasta de saída já existe. Use outra para preservar a rodada anterior.");
    process.exitCode = 1;
  } else {
    const bytes = fs.readFileSync(input);
    const log = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString("utf16le") : bytes.toString("utf8");
    const { rows, invalid } = parseMeasurements(log);
    fs.mkdirSync(output, { recursive: true });
    const quote = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const csv = [fields.join(","), ...rows.map(row => fields.map(field => quote(row[field])).join(","))].join("\n");
    fs.writeFileSync(path.join(output, "tempos_celular.csv"), `\uFEFF${csv}\n`, "utf8");
    fs.writeFileSync(path.join(output, "resumo.json"), JSON.stringify({ ...summarize(rows), invalid_lines: invalid }, null, 2) + "\n");
    console.log(`${rows.length} medições exportadas; ${invalid} linhas inválidas. Nenhum tempo foi estimado.`);
  }
}

module.exports = { parseMeasurements, summarize };
