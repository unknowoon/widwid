const { invoke } = window.__TAURI__.core;
const { event } = window.__TAURI__;
const el = (id) => document.getElementById(id);

/* ---------- preferences (widget is the source of truth) ---------- */
const DEFAULTS = { size: "normal", theme: "dark", corner: "br" };
function loadPrefs() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("ccw") || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}
const prefs = loadPrefs();
const savePrefs = () => localStorage.setItem("ccw", JSON.stringify(prefs));

/* ---------- window layout ---------- */
const SIZES = { normal: { w: 260 }, small: { w: 212 } }; // width only; height is measured
let view = "glance"; // glance | chart

async function applyLayout() {
  const card = el("card");
  card.classList.toggle("compact", prefs.size === "small");
  card.classList.remove("view-glance", "view-chart");
  card.classList.add("view-" + view);

  // Fill chart-view content first so the measured height is accurate.
  if (view === "chart" && lastSnap) renderStats(lastSnap);

  requestAnimationFrame(async () => {
    const PAD = 0; // window hugs the card (no transparent margin); must match `body { padding }` in styles.css
    const w = (SIZES[prefs.size] || SIZES.normal).w + PAD * 2;
    const h = Math.ceil(card.getBoundingClientRect().height) + PAD * 2; // card + margin
    try {
      await invoke("set_window_size", { width: w, height: h });
      await invoke("snap_corner", { corner: prefs.corner }); // re-anchor after resize
    } catch (_) {}
    if (view === "chart" && lastSnap) drawChart(lastSnap.per_minute || []);
  });
}
function applyTheme() {
  document.body.setAttribute("data-theme", prefs.theme);
}

/* ---------- data rendering ---------- */
function fmt(n) {
  if (n == null) return "–";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}
const headline = (t) =>
  (t.input || 0) + (t.output || 0) + (t.cache_creation || 0);

let lastSnap = null;

async function refresh() {
  try {
    const snap = await invoke("get_usage");
    lastSnap = snap;
    render(snap);
  } catch (e) {
    el("reset").textContent = "err";
  }
}

function render(s) {
  if (s.error) {
    el("v5h").textContent = "!";
    el("burn").textContent = s.error;
    return;
  }
  const h5 = headline(s.five_hour);
  const a = s.authoritative || {};
  const hasAuth = a.available && a.five_hour_pct != null; // server-authoritative %

  el("v5h").textContent = fmt(h5);
  el("vtoday").textContent = fmt(headline(s.today));

  // 5h label gains the authoritative % badge when available.
  el("lbl5h").textContent = hasAuth ? `5h 세션 · ${Math.round(a.five_hour_pct)}%` : "5h 세션";

  // burn rate + TODAY's estimated cost (matches the "오늘 누적" metric it sits under).
  // "~$" + tooltip make clear this is an API-equivalent ESTIMATE, not actual billing.
  el("burn").textContent = `${Math.round(s.burn_rate_per_min || 0)} tok/min · 오늘 ~$${(s.cost_today || 0).toFixed(2)}`;
  el("burn").title = "오늘 토큰 기준 API 환산 추정치 — 실제 청구액이 아닙니다 (Max 구독은 토큰당 과금이 아님).";

  // reset countdown: prefer the real reset time from statusLine
  const resetMs = hasAuth && a.five_hour_resets_at ? a.five_hour_resets_at * 1000 : s.reset_at_ms;
  if (resetMs) {
    const rem = Math.max(0, Math.round((resetMs - s.now_ms) / 60000));
    el("reset").textContent = (rem >= 60 ? Math.floor(rem / 60) + "h " : "") + (rem % 60) + "m";
    el("reset").title = (hasAuth ? "실제 5h 리셋: " : "추정 리셋: ") + new Date(resetMs).toLocaleTimeString();
  } else {
    el("reset").textContent = "idle";
    el("reset").title = "활성 5시간 블록 없음";
  }

  // bar: authoritative % when available, else self-calibrated estimate
  let pct, title;
  if (hasAuth) {
    pct = a.five_hour_pct;
    const age = a.age_secs != null ? ` · ${Math.round(a.age_secs / 60)}분 전 값` : "";
    title = `실제 5시간 사용률 ${pct.toFixed(1)}%${age}`;
  } else {
    const denom = Math.max(s.peak_block || 0, h5, 1);
    pct = (h5 / denom) * 100;
    title = `최고 5h 블록 대비 ${Math.round(pct)}% (추정, 실제 한도 아님)`;
  }
  el("bar5h").style.width = Math.min(100, pct) + "%";
  el("bar5h").parentElement.title = title;

  if (view === "chart") {
    drawChart(s.per_minute || []);
    renderStats(s);
  }
}

