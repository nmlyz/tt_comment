import WebSocket from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { createWebSocketUrl, CloseMessageMap } from '@eulerstream/euler-websocket-sdk';

const API_KEY = 'euler_ZfUhrUMWMlWnYOb9bdmfDDoBMXAikuhcPt0D0YVE50g';
const uniqueId = process.argv[2] || 'r2csq';

const url = createWebSocketUrl({ uniqueId, apiKey: API_KEY });
console.log('URL:', url.replace(API_KEY, 'REDACTED'));

const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy;
const agent = proxy ? new HttpsProxyAgent(proxy) : undefined;
console.log('proxy agent:', agent ? 'yes' : 'no');

const t0 = Date.now();
const log = (...a) => console.log(`[+${Date.now() - t0}ms]`, ...a);

const ws = new WebSocket(url, { agent });
let frameCount = 0;

ws.on('open', () => log('OPEN'));
ws.on('message', (data, isBinary) => {
  frameCount++;
  const text = data.toString('utf8');
  log(`FRAME#${frameCount} binary=${isBinary} len=${text.length}:`, text.slice(0, 800));
});
ws.on('close', (code, reason) => {
  let meaning = '';
  try { meaning = CloseMessageMap[code] || ''; } catch (e) { /* ignore */ }
  log('CLOSE code=', code, 'reason=', JSON.stringify(reason.toString('utf8')), 'meaning=', meaning);
  process.exit(0);
});
ws.on('error', (err) => log('ERROR', err.message));

setTimeout(() => {
  log('TIMEOUT 30s — closing');
  try { ws.close(); } catch (e) { /* ignore */ }
  setTimeout(() => process.exit(0), 500);
}, 30000);
