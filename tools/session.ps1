# 造一个带一条消息的测试会话（返回 sessionId）
$script:DsRoot = 'C:\Users\39455\workspace\dsscript'

function New-TestSession {
  param([string]$Prompt = '1')
  . "$DsRoot\tools\page.ps1"
  $mk = (Get-DsHeadersJs) + @'
const r=await fetch("/api/v0/chat_session/create",{method:"POST",credentials:"include",headers:DS_H,body:"{}"});
return ((await r.json())?.data?.biz_data?.chat_session?.id)||"";
'@
  $sid = Invoke-Page $mk
  if ($sid -notlike '*-*') { throw "create failed: $sid" }
  $chBody = (Get-DsHeadersJs) + @'
const r=await fetch("/api/v0/chat/create_pow_challenge",{method:"POST",credentials:"include",headers:DS_H,body:JSON.stringify({target_path:"/api/v0/chat/completion"})});
return JSON.stringify((await r.json()).data.biz_data.challenge);
'@
  $ch = Invoke-Page $chBody
  $tmp = "$env:TEMP\ch_$([guid]::NewGuid().ToString('N').Substring(0,8)).json"
  $ch | Set-Content -Encoding utf8 $tmp
  $hdr = node "$DsRoot\tools\solve.js" $tmp
  $send = (Get-DsHeadersJs) + @"
const r=await fetch("/api/v0/chat/completion",{method:"POST",credentials:"include",headers:Object.assign({},DS_H,{"X-DPP-Bypass-Hook":"1","X-DS-PoW-Response":"$hdr"}),body:JSON.stringify({chat_session_id:"$sid",parent_message_id:null,model_type:"default",prompt:"$Prompt",ref_file_ids:[],thinking_enabled:false,search_enabled:false,action:null,preempt:false})});
const rd=r.body.getReader(),dec=new TextDecoder(); let buf="";
while(true){ const {done,value}=await rd.read(); if(done)break; buf+=dec.decode(value,{stream:true}); if(/event:\s*close/.test(buf)){ try{await rd.cancel()}catch(e){}; break; } }
return "seeded "+r.status;
"@
  $res = Invoke-Page $send 90
  if ($res -notmatch 'seeded 200') { throw "seed failed: $res" }
  return $sid
}

function Remove-TestSessions {
  param([string[]]$Ids)
  . "$DsRoot\tools\page.ps1"
  $jsonIds = ($Ids | ConvertTo-Json -Compress)
  $js = (Get-DsHeadersJs) + @"
const ids=$jsonIds;
const out={};
for(const id of ids){ const r=await fetch("/api/v0/chat_session/delete",{method:"POST",credentials:"include",headers:DS_H,body:JSON.stringify({chat_session_id:id})}); out[id.slice(0,8)]=r.status; }
return JSON.stringify(out);
"@
  return Invoke-Page $js 60
}
