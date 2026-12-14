"""Encore download server.

A small web service for the Encore web app. It uses yt-dlp to download a YouTube video
as M4A music or MP4 video, then hands the file to the phone. It also relays a few
lookups (covers, lyrics, thumbnails) for sites that do not allow browser requests.

Every request except /health needs the key from the ENCORE_KEY environment variable,
sent as the "X-Encore-Key" header (or the "key" query parameter for plain links).
"""

import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

import requests
import yt_dlp
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response

VERSION = "1.1.0"
KEY = os.environ.get("ENCORE_KEY", "")
WORK = Path(os.environ.get("ENCORE_WORK", tempfile.gettempdir())) / "encore-jobs"
WORK.mkdir(parents=True, exist_ok=True)
KEEP_SECONDS = 60 * 60          # finished files are kept for an hour, then removed
MAX_JOBS = 3                    # downloads that may run at the same time

# Optional: YouTube cookies (Netscape format) from the YT_COOKIES variable or a secret file.
# Cloud servers are often asked to "confirm you're not a bot"; signed-in cookies avoid that.
# yt-dlp writes the cookie file back, so a writable copy is used (secret files are read-only).
COOKIES = None
_cookie_text = os.environ.get("YT_COOKIES", "").strip()
for candidate in ("/etc/secrets/cookies.txt", str(Path(__file__).parent / "cookies.txt")):
    if not _cookie_text and os.path.exists(candidate):
        _cookie_text = Path(candidate).read_text(encoding="utf-8", errors="replace").strip()
if _cookie_text:
    COOKIES = str(WORK / "cookies.txt")
    Path(COOKIES).write_text(_cookie_text + "\n", encoding="utf-8")
PROXY = os.environ.get("YT_PROXY") or None

app = FastAPI(title="Encore download server", version=VERSION)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Length", "Content-Disposition", "X-Encore-Name"],
)

ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


def check_key(request: Request):
    if not KEY:
        raise HTTPException(500, "The server has no ENCORE_KEY set.")
    given = request.headers.get("x-encore-key") or request.query_params.get("key") or ""
    if given != KEY:
        raise HTTPException(401, "Wrong server key.")


def video_id(text: str) -> str:
    """Accepts watch, youtu.be, shorts, embed, live and music.youtube.com links, or a bare ID."""
    text = (text or "").strip()
    if ID_RE.match(text):
        return text
    m = re.search(r"(?:v=|youtu\.be/|/shorts/|/embed/|/live/|/v/|/e/)([A-Za-z0-9_-]{11})", text)
    if not m:
        raise HTTPException(400, "This doesn't look like a YouTube link.")
    return m.group(1)


# YouTube answers differently for each app it thinks is asking ("player client").
# From cloud servers some clients are blocked, so they are tried one by one, and the
# first one that works is remembered for the next requests.
# None means yt-dlp's own default choice.
CLIENTS = [None, "tv_simply", "tv", "web_safari", "mweb", "android_vr", "ios", "web_embedded"]
_extra = [c.strip() for c in os.environ.get("YT_CLIENTS", "").split(",") if c.strip()]
if _extra:
    CLIENTS = _extra + [c for c in CLIENTS if c not in _extra]
GOOD_CLIENT = {"name": "unset"}


class Collect:
    """A yt-dlp logger that keeps warnings and errors, so failures can be explained."""

    def __init__(self):
        self.lines = []

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        self.lines.append("WARNING: " + str(msg))

    def error(self, msg):
        self.lines.append(str(msg))


def client_order():
    good = GOOD_CLIENT["name"]
    if good == "unset" or good not in CLIENTS:
        return list(CLIENTS)
    return [good] + [c for c in CLIENTS if c != good]


def client_args(client):
    if not client:
        return {}
    return {"extractor_args": {"youtube": {"player_client": [client]}}}


