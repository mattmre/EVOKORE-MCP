import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "http";

/**
 * Let Node emit the framing for MCP response bodies, including finite SSE
 * replies. Some intermediaries replace Content-Length with chunked encoding
 * without encoding the body. Removing the length before Node writes headers
 * produces native chunk framing and keeps streaming/progress intact.
 *
 * This is installed on each /mcp response only. Node retains its native
 * no-body behavior for HEAD, informational replies, 204 and 304.
 */
export function preserveMcpResponseFraming(request: IncomingMessage, response: ServerResponse): void {
  const writeHead = response.writeHead;
  response.writeHead = function (this: ServerResponse, statusCode: number, ...args: unknown[]) {
    const bodyless = request.method === "HEAD" || statusCode < 200 || statusCode === 204 || statusCode === 304;
    if (!bodyless) {
      // Also suppress Node's automatic finite-body Content-Length. Do not
      // remove Transfer-Encoding: Node must interpret any supplied framing.
      this.removeHeader("Content-Length");
      const headerIndex = typeof args[0] === "string" ? 1 : 0;
      const headers = args[headerIndex];
      if (Array.isArray(headers)) {
        const filtered: unknown[] = [];
        for (let i = 0; i < headers.length; i += 2) {
          if (String(headers[i]).toLowerCase() !== "content-length") {
            filtered.push(headers[i], headers[i + 1]);
          }
        }
        args[headerIndex] = filtered;
      } else if (headers && typeof headers === "object") {
        args[headerIndex] = Object.fromEntries(Object.entries(headers as OutgoingHttpHeaders)
          .filter(([name]) => name.toLowerCase() !== "content-length"));
      }
    }
    return Reflect.apply(writeHead, this, [statusCode, ...args]);
  } as ServerResponse["writeHead"];
}
