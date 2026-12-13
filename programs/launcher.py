from __future__ import annotations

# Copyright (C) 2026 Zygons
# SPDX-License-Identifier: MIT
# This file is part of enCounter. See LICENSE for the full license terms.

import hashlib
import http.client
import http.server
import json
import math
import os
import posixpath
import re
import socket
import socketserver
import sys
import threading
import tempfile
import time
import urllib.parse
import urllib.request
import urllib.error
import webbrowser
from datetime import datetime, timezone
from pathlib import Path

PORT = int(os.environ.get("ENCOUNTER_PORT", "5500"))
APP_NAME = "enCounter"
APP_VERSION = "0.4.0-alpha.1"
APP_STAGE = "Alpha"
COMPENDIUM_PROXY_VERSION = "3.1.12.4"
# Bump when a launcher/API change is incompatible with a running server,
# even if the release version has not changed yet.
SERVER_PROTOCOL_VERSION = 1
SERVER_STATUS_PATH = "/api/server/status"

if getattr(sys, "frozen", False):
    # Running as a PyInstaller executable.
    # sys.executable points to enCounter.exe (Windows) or enCounter (Linux).
    ROOT = Path(sys.executable).resolve().parent
    PROGRAMS_DIR = ROOT / "programs"
else:
    # Running normally from launcher.py.
    PROGRAMS_DIR = Path(__file__).resolve().parent
    ROOT = PROGRAMS_DIR.parent

APP_URL = f"http://127.0.0.1:{PORT}/programs/app/index.html"

BACKUP_DIR = ROOT / "data" / "backups"
EXPORT_DIR = ROOT / "data" / "exports"
IMPORT_DIR = ROOT / "data" / "imports"
COMPENDIUM_CACHE_DIR = ROOT / "data" / "cache" / "compendium"
SRD_BASE_URL = "https://www.dnd5eapi.co"
SRD_INDEX_PATH = "/api/2014/monsters"
SRD_CACHE_MAX_AGE_SECONDS = 24 * 60 * 60

ALLOWED_ASSET_CATEGORIES = {
    "backgrounds/fantasy",
    "backgrounds/sci-fi",
    "backgrounds/dungeon",
    "backgrounds/wilderness",
    "backgrounds/custom",
    "portraits/players",
    "portraits/npcs",
    "portraits/enemies",
    "portraits/custom",
    "icons/conditions",
    "icons/combat",
    "icons/systems",
    "tokens",
    "sounds/music",
    "sounds/ambience",
    "sounds/sfx",
    "sounds/custom",
}
ALLOWED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
ALLOWED_AUDIO_EXTENSIONS = {".wav", ".mp3", ".ogg", ".flac"}
PUBLIC_ASSET_EXTENSIONS = ALLOWED_IMAGE_EXTENSIONS | ALLOWED_AUDIO_EXTENSIONS | {".ico"}
APP_FILE_EXTENSIONS = {".html", ".css", ".js", ".map"}
DOC_FILE_EXTENSIONS = {".html", ".md", ".txt"}
PUBLIC_ROOT_FILES = {
    "/LICENSE",
    "/README.md",
    "/AI_ASSISTANCE.md",
    "/PRIVACY.md",
    "/THIRD_PARTY_NOTICES.md",
    "/CHANGELOG.md",
}
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_BACKUP_BYTES = 50 * 1024 * 1024
# Keep in sync with ENC.DB_VERSION and browser backup validation in core/db.js.
BACKUP_SCHEMA_VERSION = 3
BACKUP_WRITE_LOCK = threading.Lock()
# Only protect local disk operations; HTTP body reads and SRD network requests
# must not hold these locks.
ASSET_WRITE_LOCK = threading.Lock()
COMPENDIUM_CACHE_IO_LOCK = threading.Lock()


