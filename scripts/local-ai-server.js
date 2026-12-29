const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFile, execFileSync, spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PORT || 3000);
// This machine only. Set HOST=0.0.0.0 to share the app on the LAN.
const HOST = process.env.HOST || "127.0.0.1";
const MODEL_PATH = process.env.WQIS_YOLO_MODEL || path.join(ROOT, "local-ai", "yolo-weld-best.pt");
const PREDICT_SCRIPT = path.join(ROOT, "scripts", "predict-yolo-weld-local.py");
const TRAIN_RUN_DIR = process.env.WQIS_TRAIN_RUN_DIR
  || path.join(ROOT, "runs", "detect", "runs", "wqis", "defect-v1-yolov8n");
const TRAIN_RUN_NAME = process.env.WQIS_TRAIN_RUN_NAME || "defect-v1-yolov8n";
const PYTHON = process.env.WQIS_PYTHON
  || path.join(ROOT, ".venv-yolo", "Scripts", "python.exe");
const YOLO = process.env.WQIS_YOLO
  || path.join(ROOT, ".venv-yolo", "Scripts", "yolo.exe");
const DATA_YAML = process.env.WQIS_DATA_YAML
  || path.join(ROOT, "datasets", "WQIS-Weld-Detection-Defect-1", "data.yaml");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jsx": "text/babel; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 30 * 1024 * 1024) {
        reject(new Error("Image payload is larger than 30 MB"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function runPredict(imagePath) {
  return new Promise((resolve, reject) => {
    const python = fs.existsSync(PYTHON) ? PYTHON : "python";
    execFile(
      python,
      [PREDICT_SCRIPT, "--model", MODEL_PATH, "--image", imagePath, "--conf", process.env.WQIS_YOLO_CONF || "0.20"],
      { cwd: ROOT, timeout: 120000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim()));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch (parseError) {
          reject(new Error(`Invalid predictor output: ${parseError.message}`));
        }
      }
    );
  });
}

function findLatestTrainingRun() {
  const runsRoot = path.join(ROOT, "runs");
  if (!fs.existsSync(runsRoot)) return TRAIN_RUN_DIR;
  const candidates = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      const csv = path.join(full, "results.csv");
      if (entry.name.startsWith("defect-v1") && fs.existsSync(csv)) {
        candidates.push({ dir: full, mtime: fs.statSync(csv).mtimeMs });
      }
      walk(full);
    }
  };
  try {
    walk(runsRoot);
  } catch {
    return TRAIN_RUN_DIR;
  }
  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.dir || TRAIN_RUN_DIR;
}

function listTrainingWeights(runDir) {
  const weightsDir = path.join(runDir, "weights");
  if (!fs.existsSync(weightsDir)) return {};
  return {
    best: fs.existsSync(path.join(weightsDir, "best.pt")) ? path.join(weightsDir, "best.pt") : null,
    last: fs.existsSync(path.join(weightsDir, "last.pt")) ? path.join(weightsDir, "last.pt") : null,
  };
}

