const fs = require("fs");
const wasmBuf = fs.readFileSync("research/sha3.wasm");
(async () => {
  const mod = await WebAssembly.instantiate(wasmBuf, {});
  const ex = mod.instance.exports;
  console.log("exports:", Object.keys(ex).map(k => k + ":" + (typeof ex[k])));
  const mem = ex.memory;
  const enc = new TextEncoder();
  const alloc = (s) => { const b = enc.encode(s); const p = ex.__wbindgen_export_0(b.length, 1); new Uint8Array(mem.buffer).set(b, p); return {p, len: b.length}; };
  const solve = (challenge, prefix, difficulty) => {
    const ret = ex.__wbindgen_add_to_stack_pointer(-16);
    const c = alloc(challenge), pf = alloc(prefix);
    ex.wasm_solve(ret, c.p, c.len, pf.p, pf.len, difficulty);
    const dv = new DataView(mem.buffer);
    const status = dv.getInt32(ret, true);
    const ans = dv.getFloat64(ret + 8, true);
    ex.__wbindgen_add_to_stack_pointer(16);
    return {status, ans};
  };
  const crypto = require("crypto");
  const sha3 = (s) => crypto.createHash("sha3-256").update(Buffer.from(s, "utf8")).digest("hex");
  const challenge = crypto.createHash("sha3-256").update("seed").digest("hex");
  for (const d of [1, 2, 4, 8, 12]) {
    const prefix = "saltsalt_1700000000000_";
    const r = solve(challenge, prefix, d);
    const h = sha3(prefix + r.ans);
    console.log(`d=${d} status=${r.status} ans=${r.ans}`);
    console.log("  H=", h);
    console.log("  C=", challenge);
    // predicate tests
    const cx = parseInt(challenge.slice(0,16),16), hx = parseInt(h.slice(0,16),16);
    let lz = 0; // leading zero bits of xor
    for (let i=0;i<64;i++){ const x = parseInt(h[i],16) ^ parseInt(challenge[i],16); if (x===0){lz+=4;continue;} lz += Math.clz32(x)-28; break; }
    console.log(`  H<C:${h<challenge}  xorLeadingZeroBits=${lz}`);
  }
})();
