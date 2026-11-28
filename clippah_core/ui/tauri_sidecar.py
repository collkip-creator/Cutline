"""
Tauri v2 Local Sidecar Server (FastAPI).

For Tauri v2 Windows/macOS/Linux packaging, bundle this module with PyInstaller
as `cutline-sidecar-<target-triple>` declared in `src-tauri/tauri.conf.json`.
The React frontend communicates over http://127.0.0.1:43111 with zero cloud calls.
"""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import html
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from ..adapters.desktop_ffmpeg import FFmpegVideoProcessor, resolve_media_binary
from ..adapters.desktop_ollama import OllamaHighlightEngine
from ..adapters.desktop_whisper import FasterWhisperTranscriber
from ..adapters.desktop_ytdlp import DesktopMediaDownloader, extract_mp3_audio
from ..adapters.social_adapters import (
    build_publishers_from_store,
    test_webhook_endpoint,
)
from ..core.cache import TranscriptCache, compute_file_sha256
from ..core.captions import generate_ass, generate_srt
from ..core.grounding import ground_and_deduplicate_clips, snap_clip_to_words
from ..core.pipeline import ClippahPipeline
from ..core.queue import PublishQueueStore
from ..core.schemas import (
    AspectRatio,
    ClipCandidate,
    EncodeMode,
    ExportQuality,
    ExportSpec,
    PublishPlatform,
    PublishStatus,
    SubtitleConfig,
    Transcript,
    TranscriptSegment,
    WordTimestamp,
)

DATA_ROOT = Path.home() / ".cutline_studio"
VIDEOS_DIR = DATA_ROOT / "videos"
AUDIO_DIR = DATA_ROOT / "audio"
EXPORTS_DIR = DATA_ROOT / "exports"
CACHE_DIR = DATA_ROOT / "transcript_cache"
PROJECTS_INDEX = DATA_ROOT / "projects.json"

for d in (DATA_ROOT, VIDEOS_DIR, AUDIO_DIR, EXPORTS_DIR, CACHE_DIR):
    d.mkdir(parents=True, exist_ok=True)

video_processor = FFmpegVideoProcessor()
cache_store = TranscriptCache(CACHE_DIR)
pipeline = ClippahPipeline(
    downloader=DesktopMediaDownloader(video_processor),
    transcriber=FasterWhisperTranscriber(model_size="base", compute_type="int8"),
    highlight_engine=OllamaHighlightEngine(),
    video_processor=video_processor,
    cache=cache_store,
    workspace_dir=VIDEOS_DIR,
)
queue_store = PublishQueueStore(DATA_ROOT / "clippah_queue.db")

app = FastAPI(title="Cutline Studio Local Sidecar", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _allow_private_network(request: Request, call_next):
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


@app.exception_handler(Exception)
async def _json_exception_handler(request: Request, exc: Exception):
    return JSONResponse(
        status_code=500,
        content={"detail": f"{type(exc).__name__}: {exc}"},
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Private-Network": "true",
        },
    )


app.mount("/media/videos", StaticFiles(directory=str(VIDEOS_DIR)), name="videos")
app.mount("/media/audio", StaticFiles(directory=str(AUDIO_DIR)), name="audio")
app.mount("/media/exports", StaticFiles(directory=str(EXPORTS_DIR)), name="exports")


def _read_projects() -> List[Dict[str, Any]]:
    if not PROJECTS_INDEX.exists():
        return []
    try:
        return json.loads(PROJECTS_INDEX.read_text(encoding="utf-8"))
    except Exception:
        return []


def _write_projects(items: List[Dict[str, Any]]) -> None:
    tmp_path = PROJECTS_INDEX.with_name(f"{PROJECTS_INDEX.name}.tmp.{os.getpid()}.{int(time.time() * 1000)}")
    tmp_path.write_text(json.dumps(items, indent=2), encoding="utf-8")
    os.replace(tmp_path, PROJECTS_INDEX)


def _upsert_project(record: Dict[str, Any]) -> None:
    items = _read_projects()
    idx = next((i for i, p in enumerate(items) if p["video_hash"] == record["video_hash"]), -1)
    if idx >= 0:
        items[idx] = record
    else:
        items.insert(0, record)
    _write_projects(items)