def validate_external_backup(raw: bytes) -> dict:
    """Accept only a structurally restorable full backup, before any disk write."""
    if not raw or len(raw) > MAX_BACKUP_BYTES:
        raise ValueError("Backup is empty or too large.")

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON property.")
            result[key] = value
        return result

    def reject_constant(_):
        raise ValueError("Non-finite JSON number.")

    payload = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object,
                         parse_constant=reject_constant)
    # Ensure it can also be returned by send_json, including Unicode and numbers.
    json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if not isinstance(payload, dict) or payload.get("app") != APP_NAME:
        raise ValueError("Backup does not identify itself as enCounter data.")
    version = payload.get("schemaVersion")
    if type(version) not in (int, float) or not 1 <= version <= BACKUP_SCHEMA_VERSION or version != int(version):
        raise ValueError("Unsupported or invalid backup schema.")
    if payload.get("exportType", "full") != "full":
        raise ValueError("External backup must be a full backup.")

    def nonempty(value):
        return isinstance(value, str) and bool(value.strip())

    def records(entries, label, key=None, validator=None):
        if not isinstance(entries, list):
            raise ValueError(f"Invalid collection: {label}.")
        seen = set()
        for index, record in enumerate(entries):
            location = f"{label}[{index}]"
            if not isinstance(record, dict):
                raise ValueError(f"Invalid record: {location}.")
            if key is not None:
                identity = record.get(key)
                if not nonempty(identity) or identity in seen:
                    raise ValueError(f"Invalid or duplicate {key}: {location}.")
                seen.add(identity)
            if validator:
                validator(record, location)

    def numbers(record, fields, location):
        for field in fields:
            value = record.get(field)
            if value is None or value == "":
                continue
            valid = (type(value) in (int, float) or
                     isinstance(value, str) and re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value.strip()))
            if not valid or not math.isfinite(float(value)):
                raise ValueError(f"Invalid numeric field: {location}.{field}.")

    def optional_object(record, field, location, validator=None):
        if field not in record:
            return
        value = record[field]
        if not isinstance(value, dict):
            raise ValueError(f"Invalid object: {location}.{field}.")
        if validator:
            validator(value, f"{location}.{field}")

    def library_record(record, location):
        if not nonempty(record.get("name")):
            raise ValueError(f"Invalid name: {location}.")
        if "type" in record and record["type"] not in ("player", "npc", "enemy", "creature"):
            raise ValueError(f"Invalid character type: {location}.")
        for field, fields in (("abilities", ("usesMax", "usesRemaining")), ("resources", ("current", "max"))):
            if field not in record:
                continue
            seen = set()
            def nested(item, where):
                if "id" in item:
                    if not nonempty(item["id"]) or item["id"] in seen:
                        raise ValueError(f"Invalid or duplicate id: {where}.")
                    seen.add(item["id"])
                if "name" in item and not nonempty(item["name"]):
                    raise ValueError(f"Invalid name: {where}.")
                if "description" in item and not isinstance(item["description"], str):
                    raise ValueError(f"Invalid description: {where}.")
                numbers(item, fields, where)
            records(record[field], f"{location}.{field}", validator=nested)
        for field in ("tags", "dnd5eConditions"):
            if field in record and (not isinstance(record[field], list) or not all(isinstance(item, str) for item in record[field])):
                raise ValueError(f"Invalid {field}: {location}.")
        def stats(value, where):
            for item in value.values():
                if item is not None and not isinstance(item, str) and not (type(item) in (int, float) and math.isfinite(item)):
                    raise ValueError(f"Invalid statistic: {where}.")
        optional_object(record, "stats", location, stats)
        numbers(record, ("maxHp", "hp", "initiative", "createdOrder", "dnd5eExhaustion"), location)
        optional_object(record, "dnd5eDeathSaves", location, lambda value, where: numbers(value, ("successes", "failures"), where))

    def soundscape(record, location):
        numbers(record, ("masterVolume", "fadeMs"), location)
        def track(value, where):
            numbers(value, ("volume", "combatVolume"), where)
            for field in ("asset", "name"):
                if value.get(field) is not None and not isinstance(value[field], str):
                    raise ValueError(f"Invalid audio {field}: {where}.")
        def phase(value, where):
            optional_object(value, "music", where, track)
            if "ambience" in value:
                records(value["ambience"], f"{where}.ambience", validator=track)
        for field in ("scene", "combat"):
            optional_object(record, field, location, phase)
        if "cues" in record:
            records(record["cues"], f"{location}.cues", validator=track)
        def events(value, where):
            for key, item in value.items():
                if not isinstance(item, dict):
                    raise ValueError(f"Invalid event sound: {where}.{key}.")
                track(item, f"{where}.{key}")
        optional_object(record, "eventTriggers", location, events)

    def encounter_record(record, location):
        if (not isinstance(record, dict) or not nonempty(record.get("id")) or
            not nonempty(record.get("name")) or record.get("kind") not in ("active", "preset", "saved") or
            (record["id"] == "active") != (record["kind"] == "active")):
            raise ValueError(f"Invalid encounter identity: {location}.")
        records(record.get("combatants"), f"{location}.combatants", "id", library_record)
        numbers(record, ("round",), location)
        optional_object(record, "soundscape", location, soundscape)
        optional_object(record, "presentation", location, lambda value, where: optional_object(value, "soundscape", where, soundscape))
        for field in ("timer", "timerConfig", "timerCheckpoint"):
            if record.get(field) is not None:
                optional_object(record, field, location, lambda value, where: numbers(value, ("durationMs", "remainingMs", "endAt"), where))


    def settings_record(record, location):
        if record.get("key") != "app-settings":
            raise ValueError(f"Invalid settings key: {location}.")

    records(payload.get("library"), "library", "id", library_record)
    records(payload.get("encounters"), "encounters", "id", encounter_record)
    records(payload.get("settings"), "settings", "key", settings_record)
    records(payload.get("meta"), "meta", "key")
    if "snapshots" in payload:
        records(payload["snapshots"], "snapshots", validator=lambda record, location:
                encounter_record(record.get("encounter"), f"{location}.encounter"))
    return payload


def atomic_file_write(path: Path, raw: bytes, *, prefix: str) -> None:
    """Publish a complete file using a unique, hidden same-directory staging file."""
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=prefix, suffix=".tmp", delete=False) as handle:
            temp = Path(handle.name)
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    finally:
        if temp is not None:
            try:
                temp.unlink(missing_ok=True)
            except OSError as exc:
                console_print(f"Could not remove temporary file: {exc}")


def atomic_backup_write(path: Path, raw: bytes) -> None:
    atomic_file_write(path, raw, prefix=".backup-")

