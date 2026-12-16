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
const outputRoot = path.resolve(process.env.E2E_OUTPUT_DIR ?? path.join(packageRoot, ".runtime", "output"));
const results = JSON.parse(fs.readFileSync(path.join(outputRoot, "results.json"), "utf8"));
const comparisonId = Object.fromEntries(results.map((item) => [item.id, item.comparison_id]));
const port = process.env.E2E_PORT ?? "8765";
const baseUrl = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;
const inputs = path.join(packageRoot, "materials");
const screenshots = path.join(outputRoot, "screenshots");
const reviewedDir = path.join(outputRoot, "reviewed");
const chartsDir = path.join(outputRoot, "charts");
fs.mkdirSync(screenshots, { recursive: true });
fs.mkdirSync(reviewedDir, { recursive: true });
fs.mkdirSync(chartsDir, { recursive: true });

const partArg = process.argv.find((arg) => arg.startsWith("--part="));
const parts = new Set(partArg ? partArg.split("=")[1].split(",") : ["images", "series", "log", "review"]);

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

async function openComparison(caseId) {
  const id = comparisonId[caseId];
  await page.goto(`${baseUrl}/research/comparisons?comparison=${id}`);
  await page.getByRole("heading", { name: new RegExp(`核验 #${id}`) }).waitFor();
  return id;
}

async function saveChart() {
  const responsePromise = page.waitForResponse(
    (response) => response.request().method() === "PUT"
      && response.url().includes("/chart") && response.url().endsWith("/chart"),
    { timeout: 30000 },
  );
  await page.getByRole("button", { name: "保存图表对照" }).click();
  const response = await responsePromise;
  if (!response.ok()) throw new Error(`保存图表失败：${response.status()} ${await response.text()}`);
  await page.getByText("图表对照已保存。").waitFor({ timeout: 10000 });
}

async function screenshot(name) {
  await page.screenshot({ path: path.join(screenshots, name), fullPage: true });
}

async function addMambaOutPaperRows() {
  await page.getByRole("button", { name: "从目标表提取多行" }).click();
  await page.getByPlaceholder("筛选模型名，例如 MambaOut").waitFor({ timeout: 30000 });
  await page.getByPlaceholder("筛选模型名，例如 MambaOut").fill("MambaOut");
  for (const model of ["MambaOut-Femto", "MambaOut-Tiny", "MambaOut-Small", "MambaOut-Base"]) {
    const row = page.locator("div.rounded-lg")
      .filter({ hasText: model })
      .filter({ has: page.getByRole("button", { name: "加入", exact: true }) })
      .last();
    await row.getByRole("button", { name: "加入", exact: true }).click();
  }
}

async function uploadCsv(filename) {
  const candidates = [
    path.join(inputs, "charts", filename),
    path.join(inputs, "logs", filename),
  ];
  const source = candidates.find((candidate) => fs.existsSync(candidate));
  if (!source) throw new Error(`找不到 CSV：${filename}`);
  await page.getByLabel("导入运行 CSV").setInputFiles(source);
  await page.getByText(`已读取 ${filename}`).waitFor({ timeout: 10000 });
}

async function checkAxisAndUnit() {
  await page.getByLabel("已确认两侧横轴对应").check();
  await page.getByLabel("已确认两侧单位对应").check();
}

async function fetchComparison(id) {
  return page.evaluate(async (comparisonIdValue) => {
    const response = await fetch(`/api/research/comparisons/${comparisonIdValue}`);
    return response.json();
  }, id);
}

