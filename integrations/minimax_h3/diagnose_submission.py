"""Inspect task submission and bridge lookup without starting GPU generation."""
import json
import re
import uuid
import urllib.request

BASE = "http://127.0.0.1:7861"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def read(path):
    with opener.open(BASE + path, timeout=15) as response:
        return json.load(response)


config = read("/config")
api = config.get("api_prefix", "/gradio_api")
info = read(api + "/info")
dependency = next(item for item in config["dependencies"] if item["api_name"] == "add_task_to_queue")
components = {item["id"]: item for item in config["components"]}
parameters = iter(info["named_endpoints"]["/add_task_to_queue"]["parameters"])
data = []
overrides = {"text_z": "生成一个女孩", "width": 960, "height": 544, "model_type": "文图生视频", "movie": False, "facerefine": False, "lora_face": False, "long_audio": False, "upscale": False, "up_s": False, "chunks": 1}
for component_id in dependency["inputs"]:
    if components[component_id]["type"] == "state":
        data.append(None)
    else:
        parameter = next(parameters)
        data.append(overrides.get(parameter["parameter_name"], parameter.get("parameter_default")))
session = "aidirector-diagnostic-" + uuid.uuid4().hex
request = urllib.request.Request(BASE + api + "/queue/join", data=json.dumps({"data": data, "session_hash": session, "fn_index": dependency["id"]}).encode(), headers={"Content-Type": "application/json"})
with opener.open(request, timeout=30) as response:
    event_id = json.load(response)["event_id"]
with opener.open(BASE + api + "/queue/data?session_hash=" + session, timeout=30) as response:
    for line in response:
        if not line.startswith(b"data:"):
            continue
        message = json.loads(line[5:])
        if message.get("event_id") != event_id or message.get("msg") != "process_completed":
            continue
        assert message.get("success") is True, message
        print(json.dumps(message, ensure_ascii=True), flush=True)
        values = message.get("output", {}).get("data", [])
        for component_id, value in zip(dependency["outputs"], values):
            if components[component_id]["type"] != "textbox":
                continue
            summary = value.get("value", "") if isinstance(value, dict) else value
            print("SUMMARY:", json.dumps(summary, ensure_ascii=True), flush=True)
            tokens = [token for token in re.split("[^a-fA-F0-9-]", summary) if 8 <= len(token) <= 36 and re.search("[a-fA-F0-9]", token)]
            for token in tokens:
                task = read("/aidirector/v1/tasks/" + token)
                assert task["status"] == "queued", task
                print("LOOKUP:", token, json.dumps(task, ensure_ascii=True), flush=True)
            if tokens:
                print("Verified live HTTP submission and immediate task lookup; GPU generation was not started.", flush=True)
                break
        break
