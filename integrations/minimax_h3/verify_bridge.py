"""Check the compiled Gradio wrapper with a simulated worker completion, no GPU work."""
import sys
sys.dont_write_bytecode = True

def complete_worker(result_queue, task_id, video):
    result_queue.put({"task_id": task_id, "type": "complete", "message": "done", "history_list": [video]})

def main():
    import inspect
    import multiprocessing
    import tempfile
    from pathlib import Path
    sys.path.insert(0, str(Path.cwd()))
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import gradio as gr
    import cy_app
    from fastapi.testclient import TestClient
    from aidirector_results import results_bridge
    from ui_customizations import custom_ui
    captured = []
    gr.Blocks.launch = lambda self, *args, **kwargs: captured.append(self)
    with tempfile.TemporaryDirectory(prefix="aidirector-bridge-test-") as temp_dir, multiprocessing.Manager() as manager:
        video_file = Path(temp_dir) / "generated.mp4"
        video_file.write_bytes(b"aidirector bridge download fixture")
        video = str(video_file.resolve())
        with custom_ui(), results_bridge(manager.Queue(), manager) as result_queue:
            cy_app.run_ui(result_queue)
            block = captured[0]
            functions = {fn.fn.__name__: fn for fn in block.fns.values() if fn.fn}
            submit = functions["add_task_to_queue"]
            config = block.get_config_file()
            components = {component["id"]: component for component in config["components"]}
            values = [component.value if isinstance(component, gr.State) else components[component._id]["props"].get("value") for component in submit.inputs]
            names = list(inspect.signature(submit.fn).parameters)
            for name, value in [("text_z", "bridge diagnostic"), ("width", 960), ("height", 544)]:
                values[names.index(name)] = value
            submitted = submit.fn(*values)
            task_id = submitted[0][-1]["id"]
            client = TestClient(gr.routes.App.create_app(block))
            queued = client.get(f"/aidirector/v1/tasks/{task_id[:8]}")
            assert queued.status_code == 200, queued.text
            assert queued.json()["status"] == "queued", queued.json()
            worker = multiprocessing.Process(target=complete_worker, args=(result_queue, task_id, video))
            worker.start()
            worker.join(timeout=30)
            assert worker.exitcode == 0
            # Reproduce the browser consuming an event belonging to the API's session.
            refresh = functions["refresh_ui_and_process_queue"].fn
            refresh([], None, [], {}, {})
            assert result_queue.empty()
            assert client.get("/aidirector/v1/health").json()["protocol"] == "minimax-h3-results-v1"
            for _ in range(2):
                response = client.get(f"/aidirector/v1/tasks/{task_id[:8]}")
                assert response.status_code == 200, response.text
                result = response.json()
                assert result["status"] == "complete", result
                assert len(result["videos"]) == 1, result
                media = client.get(result["videos"][0])
                assert media.status_code == 200
                assert media.content == Path(video).read_bytes()
    print("Verified: submission registration with nine-reference UI, foreign-session consumption, repeatable task lookup, and generated-video download.", flush=True)

if __name__ == "__main__":
    main()
    import os
    os._exit(0)
