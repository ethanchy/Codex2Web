let csrf = '';
let current;
let busy = false;
let networkBusy = false;
let closed = false;
let statusRequest;
let gatewayOffline = false;
let requestedLan;
const $ = selector => document.querySelector(selector);
const feedback = (selector, message) => { $(selector).textContent = message; $(selector).hidden = !message; };
class GatewayUnavailable extends Error {}
async function request(url, options = {}) {
  let response;
  try { response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) }); }
  catch (error) { throw new GatewayUnavailable(error.name === 'TimeoutError' ? '网关响应超时。' : '无法连接网关。'); }
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 && /授权已失效/.test(data.error || '')) { location.reload(); }
    throw new Error(data.error || '操作未完成，请重试。');
  }
  return data;
}
function unavailable(error) {
  if (!(error instanceof GatewayUnavailable)) { feedback('#action-message', error.message); return; }
  gatewayOffline = true;
  $('#gateway-state').textContent = '网关连接中断';
  $('#app-state').textContent = 'App 状态待重新检测';
  $('#state').textContent = '网关断开';
  $('#step-title').textContent = '网关未连接';
  $('#state-text').textContent = '请检查主电脑的网关和网络。';
  $('#gateway-recovery').hidden = false;
  $('#recovery-text').textContent = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
    ? '双击“启动 Codex2Web.cmd”重开网关，不用退出 Codex App。'
    : '检查与主电脑的网络连接，并在主电脑重开 Codex2Web。';
  $('#app-action').hidden = true;
  $('#open-workspace').hidden = true;
  for (const selector of ['#password', '#network-toggle', '#stop-open', '#connect']) $(selector).disabled = true;
  feedback('#action-message', error.message + ' 操作未自动重试。');
}
async function post(url, body = {}) {
  return request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-C2W-CSRF': csrf }, body: JSON.stringify(body) });
}
function render(data) {
  const recovered = gatewayOffline; gatewayOffline = false;
  current = data; csrf = data.csrf;
  $('#gateway-state').textContent = '网关运行中';
  $('#gateway-recovery').hidden = true;
  $('#stop-open').disabled = false;
  $('#connect').disabled = false;
  if (recovered) feedback('#action-message', '网关已恢复。');
  const connected = data.bridge.state === 'ready';
  const connecting = busy || data.app.starting || data.bridge.state === 'connecting';
  $('#state').textContent = connected ? '已连接' : connecting ? '正在连接' : '待连接';
  $('#app-action').hidden = connected || !data.local;
  $('#app-action').disabled = connecting;
  $('#open-workspace').hidden = !connected;
  $('#app-action').textContent = connecting ? '连接中…' : '启动并连接';
  $('#step-title').textContent = connected ? 'Codex App 已连接' : connecting ? '正在连接 Codex App' : data.app.running ? '需要重开 Codex App' : 'Codex App 尚未运行';
  $('#state-text').textContent = connected ? '打开工作区，在侧边栏选择现有聊天。' : connecting ? '连接完成后可打开工作区。' : data.app.running ? '任务结束后，保存工作并完全退出 App。保留此网页，再点“启动并连接”。' : '点击“启动并连接”，由网关打开桌面 App。';
  if (!data.local && !connected) { $('#step-title').textContent = '等待主电脑连接'; $('#state-text').textContent = '请在主电脑的启动页面连接 Codex App。'; }
  $('#app-state').innerHTML = `<i class="dot ${data.app.running ? 'good' : ''}"></i>${data.app.running ? 'App 已运行' : 'App 未运行'}`;
  $('#version').textContent = data.app.version;
  $('#local-url').textContent = `http://127.0.0.1:${data.port}`;
  $('#lan-state').textContent = data.lan ? '已开启' : '仅本机';
  $('#access-form').hidden = !data.local;
  $('#stop-open').hidden = !data.local;
  $('#password').required = !data.passwordConfigured && !data.lan;
  $('#password').disabled = data.lan;
  $('#password-fields').hidden = data.lan;
  $('#password-note').textContent = data.passwordConfigured ? '（可留空）' : '';
  $('#password').placeholder = data.passwordConfigured ? '留空使用已设密码' : '至少 10 个字符';
  $('#password-state').textContent = data.passwordConfigured ? '填写新密码可更换。' : '其他设备连接时需输入此密码。';
  $('#network-toggle').disabled = networkBusy || data.networkChanging;
  $('#network-toggle').textContent = data.networkChanging ? '切换中…' : data.lan ? '关闭设备访问' : data.passwordConfigured ? '开启设备访问' : '设置密码并开启';
  $('#addresses').replaceChildren();
  if (data.lan) {
    const intro = document.createElement('p'); intro.textContent = '在其他设备的浏览器打开：'; $('#addresses').append(intro);
    for (const address of data.addresses) {
      const row = document.createElement('div'); row.className = 'address-row';
      const link = document.createElement('a'); link.href = address; link.textContent = address;
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'text-button'; copy.textContent = '复制';
      copy.onclick = async () => { try { await navigator.clipboard.writeText(address); copy.textContent = '已复制'; } catch { feedback('#network-feedback', '请选中地址复制。'); } };
      row.append(link, copy); $('#addresses').append(row);
    }
  }
  if (requestedLan !== undefined && !data.networkChanging && data.lan === requestedLan) { feedback('#network-feedback', ''); requestedLan = undefined; }
  if (data.networkError) feedback('#network-feedback', data.networkError);
  $('#diagnostics').textContent = `App ${data.app.version}\n资源指纹 ${data.app.fingerprint}\n连接状态 ${data.bridge.state}\n本地调试端口 ${data.bridge.port}\n\n${data.diagnostics.map(item => `${new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })} ${item.message}`).join('\n')}`;
}
async function status() {
  if (closed) return;
  if (statusRequest) return statusRequest;
  statusRequest = request('/api/status').then(render).catch(unavailable).finally(() => { statusRequest = null; });
  return statusRequest;
}
$('#retry-gateway').onclick = () => status();
$('#app-action').onclick = async () => {
  if (busy) return;
  busy = true; render(current); feedback('#action-message', '正在检测连接…');
  try {
    const result = await post('/api/app/start');
    feedback('#action-message', result.message || 'App 已连接。');
    await status();
  } catch (error) { unavailable(error); }
  finally { busy = false; if (current && !gatewayOffline) render(current); }
};
$('#connect').onclick = async () => {
  $('#connect').disabled = true;
  try { await post('/api/connect'); await status(); }
  catch (error) { unavailable(error); }
  finally { $('#connect').disabled = gatewayOffline; }
};
$('#access-form').onsubmit = async event => {
  event.preventDefault(); if (networkBusy) return;
  networkBusy = true; render(current); feedback('#network-feedback', '正在保存…');
  try {
    if (!current.lan && $('#password').value) { await post('/api/password', { password: $('#password').value }); $('#password').value = ''; }
    const enabled = !current.lan;
    await post('/api/network', { enabled });
    requestedLan = enabled;
    feedback('#network-feedback', enabled ? '正在开启…' : '正在关闭…');
  } catch (error) { requestedLan = undefined; if (error instanceof GatewayUnavailable) unavailable(error); else feedback('#network-feedback', error.message); }
  finally { networkBusy = false; await status().catch(() => {}); }
};
$('#stop-open').onclick = () => $('#stop-dialog').showModal();
$('#stop-cancel').onclick = () => $('#stop-dialog').close();
$('#stop-confirm').onclick = async () => {
  try {
    await post('/api/shutdown'); closed = true; clearInterval(poll); $('#stop-dialog').close();
    $('#step-title').textContent = '网关已停止'; $('#state-text').textContent = 'Codex App 继续运行。双击“启动 Codex2Web.cmd”可重开网关。';
    $('#app-action').hidden = true; $('#open-workspace').hidden = true; $('#state').textContent = '已停止'; $('#gateway-state').textContent = '网关已停止';
    for (const button of document.querySelectorAll('button')) button.disabled = true;
  } catch (error) { $('#stop-dialog').close(); unavailable(error); }
};
status();
const poll = setInterval(() => status(), 2500);