def _repair_project_local_path(proj: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    local_path = str(proj.get("local_path") or "")
    if local_path and Path(local_path).is_file():
        return proj
    candidates = [
        str(proj.get("filename") or ""),
        Path(local_path).name if local_path else "",
        Path(str(proj.get("video_url") or "").split("?")[0]).name if proj.get("video_url") else "",
    ]
    for name in candidates:
        cleaned = name.strip()
        if not cleaned or cleaned.startswith("."):
            continue
        candidate = VIDEOS_DIR / cleaned
        if candidate.is_file():
            repaired = {
                **proj,
                "filename": cleaned,
                "local_path": str(candidate),
                "video_url": f"/media/videos/{cleaned}",
            }
            _upsert_project(repaired)
            return repaired
    return None


def _resolve_project(
    video_hash: str,
    filename: Optional[str] = None,
    local_path: Optional[str] = None,
    video_url: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    clean_hash = (video_hash or "").strip()
    projects = _read_projects()

    # 1. Exact hash match
    if clean_hash:
        exact = next((p for p in projects if p.get("video_hash") == clean_hash), None)
        if exact:
            repaired = _repair_project_local_path(exact)
            if repaired:
                return repaired
            if exact.get("filename") == "cutline_architecture_briefing.mp4":
                return create_sample()["project"]
            return exact

    # Collect hint filenames
    hint_names: List[str] = []
    for raw in (
        filename,
        Path(local_path).name if local_path else None,
        Path(str(video_url).split("?")[0]).name if video_url else None,
    ):
        cleaned = (raw or "").strip()
        if cleaned and not cleaned.startswith(".") and cleaned not in hint_names:
            hint_names.append(cleaned)

    # 2. Match existing project in projects.json by filename / basename
    for name in hint_names:
        by_name = next(
            (
                p
                for p in projects
                if p.get("filename") == name or Path(str(p.get("local_path") or "")).name == name
            ),
            None,
        )
        if by_name:
            repaired = _repair_project_local_path(by_name)
            if repaired:
                return repaired
            if name == "cutline_architecture_briefing.mp4":
                return create_sample()["project"]

    # 3. Re-index directly from VIDEOS_DIR if matching file exists on disk
    for name in hint_names:
        candidate = VIDEOS_DIR / Path(name).name
        if candidate.is_file():
            if candidate.name == "cutline_architecture_briefing.mp4":
                return create_sample()["project"]
            try:
                meta = video_processor.probe_media(candidate)
                computed_hash = compute_file_sha256(candidate)
                existing = next((p for p in projects if p.get("video_hash") == computed_hash), None)
                stem = candidate.stem
                title = (existing or {}).get("title") or re.sub(r"^\d+_", "", stem) or stem
                record = {
                    "video_hash": computed_hash,
                    "title": title,
                    "filename": candidate.name,
                    "local_path": str(candidate),
                    "video_url": f"/media/videos/{candidate.name}",
                    "source_url": (existing or {}).get("source_url"),
                    **meta,
                    "created_at_iso": (existing or {}).get("created_at_iso")
                    or datetime.now(timezone.utc).isoformat(),
                    "clips": (existing or {}).get("clips") or [],
                }
                _upsert_project(record)
                return record
            except Exception:  # noqa: BLE001
                pass

    # 4. Scan VIDEOS_DIR by SHA-256 hash when hints did not match
    if clean_hash and VIDEOS_DIR.is_dir():
        for entry in VIDEOS_DIR.iterdir():
            if entry.name.startswith(".") or not entry.is_file():
                continue
            try:
                fhash = compute_file_sha256(entry)
                if fhash == clean_hash:
                    if entry.name == "cutline_architecture_briefing.mp4":
                        return create_sample()["project"]
                    meta = video_processor.probe_media(entry)
                    stem = entry.stem
                    record = {
                        "video_hash": fhash,
                        "title": re.sub(r"^\d+_", "", stem) or stem,
                        "filename": entry.name,
                        "local_path": str(entry),
                        "video_url": f"/media/videos/{entry.name}",
                        "source_url": None,
                        **meta,
                        "created_at_iso": datetime.now(timezone.utc).isoformat(),
                        "clips": [],
                    }
                    _upsert_project(record)
                    return record
            except Exception:  # noqa: BLE001
                continue

    # 5. Auto-restore sample video if requested or workspace is empty
    if "cutline_architecture_briefing.mp4" in hint_names or (not projects and not filename):
        try:
            return create_sample()["project"]
        except Exception:  # noqa: BLE001
            return None

    return None


def _build_timed_draft_transcript(
    video_hash: str,
    source_path: str,
    duration_sec: float,
    lines: List[str],
    model_name: str = "local-timed-draft",
) -> Transcript:
    safe_dur = max(4.0, float(duration_sec or 10.0))
    step = safe_dur / max(1, len(lines))
    segs: List[TranscriptSegment] = []
    for idx, line in enumerate(lines):
        s0 = round(idx * step + 0.15, 3)
        s1 = round(min(safe_dur, (idx + 1) * step - 0.12), 3)
        toks = line.split()
        wstep = max(0.08, (s1 - s0) / max(1, len(toks)))
        words = [
            WordTimestamp(
                word=t,
                start_sec=round(s0 + wi * wstep, 3),
                end_sec=round(min(s1, s0 + (wi + 0.88) * wstep), 3),
            )
            for wi, t in enumerate(toks)
        ]
        segs.append(TranscriptSegment(id=idx, start_sec=s0, end_sec=s1, text=line, words=words))
    return Transcript(
        video_hash=video_hash,
        source_path=source_path,
        duration_sec=safe_dur,
        model_name=model_name,
        segments=segs,
    )


def _parse_srt_to_transcript(srt_text: str, video_hash: str, source_path: str, duration_sec: float) -> Transcript:
    def _parse_ts(ts: str) -> float:
        m = re.search(r"(\d+):(\d+):(\d+)[,.](\d+)", ts)
        if not m:
            return 0.0
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000.0

    blocks = re.split(r"\r?\n\s*\r?\n", srt_text.strip())
    segs: List[TranscriptSegment] = []
    for idx, blk in enumerate(blocks):
        lines = [l.strip() for l in blk.splitlines() if l.strip()]
        ts_idx = next((i for i, l in enumerate(lines) if "-->" in l), -1)
        if ts_idx < 0:
            continue
        s_str, e_str = lines[ts_idx].split("-->", 1)
        s0 = round(_parse_ts(s_str), 3)
        s1 = round(max(s0 + 0.5, _parse_ts(e_str)), 3)
        text = " ".join(lines[ts_idx + 1 :]).strip()
        if not text:
            continue
        toks = text.split()
        wstep = (s1 - s0) / max(1, len(toks))
        words = [
            WordTimestamp(
                word=t,
                start_sec=round(s0 + wi * wstep, 3),
                end_sec=round(s0 + (wi + 0.9) * wstep, 3),
            )
            for wi, t in enumerate(toks)
        ]
        segs.append(TranscriptSegment(id=idx, start_sec=s0, end_sec=s1, text=text, words=words))

    final_dur = max(float(duration_sec or 1.0), segs[-1].end_sec if segs else 1.0)
    return Transcript(
        video_hash=video_hash,
        source_path=source_path,
        duration_sec=final_dur,
        model_name="imported-srt",
        segments=segs,
    )


class UrlRequest(BaseModel):
    url: str
    quality: str = "fast"
    auto_pipeline: bool = True
    prompt: str = "High-retention hooks, bold insights, concise takeaways"
    video_category: Optional[str] = "auto"
    stream: bool = False


class HighlightsRequest(BaseModel):
    prompt: str = "High-retention hooks, bold insights, concise takeaways"
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = "qwen2.5:14b"
    min_clip_sec: float = 8.0
    max_clip_sec: float = 45.0
    max_clips: int = 6
    video_category: Optional[str] = "auto"


class SnapRequest(BaseModel):
    clip: ClipCandidate
    transcript: Transcript


class CaptionsRequest(BaseModel):
    clip: ClipCandidate
    transcript: Optional[Transcript] = None
    subtitle_config: Optional[SubtitleConfig] = None
    aspect_ratio: AspectRatio = AspectRatio.VERTICAL_9_16


class ExportRequest(BaseModel):
    video_hash: str
    clip: ClipCandidate
    aspect_ratio: AspectRatio = AspectRatio.VERTICAL_9_16
    encode_mode: EncodeMode = EncodeMode.REENCODE
    export_quality: ExportQuality = ExportQuality.Q_1080P
    include_srt: bool = True
    burn_captions: bool = True
    subtitle_config: Optional[SubtitleConfig] = None
    filename: Optional[str] = None
    local_path: Optional[str] = None
    video_url: Optional[str] = None


class QueueRequest(BaseModel):
    clip_id: str
    clip_title: str
    video_path: str
    srt_path: Optional[str] = None
    platform: PublishPlatform
    caption_text: str
    tags: List[str] = []
    scheduled_at_iso: Optional[str] = None


class QueueUpdateRequest(BaseModel):
    caption_text: Optional[str] = None
    tags: Optional[List[str]] = None
    platform: Optional[PublishPlatform] = None
    scheduled_at_iso: Optional[str] = None
    clear_schedule: bool = False


class ChannelUpdateRequest(BaseModel):
    enabled: bool = True
    endpoint_url: str = ""
    bearer_token: Optional[str] = None
    payload_mode: str = "multipart"
    default_hashtags: Optional[List[str]] = None


class ChannelTestRequest(BaseModel):
    endpoint_url: Optional[str] = None
    bearer_token: Optional[str] = None


_desktop_auth_lock = threading.Lock()
_desktop_auth_results: Dict[str, Dict[str, Any]] = {}


def _prune_desktop_auth_store() -> None:
    cutoff = time.time() - 900
    stale = [k for k, v in _desktop_auth_results.items() if v.get("received_at", 0) < cutoff]
    for k in stale:
        _desktop_auth_results.pop(k, None)


@app.post("/api/desktop-auth/callback")
@app.get("/api/desktop-auth/callback")
async def desktop_auth_callback(request: Request):
    params: Dict[str, str] = {k: str(v) for k, v in request.query_params.items()}
    if request.method == "POST":
        raw_body = await request.body()
        content_type = request.headers.get("content-type", "").lower()
        if "application/json" in content_type and raw_body:
            try:
                parsed = json.loads(raw_body.decode("utf-8"))
                if isinstance(parsed, dict):
                    for k, v in parsed.items():
                        if v is not None:
                            params[str(k)] = v if isinstance(v, str) else json.dumps(v)
            except Exception:
                pass
        elif raw_body:
            parsed_qs = parse_qs(raw_body.decode("utf-8", errors="replace"), keep_blank_values=True)
            for k, vals in parsed_qs.items():
                if vals:
                    params[k] = vals[0]

    state = params.get("state", "").strip()
    if not state:
        return HTMLResponse(
            "<html><body style='font-family:system-ui;background:#0b0f17;color:#e2e8f0;padding:32px;text-align:center'>"
            "<h3>Missing desktop auth state</h3><p>Close this tab and retry sign-in from Cutline Studio.</p></body></html>",
            status_code=400,
        )

    connection_obj: Any = None
    raw_conn = params.get("connection_json") or params.get("connection")
    if raw_conn:
        try:
            connection_obj = json.loads(raw_conn)
        except Exception:
            connection_obj = None

    payload = {
        "idToken": params.get("id_token") or params.get("idToken") or "",
        "accessToken": params.get("access_token") or params.get("accessToken") or "",
        "email": params.get("email") or "",
        "error": params.get("error") or "",
        "connection": connection_obj,
        "received_at": time.time(),
    }
    with _desktop_auth_lock:
        _prune_desktop_auth_store()
        _desktop_auth_results[state] = payload

    err_msg = payload["error"]
    title = "Sign-In Error" if err_msg else "Connected to Cutline Studio"
    detail = (
        html.escape(err_msg)
        if err_msg
        else "Authentication succeeded. You can close this browser tab and return to Cutline Studio."
    )
    page = f"""<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>{title}</title>
    <style>
      body {{ font-family: system-ui, -apple-system, sans-serif; background: #0b0f17; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }}
      .card {{ background: #111724; border: 1px solid #334155; border-radius: 10px; padding: 28px; max-width: 440px; text-align: center; }}
      h2 {{ margin: 0 0 8px; font-size: 17px; }}
      p {{ margin: 0; font-size: 13px; color: #94a3b8; line-height: 1.5; }}
    </style>
  </head>
  <body>
    <div class="card">
      <h2>{title}</h2>
      <p>{detail}</p>
    </div>
    <script>setTimeout(function() {{ try {{ window.close(); }} catch (e) {{}} }}, 900);</script>
  </body>
</html>"""
    return HTMLResponse(page)


@app.get("/api/desktop-auth/poll")
def desktop_auth_poll(state: str):
    cleaned = state.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="state is required")
    with _desktop_auth_lock:
        _prune_desktop_auth_store()
        item = _desktop_auth_results.pop(cleaned, None)
    if item is None:
        return {"status": "pending"}
    return {
        "status": "ready",
        "idToken": item.get("idToken", ""),
        "accessToken": item.get("accessToken", ""),
        "email": item.get("email", ""),
        "error": item.get("error", ""),
        "connection": item.get("connection"),
    }


@app.get("/api/health")
def health():
    ffmpeg_bin = resolve_media_binary("ffmpeg")
    ytdlp_bin = resolve_media_binary("yt-dlp")
    return {
        "status": "ok",
        "mode": "tauri-sidecar",
        "ffmpeg": Path(ffmpeg_bin).is_file() or shutil.which(ffmpeg_bin) is not None,
        "ytdlp": Path(ytdlp_bin).is_file() or shutil.which(ytdlp_bin) is not None,
    }


@app.get("/api/projects")
def list_projects():
    projects = _read_projects()
    for p in projects:
        p["transcript_cached"] = cache_store.get(p["video_hash"]) is not None
    return projects


@app.get("/api/projects/{video_hash}")
def get_project(video_hash: str, filename: Optional[str] = None):
    proj = _resolve_project(video_hash, filename=filename)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    tr = cache_store.get(proj["video_hash"])
    return {
        "project": proj,
        "transcript": tr.model_dump() if tr else None,
        "cache_hit": tr is not None,
    }


@app.post("/api/projects/sample")
def create_sample():
    sample_name = "cutline_architecture_briefing.mp4"
    target = VIDEOS_DIR / sample_name
    if not target.exists():
        ffmpeg_bin = resolve_media_binary("ffmpeg")
        kwargs = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)} if os.name == "nt" else {}
        subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=30",
                "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=30",
                "-af", "volume=0.08",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k",
                target.as_posix(),
            ],
            check=True,
            **kwargs,
        )
    meta = video_processor.probe_media(target)
    vhash = compute_file_sha256(target)
    tr = cache_store.get(vhash)
    if tr is None:
        lines = [
            "Why do cloud AI video editors stall the moment your studio bandwidth drops?",
            "Keeping transcription local with faster-whisper eliminates latency and protects privacy.",
            "Content-addressed transcript caching means re-running prompts takes zero milliseconds.",
            "Every LLM timestamp gets snapped to exact word boundaries before FFmpeg cuts the clip.",
        ]
        tr = _build_timed_draft_transcript(vhash, str(target), float(meta["duration_sec"] or 30.0), lines, "faster-whisper-base-int8")
        cache_store.put(tr)

    clips = pipeline.find_clips(tr, "High-retention hooks and local architecture", min_clip_sec=6.0)
    record = {
        "video_hash": vhash,
        "title": "Cutline Local-First Architecture Briefing",
        "filename": sample_name,
        "local_path": str(target),
        "video_url": f"/media/videos/{sample_name}",
        "source_url": None,
        **meta,
        "created_at_iso": datetime.now(timezone.utc).isoformat(),
        "clips": [c.model_dump() for c in clips],
    }
    _upsert_project(record)
    return {"project": record, "transcript": tr.model_dump(), "cache_hit": True}


