import argparse
import json
import shlex
import shutil
import subprocess
import sys
from chrome_mcp import daemon, launcher, tools
parser = argparse.ArgumentParser(prog="python3.13 -m chrome_mcp", description="Chrome Browser MCP: let any MCP agent drive your Chrome through the extension.")
sub = parser.add_subparsers(dest="command", required=True)
sub.add_parser("serve", help="run the daemon in the foreground")
sub.add_parser("stdio", help="stdio MCP server for agents, auto-starts the daemon")
sub.add_parser("token", help="print the extension pairing token")
install = sub.add_parser("install", help="register the stdio server with an agent")
install.add_argument("client", choices=["claude-code", "codex", "antigravity", "cursor"])
args = parser.parse_args()
if args.command == "serve":
    daemon.serve(tools.mcp)
elif args.command == "stdio":
    launcher.run()
elif args.command == "token":
    print(daemon.load_token())
elif args.client == "claude-code":
    cmd = ["claude", "mcp", "add", "chrome-browser", "--scope", "user", "-e", f"PYTHONPATH={launcher.SERVER_DIR}", "-e", "CHROME_MCP_NAME=Claude Code", "--", sys.executable, "-m", "chrome_mcp", "stdio"]
    print(shlex.join(cmd))
    sys.exit(subprocess.call(cmd) if shutil.which("claude") else "claude CLI not found on PATH, run the command above once it is installed")
elif args.client == "codex":
    cmd = ["codex", "mcp", "add", "chrome-browser", "--env", f"PYTHONPATH={launcher.SERVER_DIR}", "--env", "CHROME_MCP_NAME=Codex", "--", sys.executable, "-m", "chrome_mcp", "stdio"]
    print(shlex.join(cmd))
    sys.exit(subprocess.call(cmd) if shutil.which("codex") else "codex CLI not found on PATH, run the command above once it is installed")
elif args.client == "antigravity":
    cmd = ["agy", "mcp", "add", "--env", f"PYTHONPATH={launcher.SERVER_DIR}", "--env", "CHROME_MCP_NAME=Antigravity", "chrome-browser", "--", sys.executable, "-m", "chrome_mcp", "stdio"]
    print(shlex.join(cmd))
    sys.exit(subprocess.call(cmd) if shutil.which("agy") else "agy CLI not found on PATH, run the command above once it is installed")
else:
    print("// merge into ~/.cursor/mcp.json\n" + json.dumps({"mcpServers": {"chrome-browser": {"command": sys.executable, "args": ["-m", "chrome_mcp", "stdio"], "env": {"PYTHONPATH": launcher.SERVER_DIR, "CHROME_MCP_NAME": "Cursor"}}}}, indent=2))
