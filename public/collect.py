#!/usr/bin/env python3
"""denstead survey collector - schema_version 1.

Self-contained stdlib only: the same file runs inside the Ubuntu live session
(via denstead-survey.service, as root) and on a running host (`hermes denstead
survey --live` shells out to it). Two rules make it safe to ship:

  - **Read-only by construction** (D-041 survey rules): no mount, no formatting,
    no write to any host disk - the only write is survey.json to a directory
    given by --out. The survey pass has no destructive capability.
  - **Never fatal.** Every section is tried independently; a failing tool
    (absent binary, locked-down BIOS) is recorded under errors[] and the
    survey is still emitted. A partial survey is a finding, not a crash.
"""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
from datetime import datetime, timezone
from typing import Any

SCHEMA_VERSION = 1
COLLECTOR = "denstead-survey/0.1"


def _run(cmd, timeout=20.0):
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return proc.stdout


def _json_cmd(cmd, timeout=20.0):
    raw = _run(cmd, timeout)
    starts = [i for i in (raw.find("["), raw.find("{")) if i != -1]
    if not starts:
        raise ValueError("no JSON in output of " + " ".join(cmd))
    return json.loads(raw[min(starts):])


def collect_identity():
    dmi_dir = "/sys/class/dmi/id"
    out = {}
    fields = {
        "vendor": "sys_vendor",
        "product": "product_name",
        "version": "product_version",
        "serial": "product_serial",
        "uuid": "uuid",
        "sku": "sku_number",
        "chassis": "chassis_type",
    }
    for key, fname in fields.items():
        try:
            with open(os.path.join(dmi_dir, fname), encoding="utf-8", errors="replace") as fh:
                value = fh.read().strip()
            if value and value not in ("To be filled by O.E.M.",):
                out[key] = value
        except OSError:
            continue
    return out


def collect_compute():
    cpu = {"model": platform.machine(), "cores": None, "threads": None, "virt": []}
    try:
        lscpu = _run(["lscpu"])
        for line in lscpu.splitlines():
            label, _, value = line.partition(":")
            value = value.strip()
            if label.strip() == "Model name":
                cpu["model"] = value
        threads = re.search(r"CPU\(s\):\s+(\d+)", lscpu)
        if threads:
            cpu["threads"] = int(threads.group(1))
        cores = re.search(r"Core\(s\) per socket:\s+(\d+)", lscpu)
        sockets = re.search(r"Socket\(s\):\s+(\d+)", lscpu)
        if cores and sockets:
            cpu["cores"] = int(cores.group(1)) * int(sockets.group(1))
    except (OSError, ValueError):
        pass
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("flags") or line.startswith("Features"):
                    flags = set(line.split(":", 1)[1].split())
                    cpu["virt"] = sorted(f for f in ("vmx", "svm", "sgx", "sev") if f in flags)
                    break
    except OSError:
        pass
    mem: dict = {"total_bytes": None, "physical_bytes": None}
    try:
        with open("/proc/meminfo", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("MemTotal:"):
                    mem["total_bytes"] = int(line.split()[1]) * 1024
                    break
    except OSError:
        pass
    # /proc/meminfo is *usable* RAM; a 16 GB box reports ~15.5 GiB. The §5.5
    # thresholds mean physical DIMM capacity, so ask the firmware when we can
    # (dmidecode needs root — the stick runs as root; --live degrades quietly).
    if shutil.which("dmidecode"):
        try:
            raw = _run(["dmidecode", "-t", "17"], timeout=15)
            total = 0
            found = False
            for line in raw.splitlines():
                m = re.search(r"^\s*Size:\s*(\d+)\s*(MB|GB|MT/s)", line)
                if m and "No Module" not in line:
                    total += int(m.group(1)) * (1024 if m.group(2) == "GB" else 1)
                    found = True
            if found:
                mem["physical_bytes"] = total * 1024 * 1024
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return {"cpu": cpu, "memory": mem}


def _smart(path):
    if not shutil.which("smartctl"):
        return {"available": False}
    try:
        data = _json_cmd(["smartctl", "-j", "-a", path], timeout=30)
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"available": False}
    health = (data.get("smart_status") or {}).get("passed")
    return {
        "available": True,
        "health": ("PASSED" if health else ("FAILED" if health is False else "UNKNOWN")),
        "state": (data.get("power_on_state") or {}).get("value"),
        "temp_c": (data.get("temperature") or {}).get("current"),
        "hours": (data.get("power_on_time") or {}).get("hours"),
        "model": ((data.get("model_name") or "").strip() or None),
        "firmware": ((data.get("firmware_version") or "").strip() or None),
        "prefail": [t.get("attribute_name")
                    for t in ((data.get("smartctl") or {}).get("test_failure") or {}).get("failure_test", [])
                    if t.get("type") == "Prefail"] or None,
    }