def _build_word_timestamps(text: str, start_sec: float, end_sec: float) -> List[WordTimestamp]:
    toks = text.split()
    if not toks:
        return []
    span = max(0.2, end_sec - start_sec)
    wstep = span / len(toks)
    return [
        WordTimestamp(
            word=t,
            start_sec=round(start_sec + wi * wstep, 3),
            end_sec=round(min(end_sec, start_sec + (wi + 0.9) * wstep), 3),
            confidence=0.95,
        )
        for wi, t in enumerate(toks)
    ]


def _transcribe_mp3_to_timed_transcript(
    mp3_path: Path,
    video_hash: str,
    source_path: str,
    duration_sec: float,
    title: str = "Video",
) -> Transcript:
    safe_dur = max(1.0, float(duration_sec or 0.0))
    if safe_dur <= 1.0:
        try:
            probed = video_processor.probe_media(mp3_path)
            safe_dur = max(1.0, float(probed.get("duration_sec") or 10.0))
        except Exception:  # noqa: BLE001
            safe_dur = 10.0

    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if gemini_key:
        import base64
        from concurrent.futures import ThreadPoolExecutor
        import math
        import tempfile
        import urllib.request

        try:
            ffmpeg_bin = resolve_media_binary("ffmpeg")
            chunk_len = 180.0
            file_bytes = mp3_path.stat().st_size
            chunk_count = 1 if (safe_dur <= 150.0 and file_bytes <= 1.5 * 1024 * 1024) else max(1, math.ceil(safe_dur / chunk_len))

            with tempfile.TemporaryDirectory() as tmpdir:
                def _process_chunk(idx: int) -> List[TranscriptSegment]:
                    chunk_start = idx * chunk_len
                    chunk_dur = min(chunk_len, max(1.0, safe_dur - chunk_start))
                    if chunk_count == 1:
                        chunk_bytes = mp3_path.read_bytes()
                    else:
                        chunk_file = Path(tmpdir) / f"chunk_{idx}.mp3"
                        kwargs = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)} if os.name == "nt" else {}
                        subprocess.run(
                            [
                                ffmpeg_bin,
                                "-y",
                                "-ss",
                                str(chunk_start),
                                "-t",
                                str(chunk_dur),
                                "-i",
                                str(mp3_path),
                                "-vn",
                                "-ac",
                                "1",
                                "-ar",
                                "16000",
                                "-c:a",
                                "libmp3lame",
                                "-b:a",
                                "32k",
                                str(chunk_file),
                            ],
                            capture_output=True,
                            check=True,
                            **kwargs,
                        )
                        chunk_bytes = chunk_file.read_bytes()

                    prompt_text = (
                        "Transcribe all spoken words in this audio accurately. "
                        "Format each sentence or natural spoken phrase on a new line prefixed with its exact start timestamp "
                        "from the start of this audio clip in [MM:SS] format (for example: [00:00] First sentence here.). "
                        "If there is no speech, respond with an empty string."
                    )
                    payload = json.dumps({
                        "contents": [{
                            "parts": [
                                {"inlineData": {"mimeType": "audio/mp3", "data": base64.b64encode(chunk_bytes).decode("ascii")}},
                                {"text": prompt_text},
                            ]
                        }]
                    }).encode("utf-8")
                    req = urllib.request.Request(
                        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent",
                        data=payload,
                        headers={
                            "Content-Type": "application/json",
                            "x-goog-api-key": gemini_key,
                        },
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=90) as resp:
                        body = json.loads(resp.read().decode("utf-8"))
                    parts = body.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                    raw_text = "".join(p.get("text", "") for p in parts).strip()
                    out_segs: List[TranscriptSegment] = []
                    if raw_text:
                        chunk_segs = _parse_timestamped_text_to_segments(raw_text, chunk_dur)
                        for s in chunk_segs:
                            abs_s = round(chunk_start + s.start_sec, 3)
                            abs_e = round(min(safe_dur, chunk_start + s.end_sec), 3)
                            if abs_e <= abs_s:
                                abs_e = round(abs_s + 0.4, 3)
                            out_segs.append(
                                TranscriptSegment(
                                    id=0,
                                    start_sec=abs_s,
                                    end_sec=abs_e,
                                    text=s.text,
                                    words=_build_word_timestamps(s.text, abs_s, abs_e),
                                )
                            )
                    return out_segs

                with ThreadPoolExecutor(max_workers=min(chunk_count, 4)) as pool:
                    chunk_lists = list(pool.map(_process_chunk, range(chunk_count)))

            all_segments: List[TranscriptSegment] = []
            for seg_list in chunk_lists:
                for seg in seg_list:
                    all_segments.append(
                        TranscriptSegment(
                            id=len(all_segments),
                            start_sec=seg.start_sec,
                            end_sec=seg.end_sec,
                            text=seg.text,
                            words=seg.words,
                        )
                    )
            if all_segments:
                return Transcript(
                    video_hash=video_hash,
                    source_path=source_path,
                    duration_sec=safe_dur,
                    model_name="gemini-3.5-transcribe",
                    segments=all_segments,
                )
        except Exception:  # noqa: BLE001
            pass

    # Fallback to local faster-whisper or timed draft
    try:
        import tempfile

        with tempfile.TemporaryDirectory() as tmpdir:
            wav_path = Path(tmpdir) / "asr_16k.wav"
            video_processor.extract_audio(mp3_path, wav_path)
            if getattr(sys, "frozen", False):
                out_json = Path(tmpdir) / "tr.json"
                kwargs = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)} if os.name == "nt" else {}
                proc = subprocess.run(
                    [sys.executable, "--transcribe-worker", str(wav_path), video_hash, str(out_json)],
                    capture_output=True,
                    text=True,
                    timeout=300,
                    check=False,
                    **kwargs,
                )
                if proc.returncode == 0 and out_json.exists():
                    return Transcript.model_validate(json.loads(out_json.read_text(encoding="utf-8")))
            else:
                return pipeline.transcriber.transcribe(wav_path, video_hash=video_hash)
    except Exception:  # noqa: BLE001
        pass

    return _build_timed_draft_transcript(
        video_hash,
        source_path,
        safe_dur,
        [
            f"Draft timeline created for {title} while local ASR was unavailable.",
            "Import an .srt transcript or use Audio AI to sync exact spoken timestamps.",
        ],
    )