function findLatestLog(prefix) {
  const dir = path.join(ROOT, "local-ai");
  if (!fs.existsSync(dir)) return "";
  const files = fs.readdirSync(dir)
    .filter(name => name.startsWith(prefix) && name.endsWith(".log"))
    .map(name => {
      const file = path.join(dir, name);
      return { file, mtime: fs.statSync(file).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.file || "";
}

function parseResultsCsv(csvPath) {
  if (!csvPath || !fs.existsSync(csvPath)) return null;
  const rows = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
  if (rows.length < 2) return null;
  const headers = rows[0].split(",").map(h => h.trim());
  const values = rows[rows.length - 1].split(",").map(v => v.trim());
  const row = Object.fromEntries(headers.map((h, i) => [h, values[i]]));
  return {
    epoch: Number(row.epoch),
    map50: Number(row["metrics/mAP50(B)"] || row["metrics/mAP50"] || 0),
    map5095: Number(row["metrics/mAP50-95(B)"] || row["metrics/mAP50-95"] || 0),
    raw: row,
  };
}

function findBestTrainingWeight() {
  const runsRoot = path.join(ROOT, "runs");
  const candidates = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      const best = path.join(full, "weights", "best.pt");
      const csv = path.join(full, "results.csv");
      if (entry.name.startsWith("defect-v1") && fs.existsSync(best)) {
        const metrics = parseResultsCsv(csv);
        candidates.push({
          runDir: full,
          runName: entry.name,
          best,
          metrics,
          score: Number.isFinite(metrics?.map5095) && metrics.map5095 > 0
            ? metrics.map5095
            : Number.isFinite(metrics?.map50) ? metrics.map50 : 0,
          mtime: fs.statSync(best).mtimeMs,
        });
      }
      walk(full);
    }
  };
  if (!fs.existsSync(runsRoot)) return null;
  walk(runsRoot);
  candidates.sort((a, b) => (b.score - a.score) || (b.mtime - a.mtime));
  return candidates[0] || null;
}

function isTrainingProcessRunning() {
  const runName = TRAIN_RUN_NAME.replace(/'/g, "''");
  const command = [
    "$run = '" + runName + "';",
    "Get-CimInstance Win32_Process |",
    "Where-Object { ($_.Name -match 'python|yolo') -and ($_.CommandLine -match [regex]::Escape($run)) } |",
    "Select-Object -First 1 -ExpandProperty ProcessId",
  ].join(" ");
  try {
    return execFileSync("powershell", ["-NoProfile", "-Command", command], {
      cwd: ROOT,
      timeout: 3000,
      windowsHide: true,
      encoding: "utf8",
    }).trim().length > 0;
  } catch {
    return false;
  }
}

function readTrainingStatus() {
  const runDir = findLatestTrainingRun();
  const status = {
    source: "local-yolo-training",
    runDir,
    running: false,
    exists: fs.existsSync(runDir),
    modelReady: fs.existsSync(MODEL_PATH),
    modelPath: MODEL_PATH,
    weights: listTrainingWeights(runDir),
    epoch: null,
    totalEpochs: 30,
    progress: 0,
    metrics: null,
    updatedAt: null,
  };

  const csvPath = path.join(runDir, "results.csv");
  if (fs.existsSync(csvPath)) {
    const rows = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
    if (rows.length > 1) {
      const headers = rows[0].split(",").map(h => h.trim());
      const values = rows[rows.length - 1].split(",").map(v => v.trim());
      const row = Object.fromEntries(headers.map((h, i) => [h, values[i]]));
      const epoch = Number(row.epoch);
      status.epoch = Number.isFinite(epoch) ? epoch + 1 : rows.length - 1;
      status.progress = Math.max(0, Math.min(100, Math.round((status.epoch / status.totalEpochs) * 100)));
      status.metrics = {
        boxLoss: row["train/box_loss"] || null,
        clsLoss: row["train/cls_loss"] || null,
        map50: row["metrics/mAP50(B)"] || row["metrics/mAP50"] || null,
        map5095: row["metrics/mAP50-95(B)"] || row["metrics/mAP50-95"] || null,
      };
    }
    status.updatedAt = fs.statSync(csvPath).mtime.toISOString();
  }

  const weights = Object.values(status.weights).filter(Boolean);
  if (weights.length) {
    const newest = weights
      .map(file => ({ file, mtime: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0];
    status.updatedAt = new Date(newest.mtime).toISOString();
  }

  if (status.updatedAt) {
    const ageMs = Date.now() - new Date(status.updatedAt).getTime();
    status.running = ageMs < 2 * 60 * 1000 && status.progress < 100;
  }

  if (!status.running && status.progress < 100) {
    status.running = isTrainingProcessRunning();
  }

  return status;
}

function safeStat(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    return {
      path: filePath,
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

function tailText(filePath, maxLines = 24) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return "";
    const buffer = fs.readFileSync(filePath);
    const looksUtf16 = buffer.length > 2 && (buffer[1] === 0 || buffer.includes(0));
    const text = buffer.toString(looksUtf16 ? "utf16le" : "utf8");
    return text.split(/\r?\n/).slice(-maxLines).join("\n");
  } catch {
    return "";
  }
}

function listDatasetCounts() {
  const datasetRoot = path.join(ROOT, "datasets", "WQIS-Weld-Detection-Defect-1");
  const parts = ["train", "valid", "test"];
  const counts = {};
  for (const part of parts) {
    const imagesDir = path.join(datasetRoot, part, "images");
    const labelsDir = path.join(datasetRoot, part, "labels");
    counts[part] = {
      images: fs.existsSync(imagesDir)
        ? fs.readdirSync(imagesDir).filter(name => /\.(jpe?g|png|bmp|webp)$/i.test(name)).length
        : 0,
      labels: fs.existsSync(labelsDir)
        ? fs.readdirSync(labelsDir).filter(name => /\.txt$/i.test(name)).length
        : 0,
    };
  }
  return counts;
}

function findActiveTrainingProcesses() {
  const command = [
    "Get-CimInstance Win32_Process |",
    "Where-Object { $_.CommandLine -match 'yolo.exe|ultralytics|detect train|watch-train-and-promote' } |",
    "Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress",
  ].join(" ");
  try {
    const output = execFileSync("powershell", ["-NoProfile", "-Command", command], {
      cwd: ROOT,
      timeout: 5000,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
    if (!output) return [];
    const parsed = JSON.parse(output);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items.filter(p => {
      const commandLine = String(p.CommandLine || "");
      if (/Get-CimInstance Win32_Process|ConvertTo-Json|local-ai-server\.js/i.test(commandLine)) return false;
      return /yolo\.exe|ultralytics|detect train|watch-train-and-promote/i.test(commandLine);
    });
  } catch {
    return [];
  }
}

function readOfficeStatus() {
  const training = readTrainingStatus();
  const latestRunDir = training.runDir;
  const currentTrainLog = findLatestLog("train-") || path.join(ROOT, "local-ai", "train-defect-v1-continue-cpu-20260602.log");
  const currentWatchLog = findLatestLog("watch-") || path.join(ROOT, "local-ai", "watch-defect-v1-continue-cpu-20260602.log");
  const activeProcesses = findActiveTrainingProcesses();
  const modelStat = safeStat(MODEL_PATH);
  const bestStat = safeStat(training.weights?.best);
  const bestCandidate = findBestTrainingWeight();

  return {
    source: "wqis-office-status",
    generatedAt: new Date().toISOString(),
    app: {
      url: `http://localhost:${PORT}/WQIS-PRO3S.html`,
      status: "online",
      port: PORT,
    },
    model: {
      path: MODEL_PATH,
      ready: Boolean(modelStat),
      size: modelStat?.size || 0,
      updatedAt: modelStat?.updatedAt || null,
    },
    dataset: {
      path: path.join(ROOT, "datasets", "WQIS-Weld-Detection-Defect-1"),
      counts: listDatasetCounts(),
    },
    training: {
      ...training,
      runDir: latestRunDir,
      bestWeight: bestStat,
      bestCandidate: bestCandidate ? {
        runName: bestCandidate.runName,
        path: bestCandidate.best,
        score: bestCandidate.score,
        metrics: bestCandidate.metrics,
      } : null,
      activeProcesses,
      running: training.running || activeProcesses.some(p => /detect train|yolo\.exe/i.test(p.CommandLine || "")),
    },
    watcher: {
      logPath: currentWatchLog,
      active: activeProcesses.some(p => /watch-train-and-promote/i.test(p.CommandLine || "")),
      tail: tailText(currentWatchLog, 12),
    },
    logs: {
      trainPath: currentTrainLog,
      trainTail: tailText(currentTrainLog, 18),
      watchPath: currentWatchLog,
      watchTail: tailText(currentWatchLog, 12),
    },
  };
}

function startDailyTraining() {
  const activeProcesses = findActiveTrainingProcesses();
  const alreadyRunning = activeProcesses.some(p => /detect train|yolo\.exe/i.test(p.CommandLine || ""));
  if (alreadyRunning) {
    return { started: false, reason: "Training is already running", activeProcesses };
  }
  if (!fs.existsSync(YOLO)) throw new Error(`YOLO executable not found: ${YOLO}`);
  if (!fs.existsSync(DATA_YAML)) throw new Error(`Dataset YAML not found: ${DATA_YAML}`);
  if (!fs.existsSync(MODEL_PATH)) throw new Error(`Base model not found: ${MODEL_PATH}`);

  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  const runName = `defect-v1-daily-${stamp}`;
  const logPath = path.join(ROOT, "local-ai", `train-${runName}.log`);
  const logFd = fs.openSync(logPath, "a");
  const args = [
    "detect", "train",
    `model=${MODEL_PATH}`,
    `data=${DATA_YAML}`,
    "imgsz=512",
    "epochs=30",
    "batch=2",
    "project=runs\\wqis",
    `name=${runName}`,
    "workers=0",
    "device=cpu",
    "patience=10",
  ];
  const child = spawn(YOLO, args, {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  child.unref();

  const watcher = spawn("powershell", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    path.join(ROOT, "scripts", "watch-train-and-promote.ps1"),
    "-ProcessId",
    String(child.pid),
    "-RunName",
    runName,
  ], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  watcher.unref();

  return { started: true, runName, pid: child.pid, watcherPid: watcher.pid, logPath };
}

function promoteBestModel() {
  const best = findBestTrainingWeight();
  if (!best) throw new Error("No best.pt found in training runs");
  fs.mkdirSync(path.dirname(MODEL_PATH), { recursive: true });
  const backup = fs.existsSync(MODEL_PATH)
    ? path.join(path.dirname(MODEL_PATH), `yolo-weld-best.backup-${Date.now()}.pt`)
    : null;
  if (backup) fs.copyFileSync(MODEL_PATH, backup);
  fs.copyFileSync(best.best, MODEL_PATH);
  return {
    promoted: true,
    source: best.best,
    target: MODEL_PATH,
    backup,
    runName: best.runName,
    score: best.score,
    metrics: best.metrics,
  };
}

async function handleAnalyze(req, res) {
  if (!fs.existsSync(MODEL_PATH)) {
    sendJson(res, 503, {
      error: "ยังไม่พบไฟล์โมเดล local-ai/yolo-weld-best.pt",
      modelPath: MODEL_PATH,
    });
    return;
  }

  let tempFile = "";
  try {
    const body = JSON.parse(await readBody(req));
    const imageData = String(body.imageData || "");
    const base64 = imageData.includes(",") ? imageData.split(",").pop() : imageData;
    const buffer = Buffer.from(base64, "base64");
    tempFile = path.join(os.tmpdir(), `wqis-${Date.now()}-${Math.random().toString(16).slice(2)}.jpg`);
    fs.writeFileSync(tempFile, buffer);
    const result = await runPredict(tempFile);
    sendJson(res, 200, result);
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  } finally {
    if (tempFile) fs.rm(tempFile, { force: true }, () => {});
  }
}

// Credentials, repository internals and server code are never served.
function isPrivatePath(relative, req) {
  const parts = relative.toLowerCase().split(path.sep);
  if (parts.some(part => part.startsWith("."))) return true;
  if (["database", "netlify", "scripts", "node_modules"].includes(parts[0])) return true;
  // The login page needs this list, but only on this computer.
  const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  return parts[0] === "generated-users.js" && !loopback;
}

function serveStatic(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, `http://localhost:${PORT}`).pathname);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }
  if (pathname === "/") pathname = "/WQIS-PRO3S.html";
  const filePath = path.normalize(path.join(ROOT, pathname));
  const relative = path.relative(ROOT, filePath);
  // ":" would reach NTFS streams; trailing dots/spaces are dropped by Windows.
  if (relative.startsWith("..") || /[:\0]|[. ]($|[\\/])/.test(relative) || isPrivatePath(relative, req)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/model-info") {
    sendJson(res, 200, {
      source: "local-yolo",
      modelPath: MODEL_PATH,
      modelReady: fs.existsSync(MODEL_PATH),
      python: fs.existsSync(PYTHON) ? PYTHON : "python",
    });
    return;
  }
  if (req.method === "GET" && req.url === "/api/training-status") {
    sendJson(res, 200, readTrainingStatus());
    return;
  }
  if (req.method === "GET" && req.url === "/api/office-status") {
    sendJson(res, 200, readOfficeStatus());
    return;
  }
  if (req.method === "POST" && req.url === "/api/training/start") {
    try {
      sendJson(res, 200, startDailyTraining());
    } catch (error) {
      sendJson(res, 500, { started: false, error: error.message });
    }
    return;
  }
  if (req.method === "POST" && req.url === "/api/model/promote-best") {
    try {
      sendJson(res, 200, promoteBestModel());
    } catch (error) {
      sendJson(res, 500, { promoted: false, error: error.message });
    }
    return;
  }
  if (req.method === "POST" && req.url === "/api/analyze-weld") {
    handleAnalyze(req, res);
    return;
  }
  serveStatic(req, res);
});

server.listen(PORT, HOST, () => {
  console.log(`WQIS local AI server: http://localhost:${PORT}`);
  console.log(`YOLO model: ${MODEL_PATH}`);
});
