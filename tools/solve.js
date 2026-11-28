// 读取 challenge JSON（stdin 或 argv[2] 文件路径），输出 PoW header（base64）
const fs = require('fs');
const path = require('path');
const enc = new TextEncoder();

const root = path.resolve(__dirname, '..');
const wasmPath = path.join(root, 'research', 'sha3.wasm');

async function main() {
  let raw = '';
  const fileArg = process.argv[2];
  if (fileArg) raw = fs.readFileSync(fileArg, 'utf8');
  else raw = fs.readFileSync(0, 'utf8');
  const ch = JSON.parse(raw);
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {});
  const ex = instance.exports;
  const mem = ex.memory;
  const alloc = (s) => {
    const b = enc.encode(s);
    const p = ex.__wbindgen_export_0(b.length, 1);
    new Uint8Array(mem.buffer).set(b, p);
    return { p, len: b.length };
  };
  const prefix = `${ch.salt}_${ch.expire_at}_`;
  const ret = ex.__wbindgen_add_to_stack_pointer(-16);
  const a = alloc(String(ch.challenge).toLowerCase());
  const b = alloc(prefix);
  ex.wasm_solve(ret, a.p, a.len, b.p, b.len, Number(ch.difficulty));
  const dv = new DataView(mem.buffer);
  const status = dv.getInt32(ret, true);
  const answer = dv.getFloat64(ret + 8, true);
  ex.__wbindgen_add_to_stack_pointer(16);
  if (status !== 1) {
    console.error('solve failed', status);
    process.exit(2);
  }
  const header = Buffer.from(JSON.stringify({
    algorithm: ch.algorithm,
    challenge: ch.challenge,
    salt: ch.salt,
    answer,
    signature: ch.signature,
    target_path: ch.target_path || '/api/v0/chat/completion',
  })).toString('base64');
  process.stdout.write(header);
}

main().catch((e) => { console.error(e); process.exit(1); });
