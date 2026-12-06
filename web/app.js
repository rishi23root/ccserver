import { renderAreaLineChart, renderStackedBarChart } from "/charts.js";

const state = {
  days: "30",
  prMode: "cumulative",  // Default: Cumulative
  prFilter: "attention", // Default: Needs Attention
  sessionsMode: "lines", // Default: Trend
  ccusageMode: "cost",
  sideTab: "providers",
  lastPullMs: null,
  highlightTimer: null,
  highlightedEl: null,
  activeAlertBtn: null,
  risksOpen: false,
  notifOpen: false,
  data: {
    system: null,
    limits: null,
    prs: null,
    sessions: null,
    ccusage: null,
  },
};

// Official / distinct brand colors per provider (bound to CSS theme tokens)
const COLORS = {
  claude: "var(--c-claude)",           // Anthropic terracotta
  claudeAgent: "var(--c-claude)",
  antigravity: "var(--c-antigravity)", // Google Antigravity blue
  codex: "var(--c-codex)",             // OpenAI emerald
  cursor: "var(--c-cursor)",           // Cursor neutral gray
  pi: "var(--c-pi)",                   // Warm amber
  other: "var(--c-other)",             // Muted warm gray
};

function providerColor(name, fallback = COLORS.other) {
  if (!name) return fallback;
  return COLORS[name] || COLORS[String(name).toLowerCase()] || fallback;
}

// Brand logo marks (24x24 viewBox, filled via currentColor)
const PROVIDER_LOGOS = {
  antigravity:
    '<path fill-rule="evenodd" d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"/>',
  codex:
    '<path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/>',
  claude:
    '<path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/>',
  cursor:
    '<path d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23"/>',
  pi:
    '<path d="M4 6.5h16v2.2h-3.1v7.8c0 1.2.4 1.8 1.3 1.8.5 0 1-.1 1.4-.4l.4 2c-.7.4-1.6.6-2.5.6-2.1 0-3.3-1.2-3.3-3.7V8.7H10v7.6c0 1.8-.3 3.2-1 4.2H6.3c.7-1.1 1-2.5 1-4.3V8.7H4V6.5z"/>',
};

const PROVIDER_LOGO_ALIASES = {
  claudeagent: "claude",
  "claude-code": "claude",
  anthropic: "claude",
  openai: "codex",
  agy: "antigravity",
  gemini: "antigravity",
};

function providerLogo(id, color, size = "") {
  const raw = String(id || "").toLowerCase();
  const key = PROVIDER_LOGO_ALIASES[raw] || raw;
  const mark = PROVIDER_LOGOS[key];
  if (!mark) return `<span class="swatch" style="background:${color}"></span>`;
  const cls = size ? `p-logo ${size}` : "p-logo";
  return `<svg class="${cls}" style="color:${color}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${mark}</svg>`;
}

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
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m < 60 ? `${m}m ${s}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

function shortDate(iso) {
  if (!iso || iso.length < 10) return iso || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[parseInt(iso.slice(5, 7), 10) - 1] || ""} ${parseInt(iso.slice(8, 10), 10)}`;
}

function windowLabel() {
  if (state.days === "all") return "All time";
  return state.days === "1" ? "Today" : `${state.days}d`;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Default to Light Mode unless user explicitly chose dark
function initTheme() {
  const saved = localStorage.getItem("ccserver-theme");
  document.documentElement.setAttribute("data-theme", saved === "dark" ? "dark" : "light");
}

document.getElementById("theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("ccserver-theme", next);
});

// Live client-only seconds ticker (zero network calls)
function updatePullTicker() {
  const now = Date.now();
  const el = document.getElementById("last-updated");
  if (el) {
    if (!state.lastPullMs) {
      el.textContent = "pulling…";
    } else {
      const secs = Math.max(0, Math.floor((now - state.lastPullMs) / 1000));
      el.textContent = `pulled ${fmtAge(secs)} ago`;
    }
  }
  document.querySelectorAll(".p-age[data-fetched-ms]").forEach((ageEl) => {
    const fetchedMs = Number(ageEl.dataset.fetchedMs);
    if (!Number.isFinite(fetchedMs)) return;
    const secs = Math.max(0, Math.floor((now - fetchedMs) / 1000));
    const txt = fmtAge(secs);
    ageEl.textContent = ageEl.dataset.stale ? `stale · ${txt}` : txt;
  });
}
setInterval(updatePullTicker, 1000);