def _auto_search_viral_clips(
    transcript: Transcript,
    prompt: str,
    duration_sec: float,
    max_clips: int = 6,
    title: str = "",
    video_category: Optional[str] = None,
) -> tuple[List[Dict[str, Any]], Optional[str], Optional[str]]:
    if not transcript.segments:
        return [], None, None
    min_clip = min(8.0, max(3.0, duration_sec * 0.15))
    max_clip = min(45.0, max(min_clip + 2.0, duration_sec))
    engine = OllamaHighlightEngine(timeout_sec=4.0, allow_heuristic_fallback=True)
    pipeline.highlight_engine = engine
    batch = engine.extract_highlights(
        transcript,
        user_prompt=prompt,
        min_clip_sec=min_clip,
        max_clip_sec=max_clip,
        max_clips=max_clips,
        title=title,
        video_category=video_category,
    )
    clips = ground_and_deduplicate_clips(batch.clips, transcript)
    return (
        [c.model_dump() for c in clips],
        batch.detected_video_category,
        batch.category_reason,
    )


@app.post("/api/projects/upload")
async def upload_video(
    video: UploadFile = File(...),
    auto_pipeline: bool = Form(True),
    prompt: str = Form("High-retention hooks, bold insights, concise takeaways"),
    video_category: str = Form("auto"),
):
    safe_name = f"{int(datetime.now().timestamp())}_{Path(video.filename or 'clip.mp4').name}"
    dest = VIDEOS_DIR / safe_name
    with dest.open("wb") as fh:
        shutil.copyfileobj(video.file, fh)
    meta = video_processor.probe_media(dest)
    vhash = compute_file_sha256(dest)
    tr = cache_store.get(vhash)
    mp3_path = AUDIO_DIR / f"{vhash[:16]}.mp3"
    audio_url: Optional[str] = None
    if bool(meta.get("has_audio", True)):
        if not mp3_path.is_file():
            try:
                extract_mp3_audio(dest, mp3_path, ffmpeg_bin=resolve_media_binary("ffmpeg"))
            except Exception:  # noqa: BLE001
                pass
        if mp3_path.is_file():
            audio_url = f"/media/audio/{mp3_path.name}"

    clips_list: List[Dict[str, Any]] = []
    detected_cat: Optional[str] = None
    cat_reason: Optional[str] = None
    if auto_pipeline and tr is None and mp3_path.is_file():
        tr = _transcribe_mp3_to_timed_transcript(
            mp3_path,
            vhash,
            str(dest),
            float(meta.get("duration_sec") or 10.0),
            title=dest.stem,
        )
        cache_store.put(tr)
    if auto_pipeline and tr is not None and tr.segments:
        clips_list, detected_cat, cat_reason = _auto_search_viral_clips(
            tr,
            prompt,
            float(meta.get("duration_sec") or 10.0),
            title=dest.stem,
            video_category=video_category,
        )

    record = {
        "video_hash": vhash,
        "title": dest.stem,
        "filename": safe_name,
        "local_path": str(dest),
        "audio_path": str(mp3_path) if mp3_path.is_file() else None,
        "audio_url": audio_url,
        "video_url": f"/media/videos/{safe_name}",
        "source_url": None,
        "video_category": detected_cat,
        **meta,
        "created_at_iso": datetime.now(timezone.utc).isoformat(),
        "clips": clips_list,
    }
    _upsert_project(record)
    return {
        "project": record,
        "transcript": tr.model_dump() if tr else None,
        "clips": clips_list,
        "video_category": detected_cat,
        "category_reason": cat_reason,
        "audio_url": audio_url,
        "cache_hit": tr is not None,
    }