def with_clients(work):
    """Runs work(extra_options) with each player client until one works."""
    errors = []
    for client in client_order():
        try:
            result = work(client_args(client))
            GOOD_CLIENT["name"] = client
            return result
        except yt_dlp.utils.DownloadCancelled:
            raise
        except Exception as e:  # yt-dlp raises many kinds of errors
            text = str(e)
            errors.append(f"{client or 'default'}: {text}")
            if "Private video" in text or "Video unavailable" in text:
                break
    raise RuntimeError(errors[-1] if len(errors) == 1 else " | ".join(errors))


def ydl_options(extra=None):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 20,
        "retries": 5,
        "fragment_retries": 5,
        "concurrent_fragment_downloads": 4,
        "http_chunk_size": 10 * 1024 * 1024,
        "cachedir": str(WORK / "cache"),
        # YouTube's player code is solved with a JavaScript runtime: Deno in the Docker image,
        # Node on a computer that has it.
        "js_runtimes": {name: {} for name in ("deno", "node") if shutil.which(name)} or {"deno": {}},
    }
    if COOKIES:
        opts["cookiefile"] = COOKIES
    if PROXY:
        opts["proxy"] = PROXY
    if extra:
        opts.update(extra)
    return opts


def extract(vid, extra=None):
    def work(client_opts):
        log = Collect()
        opts = ydl_options({"skip_download": True, "logger": log, "no_warnings": False, **client_opts})
        opts.update(extra or {})
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                data = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)
        except Exception as e:
            hints = [l for l in log.lines if "WARNING" in l][-2:]
            raise RuntimeError(" ".join([str(e)] + hints)) from e
        if not data.get("formats"):
            raise RuntimeError("No formats were returned.")
        return data
    return with_clients(work)


def explain(error: Exception) -> str:
    text = re.sub(r"\x1b\[[0-9;]*m", "", str(error)).replace("ERROR: ", "").strip()
    if "Private video" in text:
        return "This video is private."
    if "Video unavailable" in text:
        return "This video is not available."
    if "Sign in to confirm" in text or "not a bot" in text:
        return ("YouTube asked the server to sign in (bot check). Add your YouTube cookies to the "
                "server (see the setup guide), then try again.")
    return text[:600] or "The download failed."


# ---------------------------------------------------------------- info

@app.get("/health")
def health():
    return {"ok": True, "version": VERSION, "ytdlp": yt_dlp.version.__version__,
            "cookies": bool(COOKIES), "proxy": bool(PROXY), "client": GOOD_CLIENT["name"] or "default"}


@app.get("/diag")
def diag(request: Request, url: str = "dQw4w9WgXcQ"):
    """Tries every player client once and reports which ones work from this server."""
    check_key(request)
    vid = video_id(url)
    report = []
    for client in CLIENTS:
        log = Collect()
        opts = ydl_options({"skip_download": True, "logger": log, "no_warnings": False,
                            **client_args(client)})
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                data = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)
            formats = data.get("formats") or []
            heights = sorted({f.get("height") for f in formats if f.get("height")})
            report.append({"client": client or "default", "ok": bool(formats),
                           "formats": len(formats), "maxHeight": heights[-1] if heights else 0})
        except Exception as e:
            report.append({"client": client or "default", "ok": False,
                           "error": re.sub(r"\x1b\[[0-9;]*m", "", str(e))[:300],
                           "warnings": [l[:300] for l in log.lines if "WARNING" in l][-3:]})
    return {"ytdlp": yt_dlp.version.__version__, "results": report}


