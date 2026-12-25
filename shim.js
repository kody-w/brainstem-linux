// Added in front of the Brainstem's own page, which runs in a sealed frame. Sends its requests to the machine.
(() => {
  const start = window.__tab, top = window.parent; delete window.__tab;
  const kept = new Map(Object.entries(start.storage));
  const tell = () => top.postMessage({ tab: 'storage', all: Object.fromEntries(kept) }, '*');
  const storage = { getItem: k => kept.get(String(k)) ?? null, setItem: (k, v) => { kept.set(String(k), String(v)); tell(); }, removeItem: k => { kept.delete(String(k)); tell(); },
    clear: () => { kept.clear(); tell(); }, key: i => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });

  const real = window.fetch.bind(window);
  const local = u => { const s = String(u); if (/^\/(?!\/)/.test(s)) return s; const m = s.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):7071(\/.*)?$/i); return m ? (m[1] || '/') : null; };
  window.fetch = async (input, init) => {
    const path = local(input instanceof Request ? input.url : input);
    const url = input instanceof Request ? input.url : String(input);
    if (path === null && !/^https?:/i.test(url)) return real(input, init);           // blob: and data: stay inside this frame
    const r = input instanceof Request ? new Request(input, init) : new Request('https://machine.invalid/', init);
    const body = /^(GET|HEAD)$/.test(r.method) ? null : new Uint8Array(await r.arrayBuffer());
    const { port1, port2 } = new MessageChannel();
    return new Promise((resolve, reject) => {
      let out;
      const stop = () => { port1.postMessage('stop'); const e = new DOMException('Aborted', 'AbortError'); if (out) { try { out.error(e); } catch (_) {} } else reject(e); };
      if (r.signal?.aborted) return stop();
      r.signal?.addEventListener('abort', stop);
      port1.onmessage = ({ data: m }) => {
        if (m.head) {
          const none = m.head.status === 204 || m.head.status === 304;
          const stream = none ? null : new ReadableStream({ start(c) { out = c; }, cancel() { port1.postMessage('stop'); } });
          resolve(new Response(stream, m.head));
        } else if (m.chunk) out?.enqueue(m.chunk);
        else if (m.end) { try { out?.close(); } catch (_) {} port1.close(); }
        else if (m.error) { const e = new TypeError(m.error); if (out) { try { out.error(e); } catch (_) {} } else reject(e); port1.close(); }
      };
      top.postMessage({ tab: path === null ? 'web' : 'fetch', path, url, method: r.method, headers: [...r.headers], body }, '*', [port2]);
    });
  };

  // "Get help" submits a form to this computer's own port. Hand it to the tab instead, which shows the text first.
  const submit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    const path = local(this.getAttribute('action') || ''); if (path === null) return submit.call(this);
    top.postMessage({ tab: 'help', path, body: new URLSearchParams(new FormData(this)).toString() }, '*');
  };

  // Anything that leaves by itself goes through the tab. A link leaves because somebody pressed it, and is listed too.
  delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;
  document.addEventListener('click', e => { const a = e.target.closest?.('a[href]'); if (a && /^https?:/i.test(a.href)) top.postMessage({ tab: 'link', url: a.href }, '*'); }, true);
  let told = 0; for (const n of ['pointerdown', 'keydown']) addEventListener(n, () => { if (Date.now() - told > 3000) { told = Date.now(); top.postMessage({ tab: 'active' }, '*'); } }, true);

  // The page takes the cursor back after each reply. Never from the terminal, or from somebody typing a passphrase.
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (...a) { if (document.hasFocus()) return focus.apply(this, a); };

  const open = window.open.bind(window);
  window.open = (url, ...rest) => {
    const path = local(url); if (path === null) return open(url, ...rest);
    window.fetch(path).then(async r => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob());
      a.download = (/filename="?([^";]+)/.exec(r.headers.get('content-disposition') || '') || [, decodeURIComponent(path.split('/').pop())])[1]; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });
    return null;
  };
})();