async function resetSeries(caseId) {
  const id = comparisonId[caseId];
  await page.evaluate(async (comparisonIdValue) => {
    const current = await (await fetch(`/api/research/comparisons/${comparisonIdValue}`)).json();
    const payload = current.chart?.images ? { images: current.chart.images } : {};
    const response = await fetch(`/api/research/comparisons/${comparisonIdValue}/chart`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`重置 series 失败：${response.status}`);
  }, id);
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

async function runImages() {
  const id = await openComparison("M1");
  await page.getByRole("button", { name: "原图并排" }).click();
  await page.locator('input[inputmode="numeric"]').fill("1");
  await page.getByRole("button", { name: "加载", exact: true }).click();
  await page.locator('img[alt*="第 1 页"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => {
    const image = document.querySelector('img[alt*="第 1 页"]');
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
  });
  await page.getByPlaceholder("例如 Figure 1(b)").fill("Figure 1(b)");
  const imageWrap = page.locator("div.relative.inline-block.select-none.touch-none").first();
  await imageWrap.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const box = await imageWrap.boundingBox();
  if (!box) throw new Error("找不到论文页面图像容器");
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.08);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.55, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "清除框选" }).waitFor({ timeout: 5000 });
  await screenshot("chart-image-crop.png");

  await page.getByLabel("上传运行侧图片").setInputFiles(path.join(inputs, "charts", "timm-224.png"));
  await page.locator('img[alt^="运行侧图片"]').waitFor({ timeout: 10000 });
  await page.waitForFunction(() => {
    const image = document.querySelector('img[alt^="运行侧图片"]');
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
  });
  await page.getByPlaceholder("例如：论文第 1 页右侧 Figure 1(b)，数值以 Table 1 为准。").fill("论文第 1 页右侧 Figure 1(b)，数值以 Table 1 为准。");
  await page.getByPlaceholder("例如：timm ImageNet-1K 验证图，注意纵轴和横轴。").fill("timm ImageNet-1K 验证图，横轴为 MACs。");
  await saveChart();
  await screenshot("chart-image-saved.png");
  await page.reload();
  await page.getByRole("heading", { name: new RegExp(`核验 #${id}`) }).waitFor();
  await page.getByRole("button", { name: "原图并排" }).click();
  await page.getByPlaceholder("例如 Figure 1(b)").waitFor();
  if ((await page.getByPlaceholder("例如 Figure 1(b)").inputValue()) !== "Figure 1(b)") {
    throw new Error("重开后图号未恢复");
  }
  await page.locator('img[alt*="第 1 页"]').waitFor({ timeout: 15000 });
  await screenshot("chart-image-reloaded.png");

  await page.getByLabel("上传运行侧图片").setInputFiles(path.join(inputs, "charts", "author-epochs.png"));
  await page.waitForFunction(() => {
    const image = document.querySelector('img[alt^="运行侧图片"]');
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0
      && image.getAttribute("src")?.includes("run-image");
  });
  await page.getByPlaceholder("例如：timm ImageNet-1K 验证图，注意纵轴和横轴。").fill("作者训练日志图，横轴为 Epoch；与论文 MACs 图只并排查看。");
  await saveChart();
  await screenshot("chart-image-epochs.png");
  const current = await fetchComparison(id);
  fs.writeFileSync(path.join(chartsDir, "images.json"), JSON.stringify(sanitize(current.chart), null, 2));
  console.log("images OK", id);
}