function renderStats(s) {
  const f = s.five_hour;
  const a = s.authoritative || {};
  const rows = [
    `입력 <b>${fmt(f.input)}</b>`,
    `출력 <b>${fmt(f.output)}</b>`,
    `캐시생성 <b>${fmt(f.cache_creation)}</b>`,
    `캐시읽기 <b>${fmt(f.cache_read)}</b>`,
  ];
  if (a.seven_day_pct != null) rows.push(`7일 실제 <b>${Math.round(a.seven_day_pct)}%</b>`);
  rows.push(`7일 토큰 <b>${fmt(headline(s.seven_day || {}))}</b>`);
  rows.push(`Opus 7일 <b>${fmt(headline(s.seven_day_opus || {}))}</b>`);
  rows.push(`7일 ~$ <b>${(s.cost_7d || 0).toFixed(2)}</b>`);
  if (a.session_cost_usd != null) rows.push(`세션 ~$ <b>${a.session_cost_usd.toFixed(2)}</b>`);
  rows.push(`세션수 <b>${s.session_count}</b>`);
  el("stats").innerHTML = rows.join("");
  el("stats").title =
    "~$ 는 API 환산 추정 비용입니다 — 실제 청구액이 아닙니다. '세션 ~$'는 Claude Code가 보고한 현재 세션 추정 비용.";
}

function drawChart(buckets) {
  const c = el("chart");
  const dpr = window.devicePixelRatio || 1;
  const cssW = c.clientWidth || 236;
  const cssH = c.clientHeight || 110;
  if (c.width !== Math.round(cssW * dpr)) {
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
  }
  const ctx = c.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const data = buckets.map((b) => b.tokens);
  const n = data.length || 1;
  const max = Math.max(1, ...data);

  const accent = getComputedStyle(document.body).getPropertyValue("--accent2").trim() || "#e8a08a";
  ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue("--track").trim() || "rgba(255,255,255,0.08)";
  ctx.beginPath();
  ctx.moveTo(0, cssH - 0.5);
  ctx.lineTo(cssW, cssH - 0.5);
  ctx.stroke();

  const gap = n > 40 ? 1 : 2;
  const bw = Math.max(1, (cssW - (n - 1) * gap) / n);
  const grad = ctx.createLinearGradient(0, 0, 0, cssH);
  grad.addColorStop(0, accent);
  grad.addColorStop(1, "rgba(217,119,87,0.3)");
  ctx.fillStyle = grad;

  for (let i = 0; i < n; i++) {
    const h = (data[i] / max) * (cssH - 6);
    if (h <= 0) continue;
    const x = i * (bw + gap);
    const y = cssH - h;
    const r = Math.min(bw / 2, 2);
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.lineTo(x + bw - r, y);
    ctx.quadraticCurveTo(x + bw, y, x + bw, y + r);
    ctx.lineTo(x + bw, y + h);
    ctx.closePath();
    ctx.fill();
  }
  el("peak").textContent = "최대 " + fmt(max) + "/min";
}

/* ---------- interactions ---------- */
el("card").addEventListener("click", (e) => {
  if (e.target.closest("[data-tauri-drag-region]")) return; // dragging
  if (e.target.closest(".gear")) return; // handled separately
  view = view === "chart" ? "glance" : "chart";
  applyLayout();
});

el("gear").addEventListener("click", (e) => {
  e.stopPropagation();
  invoke("open_settings"); // opens the separate popup window
});

/* ---------- cross-window sync with the settings popup ---------- */
// Settings popup asks for the current prefs when it opens.
event.listen("ccw://get-prefs", () => {
  event.emit("ccw://prefs", prefs);
});
// Settings popup pushes a single changed preference.
event.listen("ccw://set-pref", (e) => {
  const { group, val } = e.payload || {};
  if (!group || !(group in prefs)) return;
  prefs[group] = val;
  savePrefs();
  if (group === "theme") {
    applyTheme();
    if (view === "chart" && lastSnap) drawChart(lastSnap.per_minute || []);
  } else {
    applyLayout(); // size or corner → resize / reposition
  }
});

window.addEventListener("DOMContentLoaded", () => {
  applyTheme();
  applyLayout();
  refresh();
  setInterval(refresh, 3000);
});