@app.get("/info")
def info(request: Request, url: str):
    check_key(request)
    vid = video_id(url)
    try:
        data = extract(vid)
    except Exception as e:  # yt-dlp raises many kinds of errors
        raise HTTPException(502, explain(e))

    formats = data.get("formats") or []
    audio = [f for f in formats if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none")]
    video = [f for f in formats if f.get("vcodec") not in (None, "none") and f.get("height")]
    heights = sorted({int(f["height"]) for f in video if f.get("height")}, reverse=True)
    # Offer the usual steps only; the server picks the best stream at or below the height.
    options = [h for h in (2160, 1440, 1080, 720, 480, 360, 240, 144) if any(x >= h for x in heights)]
    if heights and heights[-1] < 144:
        options.append(heights[-1])
    return {
        "id": vid,
        "title": data.get("title") or "YouTube video",
        "channel": data.get("channel") or data.get("uploader") or "",
        "description": data.get("description") or "",
        "duration": data.get("duration") or 0,
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        "heights": options,
        "hasAudio": bool(audio),
        "formats": f"{len(formats)} formats: {len(audio)} audio, {len(video)} video",
    }


# ---------------------------------------------------------------- download jobs

class Job:
    def __init__(self, vid: str, kind: str, height: int):
        self.id = uuid.uuid4().hex
        self.vid = vid
        self.kind = kind
        self.height = height
        self.state = "waiting"       # waiting, downloading, processing, done, failed, cancelled
        self.progress = 0.0
        self.detail = ""
        self.error = ""
        self.file: Path | None = None
        self.created = time.time()
        self.finished = 0.0
        self.cancel = False
        self.dir = WORK / self.id

    def public(self):
        size = self.file.stat().st_size if self.file and self.file.exists() else 0
        return {"id": self.id, "videoID": self.vid, "kind": self.kind, "state": self.state,
                "progress": round(self.progress, 4), "detail": self.detail, "error": self.error,
                "size": size, "name": self.file.name if self.file else ""}


JOBS: dict[str, Job] = {}
LOCK = threading.Lock()
SLOTS = threading.Semaphore(MAX_JOBS)


def format_for(job: Job) -> dict:
    if job.kind == "audio":
        return {
            # AAC (m4a) plays everywhere on iPhone; other audio is converted to AAC.
            "format": "bestaudio[ext=m4a]/bestaudio/best",
            "postprocessors": [
                {"key": "FFmpegExtractAudio", "preferredcodec": "m4a"},
                {"key": "FFmpegMetadata", "add_metadata": True},
            ],
        }
    h = job.height or 1080
    # H.264 first (every iPhone plays it), then any MP4 video, then whatever exists.
    return {
        "format": (f"bv*[height<={h}][vcodec^=avc1]+ba[ext=m4a]/"
                   f"bv*[height<={h}][ext=mp4]+ba[ext=m4a]/"
                   f"b[height<={h}][ext=mp4]/"
                   f"bv*[height<={h}]+ba/b[height<={h}]/b"),
        "merge_output_format": "mp4",
        "postprocessors": [{"key": "FFmpegMetadata", "add_metadata": True}],
    }


def run_job(job: Job):
    with SLOTS:
        if job.cancel:
            return
        job.state = "downloading"
        job.dir.mkdir(parents=True, exist_ok=True)
        parts = {"count": 0}

        def hook(d):
            if job.cancel:
                raise yt_dlp.utils.DownloadCancelled("Cancelled")
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                done = d.get("downloaded_bytes") or 0
                speed = d.get("speed") or 0
                p = done / total if total else 0
                # Video jobs download two parts (picture, then sound): split the bar between them.
                if job.kind == "video":
                    p = min(parts["count"], 1) * 0.85 + p * (0.85 if parts["count"] == 0 else 0.15)
                job.progress = min(p, 0.99)
                mb = lambda b: f"{b / 1048576:.1f} MB"
                job.detail = f"Server: {mb(done)}" + (f" of {mb(total)}" if total else "") + \
                             (f" · {mb(speed)}/s" if speed else "")
            elif d.get("status") == "finished":
                parts["count"] += 1
                job.detail = "Server: processing…"

        def post_hook(_):
            job.state = "processing"

        def work(client_opts):
            parts["count"] = 0
            opts = ydl_options(format_for(job))
            opts.update(client_opts)
            opts.update({
                "outtmpl": str(job.dir / "%(id)s.%(ext)s"),
                "progress_hooks": [hook],
                "postprocessor_hooks": [post_hook],
            })
            with yt_dlp.YoutubeDL(opts) as ydl:
                code = ydl.download([f"https://www.youtube.com/watch?v={job.vid}"])
            if code:
                raise RuntimeError("yt-dlp could not download this video.")

        try:
            with_clients(work)
            want = ".m4a" if job.kind == "audio" else ".mp4"
            files = sorted(job.dir.glob(f"*{want}"), key=lambda p: p.stat().st_size, reverse=True)
            if not files:
                files = sorted((p for p in job.dir.iterdir() if p.suffix not in (".part", ".ytdl")),
                               key=lambda p: p.stat().st_size, reverse=True)
            if not files:
                raise RuntimeError("yt-dlp finished but no file was made.")
            job.file = files[0]
            job.progress = 1.0
            job.detail = ""
            job.state = "done"
        except Exception as e:
            if job.cancel:
                job.state = "cancelled"
            else:
                job.state = "failed"
                job.error = explain(e)
        finally:
            job.finished = time.time()


def cleanup():
    """Removes jobs and files older than KEEP_SECONDS."""
    while True:
        time.sleep(300)
        now = time.time()
        with LOCK:
            old = [j for j in JOBS.values() if j.finished and now - j.finished > KEEP_SECONDS]
            for j in old:
                JOBS.pop(j.id, None)
        for j in old:
            shutil.rmtree(j.dir, ignore_errors=True)


threading.Thread(target=cleanup, daemon=True).start()


@app.post("/jobs")
async def create_job(request: Request):
    check_key(request)
    body = await request.json()
    vid = video_id(body.get("url", ""))
    kind = "video" if body.get("kind") == "video" else "audio"
    try:
        height = int(body.get("height") or 1080)
    except (TypeError, ValueError):
        height = 1080
    job = Job(vid, kind, height)
    with LOCK:
        JOBS[job.id] = job
    threading.Thread(target=run_job, args=(job,), daemon=True).start()
    return job.public()


@app.get("/jobs/{job_id}")
def get_job(request: Request, job_id: str):
    check_key(request)
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "This download is no longer on the server. Start it again.")
    return job.public()