function clearHighlight() {
  if (state.highlightTimer) {
    clearTimeout(state.highlightTimer);
    state.highlightTimer = null;
  }
  if (state.highlightedEl) {
    state.highlightedEl.classList.remove("is-highlighted", "high");
    state.highlightedEl = null;
  }
  if (state.activeAlertBtn) {
    state.activeAlertBtn.classList.remove("active-alert");
    state.activeAlertBtn = null;
  }
}

// Crisp, unmistakable 2.2s highlight
function highlightElement(el, level = "medium", btn = null) {
  clearHighlight();
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  void el.offsetWidth;
  el.classList.add("is-highlighted");
  if (level === "high") el.classList.add("high");
  state.highlightedEl = el;
  if (btn) {
    btn.classList.add("active-alert");
    state.activeAlertBtn = btn;
  }
  state.highlightTimer = setTimeout(clearHighlight, 2200);
}

document.addEventListener("click", (e) => {
  if (state.highlightedEl && !e.target.closest(".risk-btn, .notif-item") && !state.highlightedEl.contains(e.target)) {
    clearHighlight();
  }
});

// Clickable top risk notifications
const PHONE_MQ = window.matchMedia("(max-width: 720px)");
PHONE_MQ.addEventListener("change", () => {
  if (state.notifOpen) setNotifOpen(false);
  if (state.data.system || state.data.limits) renderRisks();
});
function renderRisks() {
  const banner = document.getElementById("risks-banner");
  const dot = document.getElementById("host-dot");
  const risks = [
    ...(state.data.system?.data?.risks || []).map((r) => ({ ...r, target: r.target || "system" })),
    ...(state.data.limits?.data?.risks || []),
    ...(state.data.sessions?.data?.risks || []),
    ...(state.data.prs?.data?.risks || []),
  ];
  dot.classList.toggle("warn", risks.length > 0);
  renderNotifications(risks);
  if (!risks.length) {
    banner.classList.add("hidden");
    banner.innerHTML = "";
    return;
  }
  banner.classList.remove("hidden");
  // On phones high alerts come first (stable within each level); desktop keeps collector order
  if (PHONE_MQ.matches) risks.sort((a, b) => (b.level === "high") - (a.level === "high"));
  const highCount = risks.filter((r) => r.level === "high").length;
  const warnCount = risks.length - highCount;
  const summary = `${risks.length} alert${risks.length === 1 ? "" : "s"}`;
  banner.classList.toggle("open", state.risksOpen);
  banner.innerHTML =
    `<button type="button" class="risks-toggle ${highCount ? "has-high" : ""}" id="risks-toggle" aria-expanded="${state.risksOpen}" aria-controls="risks-list">
      <span class="risk-dot ${highCount ? "high" : ""}"></span>
      <strong>${summary}</strong>
      ${highCount ? `<span class="risks-count high">${highCount} high</span>` : ""}
      ${warnCount ? `<span class="risks-count">${warnCount} warning${warnCount === 1 ? "" : "s"}</span>` : ""}
      <span class="risks-chev" aria-hidden="true">▾</span>
    </button>
    <div class="risks-list" id="risks-list">` +
    risks
      .map(
        (r) =>
          `<button type="button" class="risk-btn ${r.level === "high" ? "high" : ""}" data-target="${esc(r.target || "")}" data-level="${esc(r.level || "medium")}" title="${esc(r.source)}: ${esc(r.message)}">
          <span class="risk-dot ${r.level === "high" ? "high" : ""}"></span>
          <span class="risk-text"><strong>${esc(r.source)}:</strong> <span class="risk-msg">${esc(r.message)}</span></span>
          <span class="risk-arrow">↗</span>
        </button>`
      )
      .join("") +
    `</div>`;

  banner.querySelector("#risks-toggle").addEventListener("click", () => {
    state.risksOpen = !state.risksOpen;
    banner.classList.toggle("open", state.risksOpen);
    banner.querySelector("#risks-toggle").setAttribute("aria-expanded", String(state.risksOpen));
  });

  banner.querySelectorAll(".risk-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = btn.dataset.target || "";
      const level = btn.dataset.level || "medium";
      // On phones the list is a dropdown: close it so the jump target is visible
      if (state.risksOpen && PHONE_MQ.matches) {
        state.risksOpen = false;
        banner.classList.remove("open");
        const tg = banner.querySelector("#risks-toggle");
        tg.setAttribute("aria-expanded", "false");
        tg.focus({ preventScroll: true });
      }
      jumpToRisk(target, level, btn);
    });
  });
}

