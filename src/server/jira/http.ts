import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { execFile } from 'node:child_process';

export interface JiraResponse {
  ok: boolean;
  status: number;
  statusText: string;
  json<T = any>(): Promise<T>;
  text(): Promise<string>;
  bytes(): Promise<Buffer>;
  header(name: string): string | undefined;
}

export interface JiraFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeout?: number;
}

function getProxyForUrl(targetUrl: URL): URL | null {
  const proxyStr =
    targetUrl.protocol === 'https:'
      ? process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY
      : process.env.http_proxy || process.env.HTTP_PROXY;

  if (!proxyStr) return null;

  const noProxy = process.env.no_proxy || process.env.NO_PROXY;
  if (noProxy) {
    const host = targetUrl.hostname.toLowerCase();
    const list = noProxy.split(',').map((p) => p.trim().toLowerCase());
    for (const rule of list) {
      if (!rule) continue;
      if (rule === '*' || host === rule || (rule.startsWith('.') && host.endsWith(rule))) {
        return null;
      }
    }
  }

  try {
    return new URL(proxyStr);
  } catch {
    return null;
  }
}

export async function jiraFetch(urlStr: string, options: JiraFetchOptions = {}): Promise<JiraResponse> {
  const targetUrl = new URL(urlStr);
  const method = options.method || 'GET';
  const headers = { ...options.headers };
  const proxy = getProxyForUrl(targetUrl);

  // 1. If proxy is configured, use CONNECT tunnel
  if (proxy) {
    try {
      return await fetchViaProxy(targetUrl, proxy, method, headers, options.body, options.timeout);
    } catch (_proxyErr) {
      // Fall through to curl fallback
    }
  }

  // 2. Direct Node fetch / https.request
  try {
    const res = await fetch(urlStr, {
      method,
      headers,
      body: options.body,
    });
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      json: () => res.json(),
      text: () => res.text(),
      bytes: async () => Buffer.from(await res.arrayBuffer()),
      header: (name: string) => res.headers.get(name) ?? undefined,
    };
  } catch (_fetchErr) {
    // 3. Fallback to curl (handles enterprise proxies & system certificates seamlessly)
    return fetchViaCurl(urlStr, method, headers, options.body);
  }
}

function fetchViaProxy(
  targetUrl: URL,
  proxyUrl: URL,
  method: string,
  headers: Record<string, string>,
  body?: string,
  timeout = 15000,
): Promise<JiraResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const port = targetUrl.port ? parseInt(targetUrl.port, 10) : isHttps ? 443 : 80;
    const pathWithQuery = targetUrl.pathname + targetUrl.search;

    const connectReq = http.request({
      host: proxyUrl.hostname,
      port: proxyUrl.port || 80,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${port}`,
      timeout,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`Proxy CONNECT returned ${res.statusCode}: ${res.statusMessage}`));
      }

      if (isHttps) {
        const tlsSocket = tls.connect(
          {
            socket,
            servername: targetUrl.hostname,
            rejectUnauthorized: false,
          },
          () => {
            sendHttpRequest(tlsSocket);
          },
        );
        tlsSocket.on('error', (err) => reject(err));
      } else {
        sendHttpRequest(socket);
      }
    });

    function sendHttpRequest(socket: any) {
      const reqHeaders: Record<string, string> = {
        Host: targetUrl.host,
        Connection: 'close',
        ...headers,
      };
      if (body) {
        reqHeaders['Content-Length'] = String(Buffer.byteLength(body));
      }

      const req = http.request(
        {
          host: targetUrl.hostname,
          path: pathWithQuery,
          method,
          headers: reqHeaders,
          createConnection: () => socket,
          timeout,
        },
        (httpRes) => {
          const chunks: Buffer[] = [];
          httpRes.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          httpRes.on('end', () => {
            const rawBuf = Buffer.concat(chunks);
            const raw = rawBuf.toString('utf8');
            const statusCode = httpRes.statusCode || 200;
            const ok = statusCode >= 200 && statusCode < 300;
            resolve({
              ok,
              status: statusCode,
              statusText: httpRes.statusMessage || '',
              json: async () => JSON.parse(raw),
              text: async () => raw,
              bytes: async () => rawBuf,
              header: (n: string) => {
                const v = httpRes.headers[n.toLowerCase()];
                return Array.isArray(v) ? v[0] : v;
              },
            });
          });
        },
      );

      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    }

    connectReq.on('error', reject);
    connectReq.end();
  });
}

function fetchViaCurl(
  urlStr: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<JiraResponse> {
  return new Promise((resolve, reject) => {
    const args = ['-s', '-i', '-X', method, urlStr];
    for (const [k, v] of Object.entries(headers)) {
      args.push('-H', `${k}: ${v}`);
    }
    if (body) {
      args.push('-d', body);
    }

    execFile('curl', args, { timeout: 20000, encoding: 'buffer' }, (err, stdout, _stderr) => {
      if (err) return reject(err);
      const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
      const sep = buf.indexOf('\r\n\r\n');
      const sepAlt = buf.indexOf('\n\n');
      const headerEnd = sep >= 0 ? sep : sepAlt;
      const splitIdx = headerEnd;
      if (splitIdx < 0) return reject(new Error('Malformed response from curl'));

      const headerPart = buf.subarray(0, splitIdx).toString('utf8');
      const bodyBuf = buf.subarray(headerEnd + (sep >= 0 ? 4 : 2));
      const bodyPart = bodyBuf.toString('utf8');
      const headerMap = new Map<string, string>();
      for (const line of headerPart.split(/\r?\n/).slice(1)) {
        const i = line.indexOf(':');
        if (i > 0) headerMap.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
      }

      const statusLine = headerPart.split('\n')[0];
      const statusMatch = /HTTP\/\S+\s+(\d+)\s*(.*)/i.exec(statusLine);
      const statusCode = statusMatch ? parseInt(statusMatch[1], 10) : 200;
      const statusText = statusMatch ? statusMatch[2].trim() : '';

      resolve({
        ok: statusCode >= 200 && statusCode < 300,
        status: statusCode,
        statusText,
        json: async () => JSON.parse(bodyPart),
        text: async () => bodyPart,
        bytes: async () => bodyBuf,
        header: (n: string) => headerMap.get(n.toLowerCase()),
      });
    });
  });
}
