from __future__ import annotations

import json
import os
import platform
import shutil
import socket
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _format_duration(seconds: float) -> str:
    total = max(0, int(seconds))
    days, rem = divmod(total, 86400)
    hours, rem = divmod(rem, 3600)
    mins, _ = divmod(rem, 60)
    parts: list[str] = []
    if days:
        parts.append(f"{days}d")
    if hours or days:
        parts.append(f"{hours}h")
    parts.append(f"{mins}m")
    return " ".join(parts)


def _read_uptime() -> tuple[float, str]:
    raw = Path("/proc/uptime").read_text(encoding="utf-8").strip().split()
    secs = float(raw[0])
    return secs, _format_duration(secs)


def _read_meminfo() -> dict[str, Any]:
    vals: dict[str, int] = {}
    for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        num = rest.strip().split()[0]
        if num.isdigit():
            vals[key] = int(num) * 1024  # bytes
    total = vals.get("MemTotal", 0)
    avail = vals.get("MemAvailable", vals.get("MemFree", 0))
    used = max(0, total - avail)
    used_pct = round((used / total) * 100, 1) if total else 0.0
    return {
        "totalBytes": total,
        "usedBytes": used,
        "availableBytes": avail,
        "usedPct": used_pct,
    }


def _read_disks() -> list[dict[str, Any]]:
    targets = [("/", "Root (NVMe)"), ("/mnt/projects", "Projects")]
    seen_devs: set[int] = set()
    out: list[dict[str, Any]] = []
    for path, label in targets:
        p = Path(path)
        if not p.exists():
            continue
        try:
            dev = p.stat().st_dev
            if dev in seen_devs:
                continue
            seen_devs.add(dev)
            usage = shutil.disk_usage(p)
            pct = round((usage.used / usage.total) * 100, 1) if usage.total else 0.0
            out.append(
                {
                    "mount": path,
                    "label": label,
                    "totalBytes": usage.total,
                    "usedBytes": usage.used,
                    "freeBytes": usage.free,
                    "usedPct": pct,
                }
            )
        except OSError:
            continue
    return out


def _read_service(unit: str) -> dict[str, Any]:
    try:
        res = subprocess.run(
            [
                "systemctl",
                "--user",
                "show",
                unit,
                "--property=ActiveState,SubState,ActiveEnterTimestampMonotonic",
                "--value",
            ],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        lines = [ln.strip() for ln in res.stdout.splitlines()]
        active = lines[0] if len(lines) > 0 and lines[0] else "unknown"
        sub = lines[1] if len(lines) > 1 and lines[1] else ""
        return {"name": unit, "active": active == "active", "state": active, "subState": sub}
    except Exception:
        return {"name": unit, "active": False, "state": "unknown", "subState": ""}


def _read_tailscale() -> dict[str, Any]:
    try:
        res = subprocess.run(
            ["tailscale", "status", "--json"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if res.returncode != 0:
            return {"connected": False}
        data = json.loads(res.stdout)
        self_node = data.get("Self", {})
        dns = (self_node.get("DNSName") or "").rstrip(".")
        ips = self_node.get("TailscaleIPs") or []
        return {
            "connected": bool(self_node.get("Online", True)),
            "dnsName": dns,
            "ipv4": next((ip for ip in ips if "." in ip), None),
        }
    except Exception:
        return {"connected": False}


_CPU_ZONE_PREFERENCE = ("x86_pkg_temp", "TCPU", "cpu-thermal", "cpu_thermal", "k10temp", "coretemp")


def _read_cpu_temp() -> float | None:
    """CPU temperature in °C from sysfs thermal zones, or None when the host exposes none.

    Read only when the system snapshot is collected (page load / Refresh); nothing polls it.
    """
    zones: dict[str, float] = {}
    for zone in sorted(Path("/sys/class/thermal").glob("thermal_zone*")):
        try:
            kind = (zone / "type").read_text(encoding="utf-8").strip()
            milli = int((zone / "temp").read_text(encoding="utf-8").strip())
        except (OSError, ValueError):
            continue
        if 0 < milli < 150_000:
            zones.setdefault(kind, milli / 1000.0)
    for kind in _CPU_ZONE_PREFERENCE:
        if kind in zones:
            return round(zones[kind], 1)
    for kind, temp in zones.items():
        if "cpu" in kind.lower():
            return round(temp, 1)
    return None


def collect_system() -> dict[str, Any]:
    uptime_secs, uptime_human = _read_uptime()
    boot_ts = time.time() - uptime_secs
    load1, load5, load15 = os.getloadavg()
    cores = os.cpu_count() or 1
    memory = _read_meminfo()
    disks = _read_disks()
    services = [
        _read_service("t3code.service"),
        _read_service("ccserver.service"),
    ]
    tailscale = _read_tailscale()

    risks: list[dict[str, str]] = []
    if memory["usedPct"] >= 85:
        risks.append(
            {
                "level": "high" if memory["usedPct"] >= 92 else "warn",
                "source": "Memory",
                "message": f"RAM usage at {memory['usedPct']}%",
            }
        )
    for d in disks:
        if d["usedPct"] >= 85:
            risks.append(
                {
                    "level": "high" if d["usedPct"] >= 92 else "warn",
                    "source": f"Disk {d['mount']}",
                    "message": f"{d['label']} is {d['usedPct']}% full",
                }
            )
    if load5 > cores * 1.5:
        risks.append(
            {
                "level": "warn",
                "source": "CPU Load",
                "message": f"5m load average {load5:.2f} exceeds {cores} cores",
            }
        )
    for svc in services:
        if svc["name"] == "t3code.service" and not svc["active"]:
            risks.append(
                {
                    "level": "high",
                    "source": "T3 Code",
                    "message": f"t3code.service is {svc['state']}",
                }
            )

    return {
        "hostname": socket.gethostname(),
        "kernel": platform.release(),
        "uptimeSeconds": int(uptime_secs),
        "uptimeHuman": uptime_human,
        "bootedAt": datetime.fromtimestamp(boot_ts, tz=timezone.utc).isoformat(),
        "cpuCores": cores,
        "cpuTempC": _read_cpu_temp(),
        "load": {
            "m1": round(load1, 2),
            "m5": round(load5, 2),
            "m15": round(load15, 2),
            "pct": round(min(100.0, (load1 / cores) * 100), 1),
        },
        "memory": memory,
        "disks": disks,
        "services": services,
        "tailscale": tailscale,
        "risks": risks,
    }