def console_print(*args, **kwargs):
    """Print only when a console is attached; stay silent under pythonw.exe."""
    try:
        if sys.stdout is not None:
            print(*args, **kwargs)
    except Exception:
        pass


def browser_launch_enabled() -> bool:
    value = os.environ.get("ENCOUNTER_NO_BROWSER", "").strip().lower()
    return value not in {"1", "true", "yes", "on"}


def ensure_runtime_layout() -> None:
    """Create writable runtime folders only when the launcher actually starts."""
    for path in [BACKUP_DIR, EXPORT_DIR, IMPORT_DIR, COMPENDIUM_CACHE_DIR]:
        path.mkdir(parents=True, exist_ok=True)
    for category in ALLOWED_ASSET_CATEGORIES:
        (ROOT / "assets" / category).mkdir(parents=True, exist_ok=True)
    (ROOT / "assets" / "sounds").mkdir(parents=True, exist_ok=True)


def write_startup_error(message: str) -> None:
    try:
        log_path = ROOT / "data" / "enCounter-startup-error.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_path.write_text(message, encoding="utf-8")
    except OSError:
        pass


def show_startup_error(message: str) -> None:
    write_startup_error(message)
    console_print(message)

    # Headless launchers must report errors through the log/console, not
    # block automated checks on a modal Windows dialog.
    if os.name == "nt" and browser_launch_enabled():
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(
                None,
                message,
                f"{APP_NAME} startup error",
                0x10,
            )
        except Exception:
            pass


def server_identity(port: int) -> dict:
    # Do not expose the installation's absolute filesystem path in HTTP.
    root_key = os.path.normcase(str(ROOT.resolve()))
    return {
        "ok": True,
        "app": APP_NAME,
        "appVersion": APP_VERSION,
        "serverProtocol": SERVER_PROTOCOL_VERSION,
        "proxyVersion": COMPENDIUM_PROXY_VERSION,
        "installationId": hashlib.sha256(os.fsencode(root_key)).hexdigest(),
        "port": port,
    }


def loopback_port_is_bindable() -> bool:
    """Check availability with the real server's bind policy, without listening.

    Windows can time out a loopback connection before reporting refusal.
    A failed connection is not by itself evidence of an occupied port, nor
    does a refusal prove that a bound-but-not-listening socket is absent.
    """
    try:
        with ReusableTCPServer(("127.0.0.1", PORT), EnCounterHandler,
                               bind_and_activate=False) as probe:
            probe.server_bind()
            return True
    except OSError:
        return False


