import { renderAreaLineChart, renderStackedBarChart } from "/charts.js";

const state = {
  days: "30",
  prMode: "cumulative",
  prFilter: "all",
  ccusageMode: "cost",
  sideTab: "providers",
  data: {
    system: null,
    limits: null,
    prs: null,
    sessions: null,
    ccusage: null,
  },
};

const COLORS = {
  claude: "#e08263",
  claudeAgent: "#e08263",
  codex: "#6c92b8",
  antigravity: "#9d8de0",
  cursor: "#5ea383",
  pi: "#dda048",
  other: "#8f8a80",
};

function fmtBytes(b) {
  if (b == null) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${u[i]}`;
}

function fmtTokens(n) {
  if (!n) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(Math.round(n));
}

function fmtUsd(v) {
  if (!v) return "$0";
  return v >= 100 ? `$${Math.round(v).toLocaleString()}` : `$${v.toFixed(2)}`;
}

function fmtAge(secs) {
  if (secs == null) return "";
  if (secs < 10) return "now";
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`;
}

function windowLabel() {
  return state.days === "all" ? "All time" : `${state.days}d`;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Theme
function initTheme() {
  const saved = localStorage.getItem("ccserver-theme");
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  document.documentElement.setAttribute("data-theme", saved || (prefersDark ? "dark" : "light"));
}

document.getElementById("theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("ccserver-theme", next);
});

// Risks banner
function renderRisks() {
  const banner = document.getElementById("risks-banner");
  const dot = document.getElementById("host-dot");
  const risks = [
    ...(state.data.system?.data?.risks || []),
    ...(state.data.limits?.data?.risks || []),
    ...(state.data.prs?.data?.risks || []),
  ];
  dot.classList.toggle("warn", risks.length > 0);
  if (!risks.length) {
    banner.classList.add("hidden");
    banner.innerHTML = "";
    return;
  }
  banner.classList.remove("hidden");
  banner.classList.toggle("has-high", risks.some((r) => r.level === "high"));
  banner.innerHTML = risks
    .map(
      (r) =>
        `<span class="risk-item"><span class="risk-dot ${r.level === "high" ? "high" : ""}"></span><strong>${esc(r.source)}</strong> ${esc(r.message)}</span>`
    )
    .join("");
}

// 1. Integrated Host Pulse (top bar)
function renderSystem(res) {
  const el = document.getElementById("system-body");
  if (!res?.ok || !res.data) {
    el.innerHTML = `<span class="muted-note warn">host unavailable</span>`;
    return;
  }
  const d = res.data;
  const nvme = (d.disks || []).find((x) => x.mount === "/");
  const proj = (d.disks || []).find((x) => x.mount === "/mnt/projects");
  const t3 = (d.services || []).find((s) => s.name === "t3code.service");

  const parts = [
    `<span><strong>${esc(d.hostname)}</strong></span>`,
    `<span>up <strong>${esc(d.uptimeHuman)}</strong></span>`,
    `<span>load <strong>${d.load.m1}</strong></span>`,
    `<span>RAM <strong>${d.memory.usedPct}%</strong></span>`,
  ];
  if (nvme) parts.push(`<span>NVMe <strong>${nvme.usedPct}%</strong></span>`);
  if (proj) parts.push(`<span>disk <strong>${proj.usedPct}%</strong></span>`);
  if (t3) parts.push(`<span><span class="svc-dot ${t3.active ? "up" : "down"}"></span>t3code</span>`);

  el.innerHTML = parts.join(`<span class="sep">·</span>`);
}

