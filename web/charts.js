// Full-width, crisp SVG charts sized dynamically to container width (zero letterboxing).

const tooltipEl = document.getElementById("chart-tooltip");
let gradCounter = 0;

function showTooltip(evt, title, rows) {
  if (!tooltipEl) return;
  tooltipEl.innerHTML =
    `<div class="tt-date">${title}</div>` +
    rows
      .map(
        (r) =>
          `<div class="tt-row"><span class="tt-label" style="color:${r.color || "var(--ink-2)"}">${r.icon || ""}${r.label}</span><strong>${r.value}</strong></div>`
      )
      .join("");
  tooltipEl.classList.remove("hidden");
  const pad = 14;
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  const rect = tooltipEl.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 8) x = evt.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = evt.clientY - rect.height - pad;
  tooltipEl.style.left = `${Math.max(8, x)}px`;
  tooltipEl.style.top = `${Math.max(8, y)}px`;
}

function hideTooltip() {
  if (tooltipEl) tooltipEl.classList.add("hidden");
}

function shortDate(iso) {
  if (!iso || iso.length < 10) return iso || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[parseInt(iso.slice(5, 7), 10) - 1] || ""} ${parseInt(iso.slice(8, 10), 10)}`;
}

// 11px ui-monospace is 0.6em. "Nov 21" measures 39.6px; "Dec 4" measures 33px.
const DATE_LABEL_ADVANCE = 6.6;
const DATE_LABEL_GAP = 10;

function dateLabelBox(text, x, anchor) {
  const w = String(text).length * DATE_LABEL_ADVANCE;
  if (anchor === "start") return [x, x + w];
  if (anchor === "end") return [x - w, x];
  return [x - w / 2, x + w / 2];
}

// First and last day always stay. Interior ticks keep the old stride, then any
// tick whose glyphs would touch a neighbor — usually the day before the last
// label — is left off so "Dec 3" and "Dec 4" cannot draw as "DecDec 4".
function dateLabelIndices(n, xAt, textAt, anchorAt, plotWidth) {
  if (n <= 1) return n === 1 ? [0] : [];
  const maxLabels = Math.max(4, Math.min(8, Math.floor(plotWidth / 95)));
  const labelEvery = Math.max(1, Math.ceil(n / maxLabels));
  const box = (i) => dateLabelBox(textAt(i), xAt(i), anchorAt(i));
  const kept = [0];
  const lastBox = box(n - 1);
  for (let i = 1; i < n - 1; i++) {
    if (i % labelEvery !== 0) continue;
    const b = box(i);
    const prev = box(kept[kept.length - 1]);
    if (b[0] < prev[1] + DATE_LABEL_GAP) continue;
    if (lastBox[0] < b[1] + DATE_LABEL_GAP) continue;
    kept.push(i);
  }
  kept.push(n - 1);
  return kept;
}

function niceMax(val) {
  if (val <= 0) return 4;
  const exp = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / exp;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return nice * exp;
}

// Monotone-ish smooth horizontal Bezier path
function smoothPath(pts) {
  if (!pts.length) return "";
  if (pts.length === 1) return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const cx = ((x0 + x1) / 2).toFixed(1);
    d += ` C${cx},${y0.toFixed(1)} ${cx},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}

