// Put a Brainstem in any page:
//   <div id="b" style="height:600px"></div>
//   <script type="module">
//     import { brainstem } from 'https://kody-w.github.io/brainstem-linux/embed.js';
//     const b = await brainstem(document.getElementById('b'));
//     console.log(await b.ask('What can you do?'));      // the person is asked once to allow your page
//   </script>
export function brainstem(where, { src = new URL('./', import.meta.url).href } = {}) {
  const f = document.createElement('iframe'), waiting = new Map(), origin = new URL(src).origin;
  f.src = src; f.title = 'Brainstem'; f.allow = 'clipboard-write; microphone; autoplay'; f.style.cssText = 'width:100%;height:100%;border:0';
  where.append(f);
  return new Promise((ok, no) => addEventListener('message', e => {
    if (e.source !== f.contentWindow || e.origin !== origin || e.data?.brainstem !== 1) return;
    const { id, ready, response, error } = e.data;
    if (ready) return ok({ frame: f, ask: text => new Promise((y, n) => { const k = crypto.randomUUID(); waiting.set(k, [y, n]); f.contentWindow.postMessage({ brainstem: 1, id: k, ask: String(text) }, origin); }) });
    if (!id) return no(new Error(error));
    const w = waiting.get(id); waiting.delete(id); if (w) error ? w[1](new Error(error)) : w[0](response);
  }));
}