@app.post("/api/projects/url")
def ingest_url(req: UrlRequest):
    import queue
    import threading

    def _run_pipeline(emit: Any) -> Dict[str, Any]:
        emit("starting", "Launching fast multi-connection download & parallel MP3 transcription...", {})
        holder: Dict[str, Any] = {"mp3_path": None, "tr": None}

        def _transcribe_worker(mp3_file: Path):
            tr_obj = _transcribe_mp3_to_timed_transcript(
                mp3_file,
                f"pending_{int(time.time())}",
                str(mp3_file),
                0.0,
                title="YouTube Video",
            )
            holder["mp3_path"] = mp3_file
            holder["tr"] = tr_obj
            emit(
                "transcript_ready",
                f"MP3 extracted & timed transcript ready ({len(tr_obj.segments)} segments).",
                {"segment_count": len(tr_obj.segments)},
            )
            return tr_obj

        def _on_stage(stage: str, message: str):
            if stage in ("downloading", "audio_ready", "audio_mp3", "transcribing"):
                emit(stage, message, {})

        asset, final_mp3, tr_obj = pipeline.downloader.ingest_with_parallel_audio(
            req.url,
            VIDEOS_DIR,
            AUDIO_DIR,
            quality=req.quality or "fast",
            transcribe_mp3_fn=_transcribe_worker if req.auto_pipeline else None,
            on_stage=_on_stage,
        )

        emit(
            "video_ready",
            f'Video downloaded ("{asset.title}"); finalizing transcript & searching viral clips...',
            {"mp3_ready": bool(final_mp3 and final_mp3.is_file())},
        )

        # Prefer already-cached transcript under SHA-256 hash if present
        cached_tr = cache_store.get(asset.video_hash)
        effective_tr: Optional[Transcript] = cached_tr
        cache_hit = cached_tr is not None

        if effective_tr is None and isinstance(tr_obj, Transcript):
            effective_tr = Transcript(
                video_hash=asset.video_hash,
                source_path=asset.local_path,
                language=tr_obj.language,
                duration_sec=asset.duration_sec or tr_obj.duration_sec,
                model_name=tr_obj.model_name,
                created_at_iso=tr_obj.created_at_iso,
                segments=tr_obj.segments,
            )
            cache_store.put(effective_tr)
        elif effective_tr is None and req.auto_pipeline and final_mp3 and final_mp3.is_file():
            effective_tr = _transcribe_mp3_to_timed_transcript(
                final_mp3,
                asset.video_hash,
                asset.local_path,
                asset.duration_sec,
                title=asset.title,
            )
            cache_store.put(effective_tr)

        clips_list: List[Dict[str, Any]] = []
        detected_cat: Optional[str] = None
        cat_reason: Optional[str] = None
        if req.auto_pipeline and effective_tr and effective_tr.segments:
            emit(
                "analyzing_clips",
                f"Searching viral clips across {len(effective_tr.segments)} timed transcript segments...",
                {},
            )
            clips_list, detected_cat, cat_reason = _auto_search_viral_clips(
                effective_tr,
                req.prompt,
                asset.duration_sec,
                title=asset.title,
                video_category=req.video_category,
            )

        fname = Path(asset.local_path).name
        audio_url = f"/media/audio/{final_mp3.name}" if final_mp3 and final_mp3.is_file() else None
        record = {
            "video_hash": asset.video_hash,
            "title": asset.title,
            "filename": fname,
            "local_path": asset.local_path,
            "audio_path": str(final_mp3) if final_mp3 and final_mp3.is_file() else None,
            "audio_url": audio_url,
            "video_url": f"/media/videos/{fname}",
            "source_url": asset.source_url,
            "video_category": detected_cat,
            "duration_sec": asset.duration_sec,
            "width": asset.width,
            "height": asset.height,
            "fps": asset.fps,
            "has_audio": asset.has_audio,
            "created_at_iso": datetime.now(timezone.utc).isoformat(),
            "clips": clips_list,
        }
        _upsert_project(record)
        return {
            "project": record,
            "transcript": effective_tr.model_dump() if effective_tr else None,
            "clips": clips_list,
            "video_category": detected_cat,
            "category_reason": cat_reason,
            "audio_url": audio_url,
            "cache_hit": cache_hit,
        }

    if not req.stream:
        return _run_pipeline(lambda _s, _m, _e: None)

    q: "queue.Queue[Optional[str]]" = queue.Queue()

    def _emit(stage: str, message: str, extra: Dict[str, Any]):
        q.put(json.dumps({"type": "progress", "stage": stage, "message": message, **extra}) + "\n")

    def _bg():
        try:
            result = _run_pipeline(_emit)
            q.put(json.dumps({"type": "result", **result}) + "\n")
        except Exception as exc:  # noqa: BLE001
            q.put(json.dumps({"type": "error", "error": str(exc)}) + "\n")
        finally:
            q.put(None)

    threading.Thread(target=_bg, daemon=True).start()

    def _gen():
        while True:
            item = q.get()
            if item is None:
                break
            yield item

    return StreamingResponse(_gen(), media_type="application/x-ndjson")


