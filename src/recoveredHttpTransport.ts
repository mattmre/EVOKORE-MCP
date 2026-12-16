import http from 'http';
import { PassThrough } from 'stream';
import type { Socket } from 'net';
import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { InitializeRequestSchema, LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';

export const HTTP_INITIALIZE_METADATA = 'evokore.http.initialize.v1';

/** Replay only the saved protocol handshake through public SDK APIs. */
export async function initializeRecoveredTransport(transport: StreamableHTTPServerTransport, saved: unknown, authority: string): Promise<void> {
  const initialize = {jsonrpc:'2.0' as const,id:'evokore-recovery',...InitializeRequestSchema.parse({method:'initialize',params:saved})};
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(initialize.params.protocolVersion)
    ? initialize.params.protocolVersion : LATEST_PROTOCOL_VERSION;
  async function request(body: unknown, initialized: boolean): Promise<void> {
    const socket = new PassThrough();
    socket.resume(); // The internal handshake response is consumed, never sent to a client.
    const req = new http.IncomingMessage(socket as unknown as Socket);
    req.method = 'POST'; req.url = '/mcp';
    req.headers = {host:authority,accept:'application/json, text/event-stream','content-type':'application/json'};
    if (initialized) {
      req.headers['mcp-session-id'] = transport.sessionId;
      req.headers['mcp-protocol-version'] = protocolVersion;
    }
    req.rawHeaders = Object.entries(req.headers).flatMap(([key,value]) => [key,String(value)]);
    const res = new http.ServerResponse(req);
    res.assignSocket(socket as unknown as Socket);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = new Promise<void>((resolve,reject) => {
      res.once('finish',resolve); res.once('error',reject);
      timer = setTimeout(() => reject(new Error('Recovered HTTP handshake timed out')),5000);
    });
    // Register rejection handling before the SDK can asynchronously finish.
    const operation = Promise.all([transport.handleRequest(req,res,body),finished]);
    req.push(JSON.stringify(body)); req.push(null);
    try {
      await operation;
      if (res.statusCode !== (initialized ? 202 : 200)) throw new Error(`Recovered HTTP handshake failed (${res.statusCode})`);
    } finally {
      if (timer) clearTimeout(timer);
      req.destroy(); res.destroy(); socket.destroy();
    }
  }
  await request(initialize,false);
  await request({jsonrpc:'2.0',method:'notifications/initialized'},true);
}
