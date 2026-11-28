// 构建：把 WebAssembly 求解器内联进油猴脚本
// 用法: node build.js
const fs = require('fs');
const path = require('path');

const root = __dirname;
const tplPath = path.join(root, 'src', 'deepseek-keepalive.tpl.js');
const wasmPath = path.join(root, 'research', 'sha3.wasm');
const outPath = path.join(root, 'dist', 'deepseek-keepalive.user.js');
const PLACEHOLDER = '__POW_WASM_CHUNKS__';
const CHUNK = 120;

const tpl = fs.readFileSync(tplPath, 'utf8');
const wasmB64 = fs.readFileSync(wasmPath).toString('base64');

if (!tpl.includes(PLACEHOLDER)) throw new Error(`模板缺少 ${PLACEHOLDER} 占位符`);

// base64 按固定宽度分块，保持产物是可读的源码（Greasy Fork 禁止混淆/压缩代码）
const lines = [];
for (let i = 0; i < wasmB64.length; i += CHUNK) {
  lines.push(`    '${wasmB64.slice(i, i + CHUNK)}',`);
}
const chunks = lines.join('\n');

const out = tpl.replace(PLACEHOLDER, `\n${chunks}\n  `);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, out, 'utf8');

// 语法检查 + 校验内联数据能还原
try {
  new Function(out);            // eslint-disable-line no-new-func
} catch (e) {
  throw new Error('构建产物语法检查失败: ' + e.message);
}
const declared = out.match(/const POW_WASM_B64 = \[([\s\S]*?)\]\.join\(''\);/);
if (!declared) throw new Error('产物中找不到 POW_WASM_B64 数组');
const restored = declared[1].match(/'([A-Za-z0-9+/=]+)'/g).map((s) => s.slice(1, -1)).join('');
if (restored !== wasmB64) throw new Error('内联 base64 还原后与源文件不一致');

const sizeKB = (Buffer.byteLength(out) / 1024).toFixed(1);
console.log('built:', outPath);
console.log(`size: ${sizeKB} KB | wasm b64: ${wasmB64.length} chars in ${lines.length} chunks`);
