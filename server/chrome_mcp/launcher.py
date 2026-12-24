import hashlib
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
import nanoid
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.server import create_proxy
from chrome_mcp.daemon import HOME, PORT, healthy, port_open
SERVER_DIR = str(Path(__file__).resolve().parent.parent)


def start_daemon():
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(HOME / "daemon.log", "ab") as log:
        subprocess.Popen([sys.executable, "-m", "chrome_mcp", "serve"], cwd=SERVER_DIR, env={**os.environ, "PYTHONPATH": SERVER_DIR}, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True, creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))


def keep_daemon_alive():
    while True:
        time.sleep(5)
        if not healthy() and not port_open():
            start_daemon()


def run():
    if not healthy():
        if port_open():
            sys.exit(f"Port {PORT} is used by another program, set CHROME_MCP_PORT to a free port (and the same port in the extension popup)")
        start_daemon()
        deadline = time.monotonic() + 10
        while not healthy():
            if time.monotonic() > deadline:
                sys.exit(f"Chrome MCP daemon did not start on port {PORT} within 10s, see {HOME / 'daemon.log'}")
            time.sleep(0.2)
    parent = subprocess.run(["ps", "-o", "comm=", "-p", str(os.getppid())], capture_output=True, text=True).stdout.strip().lower() if os.name != "nt" else ""
    # Tab group title in Chrome; install sets CHROME_MCP_NAME, otherwise guess from the agent process that spawned us
    name = os.environ.get("CHROME_MCP_NAME") or next((label for key, label in (("claude", "Claude Code"), ("codex", "Codex"), ("cursor", "Cursor"), ("windsurf", "Windsurf"), ("gemini", "Gemini")) if key in parent), "Agent")
    threading.Thread(target=keep_daemon_alive, daemon=True).start()
    # Agents restart their MCP servers on compaction or resume, so key the session on the agent's own conversation id to keep its tabs and group.
    # Each agent's variable is read only for that agent, since a child agent inherits its parent's environment.
    conversation = os.environ.get({"Claude Code": "CLAUDE_CODE_SESSION_ID", "Codex": "CODEX_THREAD_ID", "Antigravity": "ANTIGRAVITY_CONVERSATION_ID"}.get(name, ""))
    session = hashlib.sha256(f"{name}\n{conversation}".encode()).hexdigest()[:20] if conversation else nanoid.generate(size=20)
    # The proxy may open a fresh backend MCP session per request, so the header is the stable identity.
    transport = StreamableHttpTransport(f"http://127.0.0.1:{PORT}/mcp", headers={"X-Chrome-MCP-Session": session, "X-Chrome-MCP-Name": name})
    create_proxy(transport, name="Chrome Browser MCP").run(transport="stdio", show_banner=False)