def _lower_keys(obj: Any) -> Any:
    """util-linux < 2.37 emitted UPPERCASE lsblk -J keys; normalize so the
    collector works on old hosts too (a complete lowercase view beats
    half-empty devices read from the wrong keys)."""
    if isinstance(obj, dict):
        return {str(k).lower(): _lower_keys(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_lower_keys(v) for v in obj]
    return obj


def collect_storage():
    disks = []
    try:
        tree = _lower_keys(_json_cmd(["lsblk", "-J", "-b",
                          "-o", "NAME,PATH,TYPE,SIZE,ROTA,TRAN,SERIAL,MODEL,FSTYPE,LABEL,PARTLABEL,MOUNTPOINTS"]))
    except (OSError, ValueError):
        return {"devices": [], "note": "lsblk unavailable"}

    def walk(children, acc):
        for child in children or []:
            acc.append({
                "name": child.get("name"),
                "size_bytes": child.get("size"),
                "fstype": child.get("fstype"),
                "label": child.get("label") or child.get("partlabel"),
                "mountpoints": [m for m in (child.get("mountpoints") or []) if m],
            })
            walk(child.get("children"), acc)

    for dev in tree.get("blockdevices", []):
        if dev.get("type") != "disk":
            continue
        partitions = []
        walk(dev.get("children"), partitions)
        path = dev.get("path")
        entry = {
            "name": dev.get("name"),
            "path": path,
            "model": ((dev.get("model") or "").strip() or None),
            "serial": ((dev.get("serial") or "").strip() or None),
            "size_bytes": dev.get("size"),
            "rotational": bool(dev.get("rota")),
            "transport": dev.get("tran"),
            "partitions": partitions,
            "smart": _smart(path) if path else {},
        }
        disks.append(entry)
    return {"devices": disks}


def collect_network():
    nics = []
    try:
        links = _json_cmd(["ip", "-j", "link"])
        addrs = {}
        try:
            for a in _json_cmd(["ip", "-j", "addr"]):
                # `ip -j addr` calls the address `local`, not `addr`: reading `addr` here
                # returned None for every interface on every machine, which is a wrong
                # reading rather than a missing one (D-047).
                addrs[a.get("ifname")] = [i.get("local") or i.get("addr")
                                          for i in a.get("addr_info", [])
                                          if i.get("family") == "inet"
                                          and (i.get("local") or i.get("addr"))]
        except ValueError:
            pass
        for link in links:
            name = link.get("ifname", "")
            if name == "lo":
                continue
            nics.append({
                "name": name,
                "mac": link.get("address"),
                "state": link.get("operstate"),
                "driver": None,
                "pci": None,
                "wireless": os.path.isdir(f"/sys/class/net/{name}/wireless"),
                "speed": None,
                "ipv4": addrs.get(name, []),
            })
    except (OSError, ValueError):
        return {"interfaces": [], "note": "ip tool unavailable"}
    for nic in nics:
        base = "/sys/class/net/" + nic["name"]
        try:
            with open(base + "/speed", encoding="utf-8", errors="replace") as fh:
                speed = int(fh.read().strip())
                nic["speed"] = speed if speed > 0 else None
        except (OSError, ValueError):
            pass
        try:
            dev = os.path.realpath(base + "/device")
            driver = os.path.basename(os.readlink(os.path.join(dev, "driver"))) \
                if os.path.isdir(os.path.join(dev, "driver")) else None
            nic["driver"] = driver
            nic["pci"] = os.path.basename(dev) if driver else None
        except OSError:
            pass
    return {"interfaces": nics, "hostname": socket.gethostname()}


def collect_gpu():
    out = {"igpu": [], "dgpu": []}
    if not shutil.which("lspci"):
        return out | {"note": "lspci unavailable"}
    try:
        listing = _run(["lspci", "-nn"])
    except OSError:
        return out
    for line in listing.splitlines():
        if not re.search(r"VGA compatible controller|Display controller|3D controller", line):
            continue
        m = re.search(r":\s+(.*?)\s+\[([0-9a-fA-F]{4}:[0-9a-fA-F]{4})\]", line)
        desc, pcid = (m.group(1), m.group(2)) if m else (line.strip(), None)
        vendor = ("intel" if "Intel" in desc else
                  "amd" if ("ATI" in desc or "AMD" in desc) else
                  "nvidia" if "NVIDIA" in desc else "other")
        entry = {"description": desc, "pci_id": pcid, "vendor": vendor}
        if vendor == "nvidia" or re.search(r"GeForce|Radeon.*Discrete|RTX|GTX", desc):
            out["dgpu"].append(entry)
        else:
            out["igpu"].append(entry)
    if out["igpu"] and out["igpu"][0]["vendor"] == "intel":
        out["driver_hint"] = "i915; QSV generation to be refined in the plan conversation"
    return out


def collect_firmware():
    out = {"mode": "uefi" if os.path.isdir("/sys/firmware/efi") else "legacy/bios",
           "secure_boot": None, "tpm": None}
    efivar = "/sys/firmware/efi/efivars"
    try:
        for name in os.listdir(efivar):
            if name.lower().startswith("secureboot-") and name.lower().endswith("8be4df61-93ca-11d2-aa0d-00e098032b8c"):
                with open(os.path.join(efivar, name), "rb") as fh:
                    blob = fh.read()
                if len(blob) > 4:
                    out["secure_boot"] = bool(blob[-1] & 1)
                break
    except OSError:
        pass
    try:
        for tpm in os.listdir("/sys/class/tpm"):
            with open("/sys/class/tpm/" + tpm + "/tpm_version_major", encoding="utf-8") as fh:
                out["tpm"] = fh.read().strip() + ".0"
            break
    except OSError:
        pass
    return out


def collect_sensors():
    out = {"temps_c": {}, "fans_rpm": {}}
    if not shutil.which("sensors"):
        return out
    try:
        raw = _run(["sensors", "-u"], timeout=15)
    except OSError:
        return out
    block = None
    for line in raw.splitlines():
        stripped = line.strip()
        if line and not line[0].isspace() and stripped:
            block = stripped.rstrip(":")
        temp = re.search(r"temp\d*:\s*\+?(-?\d+\.\d+)C", line)
        fan = re.search(r"fan\d*:\s*(\d+)\s*rpm", line)
        if temp and block and "max" not in stripped.split("(")[0]:
            out["temps_c"][block] = float(temp.group(1))
        elif fan and block:
            out["fans_rpm"][block] = int(fan.group(1))
    return out


def collect():
    errors = []
    survey = {
        "schema_version": SCHEMA_VERSION,
        "collector": COLLECTOR,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "kernel": platform.release(),
    }
    sections = [
        ("identity", collect_identity),
        ("compute", collect_compute),
        ("storage", collect_storage),
        ("network", collect_network),
        ("gpu", collect_gpu),
        ("firmware", collect_firmware),
        ("sensors", collect_sensors),
    ]
    for name, fn in sections:
        try:
            survey[name] = fn()
        except Exception as exc:  # noqa: BLE001 - never fatal: partial beats absent
            survey[name] = {}
            errors.append({"section": name, "error": type(exc).__name__, "detail": str(exc)[:200]})
    survey["errors"] = errors
    return survey


def main(argv):
    to_stdout = "--stdout" in argv
    out_path = None
    if "--out" in argv:
        idx = argv.index("--out") + 1
        if idx >= len(argv):
            print("survey_collect: --out requires a directory argument", file=sys.stderr)
            return 2
        out_path = argv[idx]
    if out_path:
        os.makedirs(out_path, exist_ok=True)
    survey = collect()
    text = json.dumps(survey, indent=2, sort_keys=False)
    if to_stdout or not out_path:
        print(text)
        return 0
    tmp = os.path.join(out_path, "survey.json.tmp")
    dest = os.path.join(out_path, "survey.json")
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    if os.path.exists(dest):
        os.remove(dest)
    os.rename(tmp, dest)
    print("survey.json written to " + dest, file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
