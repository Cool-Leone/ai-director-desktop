"""Keep MiniMax-H3 worker results readable by task ID across Gradio sessions."""
from contextlib import contextmanager
from functools import wraps
from pathlib import Path
import inspect
import re
import time


def video_paths(value):
    paths = []
    if isinstance(value, (str, Path)):
        text = str(value)
        if Path(text).suffix.lower() in (".mp4", ".webm", ".mov", ".mkv"):
            paths.append(text)
    elif isinstance(value, dict):
        for item in value.values():
            paths.extend(video_paths(item))
    elif isinstance(value, (list, tuple)):
        for item in value:
            paths.extend(video_paths(item))
    return list(dict.fromkeys(paths))


class ResultQueue:
    """Manager proxies make this queue safe to pass to spawned workers."""
    def __init__(self, inner, records, lock):
        self.inner, self.records, self.lock = inner, records, lock

    def record(self, message):
        if not isinstance(message, dict) or not message.get("task_id"):
            return
        task_id = str(message["task_id"])
        kind = message.get("type")
        with self.lock:
            entry = dict(self.records.get(task_id, {}))
            if entry.get("status") in ("complete", "error"):
                return
            entry.update(task_id=task_id, updated_at=time.time())
            if kind in ("complete", "error"):
                entry["status"] = kind
                entry["message"] = str(message.get("message", ""))[-2000:]
                prior = entry.pop("prior_paths", [])
                entry["paths"] = [p for p in video_paths(message) if p not in prior]
            else:
                entry["status"] = "running"
            self.records[task_id] = entry

    def put(self, message, *args, **kwargs):
        self.record(message)
        return self.inner.put(message, *args, **kwargs)

    def put_nowait(self, message):
        return self.put(message, block=False)

    def get(self, *args, **kwargs):
        message = self.inner.get(*args, **kwargs)
        self.record(message)
        return message

    def get_nowait(self):
        return self.get(block=False)

    def empty(self):
        return self.inner.empty()

    def qsize(self):
        return self.inner.qsize()


def record_submission(records, lock, task):
    with lock:
        # Bound memory without discarding tasks that are still running.
        terminal = sorted((key for key, value in records.items() if value.get("status") in ("complete", "error")), key=lambda key: records[key].get("updated_at", 0))
        for key in terminal[:max(0, len(records) - 999)]:
            records.pop(key, None)
        entry = {
            "task_id": task["id"], "status": "queued", "updated_at": time.time(),
            "paths": [], "prior_paths": video_paths(task.get("history_list_snapshot", [])),
        }
        # A fast worker can publish its result before the submission callback returns.
        existing = dict(records.get(task["id"], {}))
        if existing:
            entry.update(existing)
            if existing.get("status") in ("complete", "error"):
                entry["paths"] = [p for p in existing.get("paths", []) if p not in entry.pop("prior_paths", [])]
        records[task["id"]] = entry


@contextmanager
def results_bridge(inner_queue, manager):
    import gradio as gr
    from fastapi import HTTPException
    from starlette.responses import FileResponse

    records, lock = manager.dict(), manager.RLock()
    result_queue = ResultQueue(inner_queue, records, lock)
    original_trigger = gr.blocks.BlocksConfig.set_event_trigger
    original_create = gr.routes.App.create_app

    def set_trigger(blocks, *args, **kwargs):
        # Wrap the registered callback after other UI extensions finish adding
        # their inputs. Their trigger wrappers may hide fn inside *args.
        registered, index = original_trigger(blocks, *args, **kwargs)
        fn = registered.fn
        if getattr(fn, "__name__", "") == "add_task_to_queue":
            @wraps(fn)
            def submit(*values, **options):
                result = fn(*values, **options)
                if result and result[0]:
                    record_submission(records, lock, result[0][-1])
                return result
            submit.__signature__ = inspect.signature(fn)
            registered.fn = submit
        return registered, index

    def find_task(prefix):
        if not re.fullmatch(r"[a-fA-F0-9-]{8,36}", prefix):
            raise HTTPException(400, "Invalid task ID")
        matches = [dict(value) for key, value in records.items() if key.startswith(prefix)]
        if not matches:
            raise HTTPException(404, "Task not found")
        if len(matches) != 1:
            raise HTTPException(409, "Task prefix is ambiguous")
        return matches[0]

    def create_app(*args, **kwargs):
        app = original_create(*args, **kwargs)
        # Gradio 5 defines login_check inside create_app; reuse the config route's
        # dependencies so these routes follow the installed version's authentication.
        config_route = next(route for route in app.routes if getattr(route, "path", "") == "/config")
        dependencies = list(config_route.dependencies)

        @app.get("/aidirector/v1/health", dependencies=dependencies)
        def health():
            return {"protocol": "minimax-h3-results-v1"}

        @app.get("/aidirector/v1/tasks/{prefix}", dependencies=dependencies)
        def status(prefix: str):
            task = find_task(prefix)
            paths = task.get("paths", [])
            return {
                "taskId": task["task_id"], "status": task["status"], "message": task.get("message", ""),
                "videos": [f"/aidirector/v1/tasks/{task['task_id']}/videos/{index}" for index in range(len(paths))],
            }

        @app.get("/aidirector/v1/tasks/{prefix}/videos/{index}", dependencies=dependencies)
        def video(prefix: str, index: int):
            paths = find_task(prefix).get("paths", [])
            if index < 0 or index >= len(paths):
                raise HTTPException(404, "Video not found")
            path = Path(paths[index])
            if not path.is_file():
                raise HTTPException(404, "Generated video no longer exists")
            return FileResponse(path, media_type="video/webm" if path.suffix.lower() == ".webm" else "video/mp4")

        return app

    gr.blocks.BlocksConfig.set_event_trigger = set_trigger
    gr.routes.App.create_app = staticmethod(create_app)
    try:
        yield result_queue
    finally:
        gr.blocks.BlocksConfig.set_event_trigger = original_trigger
        gr.routes.App.create_app = staticmethod(original_create)
