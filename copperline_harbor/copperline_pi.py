"""Harbor agent adapter: Harbor's own Pi agent + the Copperline router plugin.

    harbor run -a copperline_harbor.copperline_pi:CopperlinePi -m copperline/auto ...

Subclasses harbor.agents.installed.pi.Pi (Harbor 0.28.0) and changes only two things:
  * install(): after Harbor installs Pi, upload the plugin to /tmp/copperline in the task container;
  * build_cli_flags(): add `--extension /tmp/copperline/src/index.ts` to Harbor's own pi command.
Traces go next to Pi's sessions in Harbor's agent log dir (<trial>/agent/pi/copperline/), so Harbor
collects them with the run. With COPPERLINE_MOCK=1 the scripted mock provider is installed and started
in the container (smoke test only; no credentials needed).
"""
from __future__ import annotations

import os
import shlex
from pathlib import Path

from harbor.agents.installed.pi import Pi
from harbor.environments.base import BaseEnvironment

REPO = Path(__file__).resolve().parent.parent
REMOTE = "/tmp/copperline"
UPLOAD = ["src", "policy", "weights", "node_modules", "package.json", "test/e2e"]
# Provider keys the router may need for models OTHER than the one Harbor resolved. They are read from the
# host environment at exec time and handed only to the `pi` process, never through `--ae`, because Harbor
# writes `--ae` values in plain text into config.json and result.json of every trial.
KEY_NAMES = ["GEMINI_API_KEY", "NVIDIA_API_KEY", "THROTTLE_GOOGLE_RPM", "THROTTLE_GOOGLE_TPM"]  # only what these runs use: an agent can print its own environment, and one did

# Free tiers answer 429 when calls come faster than the per-minute limit (Gemini 3.5 Flash-Lite: 15/min). Pi's own
# agent-level retry waits and tries again; the defaults (3 tries, 2 s base) are too short for a 41 s retry-after,
# so give it longer waits. Google also answers 503 'high demand' for minutes at a time; 12 short retries ended
# two of A's first-trial runs early (see scripts/classify-runs.py), so the patience is raised for later runs. Same settings for A, B and Best.
PI_SETTINGS = '{"retry":{"enabled":true,"maxRetries":40,"baseDelayMs":15000,"maxAgentDelayMs":120000}}'


async def write_retry_settings(agent, environment) -> None:
    await agent.exec_as_agent(
        environment,
        command=f"mkdir -p /tmp/harbor-pi-agent && printf '%s' '{PI_SETTINGS}' > /tmp/harbor-pi-agent/settings.json",
    )


class CopperlinePi(Pi):
    @staticmethod
    def name() -> str:  # keep Harbor's own name so trajectories parse the same way
        return Pi.name()

    async def install(self, environment: BaseEnvironment) -> None:
        await super().install(environment)
        await write_retry_settings(self, environment)
        await self.exec_as_root(environment, command=f"mkdir -p {REMOTE}/test && chmod 777 {REMOTE} {REMOTE}/test")
        for part in UPLOAD:
            src = REPO / part
            dst = f"{REMOTE}/{part}"
            if src.is_dir():
                await environment.upload_dir(src, dst)
            else:
                await environment.upload_file(src, dst)
        await self.exec_as_root(environment, command=f"chmod -R a+rX {REMOTE}")
        if os.environ.get("COPPERLINE_MOCK") == "1":
            await self.exec_as_agent(
                environment,
                command=(
                    "mkdir -p ~/.pi/agent && "
                    f"cp {REMOTE}/test/e2e/models.mock.json ~/.pi/agent/models.json && "
                    ". ~/.nvm/nvm.sh && "
                    f"(MOCK_LOG=/logs/agent/mock-requests.jsonl IDLE_S=0 setsid nohup node {REMOTE}/test/e2e/mock-provider.mjs "
                    ">/logs/agent/mock.log 2>&1 &) && sleep 1"
                ),
            )

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        if "pi --print" in command:
            env = dict(env or {})
            for k in KEY_NAMES:
                if os.environ.get(k) and k not in env:
                    env[k] = os.environ[k]
            # Free-tier quota is per Google project. Config A uses GEMINI_API_KEY; Best uses a key from a second
            # project (GEMINI_API_KEY_BEST) so the two runs do not share one quota.
            best_var = os.environ.get("COPPERLINE_GEMINI_KEY_VAR", "GEMINI_API_KEY_BEST")  # which project this stream uses
            if os.environ.get(best_var):
                env["GEMINI_API_KEY"] = os.environ[best_var]
        return await super().exec_as_agent(environment, command=command, env=env, cwd=cwd, timeout_sec=timeout_sec)

    def build_cli_flags(self) -> str:
        flags = super().build_cli_flags()
        ext = f"--extension {shlex.quote(REMOTE + '/src/index.ts')}"
        return f"{flags} {ext}".strip()


class PlainPi(Pi):
    """Configurations A and B: Harbor's own Pi, pinned to one model, no plugin. Only difference from
    harbor's `pi` agent: provider keys are read from the host environment at exec time (never `--ae`)."""

    @staticmethod
    def name() -> str:
        return Pi.name()

    async def install(self, environment: BaseEnvironment) -> None:
        await super().install(environment)
        await write_retry_settings(self, environment)
        await self.exec_as_root(environment, command=f"mkdir -p {REMOTE} && chmod 777 {REMOTE}")
        await environment.upload_dir(REPO / "src", f"{REMOTE}/src")
        await self.exec_as_root(environment, command=f"chmod -R a+rX {REMOTE}")

    def build_cli_flags(self) -> str:
        flags = super().build_cli_flags()
        return f"{flags} --extension {shlex.quote(REMOTE + '/src/throttle-ext.ts')}".strip()

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        if "pi --print" in command:
            env = dict(env or {})
            for k in KEY_NAMES:
                if os.environ.get(k) and k not in env:
                    env[k] = os.environ[k]
            key_var = os.environ.get("COPPERLINE_GEMINI_KEY_VAR")  # which Google project this stream uses
            if key_var and os.environ.get(key_var):
                env["GEMINI_API_KEY"] = os.environ[key_var]
        return await super().exec_as_agent(environment, command=command, env=env, cwd=cwd, timeout_sec=timeout_sec)