// 2. Unified Provider Quotas Cluster
function renderLimits(res) {
  const body = document.getElementById("limits-body");
  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="muted-note warn">Failed to load limits: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const providers = res.data.providers || [];
  body.innerHTML = providers
    .map((p) => {
      const color = COLORS[p.id] || "var(--accent)";
      const d = p.data;
      const age = p.ageSeconds != null ? fmtAge(p.ageSeconds) : p.ok ? "live" : "err";

      if (!d) {
        return `
          <div class="q-col">
            <div class="q-head">
              <span class="q-name"><span class="swatch" style="background:${color}"></span>${esc(p.id)}</span>
              <span class="q-age">${esc(age)}</span>
            </div>
            <div class="muted-note warn">${esc(p.error || "Unavailable")}</div>
          </div>`;
      }

      const groupsHtml = (d.groups || [])
        .map((g) => {
          const rows = (g.windows || [])
            .map((w) => {
              const barColor = w.remainingPct <= 15 ? "var(--danger)" : w.remainingPct <= 30 ? "var(--amber)" : color;
              const expRem = w.pace?.expectedRemainingPct;
              const paceTick =
                expRem != null
                  ? `<div class="q-pace" style="left:${Math.min(99, Math.max(1, expRem))}%" title="Expected remaining: ${expRem}%"></div>`
                  : "";
              const resetTxt = w.resetsIn ? ` · ${w.resetsIn}` : "";
              return `
                <div class="q-bar-item">
                  <div class="q-bar-top">
                    <span class="q-bar-lbl">${esc(w.label)}</span>
                    <span class="q-bar-val"><strong>${w.remainingPct.toFixed(0)}%</strong>${esc(resetTxt)}</span>
                  </div>
                  <div class="q-track">
                    <div class="q-fill" style="width:${w.remainingPct}%;background:${barColor}"></div>
                    ${paceTick}
                  </div>
                </div>`;
            })
            .join("");

          const title = (d.groups || []).length > 1 ? `<div class="q-group-label">${esc(g.name)}</div>` : "";
          return `${title}${rows}`;
        })
        .join("");

      const warn = p.warning ? `<div class="muted-note warn">${esc(p.warning)}</div>` : "";
      return `
        <div class="q-col">
          <div class="q-head">
            <span class="q-name"><span class="swatch" style="background:${color}"></span>${esc(d.name)}</span>
            <span class="q-age">${esc(p.stale ? `stale · ${age}` : age)}</span>
          </div>
          ${groupsHtml}
          ${warn}
        </div>`;
    })
    .join("");
}