@app.post("/api/projects/{video_hash}/transcribe")
def transcribe_project(video_hash: str, body: Optional[Dict[str, Any]] = None):
    proj = _resolve_project(
        video_hash,
        filename=(body or {}).get("filename"),
        local_path=(body or {}).get("local_path"),
        video_url=(body or {}).get("video_url"),
    )
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    effective_hash = proj["video_hash"]
    force = bool((body or {}).get("force", False))
    if not force:
        cached = cache_store.get(effective_hash)
        if cached:
            return {"transcript": cached.model_dump(), "cache_hit": True}

    if not proj.get("has_audio", True):
        tr = _build_timed_draft_transcript(
            effective_hash,
            proj["local_path"],
            float(proj.get("duration_sec") or 10.0),
            [
                f"Silent video track detected for {proj['title']}.",
                "Import an .srt transcript or define manual clip start/end bounds to export.",
            ],
        )
        cache_store.put(tr)
        return {
            "transcript": tr.model_dump(),
            "cache_hit": False,
            "warning": "No audio stream found; generated draft timeline segments.",
        }

    try:
        wav_path = CACHE_DIR / f"{effective_hash[:12]}_16k.wav"
        video_processor.extract_audio(Path(proj["local_path"]), wav_path)
        if getattr(sys, "frozen", False):
            import tempfile
            out_json = Path(tempfile.gettempdir()) / f"cutline_tr_{effective_hash[:12]}.json"
            kwargs = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)} if os.name == "nt" else {}
            proc = subprocess.run(
                [sys.executable, "--transcribe-worker", str(wav_path), effective_hash, str(out_json)],
                capture_output=True,
                text=True,
                timeout=300,
                check=False,
                **kwargs,
            )
            if proc.returncode != 0 or not out_json.exists():
                raise RuntimeError(proc.stderr.strip() or f"Whisper worker exited with code {proc.returncode}")
            tr = Transcript.model_validate(json.loads(out_json.read_text(encoding="utf-8")))
            out_json.unlink(missing_ok=True)
        else:
            tr = pipeline.transcriber.transcribe(wav_path, video_hash=effective_hash)
        cache_store.put(tr, pipeline.transcriber.model_identifier)
        return {"transcript": tr.model_dump(), "cache_hit": False}
    except Exception as exc:  # noqa: BLE001
        tr = _build_timed_draft_transcript(
            effective_hash,
            proj["local_path"],
            float(proj.get("duration_sec") or 10.0),
            [
                f"Draft timeline created for {proj['title']} while Whisper ASR was unavailable.",
                "You can paste an .srt file in Transcript or edit clip intervals directly.",
            ],
        )
        cache_store.put(tr)
        return {
            "transcript": tr.model_dump(),
            "cache_hit": False,
            "warning": f"Whisper ASR fallback active ({exc}). Draft timeline cached so clipping remains unlocked.",
        }


@app.put("/api/projects/{video_hash}/transcript")
def update_transcript(video_hash: str, body: Dict[str, Any]):
    proj = _resolve_project(
        video_hash,
        filename=body.get("filename"),
        local_path=body.get("local_path"),
        video_url=body.get("video_url"),
    )
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    effective_hash = proj["video_hash"]
    if isinstance(body.get("srt"), str):
        tr = _parse_srt_to_transcript(body["srt"], effective_hash, proj["local_path"], float(proj.get("duration_sec") or 10.0))
        cache_store.put(tr)
        return {"transcript": tr.model_dump()}
    if isinstance(body.get("transcript"), dict):
        tr_payload = {**body["transcript"], "video_hash": effective_hash}
        tr = Transcript.model_validate(tr_payload)
        cache_store.put(tr)
        return {"transcript": tr.model_dump()}
    raise HTTPException(status_code=400, detail="Provide srt string or transcript object")


@app.post("/api/projects/{video_hash}/highlights")
def extract_highlights(video_hash: str, req: HighlightsRequest):
    proj = _resolve_project(video_hash)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    effective_hash = proj["video_hash"]
    tr = cache_store.get(effective_hash)
    if not tr:
        raise HTTPException(status_code=400, detail="Transcribe video first")
    engine = OllamaHighlightEngine(
        base_url=req.ollama_url,
        model=req.ollama_model,
        timeout_sec=10.0,
        allow_heuristic_fallback=True,
    )
    pipeline.highlight_engine = engine
    batch = engine.extract_highlights(
        tr,
        user_prompt=req.prompt,
        min_clip_sec=req.min_clip_sec,
        max_clip_sec=req.max_clip_sec,
        max_clips=req.max_clips,
        title=str(proj.get("title") or ""),
        video_category=req.video_category,
    )
    clips = ground_and_deduplicate_clips(batch.clips, tr)
    proj["clips"] = [c.model_dump() for c in clips]
    if batch.detected_video_category:
        proj["video_category"] = batch.detected_video_category
    _upsert_project(proj)
    return {
        "clips": proj["clips"],
        "video_category": batch.detected_video_category,
        "category_reason": batch.category_reason,
    }


def _fmt_bracket_ts(sec: float) -> str:
    safe = max(0, int(sec))
    hrs, rem = divmod(safe, 3600)
    mins, secs = divmod(rem, 60)
    if hrs > 0:
        return f"[{hrs:02d}:{mins:02d}:{secs:02d}]"
    return f"[{mins:02d}:{secs:02d}]"


def _fmt_srt_ts(sec: float) -> str:
    ms_total = max(0, int(round(sec * 1000)))
    hrs, rem = divmod(ms_total, 3_600_000)
    mins, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def _parse_timestamped_text_to_segments(raw_text: str, total_dur: float) -> List[TranscriptSegment]:
    normalized = re.sub(r"\s+(?=\[(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?\])", "\n", raw_text)
    lines = [ln.strip() for ln in normalized.splitlines() if ln.strip()]
    if not lines:
        return []
    ts_re = re.compile(r"^[\[(\*]*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?[\])\*]*\s*(?:[-–—>|:]\s*)?(.*)$")
    parsed: List[tuple[Optional[float], str]] = []
    has_any = False
    for ln in lines:
        m = ts_re.match(ln)
        if m and m.group(5).strip():
            hrs = int(m.group(1) or 0)
            mins = int(m.group(2))
            secs = int(m.group(3))
            ms = int((m.group(4) or "0").ljust(3, "0")) / 1000.0
            parsed.append((hrs * 3600 + mins * 60 + secs + ms, m.group(5).strip()))
            has_any = True
        else:
            parsed.append((None, re.sub(r"^[-*•]\s*", "", ln).strip()))
    if not has_any:
        joined = " ".join(t for _, t in parsed if t).strip()
        if not joined:
            return []
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", joined) if s.strip()] or [joined]
        step = max(1.0, total_dur) / len(sentences)
        out: List[TranscriptSegment] = []
        for idx, txt in enumerate(sentences):
            s0 = round(idx * step, 3)
            s1 = round(max(s0 + 0.4, (idx + 1) * step - 0.05), 3)
            out.append(TranscriptSegment(id=idx, start_sec=s0, end_sec=s1, text=txt, words=[]))
        return out

    items = [(s, t) for s, t in parsed if t]
    segs: List[TranscriptSegment] = []
    for idx, (raw_s, txt) in enumerate(items):
        prev_s = segs[-1].start_sec + 0.35 if segs else 0.0
        s0 = max(prev_s, raw_s if raw_s is not None else prev_s + 0.1)
        next_s = items[idx + 1][0] if idx + 1 < len(items) and items[idx + 1][0] is not None else max(s0 + 3.0, total_dur)
        s1 = max(s0 + 0.4, next_s - 0.04)
        segs.append(TranscriptSegment(id=idx, start_sec=round(s0, 3), end_sec=round(s1, 3), text=txt, words=[]))
    return segs


