# 页面内 JS 执行与 JSON 解析辅助（dot-source 使用）
$script:DsRoot = 'C:\Users\39455\workspace\dsscript'

function EB64([string]$js) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($js)) }

function Cj($s) {
  $o = $s
  for ($i = 0; $i -lt 6; $i++) {
    if ($o -is [string]) { try { $o = $o | ConvertFrom-Json } catch { return $o } } else { break }
  }
  return $o
}

# 把脚本放进页面执行：脚本体内直接 return 值（支持 await）
function Invoke-Page {
  param([string]$Body, [int]$TimeoutSec = 60, [int]$PollMs = 700)
  $wrapped = @"
window.__R={s:'pending'};
(async()=>{ try { const v = await (async()=>{ $Body })(); window.__R={s:'ok', v: (v===undefined?null:v)}; } catch(e){ window.__R={s:'err', v:String(e&&e.stack||e)}; } })();
'started'
"@
  agent-browser eval -b (EB64 $wrapped) | Out-Null
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $raw = agent-browser eval 'JSON.stringify(window.__R)' 2>&1
    $o = Cj $raw
    if ($o -isnot [string] -and $o.s -ne 'pending') {
      if ($o.s -eq 'err') { return "ERR: $($o.v)" }
      return $o.v
    }
    Start-Sleep -Milliseconds $PollMs
  }
  return 'TIMEOUT'
}

function Get-DsHeadersJs {
  @'
const raw=localStorage.getItem("userToken");
let tok=null; try{const p=JSON.parse(raw);tok=typeof p==="string"?p:(p?.value??p?.token);}catch{tok=raw;}
const DS_H={"Authorization":"Bearer "+tok,"content-type":"application/json","X-App-Version":"2.0.0","x-client-platform":"web","x-client-version":"2.0.0","x-client-locale":"zh_CN","x-client-timezone-offset":String(-new Date().getTimezoneOffset()*60)};
'@
}
