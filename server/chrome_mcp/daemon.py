import asyncio
import base64
import hmac
import json
import logging
import os
import re
import secrets
import socket
import time
import urllib.request
from pathlib import Path
import nanoid
import uvicorn
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.tools.base import ToolResult
from fastmcp.utilities.types import Image
from mcp.types import TextContent
from starlette.applications import Starlette
from starlette.responses import PlainTextResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect
HOME = Path.home() / ".chrome-mcp"
TOKEN_PATH = HOME / "token"
PORT = int(os.environ.get("CHROME_MCP_PORT", "17878"))
IDLE_SECONDS = 30 * 60
NOT_CONNECTED = "Chrome extension not connected. Open the Chrome Browser MCP extension popup and paste the token from `python3.13 -m chrome_mcp token`."
log = logging.getLogger("chrome_mcp")
# Tools whose text carries page-controlled content (titles, DOM text, console, JS results)
UNTRUSTED_TOOLS = {"tabs_context", "tabs_create", "tabs_select", "navigate", "read_page", "find", "get_page_text", "javascript_exec", "read_console_messages", "read_network_requests"}
UNTRUSTED_TAG = re.compile(r"<(/?)(untrusted_page_content)", re.IGNORECASE)


def port_open() -> bool:
    try:
        with socket.create_connection(("127.0.0.1", PORT), timeout=0.5):
            return True
    except OSError:
        return False


def healthy() -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=1) as r:
            return r.read() == b"chrome-mcp"
    except OSError:
        return False


def load_token() -> str:
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        fd = os.open(TOKEN_PATH, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return TOKEN_PATH.read_text().strip()
    token = secrets.token_urlsafe(32)
    with os.fdopen(fd, "w") as f:
        f.write(token + "\n")
    return token


class Bridge:
    def __init__(self):
        self.ws: WebSocket | None = None
        self.pending: dict[str, tuple[asyncio.Future, WebSocket]] = {}
        self.sessions: dict[str, float] = {}
        self.last_activity = self.last_health = time.monotonic()
        self.token = ""

    def health(self, request) -> PlainTextResponse:
        self.last_health = time.monotonic()
        return PlainTextResponse("chrome-mcp")

    def fail_pending(self, ws: WebSocket, message: str):
        for fut, owner in list(self.pending.values()):
            if owner is ws and not fut.done():
                fut.set_exception(ToolError(message))

    async def call(self, session: str, name: str, tool: str, args: dict, timeout: float = 60) -> ToolResult:
        self.last_activity = self.sessions[session] = time.monotonic()
        ws = self.ws
        if ws is None:
            raise ToolError(NOT_CONNECTED)
        rid = nanoid.generate(size=20)
        fut = asyncio.get_running_loop().create_future()
        self.pending[rid] = (fut, ws)
        try:
            await ws.send_text(json.dumps({"type": "call", "id": rid, "session": session, "name": name, "tool": tool, "args": args}))
            msg = await asyncio.wait_for(fut, timeout)
        except TimeoutError:
            raise ToolError(f"Timed out after {timeout:g}s waiting for Chrome to finish {tool}")
        finally:
            self.pending.pop(rid, None)
            self.last_activity = time.monotonic()
        tag = lambda text: f"<untrusted_page_content>\n{UNTRUSTED_TAG.sub(r'&lt;\1\2', text)}\n</untrusted_page_content>"
        # The extension marks page-controlled text (like a dialog message) as untrusted whatever tool returned it
        wrap = lambda text, untrusted=False: tag(text) if tool in UNTRUSTED_TOOLS or untrusted else text
        if not msg.get("ok"):
            error = msg.get("error") or f"{tool} failed in the extension"
            # Thrown JS errors carry page-controlled text; other errors are written by the extension
            raise ToolError(wrap(error) if tool == "javascript_exec" else error)
        return ToolResult(content=[Image(data=base64.b64decode(item["data"]), format=item.get("mimeType", "image/png").split("/")[-1]).to_image_content() if item.get("type") == "image" else TextContent(type="text", text=wrap(str(item.get("text", "")), item.get("untrusted", False))) for item in msg.get("content") or []] or [TextContent(type="text", text="OK")])

    async def endpoint(self, ws: WebSocket):
        if not ws.headers.get("origin", "").startswith("chrome-extension://"):
            log.warning("Rejected /ext connection with origin %r", ws.headers.get("origin"))
            return await ws.close(code=4003)
        await ws.accept()
        try:
            hello = json.loads(await asyncio.wait_for(ws.receive_text(), 5))
        except (TimeoutError, ValueError, WebSocketDisconnect):
            return await ws.close(code=4001)
        if not isinstance(hello, dict) or hello.get("type") != "hello":
            return await ws.close(code=4001)
        if not hmac.compare_digest(str(hello.get("token", "")).encode(), self.token.encode()):
            log.warning("Rejected extension with a bad token")
            return await ws.close(code=4003)
        old, self.ws = self.ws, ws
        if old is not None:
            self.fail_pending(old, "Chrome extension connection was replaced, retry the call")
            await old.close(code=4000)
        await ws.send_text(json.dumps({"type": "welcome", "version": 1}))
        log.info("Extension connected (version %s)", hello.get("version"))
        try:
            while True:
                msg = json.loads(await ws.receive_text())
                if msg.get("type") == "ping":
                    await ws.send_text(json.dumps({"type": "pong"}))
                elif msg.get("type") == "result" and msg.get("id") in self.pending and not self.pending[msg["id"]][0].done():
                    self.pending[msg["id"]][0].set_result(msg)
        except (WebSocketDisconnect, RuntimeError, ValueError, AttributeError) as e:
            log.info("Extension connection ended: %r", e)
        finally:
            if self.ws is ws:
                self.ws = None
                self.fail_pending(ws, "Chrome extension disconnected during the call")

    async def run(self, server: uvicorn.Server):
        serving = asyncio.create_task(server.serve())
        while not serving.done():
            await asyncio.wait([serving], timeout=30)
            now = time.monotonic()
            for session in [s for s, seen in self.sessions.items() if now - seen > IDLE_SECONDS]:
                del self.sessions[session]
                if self.ws is not None:
                    try:
                        await self.ws.send_text(json.dumps({"type": "session_end", "session": session}))
                    except RuntimeError:
                        pass
            # Launchers poll /health every 5s, so a stale last_health means no agent is still running
            if not self.pending and now - self.last_activity > IDLE_SECONDS and now - self.last_health > 60:
                log.info("No agents and idle for %d minutes, shutting down", IDLE_SECONDS // 60)
                server.should_exit = True
        await serving


bridge = Bridge()


def serve(mcp: FastMCP):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    bridge.token = load_token()
    if port_open():
        return log.info("Port %d already answers, another daemon is running", PORT)
    mcp_app = mcp.http_app(path="/mcp")
    app = Starlette(routes=[Route("/health", bridge.health), WebSocketRoute("/ext", bridge.endpoint), Mount("/", app=mcp_app)], lifespan=mcp_app.lifespan)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning", ws_ping_interval=None))
    asyncio.run(bridge.run(server))
