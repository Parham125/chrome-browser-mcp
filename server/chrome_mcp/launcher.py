import os
import subprocess
import sys
import time
from pathlib import Path
import nanoid
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.server import create_proxy
from chrome_mcp.daemon import HOME, PORT, healthy, port_open
SERVER_DIR = str(Path(__file__).resolve().parent.parent)


def run():
    if not healthy():
        if port_open():
            sys.exit(f"Port {PORT} is used by another program, set CHROME_MCP_PORT to a free port (and the same port in the extension popup)")
        HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
        with open(HOME / "daemon.log", "ab") as log:
            subprocess.Popen([sys.executable, "-m", "chrome_mcp", "serve"], cwd=SERVER_DIR, env={**os.environ, "PYTHONPATH": SERVER_DIR}, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True, creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
        deadline = time.monotonic() + 10
        while not healthy():
            if time.monotonic() > deadline:
                sys.exit(f"Chrome MCP daemon did not start on port {PORT} within 10s, see {HOME / 'daemon.log'}")
            time.sleep(0.2)
    # One id per launcher process: the proxy may open a fresh backend MCP session per request, so the header is the stable identity.
    transport = StreamableHttpTransport(f"http://127.0.0.1:{PORT}/mcp", headers={"X-Chrome-MCP-Session": nanoid.generate(size=20)})
    create_proxy(transport, name="Chrome Browser MCP").run(transport="stdio", show_banner=False)
