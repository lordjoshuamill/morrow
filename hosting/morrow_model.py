"""Morrow's own AI model on Modal (modal.com).

One open model on one rented GPU, for one person's mail. Nothing is charged per word or request:
Modal bills the seconds the GPU runs, and the GPU goes to sleep when nobody has asked it anything for
a moment. It speaks the OpenAI chat format, so Morrow only needs its address and a Modal proxy token
(Settings > AI > Online AI > Modal). Requests without a token are turned away before they wake it.

    modal run hosting/morrow_model.py::download    once: saves the model to a Modal volume
    modal deploy hosting/morrow_model.py           puts it online and prints its address
    modal app stop morrow                          takes it down

Built from Modal's own vLLM examples: https://modal.com/docs/examples/vllm_low_latency
"""
import json
import os
import subprocess
import time

import modal

MODEL = "Qwen/Qwen3.6-35B-A3B-FP8"
REVISION = "c653bba46dfa06e9658dcc0b0dc87fe4685f14a2"  # this exact copy, so an update there never surprises Morrow
GPU = "L40S"  # 48 GB, the cheapest GPU that this model fits on
PORT = 8000
MINUTES = 60
CACHE = "/root/.cache/huggingface"

app = modal.App("morrow")
weights = modal.Volume.from_name("morrow-model", create_if_missing=True)
image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("vllm==0.21.0", "transformers==5.8.1", "requests")
    .env({"HF_HUB_CACHE": CACHE, "HF_XET_HIGH_PERFORMANCE": "1", "VLLM_SERVER_DEV_MODE": "1", "VLLM_DO_NOT_TRACK": "1", "VLLM_USE_FLASHINFER_SAMPLER": "0", "TORCH_CPP_LOG_LEVEL": "FATAL"})
)


@app.function(image=image, volumes={CACHE: weights}, timeout=60 * MINUTES, cpu=4, restrict_modal_access=True)
def download():
    from huggingface_hub import snapshot_download

    path = snapshot_download(MODEL, revision=REVISION)
    weights.commit()
    print(path)
    return path


COMMAND = [
    "vllm", "serve", MODEL, "--revision", REVISION, "--served-model-name", MODEL, "--host", "0.0.0.0", "--port", str(PORT),
    # Room for a long email or a question over Morrow's list, and no more: longer needs a bigger GPU.
    "--max-model-len", "32768", "--gpu-memory-utilization", "0.95", "--max-num-seqs", "8",
    # Words only.
    "--limit-mm-per-prompt", json.dumps({"image": 0, "video": 0}),
    # Morrow wants the answer, not the thinking out loud.
    "--reasoning-parser", "qwen3", "--default-chat-template-kwargs", json.dumps({"enable_thinking": False}),
    # No email text in Modal's logs.
    "--disable-uvicorn-access-log", "--uvicorn-log-level", "warning",
    "--enable-sleep-mode",
]


def call(path, body=None, timeout=120):
    import requests

    r = requests.post(f"http://127.0.0.1:{PORT}{path}", json=body, timeout=timeout)
    r.raise_for_status()


@app.server(
    image=image,
    gpu=GPU,
    volumes={CACHE: weights.read_only()},
    port=PORT,
    routing_region="eu-west",
    min_containers=0,
    max_containers=1,
    scaledown_window=1 * MINUTES,  # it wakes up in under a minute, so waiting longer costs more than it saves
    startup_timeout=20 * MINUTES,
    exit_grace_period=5,
    enable_memory_snapshot=True,
    experimental_options={"enable_gpu_snapshot": True},
)
class Model:
    # Runs once. Modal keeps a picture of the memory after it, so later starts skip all of this.
    @modal.enter(snap=True)
    def start(self):
        import requests

        self.vllm = subprocess.Popen(COMMAND, env={**os.environ, "HF_HUB_OFFLINE": "1"})
        deadline = time.time() + 15 * MINUTES
        while time.time() < deadline:
            if self.vllm.poll() is not None:
                raise RuntimeError("vLLM stopped while starting")
            try:
                if requests.get(f"http://127.0.0.1:{PORT}/health", timeout=5).ok:
                    break
            except requests.exceptions.RequestException:
                pass
            time.sleep(2)
        else:
            raise TimeoutError("vLLM took too long to start")
        for _ in range(2):
            call("/v1/chat/completions", {"model": MODEL, "messages": [{"role": "user", "content": "Say hello."}], "max_tokens": 16})
        call("/sleep?level=1")

    @modal.enter(snap=False)
    def wake(self):
        call("/wake_up")

    @modal.exit()
    def stop(self):
        self.vllm.terminate()
