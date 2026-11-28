# 把本地油猴脚本注入当前页面（分块传输，绕过命令行长度限制）+ 面板操作辅助
$script:DsRoot = 'C:\Users\39455\workspace\dsscript'

function Inject-Userscript {
  param([string]$Path, [int]$Chunk = 12000)
  $code = [System.IO.File]::ReadAllText($Path)
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($code))
  agent-browser eval -b ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('window.__JSB64=""; 1'))) | Out-Null
  for ($i = 0; $i -lt $b64.Length; $i += $Chunk) {
    $piece = $b64.Substring($i, [Math]::Min($Chunk, $b64.Length - $i))
    $js = 'window.__JSB64 += "' + $piece + '"; window.__JSB64.length'
    agent-browser eval -b ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js))) | Out-Null
  }
  $runner = @'
(() => {
  const bin = atob(window.__JSB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const code = new TextDecoder().decode(bytes);
  window.__JSB64 = "";
  const host = document.getElementById("ds-keepalive-host");
  if (host) host.remove();
  new Function(code)();
  return "injected:" + code.length + " host:" + !!document.getElementById("ds-keepalive-host");
})()
'@
  agent-browser eval -b ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($runner)))
}

function Invoke-Panel {
  param([ValidateSet('run', 'refresh', 'stop', 'manual', 'auto', 'all', 'none', 'save', 'min')][string]$Action)
  $id = @{ run = 'run'; refresh = 'refresh'; stop = 'stop'; manual = 'mManual'; auto = 'mAuto'; all = 'all'; none = 'none'; save = 'save'; min = 'min' }[$Action]
  $js = "(() => { const h=document.getElementById('ds-keepalive-host'); if(!h) return 'no-panel'; const b=h.shadowRoot.getElementById('$id'); if(!b) return 'no-btn'; b.click(); return 'clicked:$id'; })()"
  agent-browser eval -b ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js)))
}

# 点击第 n 个会话条目（切换勾选）
function Invoke-PanelItem {
  param([int]$Index = 0)
  $js = "(() => { const h=document.getElementById('ds-keepalive-host'); if(!h) return 'no-panel'; const it=h.shadowRoot.querySelectorAll('.item')[$Index]; if(!it) return 'no-item'; it.click(); return 'item:$Index'; })()"
  agent-browser eval -b ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js)))
}

function Get-PanelState {
  $js = @'
(() => { const h=document.getElementById('ds-keepalive-host'); if(!h) return 'no-panel';
  const r=h.shadowRoot;
  const items=[...r.querySelectorAll('.item')].map(e=>({ t: e.querySelector('.nm').textContent.trim(), on: e.classList.contains('on'), tags: [...e.querySelectorAll('.tag')].map(x=>x.textContent.trim()), age: e.querySelector('.ag').textContent.trim() }));
  return JSON.stringify({
    segAuto: r.getElementById('seg').classList.contains('auto'),
    note: r.getElementById('note').textContent,
    barWidth: r.getElementById('bar').style.width,
    cnt: r.getElementById('cnt').textContent,
    saveLabel: r.getElementById('save').textContent,
    runLabel: r.getElementById('run').textContent,
    stopVisible: r.getElementById('stop').style.display !== 'none',
    items,
    logs: r.getElementById('logs').textContent.split("\n").slice(-8)
  }); })()
'@
  agent-browser eval -b ([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js)))
}
