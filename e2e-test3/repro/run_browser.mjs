import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const playwrightModule = process.env.E2E_PLAYWRIGHT_MODULE
  ? path.resolve(process.env.E2E_PLAYWRIGHT_MODULE)
  : "playwright";
const { chromium } = require(playwrightModule);

const root = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(root, "..");
const runtime = path.resolve(process.env.E2E_RUNTIME_DIR ?? path.join(packageRoot, ".runtime"));
const session = JSON.parse(fs.readFileSync(path.join(runtime, "session.json"), "utf8"));
const port = process.env.E2E_PORT ?? "8765";
const baseUrl = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;
const inputs = path.join(packageRoot, "materials");
const outputRoot = path.resolve(process.env.E2E_OUTPUT_DIR ?? path.join(packageRoot, ".runtime", "output"));
const initialDir = path.join(outputRoot, "initial");
const screenshots = path.join(outputRoot, "screenshots");
fs.mkdirSync(initialDir, { recursive: true });
fs.mkdirSync(screenshots, { recursive: true });

const cases = [
  { id: "M1", run: "tiny-224.md", uploadRun: true, metric: "top-1 accuracy", model: "MambaOut-Tiny", table: "Table 1", qualifier: "ImageNet, 224x224" },
  { id: "M2", run: "tiny-288.md", uploadRun: true, metric: "top-1 accuracy", model: "MambaOut-Tiny", table: "Table 1", qualifier: "ImageNet, 224x224" },
  { id: "M3", run: "base-224.md", uploadRun: true, metric: "top-1 accuracy", model: "MambaOut-Base", table: "Table 1", qualifier: "ImageNet, 224x224" },
  { id: "M4", run: "small-224.md", uploadRun: true, metric: "top-1 accuracy", model: "MambaOut-Small", table: "Table 1", qualifier: "ImageNet, 224x224" },
  { id: "M5", run: "femto-224.md", uploadRun: true, metric: "top-1 accuracy", model: "MambaOut-Femto", table: "Table 1", qualifier: "ImageNet, 224x224" },
  { id: "M6", run: "tiny-224.md", uploadRun: false, metric: "top-5 accuracy", model: "MambaOut-Tiny", table: "Table 1", qualifier: "ImageNet, 224x224" },
  { id: "M7", run: "tiny-224.md", uploadRun: false, metric: "top-1 accuracy", model: "MambaOut-Tiny", table: "Table 2", qualifier: "ImageNet, 224x224" },
];

const casesArg = process.argv.find((arg) => arg.startsWith("--cases="));
const selectedIds = casesArg ? new Set(casesArg.split("=")[1].split(",")) : null;
const selectedCases = selectedIds ? cases.filter((item) => selectedIds.has(item.id)) : cases;

const browser = await chromium.launch({
  headless: true,
  ...(process.env.E2E_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE }
    : {}),
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();

async function login() {
  await page.goto(`${baseUrl}/login`);
  await page.getByRole("textbox", { name: "邮箱" }).fill(session.email);
  await page.getByRole("textbox", { name: "密码" }).fill(session.password);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL("**/research");
}

async function optionExists(selector, label) {
  return page.locator(selector).locator("option").evaluateAll(
    (options, wanted) => options.some((option) => option.textContent?.trim() === wanted),
    label,
  );
}

async function uploadDocument(buttonName, selector, filename, filePath) {
  if (!(await optionExists(selector, filename))) {
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: buttonName, exact: true }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles(filePath);
    await page.waitForFunction(
      ({ selector, filename }) => {
        const select = document.querySelector(selector);
        return select && [...select.options].some((option) => option.textContent?.trim() === filename);
      },
      { selector, filename },
      { timeout: 60000 },
    );
  }
  await page.locator(selector).selectOption({ label: filename });
}

function sanitize(payload) {
  const copy = JSON.parse(JSON.stringify(payload));
  const sensitive = new Set([
    "user_id", "conversation_id", "provider_id", "paper_document_id",
    "run_document_id", "document_id", "stored" + "_name",
  ]);
  function walk(value) {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !sensitive.has(key))
        .map(([key, item]) => [key, walk(item)]),
    );
  }
  return walk(copy);
}

function mergeResult(id, record) {
  fs.mkdirSync(outputRoot, { recursive: true });
  const resultsPath = path.join(outputRoot, "results.json");
  const existing = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath, "utf8")) : [];
  const filtered = existing.filter((item) => item.id !== id);
  filtered.push(record);
  filtered.sort((left, right) => left.id.localeCompare(right.id));
  fs.writeFileSync(resultsPath, JSON.stringify(filtered, null, 2));
}

await login();
await page.goto(`${baseUrl}/research/comparisons`);
await page.waitForSelector("text=实验核验");