function smoothPathReverseSegments(pts) {
  if (pts.length < 2) return "";
  let d = "";
  for (let i = pts.length - 1; i > 0; i--) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i - 1];
    const cx = ((x0 + x1) / 2).toFixed(1);
    d += ` C${cx},${y0.toFixed(1)} ${cx},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}

function measureWidth(container) {
  const cw = container?.clientWidth || container?.getBoundingClientRect?.().width || 0;
  return Math.max(320, Math.round(cw || 680));
}

export function renderAreaLineChart(container, { data, series, height = 225, formatY = (v) => String(v) }) {
  if (!data || !data.length) {
    container.innerHTML = `<div class="muted-note">No data for this window.</div>`;
    return;
  }

  const W = measureWidth(container);
  const H = height;
  const pad = { t: 12, r: 14, b: 26, l: 46 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  let rawMax = 0;
  for (const pt of data) {
    for (const s of series) rawMax = Math.max(rawMax, Number(pt[s.key] || 0));
  }
  const yMax = niceMax(rawMax * 1.08);
  const xStep = data.length > 1 ? iw / (data.length - 1) : 0;
  const xAt = (i) => pad.l + (data.length > 1 ? i * xStep : iw / 2);
  const yAt = (v) => pad.t + ih - (v / yMax) * ih;

  let defsSvg = "";
  let gridSvg = "";
  const ticks = 3;
  for (let i = 0; i <= ticks; i++) {
    const val = (yMax / ticks) * i;
    const y = yAt(val);
    gridSvg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="var(--hairline)" stroke-dasharray="${i === 0 ? "" : "3,3"}" />`;
    gridSvg += `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-family="var(--mono)" font-size="11">${formatY(val)}</text>`;
  }

  const anchorAt = (i) => (data.length === 1 ? "middle" : i === 0 ? "start" : i === data.length - 1 ? "end" : "middle");
  const labelIdx = new Set(dateLabelIndices(data.length, xAt, (i) => shortDate(data[i].date), anchorAt, iw));
  let xLabelsSvg = "";
  data.forEach((pt, i) => {
    if (labelIdx.has(i)) {
      xLabelsSvg += `<text x="${xAt(i)}" y="${H - 5}" text-anchor="${anchorAt(i)}" fill="var(--ink-3)" font-family="var(--mono)" font-size="11">${shortDate(pt.date)}</text>`;
    }
  });

  let fillsSvg = "";
  let strokesSvg = "";
  const allSeriesPts = series.map((s) => data.map((pt, i) => [xAt(i), yAt(Number(pt[s.key] || 0))]));

  series.forEach((s, idx) => {
    const pts = allSeriesPts[idx];
    const lineD = smoothPath(pts);
    if (s.area && pts.length >= 2) {
      const gid = `g${++gradCounter}`;
      defsSvg += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" style="stop-color:${s.color};stop-opacity:${s.areaOpacity ?? 0.24}"/><stop offset="100%" style="stop-color:${s.color};stop-opacity:${s.areaBottomOpacity ?? 0.01}"/></linearGradient>`;
      const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${(pad.t + ih).toFixed(1)} L${pts[0][0].toFixed(1)},${(pad.t + ih).toFixed(1)} Z`;
      fillsSvg += `<path d="${areaD}" fill="url(#${gid})" />`;
    } else if (s.bandTo && pts.length >= 2) {
      const baseIdx = series.findIndex((other) => other.key === s.bandTo);
      if (baseIdx !== -1) {
        const basePts = allSeriesPts[baseIdx];
        const gid = `g${++gradCounter}`;
        defsSvg += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" style="stop-color:${s.color};stop-opacity:${s.bandOpacity ?? 0.16}"/><stop offset="100%" style="stop-color:${s.color};stop-opacity:${s.bandBottomOpacity ?? 0.04}"/></linearGradient>`;
        const bandD = `${lineD} L${basePts[basePts.length - 1][0].toFixed(1)},${basePts[basePts.length - 1][1].toFixed(1)}${smoothPathReverseSegments(basePts)} Z`;
        fillsSvg += `<path d="${bandD}" fill="url(#${gid})" />`;
      }
    }
  });

  // A single day has no line to draw: mark each series with a stem and a dot instead.
  if (data.length === 1) {
    series.forEach((s, idx) => {
      const [px, py] = allSeriesPts[idx][0];
      fillsSvg += `<line x1="${px}" x2="${px}" y1="${py.toFixed(1)}" y2="${(pad.t + ih).toFixed(1)}" stroke="${s.color}" stroke-width="${s.area ? 14 : 3}" stroke-linecap="round" opacity="${s.area ? 0.28 : 0.5}" />`;
      strokesSvg += `<circle cx="${px}" cy="${py.toFixed(1)}" r="5" fill="${s.color}" stroke="var(--card)" stroke-width="1.8" />`;
    });
  }

  // Draw primary series (series[0]) last so it renders crisp on top where lines overlap
  for (let idx = series.length - 1; idx >= 0 && data.length > 1; idx--) {
    const s = series[idx];
    const lineD = smoothPath(allSeriesPts[idx]);
    strokesSvg += `<path d="${lineD}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2.3}" stroke-linecap="round" />`;
  }

  const crosshairSvg = `<line class="xhair" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + ih}" stroke="var(--hairline-strong)" stroke-width="1.2" style="opacity:0;pointer-events:none" />`;
  const dotsSvg = series
    .map(
      (s, i) =>
        `<circle class="xdot" data-s="${i}" cx="0" cy="0" r="4" fill="${s.color}" stroke="var(--card)" stroke-width="1.8" style="opacity:0;pointer-events:none" />`
    )
    .join("");

  const colW = data.length > 1 ? iw / data.length : iw;
  let hitSvg = "";
  data.forEach((_, i) => {
    const cx = xAt(i);
    hitSvg += `<rect data-idx="${i}" x="${(cx - colW / 2).toFixed(1)}" y="${pad.t}" width="${Math.max(4, colW).toFixed(1)}" height="${ih}" fill="transparent" style="cursor:crosshair" />`;
  });

  const legendHtml = `<div class="chart-legend">${series
    .map((s) => `<span class="legend-item">${s.icon || `<span class="swatch" style="background:${s.color}"></span>`}${s.label}</span>`)
    .join("")}</div>`;

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;overflow:visible"><defs>${defsSvg}</defs>${gridSvg}${xLabelsSvg}${fillsSvg}${strokesSvg}${crosshairSvg}${dotsSvg}${hitSvg}</svg>${legendHtml}`;

  const xhair = container.querySelector(".xhair");
  const xdots = container.querySelectorAll(".xdot");

  container.querySelectorAll("rect[data-idx]").forEach((rect) => {
    rect.addEventListener("mousemove", (e) => {
      const idx = Number(rect.dataset.idx);
      const pt = data[idx];
      const cx = xAt(idx);
      xhair.setAttribute("x1", cx);
      xhair.setAttribute("x2", cx);
      xhair.style.opacity = "1";
      xdots.forEach((dot, si) => {
        const [dx, dy] = allSeriesPts[si][idx];
        dot.setAttribute("cx", dx);
        dot.setAttribute("cy", dy);
        dot.style.opacity = "1";
      });
      showTooltip(
        e,
        pt.date,
        series.map((s) => ({
          label: s.label,
          value: formatY(Number(pt[s.key] || 0)),
          color: s.color,
          icon: s.icon,
        }))
      );
    });
    rect.addEventListener("mouseleave", () => {
      xhair.style.opacity = "0";
      xdots.forEach((d) => (d.style.opacity = "0"));
      hideTooltip();
    });
  });
}