// Desktop notification bell + popover (phones keep the collapsible banner above)
function jumpToRisk(target, level, btn) {
  if (target === "prs:attention") {
    state.prFilter = "attention";
    if (state.data.prs) renderPrs(state.data.prs);
    highlightElement(document.getElementById("prs-open-list"), level, btn);
  } else if (target.startsWith("limits:")) {
    const prov = target.split(":")[1];
    highlightElement(document.getElementById(`quota-${prov}`) || document.getElementById("panel-limits"), level, btn);
  } else if (target === "sessions") {
    highlightElement(document.getElementById("panel-sessions"), level, btn);
  } else {
    highlightElement(document.getElementById("panel-system"), level, btn);
  }
}

function setNotifOpen(open) {
  state.notifOpen = open;
  document.getElementById("notif-popover").classList.toggle("hidden", !open);
  document.getElementById("notif-btn").setAttribute("aria-expanded", String(open));
}

function renderNotifications(risks) {
  const btn = document.getElementById("notif-btn");
  const badge = document.getElementById("notif-badge");
  const pop = document.getElementById("notif-popover");
  const sorted = [...risks].sort((a, b) => (b.level === "high") - (a.level === "high"));
  const highCount = sorted.filter((r) => r.level === "high").length;
  btn.classList.toggle("has-alerts", sorted.length > 0);
  btn.classList.toggle("has-high", highCount > 0);
  const label = sorted.length ? `${sorted.length} notification${sorted.length === 1 ? "" : "s"}` : "Notifications — all clear";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  badge.textContent = sorted.length > 99 ? "99+" : String(sorted.length);
  badge.classList.toggle("hidden", !sorted.length);
  pop.innerHTML =
    `<div class="notif-head"><strong>Notifications</strong><span>${sorted.length ? `${sorted.length} active` : ""}</span></div>` +
    (sorted.length
      ? `<div class="notif-list">` +
        sorted
          .map(
            (r) =>
              `<button type="button" class="notif-item ${r.level === "high" ? "high" : ""}" data-target="${esc(r.target || "")}" data-level="${esc(r.level || "medium")}">
                <span class="risk-dot ${r.level === "high" ? "high" : ""}" aria-hidden="true"></span>
                <span class="notif-body"><span class="notif-meta">${r.level === "high" ? "High" : "Warning"} · ${esc(r.source)}</span><span class="notif-msg">${esc(r.message)}</span></span>
                <span class="risk-arrow" aria-hidden="true">↗</span>
              </button>`
          )
          .join("") +
        `</div>`
      : `<div class="notif-empty">All clear</div>`);
  pop.querySelectorAll(".notif-item").forEach((item) => {
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      setNotifOpen(false);
      jumpToRisk(item.dataset.target || "", item.dataset.level || "medium", null);
    });
  });
}

document.getElementById("notif-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  setNotifOpen(!state.notifOpen);
});
document.addEventListener("click", (e) => {
  if (state.notifOpen && !e.target.closest("#notif-wrap")) setNotifOpen(false);
});