// 3. PR Growth + Hero Card #1
function renderPrs(res) {
  const chart = document.getElementById("prs-chart");
  const openWrap = document.getElementById("prs-open-list");
  const meta = document.getElementById("prs-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load PRs: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  const isAll = state.days === "all";
  const created = isAll ? s.totalCreated : s.windowCreated;
  const merged = isAll ? s.merged : s.windowMerged;
  const closed = isAll ? s.closed : s.windowClosed;
  const rate = merged + closed > 0 ? Math.round((merged / (merged + closed)) * 100) : Math.round(s.mergeRatePct);

  // Hero card #1
  document.getElementById("hero-pr-val").textContent = merged.toLocaleString();
  const prChip = document.getElementById("hero-pr-chip");
  prChip.textContent = `${rate}% merge`;
  prChip.className = "hero-chip good";
  document.getElementById("hero-pr-sub").textContent = `${created} created · ${closed} closed · ${s.open} open`;

  meta.textContent = `${windowLabel()} · ${s.open} open now`;

  if (state.prMode === "cumulative") {
    renderAreaLineChart(chart, {
      data: d.series || [],
      series: [
        { key: "cumulativeCreated", label: "Created", color: "#e08263", area: true },
        { key: "cumulativeMerged", label: "Merged", color: "#5ea383", area: false },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  } else {
    renderStackedBarChart(chart, {
      data: d.series || [],
      series: [
        { key: "merged", label: "Merged", color: "#5ea383" },
        { key: "created", label: "Created", color: "#e08263" },
        { key: "closed", label: "Closed", color: "#8f8a80" },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  }

  const openList = d.openPRs || [];
  if (!openList.length) {
    openWrap.innerHTML = `<span class="section-micro">No open PRs</span>`;
    return;
  }

  const attention = openList.filter(
    (pr) => pr.mergeable === "CONFLICTING" || pr.checks === "FAILURE" || pr.checks === "ERROR"
  );
  const shown = state.prFilter === "attention" ? attention : openList;

  openWrap.innerHTML =
    `<div class="open-prs-bar">
      <span class="section-micro">Open PRs (${s.open})</span>
      <div class="segmented xs" id="pr-filter-selector">
        <button type="button" data-filter="all" class="${state.prFilter === "all" ? "active" : ""}">All</button>
        <button type="button" data-filter="attention" class="${state.prFilter === "attention" ? "active" : ""}">Attention (${attention.length})</button>
      </div>
    </div>` +
    (shown.length
      ? shown
          .slice(0, 5)
          .map((pr) => {
            const repo = (pr.repo || "").split("/").pop();
            let badge = `<span class="tag ok">clean</span>`;
            if (pr.mergeable === "CONFLICTING") badge = `<span class="tag bad">conflict</span>`;
            else if (pr.checks === "FAILURE" || pr.checks === "ERROR") badge = `<span class="tag bad">CI fail</span>`;
            else if (pr.checks === "PENDING") badge = `<span class="tag warn">pending</span>`;
            else if (pr.isDraft) badge = `<span class="tag muted">draft</span>`;
            return `<a class="pr-row" href="${esc(pr.url)}" target="_blank" rel="noreferrer">
              <span class="pr-title"><span class="pr-repo">${esc(repo)}#${pr.number}</span>${esc(pr.title)}</span>
              ${badge}
            </a>`;
          })
          .join("")
      : `<div class="muted-note">All open PRs are clean.</div>`);

  openWrap.querySelector("#pr-filter-selector")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter]");
    if (!btn) return;
    state.prFilter = btn.dataset.filter;
    renderPrs(state.data.prs);
  });
}

// 4. Orchestration + Hero Card #2
function renderSessions(res) {
  const chart = document.getElementById("sessions-chart");
  const shareWrap = document.getElementById("sessions-providers");
  const meta = document.getElementById("sessions-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load sessions: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  const isAll = state.days === "all";
  const threads = isAll ? s.totalThreads : s.windowThreads;
  const sessions = isAll ? s.totalSessions : s.windowSessions;
  const subagents = isAll ? s.totalSubagents : s.windowSubagents;

  document.getElementById("hero-ses-val").textContent = subagents.toLocaleString();
  const sesChip = document.getElementById("hero-ses-chip");
  sesChip.textContent = `${s.orchestrationLeverage}× leverage`;
  sesChip.className = "hero-chip accent";
  document.getElementById("hero-ses-sub").textContent = `${threads.toLocaleString()} threads · ${sessions.toLocaleString()} sessions · ${s.activeRuns} active`;

  meta.textContent = `${windowLabel()} · +${s.todaySubagents} sub-agents today`;

  renderAreaLineChart(chart, {
    data: d.daily || [],
    series: [
      { key: "subagents", label: "Sub-agents", color: "#9d8de0", area: true },
      { key: "threads", label: "Threads", color: "#e08263", area: false },
      { key: "sessions", label: "Sessions", color: "#6c92b8", area: false },
    ],
    formatY: (v) => String(Math.round(v)),
  });

  // Proportional provider share bar
  const entries = Object.entries(d.byProvider?.threads || {});
  const total = entries.reduce((acc, [, v]) => acc + v, 0) || 1;
  const segs = entries
    .map(([k, v]) => `<div class="share-seg" style="width:${((v / total) * 100).toFixed(1)}%;background:${COLORS[k] || COLORS.other}" title="${esc(k)}: ${v}"></div>`)
    .join("");
  const lbls = entries
    .map(([k, v]) => `<span><span class="swatch" style="background:${COLORS[k] || COLORS.other};margin-right:5px"></span>${esc(k)} <strong>${Math.round((v / total) * 100)}%</strong></span>`)
    .join("");

  shareWrap.innerHTML = `<span class="section-micro">Thread share by provider</span><div class="share-bar">${segs}</div><div class="share-labels">${lbls}</div>`;
}

// 5. Spend & Tokens + Hero Card #3 + Side Tabs
function renderCcusage(res) {
  const chart = document.getElementById("ccusage-chart");
  const meta = document.getElementById("ccusage-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load ccusage: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const t = d.totals;
  const win = d.windowTotal || t.all;

  document.getElementById("hero-cc-val").textContent = fmtUsd(win.cost);
  document.getElementById("hero-cc-chip").textContent = fmtTokens(win.tokens);
  document.getElementById("hero-cc-sub").textContent = `${fmtUsd(t.today.cost)} today · ${fmtTokens(t.today.tokens)} tokens`;

  meta.textContent = `${windowLabel()} · API-equivalent estimate`;

  const order = d.providerOrder || [];
  const metricKey = state.ccusageMode === "tokens" ? "tokens" : "cost";
  const flat = (d.daily || []).map((row) => {
    const out = { date: row.date };
    order.forEach((p) => (out[p] = row.byProvider?.[p]?.[metricKey] || 0));
    return out;
  });

  const palette = ["#e08263", "#6c92b8", "#9d8de0", "#5ea383", "#dda048", "#8f8a80"];
  const series = order.map((p, i) => ({
    key: p,
    label: p,
    color: COLORS[p] || palette[i % palette.length],
  }));

  renderStackedBarChart(chart, {
    data: flat,
    series,
    height: 220,
    formatY: state.ccusageMode === "tokens" ? fmtTokens : fmtUsd,
  });

  renderSidePanel();
}

// Compute Cost-per-Merged-PR + update Hero Card #4 + side panel
function computeEfficiency() {
  const prs = state.data.prs?.data;
  const cc = state.data.ccusage?.data;
  if (!prs || !cc) return null;

  const spendByDate = new Map((cc.daily || []).map((r) => [r.date, Number(r.totalCost || 0)]));
  const mergedByDate = new Map((prs.series || []).map((r) => [r.date, Number(r.merged || 0)]));
  const dates = (cc.daily || []).map((r) => r.date).filter((d) => mergedByDate.has(d));

  let totalSpend = 0;
  let totalMerged = 0;
  const series = [];
  for (const d of dates) {
    const cost = spendByDate.get(d) || 0;
    const merged = mergedByDate.get(d) || 0;
    totalSpend += cost;
    totalMerged += merged;
    series.push({
      date: d,
      daily: merged > 0 ? Number((cost / merged).toFixed(2)) : 0,
      rolling: totalMerged > 0 ? Number((totalSpend / totalMerged).toFixed(2)) : 0,
    });
  }

  const avg = totalMerged > 0 ? totalSpend / totalMerged : null;
  const last = dates[dates.length - 1];
  const lastCost = last ? spendByDate.get(last) || 0 : 0;
  const lastMerged = last ? mergedByDate.get(last) || 0 : 0;
  const latest = lastMerged > 0 ? lastCost / lastMerged : null;

  return { avg, latest, totalSpend, totalMerged, days: dates.length, series };
}

function renderEfficiencyHero() {
  const eff = computeEfficiency();
  if (!eff) return;
  document.getElementById("hero-eff-val").textContent = eff.avg != null ? fmtUsd(eff.avg) : "—";
  document.getElementById("hero-eff-chip").textContent = `${eff.days}d overlap`;
  document.getElementById("hero-eff-sub").textContent =
    eff.latest != null ? `${fmtUsd(eff.latest)} latest day · ${eff.totalMerged} merged` : `${eff.totalMerged} merged PRs`;
}

function renderSidePanel() {
  const body = document.getElementById("spend-side-body");
  const cc = state.data.ccusage?.data;
  if (!cc) return;

  if (state.sideTab === "providers") {
    const winByProv = cc.windowByProvider || {};
    const win = cc.windowTotal || cc.totals.all;
    const rows = (cc.providers || [])
      .map((p) => {
        const wp = winByProv[p.provider] || { cost: 0, tokens: 0 };
        return `<tr>
          <td><span class="swatch" style="background:${COLORS[p.provider] || COLORS.other};margin-right:7px"></span>${esc(p.provider)}</td>
          <td>${fmtUsd(p.today.cost)}<span class="sub-num">${fmtTokens(p.today.tokens)}</span></td>
          <td>${fmtUsd(wp.cost)}<span class="sub-num">${fmtTokens(wp.tokens)}</span></td>
        </tr>`;
      })
      .join("");

    body.innerHTML = `
      <table class="clean-table">
        <thead><tr><th>Provider</th><th>Today</th><th>${esc(windowLabel())}</th></tr></thead>
        <tbody>
          ${rows}
          <tr class="total">
            <td>Total</td>
            <td>${fmtUsd(cc.totals.today.cost)}<span class="sub-num">${fmtTokens(cc.totals.today.tokens)}</span></td>
            <td>${fmtUsd(win.cost)}<span class="sub-num">${fmtTokens(win.tokens)}</span></td>
          </tr>
        </tbody>
      </table>`;
    return;
  }

  if (state.sideTab === "models") {
    const models = (cc.topModels || []).filter((m) => m.cost > 0 || m.tokens > 0).slice(0, 6);
    if (!models.length) {
      body.innerHTML = `<div class="muted-note">No model data yet.</div>`;
      return;
    }
    const maxCost = Math.max(...models.map((m) => m.cost), 0.01);
    body.innerHTML = models
      .map((m) => {
        const pct = Math.max(3, Math.round((m.cost / maxCost) * 100));
        return `
          <div class="model-item">
            <div class="model-top">
              <span class="model-name" title="${esc(m.model)}">${esc(m.model)}</span>
              <span class="model-val"><strong>${fmtUsd(m.cost)}</strong> · ${fmtTokens(m.tokens)}</span>
            </div>
            <div class="model-track"><span style="width:${pct}%;background:${COLORS[m.agent] || "var(--accent)"}"></span></div>
          </div>`;
      })
      .join("");
    return;
  }

  // efficiency trend tab
  const eff = computeEfficiency();
  if (!eff || !eff.series.length) {
    body.innerHTML = `<div class="muted-note">Waiting for overlapping spend &amp; PR data…</div>`;
    return;
  }
  renderAreaLineChart(body, {
    data: eff.series,
    height: 175,
    series: [
      { key: "rolling", label: "Cumulative $/PR", color: "#5ea383", area: true },
      { key: "daily", label: "Daily $/PR", color: "#e08263", area: false, width: 1.5 },
    ],
    formatY: fmtUsd,
  });
}

// On-demand fetching
async function loadEndpoint(name, force = false) {
  const qs = new URLSearchParams();
  if (force) qs.set("refresh", "1");
  if (name === "prs" || name === "sessions" || name === "ccusage") qs.set("days", state.days);
  const url = `/api/${name}${qs.toString() ? `?${qs}` : ""}`;
  try {
    const resp = await fetch(url);
    state.data[name] = await resp.json();
  } catch (err) {
    state.data[name] = { ok: false, error: err.message };
  }

  if (name === "system") renderSystem(state.data.system);
  if (name === "limits") renderLimits(state.data.limits);
  if (name === "prs") {
    renderPrs(state.data.prs);
    renderEfficiencyHero();
    if (state.sideTab === "efficiency") renderSidePanel();
  }
  if (name === "sessions") renderSessions(state.data.sessions);
  if (name === "ccusage") {
    renderCcusage(state.data.ccusage);
    renderEfficiencyHero();
  }
  renderRisks();
  document.getElementById("last-updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
}

async function loadAll(force = false) {
  const btn = document.getElementById("refresh-all");
  btn.classList.add("spinning");
  await Promise.all([
    loadEndpoint("system", force),
    loadEndpoint("sessions", force),
    loadEndpoint("limits", force),
    loadEndpoint("prs", force),
    loadEndpoint("ccusage", force),
  ]);
  btn.classList.remove("spinning");
}

// Controls
document.getElementById("refresh-all").addEventListener("click", () => loadAll(true));

document.querySelectorAll("[data-refresh]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const t = btn.dataset.refresh;
    btn.disabled = true;
    btn.textContent = "…";
    await loadEndpoint(t, true);
    btn.disabled = false;
    btn.textContent = "Refresh";
  });
});

document.getElementById("window-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-days]");
  if (!btn) return;
  state.days = btn.dataset.days;
  document.querySelectorAll("#window-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  loadEndpoint("prs", false);
  loadEndpoint("sessions", false);
  loadEndpoint("ccusage", false);
});

document.getElementById("pr-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.prMode = btn.dataset.mode;
  document.querySelectorAll("#pr-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.prs) renderPrs(state.data.prs);
});

document.getElementById("ccusage-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.ccusageMode = btn.dataset.mode;
  document.querySelectorAll("#ccusage-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.ccusage) renderCcusage(state.data.ccusage);
});

document.getElementById("side-tab-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  state.sideTab = btn.dataset.tab;
  document.querySelectorAll("#side-tab-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  renderSidePanel();
});

initTheme();
loadAll(false);