export function renderStackedBarChart(container, { data, series, height = 225, formatY = (v) => String(v) }) {
  if (!data || !data.length) {
    container.innerHTML = `<div class="muted-note">No data for this window.</div>`;
    return;
  }

  const W = measureWidth(container);
  const H = height;
  const pad = { t: 12, r: 12, b: 26, l: 48 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;

  let rawMax = 0;
  for (const pt of data) {
    let sum = 0;
    for (const s of series) sum += Number(pt[s.key] || 0);
    rawMax = Math.max(rawMax, sum);
  }
  const yMax = niceMax(rawMax * 1.1);
  const yAt = (v) => pad.t + ih - (v / yMax) * ih;

  const ticks = 3;
  let gridSvg = "";
  for (let i = 0; i <= ticks; i++) {
    const val = (yMax / ticks) * i;
    const y = yAt(val);
    gridSvg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="var(--hairline)" stroke-dasharray="${i === 0 ? "" : "3,3"}" />`;
    gridSvg += `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="var(--ink-3)" font-family="var(--mono)" font-size="11">${formatY(val)}</text>`;
  }

  const slotW = iw / data.length;
  const barW = Math.max(5, Math.min(34, slotW * 0.7));
  const xCenterAt = (i) => pad.l + i * slotW + slotW / 2;
  const labelIdx = new Set(
    dateLabelIndices(data.length, xCenterAt, (i) => shortDate(data[i].date), () => "middle", iw)
  );

  let barsSvg = "";
  let xLabelsSvg = "";
  let hitSvg = "";

  data.forEach((pt, i) => {
    const xCenter = xCenterAt(i);
    const xLeft = xCenter - barW / 2;
    let accum = 0;
    series.forEach((s) => {
      const val = Number(pt[s.key] || 0);
      if (val <= 0) return;
      const yTop = yAt(accum + val);
      const yBot = yAt(accum);
      const h = Math.max(2, yBot - yTop);
      barsSvg += `<rect x="${xLeft.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${s.color}" />`;
      accum += val;
    });

    if (labelIdx.has(i)) {
      xLabelsSvg += `<text x="${xCenter.toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="var(--ink-3)" font-family="var(--mono)" font-size="11">${shortDate(pt.date)}</text>`;
    }

    hitSvg += `<rect data-idx="${i}" x="${(pad.l + i * slotW).toFixed(1)}" y="${pad.t}" width="${slotW.toFixed(1)}" height="${ih}" fill="transparent" style="cursor:pointer" />`;
  });

  const legendHtml = `<div class="chart-legend">${series
    .map((s) => `<span class="legend-item">${s.icon || `<span class="swatch" style="background:${s.color}"></span>`}${s.label}</span>`)
    .join("")}</div>`;

  container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block;overflow:visible">${gridSvg}${xLabelsSvg}${barsSvg}${hitSvg}</svg>${legendHtml}`;

  container.querySelectorAll("rect[data-idx]").forEach((rect) => {
    rect.addEventListener("mousemove", (e) => {
      const pt = data[Number(rect.dataset.idx)];
      const rows = series
        .filter((s) => Number(pt[s.key] || 0) > 0)
        .map((s) => ({
          label: s.label,
          value: formatY(Number(pt[s.key] || 0)),
          color: s.color,
          icon: s.icon,
        }));
      const total = series.reduce((acc, s) => acc + Number(pt[s.key] || 0), 0);
      rows.push({ label: "Total", value: formatY(total) });
      showTooltip(e, pt.date, rows);
    });
    rect.addEventListener("mouseleave", hideTooltip);
  });
}
