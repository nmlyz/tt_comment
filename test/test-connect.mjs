import { createWebSocketUrl, CloseMessageMap } from '@eulerstream/euler-websocket-sdk';

const API_KEY = 'euler_ZfUhrUMWMlWnYOb9bdmfDDoBMXAikuhcPt0D0YVE50g';
const uniqueId = process.argv[2] || 'r2csq';

const url = createWebSocketUrl({ uniqueId, apiKey: API_KEY });
console.log('URL:', url.replace(API_KEY, 'REDACTED'));

const t0 = Date.now();
const log = (...a) => console.log(`[+${Date.now() - t0}ms]`, ...a);

const ws = new WebSocket(url);
let frameCount = 0;

ws.addEventListener('open', () => log('OPEN'));
ws.addEventListener('message', async (ev) => {
  frameCount++;
  let data = ev.data;
  if (typeof data !== 'string') {
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      const buf = await data.arrayBuffer();
      log(`FRAME#${frameCount} BINARY bytes=${buf.byteLength}`);
      return;
    }
    if (data instanceof ArrayBuffer) {
      log(`FRAME#${frameCount} BINARY(ArrayBuffer) bytes=${data.byteLength}`);
      return;
    }
    log(`FRAME#${frameCount} non-string:`, Object.prototype.toString.call(data));
    return;
  }
  log(`FRAME#${frameCount} TEXT len=${data.length}:`, data.slice(0, 800));
});
ws.addEventListener('close', (ev) => {
  let meaning = '';
  try { meaning = CloseMessageMap[ev.code] || ''; } catch (e) { /* ignore */ }
  log('CLOSE code=', ev.code, 'reason=', JSON.stringify(ev.reason || ''), 'meaning=', meaning);
  process.exit(0);
});
ws.addEventListener('error', (ev) => log('ERROR', ev.message || ev.type || ''));

setTimeout(() => {
  log('TIMEOUT 30s — closing');
  try { ws.close(); } catch (e) { /* ignore */ }
  setTimeout(() => process.exit(0), 500);
}, 30000);
