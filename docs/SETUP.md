# Setup

Install Node.js 20+ and npm 10+. From the repository root run `npm ci` and `npm run build`. The build compiles TypeScript, writes the build provenance and derives the skill graph.

## Local stdio

Run `node dist/cli.js --init` to create missing configuration files in `~/.evokore/config`. Existing files are preserved. Use `--config-dir` consistently if you choose another location. Keep the generated `.env` private. The following client entry uses a placeholder absolute path.

```json
{
  "mcpServers": {
    "evokore": {
      "command": "node",
      "args": ["/path/to/EVOKORE-MCP/dist/cli.js", "--stdio"]
    }
  }
}
```

On Windows use the absolute Windows path with forward slashes or JSON-escaped backslashes. Restart the client and follow [usage](USAGE.md).

## HTTP server mode

Run `node dist/cli.js --http` for a local listener on port 3100. Follow the [deployment guide](HTTP_DEPLOYMENT.md) before changing the bind address.

## HTTP state ownership

Give each instance a private writable runtime home and configuration directory. Keep its session state separate from other operators and protect backups.

## HTTP transport authentication

Keep loopback binding for local evaluation. Configure authentication, allowed hosts and origins before remote access. Verify the deployment rejects unauthenticated requests.