// 1. Machine & Services (uptime in topbar + compact 3-row stack to the left of Provider Limits)
function renderSystem(res) {
  const body = document.getElementById("system-body");
  const meta = document.getElementById("system-meta");
  const uptimeEl = document.getElementById("host-uptime");

  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="muted-note warn">Host unavailable: ${esc(res?.error || "unknown")}</div>`;
    return;
  }
  const d = res.data;
  if (uptimeEl) {
    uptimeEl.innerHTML = `up <strong>${esc(d.uptimeHuman)}</strong> · load ${d.load.m1}`;
    uptimeEl.title = `${d.hostname} · 1m ${d.load.m1} · 5m ${d.load.m5} · 15m ${d.load.m15}`;
  }
  meta.textContent = `${d.hostname} · ${d.cpuCores}c`;

  const memCls = d.memory.usedPct >= 90 ? "high" : d.memory.usedPct >= 75 ? "warn" : "";
  const pctCls = (p) => (p >= 90 ? "high" : p >= 75 ? "warn" : "");
  const diskItemsHtml = (d.disks || [])
    .map((k) => {
      const name = k.mount === "/" ? "/ (NVMe)" : k.mount;
      return `
    <div class="sys-disk">
      <div class="sys-row-top">
        <span class="sys-disk-lbl" title="${esc(name)}">${esc(name)}</span>
        <span class="sys-row-val">${fmtBytes(k.freeBytes)} free</span>
      </div>
      <div class="sys-bar"><span class="${pctCls(k.usedPct)}" style="width:${k.usedPct}%"></span></div>
      <div class="sys-row-sub"><span>${fmtBytes(k.usedBytes)} of ${fmtBytes(k.totalBytes)}</span><span>${k.usedPct}% used</span></div>
    </div>`;
    })
    .join("");
  const storageHtml = diskItemsHtml
    ? `
    <div class="sys-row sys-storage">
      <div class="sys-row-top"><span class="sys-row-lbl">Storage</span></div>${diskItemsHtml}
    </div>`
    : "";

  const svcsHtml = (d.services || [])
    .map(
      (s) =>
        `<span><span class="svc-dot ${s.active ? "up" : "down"}"></span>${esc(s.name.replace(".service", ""))}</span>`
    )
    .join("");

  body.innerHTML = `
    <div class="sys-row">
      <div class="sys-row-top">
        <span class="sys-row-lbl">RAM</span>
        <span class="sys-row-val">${fmtBytes(d.memory.usedBytes)} <span class="sys-row-meta">/ ${fmtBytes(d.memory.totalBytes)}</span></span>
      </div>
      <div class="sys-bar"><span class="${memCls}" style="width:${d.memory.usedPct}%"></span></div>
      <div class="sys-row-sub"><span>${fmtBytes(d.memory.availableBytes)} available</span><span>${d.memory.usedPct}% used</span></div>
    </div>

    ${storageHtml}

    <div class="sys-row">
      <div class="sys-row-top">
        <span class="sys-row-lbl">Services</span>
        <span class="sys-row-meta">${esc(d.tailscale?.ipv4 || "local")}</span>
      </div>
      <div class="svc-inline">${svcsHtml}</div>
      <div class="sys-row-sub"><span>load 5m ${d.load.m5} · 15m ${d.load.m15}</span><span>systemd</span></div>
    </div>
  `;
}

// 2. Individual Provider Limit Cards (2x2 grid on Top Right)
function renderLimits(res) {
  const body = document.getElementById("limits-body");
  if (!res?.ok || !res.data) {
    body.innerHTML = `<div class="muted-note warn">Failed to load limits: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const now = Date.now();
  const providers = res.data.providers || [];
  body.innerHTML = providers
    .map((p) => {
      const color = providerColor(p.id, "var(--accent)");
      const d = p.data;
      const age = p.ageSeconds != null ? fmtAge(p.ageSeconds) : p.ok ? "live" : "err";
      const fetchedMs = p.ageSeconds != null ? now - p.ageSeconds * 1000 : null;
      const ageAttrs =
        fetchedMs != null ? ` data-fetched-ms="${fetchedMs}"${p.stale ? ' data-stale="1"' : ""}` : "";

      if (!d) {
        return `
          <article class="provider-card" id="quota-${esc(p.id)}" style="--prov-color:${color}">
            <div class="p-head">
              <span class="p-name">${providerLogo(p.id, color)}${esc(p.id)}</span>
              <span class="p-age"${ageAttrs}>${esc(age)}</span>
            </div>
            <div class="muted-note warn">${esc(p.error || "Unavailable")}</div>
          </article>`;
      }

      const allWindows = (d.groups || []).flatMap((g) => g.windows || []);
      const minRem = allWindows.length ? Math.min(...allWindows.map((w) => w.remainingPct)) : 100;
      let statusCls = "ok";
      let statusTxt = "Healthy";
      const emptyCount = allWindows.filter((w) => w.remainingPct <= 0).length;
      if (allWindows.length && emptyCount === allWindows.length) {
        statusCls = "bad";
        statusTxt = "Depleted";
      } else if (emptyCount > 0) {
        statusCls = "warn";
        statusTxt = "Partial";
      } else if (minRem <= 15) {
        statusCls = "bad";
        statusTxt = "Low";
      } else if (minRem <= 30) {
        statusCls = "warn";
        statusTxt = "Watch";
      }

      const groupsHtml = (d.groups || [])
        .map((g) => {
          const rows = (g.windows || [])
            .map((w) => {
              const barColor = w.remainingPct <= 15 ? "var(--danger)" : w.remainingPct <= 30 ? "var(--amber)" : color;
              const valCls = w.remainingPct <= 15 ? "bad" : w.remainingPct <= 30 ? "warn" : "";
              const expRem = w.pace?.expectedRemainingPct;
              const paceTick =
                expRem != null
                  ? `<div class="q-pace" style="left:${Math.min(99, Math.max(1, expRem))}%" title="Expected remaining at even pace: ${expRem}%"></div>`
                  : "";
              const resetTxt = w.resetsIn ? ` · ${w.resetsIn}` : "";

              return `
                <div class="q-bar-item">
                  <div class="q-bar-top">
                    <span class="q-bar-lbl">${esc(w.label)}</span>
                    <span class="q-bar-val"><strong class="${valCls}">${w.remainingPct.toFixed(0)}%</strong>${esc(resetTxt)}</span>
                  </div>
                  <div class="q-track">
                    <div class="q-fill" style="width:${w.remainingPct}%;background:${barColor}"></div>
                    ${paceTick}
                  </div>
                </div>`;
            })
            .join("");

          const title = (d.groups || []).length > 1 ? `<div class="q-group-label">${esc(g.name)}</div>` : "";
          return `<div class="p-group">${title}${rows}</div>`;
        })
        .join("");

      const warn = p.warning ? `<div class="muted-note warn">${esc(p.warning)}</div>` : "";
      return `
        <article class="provider-card" id="quota-${esc(p.id)}" style="--prov-color:${color}">
          <div class="p-head">
            <span class="p-name">${providerLogo(p.id, color)}${esc(d.name)}</span>
            <div class="p-meta-right">
              <span class="p-status ${statusCls}">${statusTxt}</span>
              <span class="p-age"${ageAttrs}>${esc(p.stale ? `stale · ${age}` : age)}</span>
            </div>
          </div>
          <div class="p-groups">${groupsHtml}</div>
          ${warn}
        </article>`;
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

  document.getElementById("hero-pr-val").textContent = merged.toLocaleString();
  const prChip = document.getElementById("hero-pr-chip");
  prChip.textContent = `${rate}% merge`;
  prChip.className = "hero-chip good";
  document.getElementById("hero-pr-sub").textContent = `${created} created · ${closed} closed · ${s.open} open`;

  meta.textContent = `${windowLabel()} · ${s.open} open`;

  if (state.prMode === "cumulative") {
    renderAreaLineChart(chart, {
      data: d.series || [],
      height: 230,
      series: [
        { key: "cumulativeMerged", label: "Merged", color: "var(--pr-merged)", area: true, areaOpacity: 0.28, areaBottomOpacity: 0.03, width: 2.5 },
        { key: "cumulativeCreated", label: "Created", color: "var(--pr-created)", bandTo: "cumulativeMerged", bandOpacity: 0.16, bandBottomOpacity: 0.04, width: 2.0 },
      ],
      formatY: (v) => String(Math.round(v)),
    });
  } else {
    renderStackedBarChart(chart, {
      data: d.series || [],
      height: 230,
      series: [
        { key: "merged", label: "Merged", color: "var(--pr-merged)" },
        { key: "created", label: "Created", color: "var(--pr-created)" },
        { key: "closed", label: "Closed", color: COLORS.other },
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
        <button type="button" data-filter="attention" class="${state.prFilter === "attention" ? "active" : ""}">Needs Attention (${attention.length})</button>
        <button type="button" data-filter="all" class="${state.prFilter === "all" ? "active" : ""}">All</button>
      </div>
    </div>` +
    (shown.length
      ? `<div class="pr-list-scroll">${shown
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
          .join("")}</div>`
      : `<div class="muted-note">No open PRs currently need attention.</div>`);

  openWrap.querySelector("#pr-filter-selector")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter]");
    if (!btn) return;
    state.prFilter = btn.dataset.filter;
    renderPrs(state.data.prs);
  });
}

function fmtDur(secs) {
  if (!secs || secs <= 0) return "—";
  if (secs < 60) return `${Math.round(secs)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return m < 60 ? `${m}m ${s}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

// 4. Orchestration + Hero Card #2 (Trend | Bars | Providers Scorecard | Projects)
function renderSessions(res) {
  const chart = document.getElementById("sessions-chart");
  const kpisWrap = document.getElementById("sessions-kpis");
  const shareWrap = document.getElementById("sessions-providers");
  const meta = document.getElementById("sessions-meta");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load sessions: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const s = d.summary;
  const isAll = state.days === "all";
  const isToday = state.days === "1";
  const threads = isAll ? s.totalThreads : s.windowThreads;
  const sessions = isAll ? s.totalSessions : s.windowSessions;
  const subagents = isAll ? s.totalSubagents : s.windowSubagents;
  const runs = isAll ? s.totalRuns : s.windowRuns;

  document.getElementById("hero-ses-val").textContent = subagents.toLocaleString();
  const sesChip = document.getElementById("hero-ses-chip");
  sesChip.textContent = `${s.orchestrationLeverage}× lev`;
  sesChip.className = "hero-chip accent";
  document.getElementById("hero-ses-sub").textContent = `${threads.toLocaleString()} threads · ${s.runSuccessPct ?? 100}% ok · ${s.activeRuns} active`;

  kpisWrap.innerHTML = `
    <div class="orch-kpi"><span class="orch-kpi-lbl">Runs (${s.runSuccessPct ?? 100}% ok)</span><span class="orch-kpi-val">${runs.toLocaleString()}</span></div>
    <div class="orch-kpi"><span class="orch-kpi-lbl">Avg Run</span><span class="orch-kpi-val">${fmtDur(s.avgRunSec)}</span></div>
    <div class="orch-kpi"><span class="orch-kpi-lbl">Sub-agents</span><span class="orch-kpi-val">${subagents.toLocaleString()}</span></div>
    <div class="orch-kpi"><span class="orch-kpi-lbl">Active / Warm</span><span class="orch-kpi-val">${s.activeRuns} / ${s.warmSessions ?? 0}</span></div>
  `;

  // Trim dead flat leading-zero days so the chart fills 100% of the canvas
  const rawDaily = d.daily || [];
  const firstActiveIdx = rawDaily.findIndex(
    (pt) => (pt.subagents || 0) > 0 || (pt.threads || 0) > 0 || (pt.sessions || 0) > 0
  );
  let chartData = rawDaily;
  let trimmedNote = "";
  if (firstActiveIdx > 1) {
    chartData = rawDaily.slice(firstActiveIdx - 1);
    trimmedNote = ` · since ${shortDate(rawDaily[firstActiveIdx].date)}`;
  }

  meta.textContent = isToday ? windowLabel() : `${windowLabel()} · +${s.todaySubagents} today${trimmedNote}`;

  const orchSeries = [
    { key: "subagents", label: "Sub-agents", color: COLORS.antigravity, area: true },
    { key: "threads", label: "Threads", color: COLORS.claude, area: false },
    { key: "sessions", label: "Sessions", color: COLORS.cursor, area: false },
  ];

  if (state.sessionsMode === "providers") {
    const sc = d.providerScorecard || [];
    if (!sc.length) {
      chart.innerHTML = `<div class="muted-note">No sub-agent data in this window.</div>`;
    } else {
      chart.innerHTML = `
        <table class="clean-table">
          <thead><tr><th>Provider</th><th>Sub-agents</th><th>Success</th><th>Avg Time</th><th>Deleg / Native</th></tr></thead>
          <tbody>
            ${sc
              .map((r) => {
                const okCls = r.successPct < 70 ? "bad" : r.successPct < 90 ? "warn" : "ok";
                return `<tr>
                  <td><span class="prov-cell">${providerLogo(r.provider, providerColor(r.provider), "sm")}${esc(r.provider)}</span></td>
                  <td><strong>${r.total}</strong>${r.failed ? ` <span class="sub-num">${r.failed} failed</span>` : ""}</td>
                  <td><span class="tag ${okCls}">${r.successPct}%</span></td>
                  <td>${fmtDur(r.avgSec)}</td>
                  <td>${r.appOwned} / ${r.native}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>`;
    }
  } else if (state.sessionsMode === "projects") {
    const projs = d.topProjects || [];
    if (!projs.length) {
      chart.innerHTML = `<div class="muted-note">No project activity in this window.</div>`;
    } else {
      const maxRuns = Math.max(...projs.map((p) => p.runs), 1);
      chart.innerHTML = `<div class="models-list">${projs
        .map((p) => {
          const pct = Math.max(4, Math.round((p.runs / maxRuns) * 100));
          return `
            <div class="model-item">
              <div class="model-top">
                <span class="model-name">${esc(p.project)}</span>
                <span class="model-val"><strong>${p.runs} runs</strong> · ${p.subagents} sub · ${p.threads} thr</span>
              </div>
              <div class="model-track"><span style="width:${pct}%;background:var(--c-antigravity)"></span></div>
            </div>`;
        })
        .join("")}</div>`;
    }
  } else if (state.sessionsMode === "bars") {
    renderStackedBarChart(chart, {
      data: chartData,
      height: 270,
      series: orchSeries,
      formatY: (v) => String(Math.round(v)),
    });
  } else {
    renderAreaLineChart(chart, {
      data: chartData,
      height: 270,
      series: orchSeries,
      formatY: (v) => String(Math.round(v)),
    });
  }

  const entries = Object.entries(d.byProvider?.threads || {});
  const total = entries.reduce((acc, [, v]) => acc + v, 0) || 1;
  const segs = entries
    .map(([k, v]) => `<div class="share-seg" style="width:${((v / total) * 100).toFixed(1)}%;background:${providerColor(k)}" title="${esc(k)}: ${v}"></div>`)
    .join("");
  const lbls = entries
    .map(([k, v]) => `<span>${providerLogo(k, providerColor(k), "sm")}${esc(k)} <strong>${Math.round((v / total) * 100)}%</strong></span>`)
    .join("");

  shareWrap.innerHTML = `<span class="section-micro">Thread share by provider (${windowLabel()})</span><div class="share-bar">${segs}</div><div class="share-labels">${lbls}</div>`;
}

// 5. Spend & Tokens (ccusage) + Top Models + Breakdown
function renderCcusage(res) {
  const chart = document.getElementById("ccusage-chart");
  const meta = document.getElementById("ccusage-meta");
  const modelsMeta = document.getElementById("models-meta");
  const note = document.getElementById("ccusage-note");
  const modelsEl = document.getElementById("top-models-list");

  if (!res?.ok || !res.data) {
    chart.innerHTML = `<div class="muted-note warn">Failed to load ccusage: ${esc(res?.error || "unknown")}</div>`;
    return;
  }

  const d = res.data;
  const t = d.totals;
  const win = d.windowTotal || t.all;
  const dataDays = (d.daily || []).length;

  document.getElementById("hero-cc-val").textContent = fmtUsd(win.cost);
  document.getElementById("hero-cc-chip").textContent = fmtTokens(win.tokens);
  document.getElementById("hero-cc-sub").textContent = state.days === "1" ? "1 day logged" : `${fmtUsd(t.today.cost)} today · ${dataDays}d logged`;

  meta.textContent = `ccusage · ${windowLabel()}`;
  if (modelsMeta) modelsMeta.textContent = `${windowLabel()} · spend & tokens`;
  note.textContent = d.note || "";

  const order = d.providerOrder || [];
  const metricKey = state.ccusageMode === "tokens" ? "tokens" : "cost";
  const flat = (d.daily || []).map((row) => {
    const out = { date: row.date };
    order.forEach((p) => (out[p] = row.byProvider?.[p]?.[metricKey] || 0));
    return out;
  });

  const palette = [COLORS.claude, COLORS.antigravity, COLORS.codex, COLORS.cursor, COLORS.pi, COLORS.other];
  const series = order.map((p, i) => {
    const color = providerColor(p, palette[i % palette.length]);
    return {
      key: p,
      label: p,
      color,
      icon: providerLogo(p, color, "sm"),
    };
  });

  renderStackedBarChart(chart, {
    data: flat,
    series,
    height: 225,
    formatY: state.ccusageMode === "tokens" ? fmtTokens : fmtUsd,
  });

  const models = (d.topModels || []).filter((m) => m.cost > 0 || m.tokens > 0).slice(0, 7);
  if (!models.length) {
    modelsEl.innerHTML = `<div class="muted-note">No model breakdown available.</div>`;
  } else {
    const maxCost = Math.max(...models.map((m) => m.cost), 0.01);
    modelsEl.innerHTML = models
      .map((m) => {
        const pct = Math.max(3, Math.round((m.cost / maxCost) * 100));
        const color = providerColor(m.agent);
        return `
          <div class="model-item">
            <div class="model-top">
              <span class="model-name" title="${esc(m.model)} (${esc(m.agent)})">${providerLogo(m.agent, color, "sm")}<span class="model-name-text">${esc(m.model)}</span></span>
              <span class="model-val"><strong>${m.cost > 0 ? fmtUsd(m.cost) : "unpriced"}</strong> · ${fmtTokens(m.tokens)}</span>
            </div>
            <div class="model-track"><span style="width:${pct}%;background:${color}"></span></div>
          </div>`;
      })
      .join("");
  }

  renderSidePanel();
}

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
  document.getElementById("hero-eff-chip").textContent = (eff.days === 1 ? "1 day overlap" : `${eff.days}d overlap`);
  document.getElementById("hero-eff-sub").textContent =
    eff.latest != null ? `${fmtUsd(eff.latest)} latest · ${eff.totalMerged} merged` : `${eff.totalMerged} merged PRs`;
}

function renderSidePanel() {
  const body = document.getElementById("spend-side-body");
  const cc = state.data.ccusage?.data;
  if (!cc) return;

  if (state.sideTab === "providers") {
    const winByProv = cc.windowByProvider || {};
    const win = cc.windowTotal || cc.totals.all;
    const single = state.days === "1";
    const rows = (cc.providers || [])
      .map((p) => {
        const wp = winByProv[p.provider] || { cost: 0, tokens: 0 };
        return `<tr>
          <td><span class="prov-cell">${providerLogo(p.provider, providerColor(p.provider), "sm")}${esc(p.provider)}</span></td>
          ${single ? "" : `<td>${fmtUsd(p.today.cost)}<span class="sub-num">${fmtTokens(p.today.tokens)}</span></td>`}
          <td>${fmtUsd(wp.cost)}<span class="sub-num">${fmtTokens(wp.tokens)}</span></td>
        </tr>`;
      })
      .join("");

    body.innerHTML = `
      <table class="clean-table">
        <thead><tr><th>Provider</th>${single ? "" : "<th>Today</th>"}<th>${esc(windowLabel())}</th></tr></thead>
        <tbody>
          ${rows}
          <tr class="total">
            <td>Total</td>
            ${single ? "" : `<td>${fmtUsd(cc.totals.today.cost)}<span class="sub-num">${fmtTokens(cc.totals.today.tokens)}</span></td>`}
            <td>${fmtUsd(win.cost)}<span class="sub-num">${fmtTokens(win.tokens)}</span></td>
          </tr>
        </tbody>
      </table>`;
    return;
  }

  const eff = computeEfficiency();
  if (!eff || !eff.series.length) {
    body.innerHTML = `<div class="muted-note">Waiting for overlapping spend &amp; PR data…</div>`;
    return;
  }
  renderAreaLineChart(body, {
    data: eff.series,
    height: 220,
    series: [
      { key: "rolling", label: "Cumulative $/PR", color: "var(--pr-merged)", area: true, areaOpacity: 0.26, areaBottomOpacity: 0.03, width: 2.4 },
      { key: "daily", label: "Daily $/PR", color: "var(--pr-created)", area: false, width: 1.8 },
    ],
    formatY: fmtUsd,
  });
}

// On-demand fetching
async function loadEndpoint(name, force = false) {
  const cardBtn = document.querySelector(`[data-refresh="${name}"]`);
  if (cardBtn) {
    cardBtn.classList.add("spinning");
    cardBtn.disabled = true;
  }
  const qs = new URLSearchParams();
  if (force) qs.set("refresh", "1");
  if (name === "prs" || name === "sessions" || name === "ccusage") qs.set("days", state.days);
  const url = `/api/${name}${qs.toString() ? `?${qs}` : ""}`;
  try {
    const resp = await fetch(url);
    state.data[name] = await resp.json();
  } catch (err) {
    state.data[name] = { ok: false, error: err.message };
  } finally {
    if (cardBtn) {
      cardBtn.classList.remove("spinning");
      cardBtn.disabled = false;
    }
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
  state.lastPullMs = Date.now();
  updatePullTicker();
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

// Re-render full-width charts on viewport resize so they always fit edge-to-edge
let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.data.prs) renderPrs(state.data.prs);
    if (state.data.sessions) renderSessions(state.data.sessions);
    if (state.data.ccusage) renderCcusage(state.data.ccusage);
  }, 120);
});

// Controls
document.getElementById("refresh-all").addEventListener("click", () => loadAll(true));

document.querySelectorAll("[data-refresh]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const t = btn.dataset.refresh;
    btn.disabled = true;
    btn.classList.add("spinning");
    await loadEndpoint(t, true);
    btn.classList.remove("spinning");
    btn.disabled = false;
  });
});

document.getElementById("window-selector").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-days]");
  if (!btn) return;
  state.days = btn.dataset.days;
  document.querySelectorAll("#window-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  await Promise.all([
    loadEndpoint("prs", false),
    loadEndpoint("sessions", false),
    loadEndpoint("ccusage", false),
  ]);
  renderEfficiencyHero();
});

document.getElementById("pr-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.prMode = btn.dataset.mode;
  document.querySelectorAll("#pr-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.prs) renderPrs(state.data.prs);
});

document.getElementById("sessions-mode-selector").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-mode]");
  if (!btn) return;
  state.sessionsMode = btn.dataset.mode;
  document.querySelectorAll("#sessions-mode-selector button").forEach((b) => b.classList.toggle("active", b === btn));
  if (state.data.sessions) renderSessions(state.data.sessions);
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

// Keyboard shortcuts: r = refresh, t = toggle theme, Esc = clear alert highlight
document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = (e.target?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;
  if (e.key === "r") {
    loadAll(true);
  } else if (e.key === "t") {
    document.getElementById("theme-toggle").click();
  } else if (e.key === "Escape") {
    if (state.notifOpen) {
      setNotifOpen(false);
      document.getElementById("notif-btn").focus({ preventScroll: true });
    }
    clearHighlight();
  }
});

initTheme();
renderNotifications([]);
loadAll(false);
