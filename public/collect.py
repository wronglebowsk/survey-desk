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

The same file also runs on a macOS host (`sys.platform == "darwin"`): each
collector branches to a Darwin implementation that reads the same schema from
sysctl, system_profiler, diskutil and ifconfig instead of /proc, lsblk and
lspci. The Linux path is unchanged.
"""

from __future__ import annotations

import json
import os
import platform
import plistlib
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


def _int_or_none(value):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _sysctl(name):
    try:
        out = _run(["sysctl", "-n", name], timeout=10).strip()
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    return out or None


def _plist_cmd(cmd, timeout=30.0):
    raw = _run(cmd, timeout)
    if not raw.strip():
        raise ValueError("empty plist output from " + " ".join(cmd))
    return plistlib.loads(raw.encode("utf-8", "replace"))


def collect_identity():
    if sys.platform == "darwin":
        return _darwin_identity()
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
    if sys.platform == "darwin":
        return _darwin_compute()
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
    if sys.platform == "darwin":
        return _darwin_storage()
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
    if sys.platform == "darwin":
        return _darwin_network()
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
    if sys.platform == "darwin":
        return _darwin_gpu()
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
    if sys.platform == "darwin":
        return _darwin_firmware()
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



# --------------------------------------------------------------------------- macOS
# The same schema read from the Darwin userland. Read-only like the Linux path:
# sysctl, system_profiler, diskutil and ifconfig only report.

def _darwin_identity():
    """macOS has no DMI: system_profiler SPHardwareDataType is the identity source."""
    out = {}
    try:
        data = _json_cmd(["system_profiler", "SPHardwareDataType", "-json"], timeout=30)
        rows = data.get("SPHardwareDataType") or []
        row = rows[0] if rows else {}
    except (OSError, ValueError, subprocess.SubprocessError):
        row = {}
    model_id = str(row.get("machine_model") or "").strip() or (_sysctl("hw.model") or "")
    name = str(row.get("machine_name") or "").strip()
    chip = str(row.get("chip_type") or row.get("processor_name") or "").strip()
    if name and model_id:
        out["product"] = "%s (%s)" % (name, model_id)
    elif name or model_id:
        out["product"] = name or model_id
    if chip:
        out["version"] = chip
    for key, field in (("serial", "serial_number"), ("uuid", "platform_UUID"), ("sku", "model_number")):
        value = str(row.get(field) or "").strip()
        if value:
            out[key] = value
    if not out.get("serial") or not out.get("uuid"):
        try:
            raw = _run(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], timeout=20)
            if not out.get("serial"):
                m = re.search(r'"IOPlatformSerialNumber"\s*=\s*"([^"]+)"', raw)
                if m:
                    out["serial"] = m.group(1)
            if not out.get("uuid"):
                m = re.search(r'"IOPlatformUUID"\s*=\s*"([^"]+)"', raw)
                if m:
                    out["uuid"] = m.group(1)
        except (OSError, subprocess.SubprocessError):
            pass
    if out:
        out["vendor"] = "Apple"
    return out


def _darwin_usable_memory():
    """The macOS analogue of /proc/meminfo's MemTotal: memory the OS can manage.

    free + active + inactive + speculative + wired + compressor covers every
    managed page; hw.memsize stays the fitted capacity (physical_bytes).
    """
    try:
        raw = _run(["vm_stat"], timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    wanted = {
        "Pages free": "free", "Pages active": "active", "Pages inactive": "inactive",
        "Pages speculative": "speculative", "Pages wired down": "wired",
        "Pages occupied by compressor": "compressor",
    }
    seen = {}
    for line in raw.splitlines():
        m = re.match(r'^"?(Pages [^":]+)"?:\s+(\d+)', line)
        if m and m.group(1).strip() in wanted:
            seen[wanted[m.group(1).strip()]] = int(m.group(2))
    if "free" not in seen:
        return None
    page = _int_or_none(_sysctl("hw.pagesize")) or 16384
    total = sum(seen.get(k, 0) for k in ("free", "active", "inactive", "speculative", "wired", "compressor"))
    return total * page if total > 0 else None


def _darwin_compute():
    model = (_sysctl("machdep.cpu.brand_string") or "").strip() or platform.processor() or platform.machine()
    cpu = {
        "model": model,
        "cores": _int_or_none(_sysctl("hw.physicalcpu")),
        "threads": _int_or_none(_sysctl("hw.logicalcpu")),
        # vmx/svm are not reported on Apple silicon; an empty list is the honest reading.
        "virt": [],
    }
    mem = {"total_bytes": None, "physical_bytes": None}
    fitted = _int_or_none(_sysctl("hw.memsize"))
    if fitted:
        mem["physical_bytes"] = fitted
    usable = _darwin_usable_memory()
    mem["total_bytes"] = usable if usable else fitted
    return {"cpu": cpu, "memory": mem}


def _darwin_transport(bus):
    b = (bus or "").lower()
    if "usb" in b:
        return "usb"
    if "sata" in b or "serial ata" in b:
        return "sata"
    if "apple fabric" in b:
        return "apple-fabric"
    if "thunderbolt" in b:
        return "thunderbolt"
    if "pci" in b or "nvme" in b:
        return "nvme"
    return b or None


def _darwin_smart(info):
    status = str(info.get("SMARTStatus") or "").strip()
    if not status:
        return {"available": False}
    low = status.lower()
    health = "PASSED" if low in ("verified", "passed") else ("FAILED" if "fail" in low else "UNKNOWN")
    return {
        "available": True,
        "health": health,
        "state": None,
        "temp_c": None,
        "hours": None,
        "model": (str(info.get("MediaName") or "").strip() or None),
        "firmware": None,
        "prefail": None,
    }


def _darwin_storage():
    try:
        listing = _plist_cmd(["diskutil", "list", "-plist"], timeout=30)
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"devices": [], "note": "diskutil unavailable"}
    containers = []
    for whole in listing.get("AllDisksAndPartitions") or []:
        stores = {str(s.get("DeviceIdentifier")) for s in (whole.get("APFSPhysicalStores") or [])
                  if s.get("DeviceIdentifier")}
        volumes = whole.get("APFSVolumes") or whole.get("Volumes") or []
        if stores and volumes:
            containers.append((stores, volumes))
    disks = []
    for whole in listing.get("AllDisksAndPartitions") or []:
        ident = str(whole.get("DeviceIdentifier") or "")
        if not re.fullmatch(r"disk\d+", ident):
            continue
        try:
            info = _plist_cmd(["diskutil", "info", "-plist", ident], timeout=20)
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
        # External / ejectable / synthesized disks are not the machine's own storage.
        if not info.get("Internal") or info.get("Ejectable") or str(info.get("VirtualOrPhysical") or "") == "Virtual":
            continue
        partitions = []
        for part in whole.get("Partitions") or []:
            pid = str(part.get("DeviceIdentifier") or "")
            partitions.append({
                "name": pid or None,
                "size_bytes": part.get("Size"),
                "fstype": part.get("Content"),
                "label": part.get("Name") or part.get("VolumeName") or None,
                "mountpoints": [part.get("MountPoint")] if part.get("MountPoint") else [],
            })
            for stores, volumes in containers:
                if pid and pid in stores:
                    for vol in volumes:
                        partitions.append({
                            "name": vol.get("DeviceIdentifier") or None,
                            "size_bytes": vol.get("Size"),
                            "fstype": "apfs",
                            "label": vol.get("VolumeName") or vol.get("Name") or None,
                            "mountpoints": [vol.get("MountPoint")] if vol.get("MountPoint") else [],
                        })
        size = info.get("TotalSize") or info.get("IOKitSize") or whole.get("Size")
        disks.append({
            "name": ident,
            "path": "/dev/" + ident,
            "model": (str(info.get("MediaName") or "").strip() or None),
            "serial": None,
            "size_bytes": size,
            "rotational": not bool(info.get("SolidState")),
            "transport": _darwin_transport(info.get("BusProtocol") or info.get("PhysicalInterconnect")),
            "partitions": partitions,
            "smart": _darwin_smart(info),
        })
    return {"devices": disks}


def _darwin_wifi_devices():
    devices = set()
    try:
        raw = _run(["networksetup", "-listallhardwareports"], timeout=10)
    except (OSError, subprocess.SubprocessError):
        return devices
    port = ""
    for line in raw.splitlines():
        if line.startswith("Hardware Port:"):
            port = line.split(":", 1)[1].strip().lower()
        elif line.startswith("Device:") and ("wi-fi" in port or "airport" in port):
            devices.add(line.split(":", 1)[1].strip())
    return devices


def _darwin_network():
    try:
        raw = _run(["ifconfig", "-a"], timeout=15)
    except (OSError, subprocess.SubprocessError):
        return {"interfaces": [], "note": "ifconfig unavailable"}
    skip = ("lo", "utun", "awdl", "llw", "anpi", "ap", "gif", "stf", "bridge", "nan")
    wifi = _darwin_wifi_devices()
    nics = []
    cur = None
    for line in raw.splitlines():
        if line and not line[0].isspace():
            m = re.match(r"^([a-z0-9]+): flags=[0-9a-fA-F]+<([^>]*)>", line)
            cur = None
            if not m:
                continue
            name, flags = m.group(1), m.group(2).split(",")
            if name.startswith(skip):
                continue
            cur = {
                "name": name,
                "mac": None,
                "state": "up" if "UP" in flags else "down",
                "driver": None,
                "pci": None,
                "wireless": name in wifi,
                "speed": None,
                "ipv4": [],
            }
            nics.append(cur)
        elif cur is not None:
            text = line.strip()
            if text.startswith("ether "):
                cur["mac"] = text.split()[1]
            elif text.startswith("inet "):
                cur["ipv4"].append(text.split()[1])
            elif text.startswith("status: "):
                cur["state"] = "up" if "active" in text else "down"
    return {"interfaces": nics, "hostname": socket.gethostname()}


def _darwin_gpu():
    out = {"igpu": [], "dgpu": []}
    try:
        data = _json_cmd(["system_profiler", "SPDisplaysDataType", "-json"], timeout=30)
    except (OSError, ValueError, subprocess.SubprocessError):
        return out | {"note": "system_profiler unavailable"}
    for gpu in data.get("SPDisplaysDataType") or []:
        model = str(gpu.get("sppci_model") or "").strip()
        if not model:
            name = str(gpu.get("_name") or "")
            if name.startswith("kHW_"):
                continue
            model = name
        if not model:
            continue
        vendor_raw = str(gpu.get("spdisplays_vendor") or gpu.get("sppci_vendor") or "").lower()
        vendor = ("apple" if "apple" in vendor_raw else "intel" if "intel" in vendor_raw else
                  "amd" if ("amd" in vendor_raw or "ati" in vendor_raw) else
                  "nvidia" if "nvidia" in vendor_raw else "other")
        entry = {"description": model, "pci_id": None, "vendor": vendor}
        if vendor in ("amd", "nvidia"):
            out["dgpu"].append(entry)
        else:
            out["igpu"].append(entry)
    return out


def _darwin_firmware():
    out = {"mode": "apple-boot" if platform.machine() in ("arm64", "arm64e") else "uefi",
           "secure_boot": None, "tpm": None}
    try:
        raw = _run(["system_profiler", "SPiBridgeDataType"], timeout=30)
    except (OSError, subprocess.SubprocessError):
        raw = ""
    m = re.search(r"Secure Boot:\s*([^\n]+)", raw)
    if m:
        policy = m.group(1).strip()
        out["secure_boot_policy"] = policy
        out["secure_boot"] = True if "full security" in policy.lower() else (False if policy else None)
    m = re.search(r"Firmware Version:\s*([^\n]+)", raw)
    if m:
        out["version"] = m.group(1).strip()
    m = re.search(r"System Integrity Protection:\s*([^\n]+)", raw)
    if m:
        out["sip"] = m.group(1).strip().lower() == "enabled"
    m = re.search(r"Signed System Volume:\s*([^\n]+)", raw)
    if m:
        out["signed_system_volume"] = m.group(1).strip().lower() == "enabled"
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