async function runSeries() {
  const m1 = await openComparison("M1");
  await resetSeries("M1");
  await openComparison("M1");
  await page.getByRole("button", { name: "表格 / CSV 重绘" }).click();
  await addMambaOutPaperRows();
  await uploadCsv("timm-224.csv");
  await checkAxisAndUnit();
  await page.getByPlaceholder("例如：CSV 已逆序，按 model 配对；288 与 224 分辨率不同，仅并列展示。").fill("CSV 已逆序，按 model 配对；224 条件相同，条件不足时不显示直接差值。");
  await saveChart();
  await screenshot("chart-series-model.png");
  const chartTable = page.locator("table").filter({ hasText: "运行 / CSV" });
  await chartTable.locator("tbody tr").filter({ hasText: "MambaOut-Tiny" }).click();
  await screenshot("chart-point-source.png");
  const modelView = (await fetchComparison(m1)).chart?.view;
  fs.writeFileSync(path.join(chartsDir, "M1-model.json"), JSON.stringify(sanitize((await fetchComparison(m1)).chart), null, 2));

  await page.getByLabel("横轴模式").selectOption("macs_g");
  await page.getByLabel(/借用论文同型号 MACs/).check();
  await saveChart();
  await screenshot("chart-series-macs.png");
  const macsView = (await fetchComparison(m1)).chart?.view;
  fs.writeFileSync(path.join(chartsDir, "M1-macs.json"), JSON.stringify(sanitize((await fetchComparison(m1)).chart), null, 2));

  await page.getByLabel(/借用论文同型号 MACs/).uncheck();
  await page.getByLabel("横轴模式").selectOption("model");
  await uploadCsv("timm-224-missing.csv");
  await saveChart();
  await screenshot("chart-missing-point.png");
  const missingView = (await fetchComparison(m1)).chart?.view;
  fs.writeFileSync(path.join(chartsDir, "M1-missing.json"), JSON.stringify(sanitize((await fetchComparison(m1)).chart), null, 2));

  await uploadCsv("timm-224-duplicate.csv");
  await page.getByText(/配对键重复/).waitFor({ timeout: 10000 });
  const saveButton = page.getByRole("button", { name: "保存图表对照" });
  if (!(await saveButton.isDisabled())) throw new Error("重复键时保存按钮未禁用");
  await screenshot("chart-duplicate-rejected.png");
  console.log("series M1 OK", {
    modelPoints: modelView?.points?.length,
    macsSource: macsView?.points?.[0]?.run_x_source,
    missingTiny: missingView?.points?.find((point) => point.model === "MambaOut-Tiny")?.missing_run,
  });

  const m2 = await openComparison("M2");
  await resetSeries("M2");
  await openComparison("M2");
  await page.getByRole("button", { name: "表格 / CSV 重绘" }).click();
  await addMambaOutPaperRows();
  await uploadCsv("timm-288.csv");
  await checkAxisAndUnit();
  await page.getByLabel("横轴模式").selectOption("macs_g");
  const borrowDisabled = await page.getByLabel(/借用论文同型号 MACs/).isDisabled();
  await saveChart();
  await screenshot("M2-chart-blocked.png");
  const blocked = await fetchComparison(m2);
  fs.writeFileSync(path.join(chartsDir, "M2-blocked.json"), JSON.stringify(sanitize(blocked.chart), null, 2));
  console.log("series M2 OK", {
    borrowDisabled,
    overlayAllowed: blocked.chart?.view?.overlay_allowed,
    blockReason: blocked.chart?.view?.block_reason,
  });
}

