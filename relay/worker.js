// Blind sign-in relay. A browser tab cannot open a raw connection, so this carries one for it:
//   tab (Linux, OpenSSL) == encrypted all the way ==> github.com
// The encryption starts inside the tab and ends at GitHub. Everything passing through here is ciphertext:
// this code cannot read a code, a token or a page, and cannot pose as GitHub, because the tab checks GitHub's
// certificate. It reaches one place only, keeps nothing and logs nothing. Anyone can run their own copy.
import { connect } from 'cloudflare:sockets';

const TARGET = { hostname: 'github.com', port: 443 };
const MAX_UP = 64 * 1024, MAX_DOWN = 1024 * 1024, MAX_MS = 30_000;

export default {
  async fetch(request, env) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response('A blind relay to github.com for signing in. It carries encrypted bytes it cannot read.\n');
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'local' });
      if (!success) return new Response('Too many sign-ins from here. Wait a minute.\n', { status: 429 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    server.binaryType = 'arraybuffer';
    server.accept();
    const socket = connect(TARGET), out = socket.writable.getWriter();
    let up = 0, down = 0, over = false;
    const end = () => { if (over) return; over = true; clearTimeout(timer); try { server.close(1000); } catch {} socket.close().catch(() => {}); };
    const timer = setTimeout(end, MAX_MS);
    server.addEventListener('message', ({ data }) => {
      if (over || !(data instanceof ArrayBuffer) || (up += data.byteLength) > MAX_UP) return end();
      out.write(new Uint8Array(data)).catch(end);
    });
    server.addEventListener('close', end);
    server.addEventListener('error', end);
    (async () => {
      for await (const chunk of socket.readable) {
        if (over || (down += chunk.byteLength) > MAX_DOWN) break;
        server.send(chunk);
      }
    })().catch(() => {}).finally(end);
    return new Response(null, { status: 101, webSocket: client });
  },
};