for (const item of selectedCases) {
  await page.goto(`${baseUrl}/research/comparisons`);
  await page.waitForSelector("text=实验核验");
  await uploadDocument(
    "上传论文", "#comparison-paper-source", "MambaOut-CVPR2025.pdf",
    path.join(inputs, "papers", "MambaOut-CVPR2025.pdf"),
  );
  if (item.uploadRun || !(await optionExists("#comparison-run-source", item.run))) {
    await uploadDocument(
      "上传实验摘要", "#comparison-run-source", item.run,
      path.join(inputs, "summaries", item.run),
    );
  } else {
    await page.locator("#comparison-run-source").selectOption({ label: item.run });
  }
  await page.getByRole("textbox", { name: "要核对的指标和实验" }).fill(item.metric);
  const providerSelect = page.getByRole("combobox", { name: "使用的模型" });
  if (!session.provider_id) {
    throw new Error("session.json 中没有 provider_id，请先配置测试模型并重新执行 seed.py");
  }
  await providerSelect.selectOption(String(session.provider_id));
  const modelInput = page.getByLabel("目标模型");
  if (!(await modelInput.isVisible())) {
    await page.getByText("目标限定条件（可选：模型 / 表号 / 条件）").click();
  }
  await page.getByLabel("目标模型").fill(item.model);
  await page.getByLabel("目标表号").fill(item.table);
  await page.getByLabel("目标限定条件").fill(item.qualifier);
  if (item.id === "M1") {
    await page.screenshot({ path: path.join(screenshots, "M1-target.png"), fullPage: true });
  }

  const started = Date.now();
  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === "POST"
      && response.url().endsWith("/api/research/comparisons"),
    { timeout: 180000 },
  );
  await page.getByRole("button", { name: "生成核验结果" }).click();
  const response = await responsePromise;
  const elapsedMs = Date.now() - started;
  const httpStatus = response.status();
  let body;
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (httpStatus !== 201) {
    await page.screenshot({ path: path.join(screenshots, `${item.id}-failure.png`), fullPage: true });
    mergeResult(item.id, {
      id: item.id, http_status: httpStatus, duration_ms: elapsedMs,
      failure: body.detail ?? body.message ?? "生成失败",
      model_calls_expected: 1,
    });
    console.log(item.id, "FAILED", httpStatus, elapsedMs, body.detail ?? body.message ?? "");
    continue;
  }
  await page.waitForURL(/comparison=\d+/, { timeout: 30000 });
  await page.getByRole("heading", { name: new RegExp(`核验 #${body.id}`) }).waitFor({ timeout: 30000 });
  await page.screenshot({ path: path.join(screenshots, `${item.id}-result.png`), fullPage: true });
  fs.writeFileSync(path.join(initialDir, `${item.id}.json`), JSON.stringify(sanitize(body), null, 2));
  const byKey = Object.fromEntries(body.fields.map((field) => [field.key, field]));
  mergeResult(item.id, {
    id: item.id,
    comparison_id: body.id,
    http_status: httpStatus,
    duration_ms: elapsedMs,
    model_calls_expected: 1,
    paper_value: byKey.value?.paper?.value ?? null,
    run_value: byKey.value?.run?.value ?? null,
    paper_metric: byKey.metric?.paper?.value ?? null,
    run_metric: byKey.metric?.run?.value ?? null,
    paper_preprocessing: byKey.preprocessing?.paper?.value ?? null,
    run_preprocessing: byKey.preprocessing?.run?.value ?? null,
    comparability: body.comparability?.status ?? null,
    numeric: body.comparability?.numeric ?? null,
    field_statuses: Object.fromEntries(body.fields.map((field) => [field.key, field.status])),
  });
  console.log(item.id, "OK", body.id, elapsedMs, body.comparability?.status, byKey.value?.paper?.value, byKey.value?.run?.value);
}

const errorLogPath = path.resolve(process.env.E2E_SERVER_LOG ?? path.join(runtime, "server.log"));
if (fs.existsSync(errorLogPath)) {
  const lines = fs.readFileSync(errorLogPath, "utf8").split(/\r?\n/);
  const usage = lines.filter((line) => line.includes("UC08 model usage")).map((line) => {
    const read = (name) => Number(line.match(new RegExp(`${name}=(\\d+)`))?.[1] ?? NaN);
    return {
      side: line.match(/side=(\w+)/)?.[1] ?? null,
      document_id: read("document_id"),
      requests: read("requests"),
      input: read("input"),
      output: read("output"),
      cached_read: read("cached_read"),
      cached_write: read("cached_write"),
    };
  });
  fs.writeFileSync(path.join(outputRoot, "model-usage.json"), JSON.stringify(usage, null, 2));
}

await browser.close();
