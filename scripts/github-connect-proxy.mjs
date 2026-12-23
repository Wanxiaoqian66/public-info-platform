/**
 * Local CONNECT proxy for networks where the DNS-selected GitHub region times out.
 * TLS still terminates at GitHub because the client keeps the original SNI/hostname.
 */
import http from 'node:http';
import net from 'node:net';

const TARGETS = {
  'github.com': '140.82.112.4',
  'api.github.com': '140.82.112.6',
};
const port = Number(process.env.GITHUB_PROXY_PORT || 8899);

const server = http.createServer((_req, res) => {
  res.writeHead(405, { 'content-type': 'text/plain' });
  res.end('CONNECT only');
});

server.on('connect', (req, client, head) => {
  const [hostname] = String(req.url || '').split(':');
  const target = TARGETS[hostname];
  if (!target) {
    client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  const upstream = net.connect(443, target, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head?.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  client.on('error', () => upstream.destroy());
});

server.listen(port, '127.0.0.1', () => {
  console.log(`GitHub connect proxy listening on http://127.0.0.1:${port}`);
});
