const fs = require("fs"); const crypto = require("crypto");
const enc = new TextEncoder(), dec = new TextDecoder();
(async () => {
  const { instance } = await WebAssembly.instantiate(fs.readFileSync("research/sha3.wasm"), {});
  const ex = instance.exports, mem = ex.memory;
  const view = () => new DataView(mem.buffer);
  const alloc = (s) => { const b = enc.encode(s); const p = ex.__wbindgen_export_0(b.length, 1); new Uint8Array(mem.buffer).set(b, p); return {p, len: b.length}; };
  // read a returned String (wasm-bindgen RetStr: ptr at +0, len at +4 as i32? try both)
  const callHash = (s) => {
    const ret = ex.__wbindgen_add_to_stack_pointer(-16);
    const a = alloc(s);
    ex.wasm_deepseek_hash_v1(ret, a.p, a.len);
    const dv = view();
    const p1 = dv.getInt32(ret, true), l1 = dv.getInt32(ret + 4, true);
    const p2 = dv.getInt32(ret + 8, true), l2 = dv.getInt32(ret + 12, true);
    ex.__wbindgen_add_to_stack_pointer(16);
    const read = (p, l) => (p > 0 && l > 0 && l < 200) ? dec.decode(new Uint8Array(mem.buffer, p, l)) : `null(${p},${l})`;
    return { raw: [p1,l1,p2,l2], first: read(p1, l1), second: read(p2, l2) };
  };
  for (const s of ["abc", "", "hello world"]) {
    console.log(JSON.stringify(s), JSON.stringify(callHash(s)));
    console.log("  sha3-256:", crypto.createHash("sha3-256").update(Buffer.from(s)).digest("hex"));
  }
})();