async function runReview() {
  const m1 = await openComparison("M1");
  await page.getByRole("button", { name: "指标数值", exact: true }).click();
  await page.getByRole("button", { name: "修改引用的原文" }).first().click();
  await page.getByRole("button", { name: "浏览资料片段", exact: true }).click();
  const baseChunk = page.locator("details").filter({ hasText: "MambaOut-Base Conv 85 15.8 84.2" }).first();
  await baseChunk.waitFor({ timeout: 10000 });
  await baseChunk.locator("summary").click();
  await baseChunk.getByRole("button", { name: "选择此片段" }).click();
  const excerpt = page.getByPlaceholder("从下方资料片段中选取或复制一段原文");
  await excerpt.fill("MambaOut-Base Conv 85 15.8 84.2");
  const paperValue = page.getByLabel("指标数值 · 论文记录值");
  await paperValue.fill("84.2");
  await page.getByRole("button", { name: "确认并继续" }).click();
  await page.getByText(/所选原文无法证明该值属于目标实验/).waitFor({ timeout: 10000 });
  if ((await paperValue.inputValue()) !== "84.2") throw new Error("失败后论文草稿值未保留");
  if ((await excerpt.inputValue()) !== "MambaOut-Base Conv 85 15.8 84.2") throw new Error("失败后摘录草稿未保留");
  await screenshot("review-invalid-source.png");

  const tinyChunk = page.locator("details").filter({ hasText: "MambaOut-Tiny Conv 27 4.5 82.7" }).first();
  await tinyChunk.locator("summary").click();
  await tinyChunk.getByRole("button", { name: "选择此片段" }).click();
  await excerpt.fill("MambaOut-Tiny Conv 27 4.5 82.7");
  await paperValue.fill("82.7");
  const patchPromise = page.waitForResponse(
    (response) => response.request().method() === "PATCH"
      && response.url().endsWith(`/api/research/comparisons/${m1}`),
    { timeout: 30000 },
  );
  await page.getByRole("button", { name: "确认并继续" }).click();
  const patch = await patchPromise;
  if (!patch.ok()) throw new Error(`正确引用保存失败：${patch.status()} ${await patch.text()}`);
  await page.getByText("“指标数值”已确认并保存。").waitFor({ timeout: 10000 });
  await screenshot("review-correct-source.png");

  for (const label of ["数据集", "数据集版本", "数据划分", "模型或方法", "训练与预训练条件", "预处理", "随机种子", "指标名称", "指标单位或定义"]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    const responsePromise = page.waitForResponse(
      (response) => response.request().method() === "PATCH"
        && response.url().endsWith(`/api/research/comparisons/${m1}`),
      { timeout: 30000 },
    );
    await page.getByRole("button", { name: "标记未解决", exact: true }).click();
    const response = await responsePromise;
    if (!response.ok()) throw new Error(`标记未解决失败：${label} ${response.status()}`);
    await page.waitForTimeout(100);
  }
  await page.getByRole("button", { name: "确认并保存摘要", exact: true }).click();
  await page.getByText("已人工确认").waitFor({ timeout: 30000 });
  await screenshot("review-archived.png");
  const archived = await fetchComparison(m1);
  fs.writeFileSync(path.join(reviewedDir, "M1.json"), JSON.stringify(sanitize(archived), null, 2));
  await page.reload();
  await page.getByRole("heading", { name: new RegExp(`核验 #${m1}`) }).waitFor();
  await page.getByText("此记录已确认，内容只能查看。").waitFor({ timeout: 10000 });
  if (await page.getByRole("button", { name: "确认并继续" }).count()) throw new Error("归档后仍出现确认按钮");
  await screenshot("review-archived-reloaded.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("heading", { name: new RegExp(`核验 #${m1}`) }).waitFor();
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  await screenshot("mobile-M1.png");
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("review OK", { archivedStatus: archived.status, overflow });
}

async function runLogBlock() {
  const m3 = await openComparison("M3");
  await resetSeries("M3");
  await openComparison("M3");
  await page.getByRole("button", { name: "表格 / CSV 重绘" }).click();
  await addMambaOutPaperRows();
  await uploadCsv("tiny-log.csv");
  await page.getByLabel("配对列").selectOption("epoch");
  await page.getByLabel("数值列").selectOption("eval_top1");
  await page.getByLabel("数值横轴列（可选）").selectOption("epoch");
  await page.getByLabel("单位", { exact: true }).fill("%");
  await page.getByText("CSV 行（310）").waitFor({ timeout: 10000 });
  await checkAxisAndUnit();
  await saveChart();
  const view = (await fetchComparison(m3)).chart?.view;
  fs.writeFileSync(path.join(chartsDir, "M3-log-blocked.json"), JSON.stringify(sanitize((await fetchComparison(m3)).chart), null, 2));
  await page.getByText(/没有可配对/).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(screenshots, "chart-log-blocked.png") });
  console.log("log-block OK", {
    overlayAllowed: view?.overlay_allowed,
    blockReason: view?.block_reason,
    matched: view?.points?.filter((point) => !point.missing_run).length,
    unmatchedRun: view?.unmatched_run?.length,
  });
}

await login();
if (parts.has("images")) await runImages();
if (parts.has("series")) await runSeries();
if (parts.has("log")) await runLogBlock();
if (parts.has("review")) await runReview();
await browser.close();