def probe_current_server(timeout: float = 0.8, *, allow_bind_probe: bool = True) -> str:
    """Classify the listener; readiness observers must not claim its port."""
    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=timeout)
    try:
        # Separate connect from request: a refusal after connecting is not a
        # reliable indication that the port is free.
        try:
            conn.connect()
        except OSError:
            # Only a connection-stage failure may fall back to a bind probe.
            # Never classify a connected but unrecognized HTTP service as free.
            if not allow_bind_probe:
                return "unrecognized"
            return "absent" if loopback_port_is_bindable() else "unrecognized"
        conn.request("GET", SERVER_STATUS_PATH, headers={"Accept": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            return "unrecognized"
        raw = response.read(8193)
        if len(raw) > 8192:
            return "unrecognized"
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict) or payload.get("app") != APP_NAME:
            return "unrecognized"
        expected = server_identity(PORT)
        if all(type(payload.get(key)) is type(value) and payload[key] == value
               for key, value in expected.items()):
            return "compatible"
        return "incompatible"
    except (OSError, ValueError, http.client.HTTPException):
        return "unrecognized"
    finally:
        conn.close()


def current_server_is_compatible(timeout: float = 0.8) -> bool:
    return probe_current_server(timeout) == "compatible"


def wait_for_current_server(seconds: float = 10.0) -> bool:
    deadline = time.monotonic() + seconds
    while True:
        # A Windows exclusive bind probe can race the starting server.
        # Waiting is observation only; an absent listener is not success.
        state = probe_current_server(allow_bind_probe=False)
        if state == "compatible":
            return True
        if state == "incompatible" or time.monotonic() >= deadline:
            return False
        time.sleep(0.15)


def server_conflict_message(state: str) -> str:
    if state == "incompatible":
        reason = "A different version or installation of enCounter is using this port."
    else:
        reason = "An older enCounter server or another service may be using this port."
    return (
        f"enCounter could not use port {PORT}. {reason}\n\n"
        f"Expected enCounter {APP_VERSION}, server protocol {SERVER_PROTOCOL_VERSION}, "
        "from this installation.\n\n"
        "Finish any saves and use Exit enCounter in the running console, "
        "or safely close the application that owns the port, then retry. "
        "No existing process has been stopped automatically."
    )


def startup_check_cli(mode: str) -> int:
    """Read-only checks shared by the Windows BAT and portable launcher."""
    if mode == "--wait-for-server":
        if wait_for_current_server():
            return 0
        console_print("The expected enCounter server did not become ready.")
        console_print(server_conflict_message(probe_current_server(allow_bind_probe=False)))
        return 11
    state = probe_current_server()
    if state == "compatible":
        return 10
    if state == "absent":
        return 0
    console_print(server_conflict_message(state))
    return 11


def safe_name(name: str) -> str:
    base = Path(name).name
    sanitized = re.sub(r"[^A-Za-z0-9._ -]+", "_", base).strip(" .")
    return sanitized or "asset"


def unique_path(folder: Path, name: str) -> Path:
    candidate = folder / name
    if not os.path.lexists(candidate):
        return candidate

    stem = candidate.stem
    suffix = candidate.suffix
    counter = 2
    while True:
        candidate = folder / f"{stem}-{counter}{suffix}"
        if not os.path.lexists(candidate):
            return candidate
        counter += 1


def publish_asset(category: str, filename: str, data: bytes) -> Path:
    """Allocate and publish an asset without racing another server upload."""
    with ASSET_WRITE_LOCK:
        folder = ROOT / "assets" / category
        expected = ROOT.resolve() / "assets" / category
        # Match the static-file policy: do not publish through an aliased folder.
        if folder.resolve() != expected:
            raise OSError("The asset folder resolves to an unexpected location.")
        folder.mkdir(parents=True, exist_ok=True)
        target = unique_path(folder, filename)
        # The staging file is neither listed nor served. The final URL becomes
        # available only after the complete file has been closed and flushed.
        atomic_file_write(target, data, prefix=".asset-")
        return target


def detect_image_type(data: bytes) -> str | None:
    """Return the MIME type for supported image signatures, or None."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def detect_audio_type(data: bytes) -> str | None:
    """Return a normalized MIME type for supported audio signatures, or None."""
    if data.startswith(b"ID3"):
        return "audio/mpeg"
    if len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0:
        return "audio/mpeg"
    if data.startswith(b"OggS"):
        return "audio/ogg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "audio/wav"
    if data.startswith(b"fLaC"):
        return "audio/flac"
    return None


def compendium_cache_path(name: str) -> Path:
    safe = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")
    return COMPENDIUM_CACHE_DIR / f"dnd5e-2014-{safe}.json"


def read_json_cache(path: Path):
    try:
        # Avoid Windows sharing violations when another request replaces a file
        # that a reader has open. Never hold this lock during an upstream fetch.
        with COMPENDIUM_CACHE_IO_LOCK:
            payload = json.loads(path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else None
    except (OSError, ValueError, RecursionError):
        return None


def write_json_cache(path: Path, payload) -> None:
    try:
        raw = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8")
        with COMPENDIUM_CACHE_IO_LOCK:
            path.parent.mkdir(parents=True, exist_ok=True)
            atomic_file_write(path, raw, prefix=".compendium-")
    except (OSError, ValueError, TypeError, RecursionError) as exc:
        # Cache persistence is best effort: the live API response remains usable.
        console_print(f"Compendium cache write failed: {exc}")


def cache_is_fresh(path: Path, max_age_seconds: int = SRD_CACHE_MAX_AGE_SECONDS) -> bool:
    try:
        return path.exists() and (time.time() - path.stat().st_mtime) <= max_age_seconds
    except OSError:
        return False


def fetch_srd_json(path: str, timeout: int = 15):
    upstream = f"{SRD_BASE_URL}{path}"
    request = urllib.request.Request(
        upstream,
        headers={
            "Accept": "application/json",
            "User-Agent": f"{APP_NAME}/{APP_VERSION}",
        },
        method="GET",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


class EnCounterHandler(http.server.SimpleHTTPRequestHandler):
    server_version = f"{APP_NAME}Local/{APP_VERSION}"
    sys_version = ""

    def version_string(self):
        # Do not disclose the embedded/system Python version in HTTP headers.
        return self.server_version

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        console_print(f"[{self.log_date_time_string()}] {fmt % args}")

    def end_headers(self):
        # Local-only application hardening. These headers do not make enCounter
        # an internet-facing service; the server remains bound to 127.0.0.1.
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        )
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; "
            "connect-src 'self' https://www.dnd5eapi.co; "
            "font-src 'self'; "
            "object-src 'none'; "
            "base-uri 'none'; "
            "frame-ancestors 'none'; "
            "form-action 'self'",
        )

        # Browser caches should never strand a user on stale Alpha code after
        # replacing a portable build. HTML is never stored; JS/CSS/assets are
        # revalidated on each load while still allowing conditional requests.
        request_path = urllib.parse.urlparse(self.path).path
        if not request_path.startswith("/api/"):
            if request_path == "/" or request_path.lower().endswith(".html"):
                self.send_header("Cache-Control", "no-store")
            else:
                self.send_header("Cache-Control", "no-cache")

        super().end_headers()

    def send_json(self, payload, status=200):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_text(self, text, status=400):
        data = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _request_path(self) -> str:
        raw_path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        normalized = posixpath.normpath(raw_path)
        if not normalized.startswith("/"):
            normalized = "/" + normalized
        return normalized

    def _local_authorities(self) -> set[str]:
        # Validate the complete authority against the actual listener, not just
        # the hostname prefix (also works with ephemeral test ports).
        port = self.server.server_address[1]
        authorities = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            authorities.update({"127.0.0.1", "localhost"})
        return authorities

    def _is_local_host(self) -> bool:
        hosts = self.headers.get_all("Host", [])
        return len(hosts) == 1 and hosts[0].strip().lower() in self._local_authorities()

    def _origin_is_local(self) -> bool:
        origins = self.headers.get_all("Origin", [])
        if not origins:
            # Browser same-origin GETs and local CLI clients may omit Origin.
            return True
        if len(origins) != 1:
            return False
        # A serialized Origin is exactly scheme + authority, never a URL with
        # userinfo, paths, query strings, fragments or an empty value.
        host = self.headers.get("Host", "").strip().lower()
        allowed = {f"http://{host}"}
        if self.server.server_address[1] == 80:
            allowed.add(f"http://{host.removesuffix(':80')}")
            if not host.endswith(":80"):
                allowed.add(f"http://{host}:80")
        return origins[0].strip().lower() in allowed

    def _is_allowed_static_path(self, path: str) -> bool:
        # Allow only the existing public file types and URL namespaces.
        parts = path.lstrip("/").split("/")
        if any(not part or part.startswith(".") or ":" in part or "\\" in part
               or any(ord(char) < 32 for char in part) for part in parts):
            return False
        suffix = Path(path).suffix.lower()
        allowed = (
            path in PUBLIC_ROOT_FILES
            or (path.startswith("/programs/app/") and suffix in APP_FILE_EXTENSIONS)
            or (path.startswith("/docs/") and suffix in DOC_FILE_EXTENSIONS)
            or (path.startswith("/assets/") and suffix in PUBLIC_ASSET_EXTENSIONS)
        )
        if not allowed:
            return False
        try:
            # Validate the same filesystem path the HTTP handler will open.
            # Reject directories and aliases (including links/junctions) that
            # could resolve an apparently public URL to a private file.
            root = ROOT.resolve(strict=True)
            expected = root.joinpath(*parts)
            translated = Path(self.translate_path(self.path))
            resolved = translated.resolve(strict=True)
            return resolved == expected and resolved.is_file()
        except (OSError, ValueError, RuntimeError):
            return False

    def _read_content_length(self, maximum: int) -> int | None:
        value = self.headers.get("Content-Length")
        if value is None:
            return None
        try:
            length = int(value)
        except (TypeError, ValueError):
            return None
        if length <= 0 or length > maximum:
            return None
        return length

    def _reject_nonlocal_request(self) -> bool:
        if not self._is_local_host():
            self.send_text("enCounter only accepts requests addressed to localhost.", 403)
            return True
        # Reject browser cross-origin writes even when Origin is absent. Local
        # non-browser clients (including the launcher) may omit fetch metadata.
        if self.command in {"POST", "DELETE"}:
            sites = self.headers.get_all("Sec-Fetch-Site", [])
            if sites and (len(sites) != 1 or sites[0].strip().lower() not in {"same-origin", "none"}):
                self.send_text("Cross-site requests are not allowed.", 403)
                return True
        return False

    def do_HEAD(self):
        if self._reject_nonlocal_request():
            return
        if not self._origin_is_local():
            return self.send_text("Cross-origin requests are not allowed.", 403)
        path = self._request_path()
        if not self._is_allowed_static_path(path):
            self.send_error(404, "File not found")
            return
        super().do_HEAD()

    def do_GET(self):
        if self._reject_nonlocal_request():
            return
        if not self._origin_is_local():
            return self.send_text("Cross-origin requests are not allowed.", 403)

        path = self._request_path()

        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/programs/app/index.html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return

        if path == SERVER_STATUS_PATH:
            return self.send_json(server_identity(self.server.server_address[1]))

        # ============================================================
        # D&D 5E SRD Compendium API — Phase 3.1.12 production proxy
        # ============================================================

        if path == "/api/compendium/dnd5e/status":
            index_cache = compendium_cache_path("monsters-index")
            return self.send_json(
                {
                    "ok": True,
                    "provider": "dnd5eapi-srd-2014",
                    "apiVersion": "2014",
                    "proxyVersion": COMPENDIUM_PROXY_VERSION,
                    "upstream": f"{SRD_BASE_URL}{SRD_INDEX_PATH}",
                    "port": PORT,
                    "indexCached": index_cache.exists(),
                    "indexCacheFresh": cache_is_fresh(index_cache),
                    "indexCacheAgeSeconds": round(max(0, time.time() - index_cache.stat().st_mtime), 1)
                    if index_cache.exists()
                    else None,
                    "detailCacheCount": len(
                        list(COMPENDIUM_CACHE_DIR.glob("dnd5e-2014-monster-*.json"))
                    ),
                    "cacheMaxAgeHours": round(SRD_CACHE_MAX_AGE_SECONDS / 3600, 1),
                }
            )

        if path == "/api/compendium/dnd5e/monsters":
            cache_path = compendium_cache_path("monsters-index")
            cached = read_json_cache(cache_path)

            if cached is not None and cache_is_fresh(cache_path):
                return self.send_json(
                    {
                        **cached,
                        "_encounter": {"source": "disk-cache", "stale": False},
                    }
                )

            try:
                payload = fetch_srd_json(SRD_INDEX_PATH)
                if not isinstance(payload, dict) or not isinstance(payload.get("results"), list):
                    raise ValueError("Upstream returned an invalid monster index.")
                write_json_cache(cache_path, payload)
                return self.send_json(
                    {
                        **payload,
                        "_encounter": {"source": "live-api", "stale": False},
                    }
                )
            except urllib.error.HTTPError as exc:
                reason = f"D&D 5e SRD API returned HTTP {exc.code}."
            except urllib.error.URLError as exc:
                reason = f"Could not reach D&D 5e SRD API: {getattr(exc, 'reason', exc)}"
            except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as exc:
                reason = f"SRD index request failed: {exc}"
            except Exception as exc:
                reason = f"SRD index request failed: {exc}"

            if cached is not None:
                return self.send_json(
                    {
                        **cached,
                        "_encounter": {
                            "source": "disk-cache",
                            "stale": True,
                            "warning": reason,
                        },
                    }
                )
            return self.send_json({"error": reason}, 502)

        if path.startswith("/api/compendium/dnd5e/monsters/"):
            key = urllib.parse.unquote(path.rsplit("/", 1)[-1]).strip().lower()
            if not re.fullmatch(r"[a-z0-9-]+", key):
                return self.send_json({"error": "Invalid SRD monster index."}, 400)

            cache_path = compendium_cache_path(f"monster-{key}")
            cached = read_json_cache(cache_path)

            if cached is not None and cache_is_fresh(cache_path):
                return self.send_json(
                    {
                        **cached,
                        "_encounter": {"source": "disk-cache", "stale": False},
                    }
                )

            try:
                payload = fetch_srd_json(
                    f"{SRD_INDEX_PATH}/{urllib.parse.quote(key, safe='')}"
                )
                if not isinstance(payload, dict) or not payload.get("name"):
                    raise ValueError("Upstream returned an invalid monster record.")
                write_json_cache(cache_path, payload)
                return self.send_json(
                    {
                        **payload,
                        "_encounter": {"source": "live-api", "stale": False},
                    }
                )
            except urllib.error.HTTPError as exc:
                reason = f"D&D 5e SRD API returned HTTP {exc.code}."
            except urllib.error.URLError as exc:
                reason = f"Could not reach D&D 5e SRD API: {getattr(exc, 'reason', exc)}"
            except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as exc:
                reason = f"SRD monster request failed: {exc}"
            except Exception as exc:
                reason = f"SRD monster request failed: {exc}"

            if cached is not None:
                return self.send_json(
                    {
                        **cached,
                        "_encounter": {
                            "source": "disk-cache",
                            "stale": True,
                            "warning": reason,
                        },
                    }
                )
            return self.send_json({"error": reason}, 502)

        if path == "/api/assets":
            assets = []
            asset_root = ROOT / "assets"

            for file_path in sorted(asset_root.rglob("*")):
                if not file_path.is_file() or file_path.name.startswith("."):
                    continue

                relative = file_path.relative_to(asset_root).as_posix()

                # Branding files are application resources, not user-selectable assets.
                if relative.startswith("branding/"):
                    continue

                if file_path.suffix.lower() not in PUBLIC_ASSET_EXTENSIONS:
                    continue
                if file_path.suffix.lower() == ".ico":
                    continue

                category = Path(relative).parent.as_posix()
                assets.append(
                    {
                        "name": file_path.name,
                        "category": category,
                        "url": "/assets/" + urllib.parse.quote(relative, safe="/"),
                    }
                )

            return self.send_json({"assets": assets})

        if path == "/api/backup/status":
            backup_path = BACKUP_DIR / "backup-latest.json"
            try:
                with BACKUP_WRITE_LOCK:
                    with backup_path.open("rb") as handle:
                        validate_external_backup(handle.read(MAX_BACKUP_BYTES + 1))
                        written_at = datetime.fromtimestamp(os.fstat(handle.fileno()).st_mtime, timezone.utc).isoformat()
                return self.send_json({"state": "ready", "lastSuccessfulAt": written_at})
            except FileNotFoundError:
                return self.send_json({"state": "missing", "lastSuccessfulAt": None})
            except (OSError, ValueError, RecursionError, OverflowError):
                return self.send_json({"state": "invalid", "lastSuccessfulAt": None})

        if path == "/api/backup/latest":
            backup_path = BACKUP_DIR / "backup-latest.json"
            if not backup_path.exists():
                return self.send_text("No external backup exists yet.", 404)

            try:
                with BACKUP_WRITE_LOCK:
                    with backup_path.open("rb") as handle:
                        payload = validate_external_backup(handle.read(MAX_BACKUP_BYTES + 1))
                return self.send_json(payload)
            except (OSError, ValueError, RecursionError, OverflowError) as exc:
                console_print(f"Could not read latest backup: {exc}")
                return self.send_text("The latest backup could not be read.", 500)

        if not self._is_allowed_static_path(path):
            self.send_error(404, "File not found")
            return

        return super().do_GET()

    def do_POST(self):
        if self._reject_nonlocal_request():
            return
        if not self._origin_is_local():
            return self.send_text("Cross-origin requests are not allowed.", 403)

        path = self._request_path()

        if path == "/api/shutdown":
            self.send_json({"ok": True, "message": "enCounter is shutting down."})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return

        if path == "/api/assets/upload":
            params = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            category = params.get("category", [""])[0]
            requested_name = params.get("name", ["asset"])[0]

            if category not in ALLOWED_ASSET_CATEGORIES:
                return self.send_text("That asset folder is not allowed.", 400)

            content_length = self._read_content_length(MAX_UPLOAD_BYTES)
            if content_length is None:
                return self.send_text("Asset must be between 1 byte and 50 MB.", 400)

            filename = safe_name(requested_name)
            extension = Path(filename).suffix.lower()
            is_audio = category.startswith("sounds/")
            allowed_extensions = ALLOWED_AUDIO_EXTENSIONS if is_audio else ALLOWED_IMAGE_EXTENSIONS
            if extension not in allowed_extensions:
                return self.send_text(
                    "Only MP3, OGG, WAV, and FLAC audio files are allowed."
                    if is_audio
                    else "Only PNG, JPEG, and WebP images are allowed.",
                    400,
                )

            content_type = self.headers.get("Content-Type", "").split(";", 1)[0].lower()
            if is_audio:
                allowed_mimes = {
                    ".mp3": {"audio/mpeg", "audio/mp3"},
                    ".ogg": {"audio/ogg", "application/ogg"},
                    ".wav": {"audio/wav", "audio/x-wav", "audio/wave"},
                    ".flac": {"audio/flac", "audio/x-flac"},
                }
                if content_type not in allowed_mimes[extension]:
                    return self.send_text("The file extension does not match its audio type.", 400)
                data = self.rfile.read(content_length)
                detected_audio = detect_audio_type(data)
                normalized_expected = {
                    ".mp3": "audio/mpeg",
                    ".ogg": "audio/ogg",
                    ".wav": "audio/wav",
                    ".flac": "audio/flac",
                }[extension]
                if detected_audio != normalized_expected:
                    return self.send_text("The uploaded file is not valid supported audio.", 400)
            else:
                expected_mime = {
                    ".png": "image/png",
                    ".jpg": "image/jpeg",
                    ".jpeg": "image/jpeg",
                    ".webp": "image/webp",
                }[extension]
                if content_type != expected_mime:
                    return self.send_text("The file extension does not match its image type.", 400)
                data = self.rfile.read(content_length)
                detected_mime = detect_image_type(data)
                if detected_mime != expected_mime:
                    return self.send_text("The uploaded file is not a valid supported image.", 400)

            if len(data) != content_length:
                return self.send_text("The asset upload was incomplete.", 400)
            try:
                target = publish_asset(category, filename, data)
            except (OSError, ValueError, RuntimeError) as exc:
                console_print(f"Asset upload failed: {exc}")
                return self.send_text("The asset file could not be saved.", 500)
            relative = target.relative_to(ROOT / "assets").as_posix()

            return self.send_json(
                {
                    "ok": True,
                    "name": target.name,
                    "category": category,
                    "url": "/assets/" + urllib.parse.quote(relative, safe="/"),
                }
            )

        if path == "/api/backup":
            content_length = self._read_content_length(MAX_BACKUP_BYTES)
            if content_length is None:
                return self.send_text("Backup is empty or too large.", 400)

            raw = self.rfile.read(content_length)
            try:
                if len(raw) != content_length:
                    raise ValueError("Incomplete backup request.")
                validate_external_backup(raw)
            except (ValueError, RecursionError, OverflowError):
                return self.send_text("Invalid or unsupported enCounter backup.", 400)

            latest = BACKUP_DIR / "backup-latest.json"
            # Serialise latest and history writes so simultaneous requests do
            # not race over temporary files or rotate each other's snapshots.
            with BACKUP_WRITE_LOCK:
                try:
                    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
                    atomic_backup_write(latest, raw)
                    written_at = datetime.fromtimestamp(latest.stat().st_mtime, timezone.utc).isoformat()
                except OSError as exc:
                    console_print(f"Could not write latest backup: {exc}")
                    return self.send_text("The external backup could not be written.", 500)

                marker = BACKUP_DIR / ".last-hourly"
                create_hourly = True
                if marker.exists():
                    try:
                        last = float(marker.read_text(encoding="utf-8"))
                        create_hourly = time.time() - last >= 3600
                    except (OSError, ValueError):
                        create_hourly = True

                history_warning = False
                if create_hourly:
                    try:
                        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
                        snapshot = BACKUP_DIR / f"backup-{stamp}.json"
                        atomic_backup_write(snapshot, raw)
                        atomic_backup_write(marker, str(time.time()).encode("utf-8"))
                        snapshots = sorted(
                            BACKUP_DIR.glob("backup-20*.json"),
                            key=lambda item: item.stat().st_mtime,
                        )
                        while len(snapshots) > 20:
                            snapshots.pop(0).unlink(missing_ok=True)
                    except OSError as exc:
                        # Latest already succeeded; history is best effort.
                        history_warning = True
                        console_print(f"Could not update hourly backup history: {exc}")

            return self.send_json({"ok": True, "path": str(latest.relative_to(ROOT)),
                                   "lastSuccessfulAt": written_at, "historyWarning": history_warning})

        return self.send_text("Unknown API endpoint.", 404)


    def do_DELETE(self):
        if self._reject_nonlocal_request():
            return
        if not self._origin_is_local():
            return self.send_text("Cross-origin requests are not allowed.", 403)

        path = self._request_path()
        if path != "/api/assets/delete":
            return self.send_text("Unknown API endpoint.", 404)

        params = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        requested_url = params.get("url", [""])[0]
        if not requested_url.startswith("/assets/"):
            return self.send_text("Only local enCounter assets can be deleted.", 400)

        try:
            relative = urllib.parse.unquote(requested_url[len("/assets/"):]).replace("\\", "/")
            asset_root = (ROOT / "assets").resolve()
            target = (asset_root / Path(relative)).resolve()
        except (OSError, ValueError):
            return self.send_text("That asset path is invalid.", 400)

        if target == asset_root or asset_root not in target.parents:
            return self.send_text("That asset path is outside the Asset Library.", 403)

        try:
            category = target.parent.relative_to(asset_root).as_posix()
        except ValueError:
            return self.send_text("That asset path is outside the Asset Library.", 403)

        if category == "branding" or category.startswith("branding/"):
            return self.send_text("Application branding assets cannot be deleted.", 403)
        if category not in ALLOWED_ASSET_CATEGORIES:
            return self.send_text("That asset folder is not managed by enCounter.", 403)
        if target.suffix.lower() not in PUBLIC_ASSET_EXTENSIONS or target.suffix.lower() == ".ico":
            return self.send_text("That file type cannot be deleted from the Asset Library.", 400)
        with ASSET_WRITE_LOCK:
            if not target.is_file():
                return self.send_text("The asset file no longer exists.", 404)
            try:
                target.unlink()
            except OSError as exc:
                console_print(f"Asset deletion failed: {exc}")
                return self.send_text("The asset file could not be deleted.", 500)

        return self.send_json({
            "ok": True,
            "name": target.name,
            "category": category,
            "url": requested_url,
        })

    def do_OPTIONS(self):
        # enCounter does not expose a cross-origin API.
        self.send_response(405)
        self.send_header("Allow", "GET, HEAD, POST, DELETE")
        self.end_headers()


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    # On Windows, SO_REUSEADDR can allow multiple processes to bind the same
    # local port. enCounter must have one exclusive owner of port 5500.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True

    def server_bind(self):
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(
                socket.SOL_SOCKET,
                socket.SO_EXCLUSIVEADDRUSE,
                1,
            )
        super().server_bind()


def open_browser():
    if not browser_launch_enabled():
        return
    time.sleep(0.4)
    try:
        webbrowser.open(APP_URL)
    except Exception as exc:
        console_print(f"Could not open the default browser automatically: {exc}")


def private_runtime_startup_allowed(argv: list[str]) -> bool:
    """Gate frozen Windows launches before probing or opening the app."""
    if os.name != "nt" or not getattr(sys, "frozen", False):
        return True
    try:
        from windows_runtime_acceptance import run_windows_startup

        result = run_windows_startup(argv, ROOT, interactive=browser_launch_enabled(),
                                     localappdata=os.environ.get("LOCALAPPDATA", ""))
        if result == "declined":
            return False
        return result in {"preview-accepted", "already-previewed", "accepted", "already-accepted"}
    except (OSError, ValueError, RuntimeError, KeyError, ImportError) as exc:
        show_startup_error(str(exc))
        return False


def main():
    if len(sys.argv) == 2 and sys.argv[1] in {"--check-server", "--wait-for-server"}:
        raise SystemExit(startup_check_cli(sys.argv[1]))

    # The read-only CLI checks above cannot launch or reuse the server.
    if not private_runtime_startup_allowed(sys.argv[1:]):
        raise SystemExit(12)

    console_print("\n==========================================")
    console_print(f"        {APP_NAME} {APP_VERSION} ({APP_STAGE})")
    console_print("==========================================")
    console_print(f"Local app: {APP_URL}")
    console_print("Data stays on this computer.")
    console_print("External backups: data\\backups\\")
    console_print("Close the packaged process when you are finished.\n")

    # A second portable launch should focus/reopen the current app instead of
    # showing a port-collision error. Unknown services on the port are never
    # trusted or terminated.
    state = probe_current_server()
    if state == "compatible":
        console_print(f"enCounter is already running on port {PORT}; opening the app.")
        open_browser()
        raise SystemExit(0)
    if state != "absent":
        show_startup_error(server_conflict_message(state))
        raise SystemExit(1)

    try:
        ensure_runtime_layout()
    except OSError as exc:
        message = (
            f"enCounter cannot write to its portable folder: {ROOT}\n\n"
            f"{exc}\n\n"
            "Extract enCounter to a writable folder in your user profile (for example, "
            "Documents or Downloads) and run it from there. Do not run the portable "
            "build directly from an archive or a read-only/system folder."
        )
        show_startup_error(message)
        raise SystemExit(1)

    try:
        # Bind the server before opening the browser. If the port is unavailable,
        # the user gets a clear error instead of being sent to the wrong service.
        with ReusableTCPServer(("127.0.0.1", PORT), EnCounterHandler) as server:
            threading.Thread(target=open_browser, daemon=True).start()
            server.serve_forever()
    except OSError as exc:
        # Two launchers may both see a free port. Only the winner binds;
        # the loser may reuse it once its identity endpoint is ready.
        if wait_for_current_server(seconds=2.0):
            console_print(f"enCounter is already running on port {PORT}; opening the app.")
            open_browser()
            raise SystemExit(0)
        show_startup_error(f"{server_conflict_message(probe_current_server())}\n\n{exc}")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