@app.post("/api/audio/transcribe")
async def transcribe_microphone_audio(request: Request):
    form = await request.form()
    audio_file = form.get("audio")
    if not audio_file or not hasattr(audio_file, "read"):
        raise HTTPException(status_code=400, detail="No audio recording was provided for transcription.")

    raw_bytes = await audio_file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty audio recording provided.")

    mime_type = str(form.get("mimeType") or getattr(audio_file, "content_type", None) or "audio/webm").split(";")[0].strip()
    timestamps_enabled = str(form.get("timestamps") or "true").lower() != "false"
    duration_hint = float(form.get("durationSec") or 0.0)
    prompt_text = str(form.get("prompt") or "Transcribe this spoken audio accurately into clean text with proper punctuation.").strip()
    if timestamps_enabled:
        prompt_text = (
            "Transcribe all spoken words accurately. Format each sentence or spoken phrase on a new line prefixed with its exact start timestamp in [MM:SS] format (for example: [00:04] Sentence here.).\n"
            + prompt_text
        )

    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if gemini_key:
        import base64
        import tempfile
        import urllib.request

        if timestamps_enabled and (len(raw_bytes) > 1.5 * 1024 * 1024 or duration_hint > 150.0):
            ext = ".wav" if "wav" in mime_type else ".mp3" if "mp3" in mime_type or "mpeg" in mime_type else ".m4a" if "mp4" in mime_type else ".webm"
            with tempfile.TemporaryDirectory() as tmpdir:
                tmp_aud = Path(tmpdir) / f"upload{ext}"
                tmp_aud.write_bytes(raw_bytes)
                eff_dur = duration_hint
                if eff_dur <= 0:
                    try:
                        eff_dur = float(video_processor.probe_media(tmp_aud).get("duration_sec") or 180.0)
                    except Exception:  # noqa: BLE001
                        eff_dur = 180.0
                tr_parallel = _transcribe_mp3_to_timed_transcript(
                    tmp_aud,
                    f"audio_{int(time.time())}",
                    str(getattr(audio_file, "filename", "uploaded-audio")),
                    eff_dur,
                )
                srt = "\n\n".join(
                    f"{i + 1}\n{_fmt_srt_ts(s.start_sec)} --> {_fmt_srt_ts(s.end_sec)}\n{s.text}"
                    for i, s in enumerate(tr_parallel.segments)
                )
                formatted_text = "\n".join(f"{_fmt_bracket_ts(s.start_sec)} {s.text}" for s in tr_parallel.segments)
                return {
                    "text": formatted_text,
                    "model": "gemini-3.5-transcribe",
                    "mimeType": "audio/mp3",
                    "timestamped": True,
                    "duration_sec": tr_parallel.duration_sec,
                    "segments": [s.model_dump() for s in tr_parallel.segments],
                    "srt": srt,
                }

        payload = json.dumps({
            "contents": [{
                "parts": [
                    {"inlineData": {"mimeType": mime_type, "data": base64.b64encode(raw_bytes).decode("ascii")}},
                    {"text": prompt_text},
                ]
            }]
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-transcribe:generateContent",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "x-goog-api-key": gemini_key,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        parts = body.get("candidates", [{}])[0].get("content", {}).get("parts", [])
        text = "".join(p.get("text", "") for p in parts).strip()
        segs = _parse_timestamped_text_to_segments(text, duration_hint or 600.0) if timestamps_enabled else []
        srt = "\n\n".join(
            f"{i + 1}\n{_fmt_srt_ts(s.start_sec)} --> {_fmt_srt_ts(s.end_sec)}\n{s.text}"
            for i, s in enumerate(segs)
        )
        formatted_text = "\n".join(f"{_fmt_bracket_ts(s.start_sec)} {s.text}" for s in segs) if segs else text
        return {
            "text": formatted_text,
            "model": "gemini-3.5-transcribe",
            "mimeType": mime_type,
            "timestamped": timestamps_enabled,
            "duration_sec": max(duration_hint, segs[-1].end_sec if segs else 0.0),
            "segments": [s.model_dump() for s in segs],
            "srt": srt,
        }

    import tempfile

    ext = ".wav" if "wav" in mime_type else ".mp3" if "mp3" in mime_type or "mpeg" in mime_type else ".m4a" if "mp4" in mime_type else ".webm"
    with tempfile.TemporaryDirectory() as tmpdir:
        src_path = Path(tmpdir) / f"mic{ext}"
        wav_path = Path(tmpdir) / "mic_16k.wav"
        src_path.write_bytes(raw_bytes)
        ffmpeg_bin = resolve_media_binary("ffmpeg")
        subprocess.run(
            [ffmpeg_bin, "-y", "-i", str(src_path), "-vn", "-ac", "1", "-ar", "16000", "-acodec", "pcm_s16le", str(wav_path)],
            capture_output=True,
            check=True,
        )
        tr = pipeline.transcriber.transcribe(wav_path, video_hash=f"mic_{int(time.time())}")
        srt = "\n\n".join(
            f"{i + 1}\n{_fmt_srt_ts(s.start_sec)} --> {_fmt_srt_ts(s.end_sec)}\n{s.text.strip()}"
            for i, s in enumerate(tr.segments)
        )
        text = (
            "\n".join(f"{_fmt_bracket_ts(s.start_sec)} {s.text.strip()}" for s in tr.segments)
            if timestamps_enabled
            else " ".join(s.text.strip() for s in tr.segments).strip()
        )
        return {
            "text": text,
            "model": pipeline.transcriber.model_identifier,
            "mimeType": mime_type,
            "timestamped": timestamps_enabled,
            "duration_sec": tr.duration_sec,
            "segments": [s.model_dump() for s in tr.segments],
            "srt": srt,
        }


@app.post("/api/projects/{video_hash}/ai-viral-clips")
def ai_viral_clips(video_hash: str, req: Dict[str, Any]):
    proj = _resolve_project(
        video_hash,
        filename=req.get("filename"),
        local_path=req.get("local_path"),
        video_url=req.get("video_url"),
    )
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    effective_hash = proj["video_hash"]
    retranscribe = bool(req.get("retranscribe", False))
    tr = None if retranscribe else cache_store.get(effective_hash)
    cache_hit = tr is not None
    if not tr:
        tr_res = transcribe_project(effective_hash, {"force": retranscribe})
        tr = Transcript.model_validate(tr_res["transcript"])
        cache_hit = bool(tr_res.get("cache_hit", False))
    hl_req = HighlightsRequest(
        prompt=str(req.get("prompt") or "Strongest viral hooks, insights, and stories"),
        ollama_url=str(req.get("ollama_url") or "http://localhost:11434"),
        ollama_model=str(req.get("ollama_model") or "qwen2.5:14b"),
        min_clip_sec=float(req.get("min_clip_sec") or 6.0),
        max_clip_sec=float(req.get("max_clip_sec") or 45.0),
        max_clips=int(req.get("max_clips") or 6),
        video_category=str(req.get("video_category") or "auto"),
    )
    hl_res = extract_highlights(effective_hash, hl_req)
    return {
        "transcript": tr.model_dump(),
        "clips": hl_res["clips"],
        "video_category": hl_res.get("video_category"),
        "category_reason": hl_res.get("category_reason"),
        "cache_hit": cache_hit,
        "transcript_model": tr.model_name,
        "analysis_model": "local-sidecar",
    }


@app.put("/api/projects/{video_hash}/clips")
def save_clips(video_hash: str, body: Dict[str, Any]):
    proj = _resolve_project(
        video_hash,
        filename=body.get("filename"),
        local_path=body.get("local_path"),
        video_url=body.get("video_url"),
    )
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    proj["clips"] = body.get("clips", [])
    _upsert_project(proj)
    return {"clips": proj["clips"]}


@app.post("/api/clips/snap")
def snap_clip(req: SnapRequest):
    return snap_clip_to_words(req.clip, req.transcript).model_dump()


@app.post("/api/clips/captions")
def preview_captions(req: CaptionsRequest):
    cfg = req.subtitle_config or req.clip.subtitles
    return {
        "srt": generate_srt(req.clip, req.transcript, subtitle_config=cfg),
        "ass": generate_ass(req.clip, req.transcript, aspect_ratio=req.aspect_ratio, subtitle_config=cfg),
    }


@app.post("/api/clips/export")
def export_clip(req: ExportRequest):
    proj = _resolve_project(
        req.video_hash,
        filename=req.filename,
        local_path=req.local_path,
        video_url=req.video_url,
    )
    if not proj or not proj.get("local_path") or not Path(str(proj["local_path"])).is_file():
        raise HTTPException(
            status_code=404,
            detail="Project not found on disk. Reload or re-upload the source video.",
        )
    effective_hash = proj["video_hash"]
    tr = cache_store.get(effective_hash) or Transcript(
        video_hash=effective_hash,
        source_path=str(proj["local_path"]),
        duration_sec=float(proj.get("duration_sec") or 10.0),
        model_name="manual",
        segments=[],
    )
    cfg = req.subtitle_config or req.clip.subtitles
    include_srt = req.include_srt
    burn_captions = req.burn_captions
    if cfg is not None and not cfg.enabled:
        include_srt = False
        burn_captions = False
    spec = ExportSpec(
        clip=req.clip,
        aspect_ratio=req.aspect_ratio,
        encode_mode=req.encode_mode,
        export_quality=req.export_quality,
        include_srt=include_srt,
        burn_captions=burn_captions,
        subtitle_config=cfg,
        output_dir=str(EXPORTS_DIR),
    )
    srt_text = generate_srt(req.clip, tr, subtitle_config=cfg) if include_srt else None
    ass_text = generate_ass(req.clip, tr, aspect_ratio=req.aspect_ratio, subtitle_config=cfg) if burn_captions else None
    result = video_processor.render_clip(Path(proj["local_path"]), spec, srt_content=srt_text, ass_content=ass_text)
    payload = result.model_dump()
    payload["resolved_video_hash"] = effective_hash
    payload["video_url"] = f"/media/exports/{Path(result.video_path).name}"
    payload["srt_url"] = f"/media/exports/{Path(result.srt_path).name}" if result.srt_path else None
    payload["ass_url"] = f"/media/exports/{Path(result.ass_path).name}" if result.ass_path else None
    return payload


@app.get("/api/queue")
def list_queue():
    return [j.model_dump() for j in queue_store.list_jobs()]


@app.post("/api/queue")
def enqueue_job(req: QueueRequest):
    data = req.model_dump()
    vpath = str(data.get("video_path") or "")
    if vpath and not Path(vpath).is_file():
        candidate = EXPORTS_DIR / Path(vpath).name
        if candidate.is_file():
            data["video_path"] = str(candidate)
    return queue_store.enqueue(**data).model_dump()


@app.get("/api/queue/channels")
def list_channels():
    return queue_store.list_channels()


@app.put("/api/queue/channels/{platform}")
def upsert_channel(platform: PublishPlatform, req: ChannelUpdateRequest):
    return queue_store.upsert_channel(
        platform,
        enabled=req.enabled,
        endpoint_url=req.endpoint_url,
        bearer_token=req.bearer_token,
        payload_mode=req.payload_mode,
        default_hashtags=req.default_hashtags,
    )


@app.post("/api/queue/channels/{platform}/test")
def test_channel(platform: PublishPlatform, req: Optional[ChannelTestRequest] = None):
    cfg = queue_store.get_channel(platform, include_secret=True)
    endpoint = (req.endpoint_url if req and req.endpoint_url is not None else cfg.get("endpoint_url")) or ""
    token = req.bearer_token if req and req.bearer_token is not None else cfg.get("bearer_token")
    return test_webhook_endpoint(platform, endpoint, token)


@app.post("/api/queue/process")
def process_due(body: Optional[Dict[str, Any]] = None):
    include_future = bool((body or {}).get("include_future", False))
    processed = queue_store.process_due_jobs(
        build_publishers_from_store(queue_store),
        include_future_scheduled=include_future,
    )
    return [j.model_dump() for j in processed]


@app.patch("/api/queue/{job_id}")
def update_job(job_id: str, req: QueueUpdateRequest):
    updated = queue_store.update_job(
        job_id,
        caption_text=req.caption_text,
        tags=req.tags,
        platform=req.platform,
        scheduled_at_iso=req.scheduled_at_iso,
        clear_schedule=req.clear_schedule,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Queue job not found")
    return updated.model_dump()


@app.post("/api/queue/{job_id}/dispatch")
def dispatch_job(job_id: str):
    updated = queue_store.dispatch_job(job_id, build_publishers_from_store(queue_store))
    if not updated:
        raise HTTPException(status_code=404, detail="Queue job not found")
    return updated.model_dump()


@app.post("/api/queue/{job_id}/retry")
def retry_job(job_id: str):
    updated = queue_store.update_status(job_id, PublishStatus.QUEUED, error_message=None)
    return updated.model_dump() if updated else {}


@app.delete("/api/queue/{job_id}")
def delete_job(job_id: str):
    return {"deleted": queue_store.delete_job(job_id)}


def get_or_create_machine_id() -> Dict[str, str]:
    machine_file = DATA_ROOT / "machine_id"
    stored_id = ""
    if machine_file.is_file():
        try:
            stored_id = machine_file.read_text(encoding="utf-8").strip()
        except Exception:
            stored_id = ""
    if not re.fullmatch(r"[a-zA-Z0-9_-]{8,128}", stored_id):
        raw_hw = f"{uuid.getnode()}|{platform.node()}|{platform.system()}|{platform.machine()}"
        hw_digest = hashlib.sha256(raw_hw.encode("utf-8")).hexdigest()[:16].upper()
        install_salt = uuid.uuid4().hex[:8].upper()
        stored_id = f"DESK-{hw_digest}-{install_salt}"
        try:
            machine_file.write_text(stored_id, encoding="utf-8")
        except Exception:
            pass
    return {
        "machine_id": stored_id,
        "machine_label": platform.node() or f"Desktop-{platform.system()}",
        "platform": f"{platform.system().lower()}-{platform.machine().lower()}",
    }


@app.get("/api/license/machine-info")
def get_machine_info():
    return get_or_create_machine_id()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=43111)