@app.get("/jobs/{job_id}/file")
def get_file(request: Request, job_id: str):
    check_key(request)
    job = JOBS.get(job_id)
    if not job or job.state != "done" or not job.file or not job.file.exists():
        raise HTTPException(404, "The file is not ready.")
    media = "audio/mp4" if job.kind == "audio" else "video/mp4"
    return FileResponse(job.file, media_type=media, filename=job.file.name,
                        headers={"X-Encore-Name": job.file.name})


@app.delete("/jobs/{job_id}")
def delete_job(request: Request, job_id: str):
    check_key(request)
    job = JOBS.get(job_id)
    if job:
        job.cancel = True
        if job.state in ("done", "failed", "cancelled"):
            with LOCK:
                JOBS.pop(job_id, None)
            shutil.rmtree(job.dir, ignore_errors=True)
    return {"ok": True}


# ---------------------------------------------------------------- relay for lookups

ALLOWED_HOSTS = ("itunes.apple.com", "mzstatic.com", "lrclib.net", "i.ytimg.com", "img.youtube.com")


@app.get("/relay")
def relay(request: Request, u: str):
    """Fetches covers, lyrics and thumbnails for the web app when the site blocks browsers."""
    check_key(request)
    host = (urlparse(u).hostname or "").lower()
    if urlparse(u).scheme != "https" or not any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS):
        raise HTTPException(400, "This address is not allowed.")
    try:
        r = requests.get(u, timeout=20, headers={"User-Agent": f"Encore/{VERSION} (personal media player)"})
    except requests.RequestException as e:
        raise HTTPException(502, str(e))
    return Response(r.content, status_code=r.status_code,
                    media_type=r.headers.get("content-type", "application/octet-stream"),
                    headers={"Cache-Control": "public, max-age=86400"})


@app.exception_handler(HTTPException)
def http_error(_, exc: HTTPException):
    return JSONResponse({"error": exc.detail}, status_code=exc.status_code)
