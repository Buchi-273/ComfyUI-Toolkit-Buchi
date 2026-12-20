// pair_rounds_test.mjs —— C.pairRounds 纯函数回归
// 从 common.js 源码里把函数抠出来真跑，不依赖浏览器 / ComfyUI。
import fs from "node:fs";

const ROOT = "F:/ComfyUI-aki-v3/ComfyUI/custom_nodes/ComfyUI-batch-Buchi";
const src = fs.readFileSync(ROOT + "/web/js/txt_buchi_common.js", "utf8");

// 抠 C.pairRounds = function (...) {...};  —— 用大括号配平，避免正则吃到后面的函数
function extract(name) {
    const at = src.indexOf("C." + name + " = function");
    if (at < 0) throw new Error("找不到 " + name);
    const braceAt = src.indexOf("{", at);
    let depth = 0, end = -1;
    for (let i = braceAt; i < src.length; i++) {
        const ch = src[i];
        if (ch === "{") depth++;
        else if (ch === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) throw new Error(name + " 大括号没配平");
    return src.slice(at, end).replace(/^C\./, "");   // "C.pairRounds = ..." -> "pairRounds = ..."
}

const factory = new Function("let " + extract("pairRounds") + "; return { pairRounds };");
const { pairRounds } = factory();
const C = { pairRounds };

let pass = 0, fail = 0;
function ok(label, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; }
    else { fail++; console.log("  ✗ " + label + "\n      得到 " + g + "\n      期望 " + w); }
}
// 把一个 [[len,...],...] 的长度表变成 groups（每方放 len 个占位对象）
const G = (...lens) => lens.map((n) => Array.from({ length: n }, (_, i) => i));

console.log("=== 纯函数真跑 ===");
// 情况1-A：1文 × 3图 -> 文恒0，图 0/1/2
ok("情况1-A n", pairRounds(G(1, 3)).n, 3);
ok("情况1-A seq", pairRounds(G(1, 3)).seq, [[0, 0], [0, 1], [0, 2]]);
// 情况1-B：3文 × 1图 -> 文 0/1/2，图恒0
ok("情况1-B n", pairRounds(G(3, 1)).n, 3);
ok("情况1-B seq", pairRounds(G(3, 1)).seq, [[0, 0], [1, 0], [2, 0]]);
// 情况1-C：3文 × 4图 -> 以少的为准，两边 0/1/2
ok("情况1-C n", pairRounds(G(3, 4)).n, 3);
ok("情况1-C seq", pairRounds(G(3, 4)).seq, [[0, 0], [1, 1], [2, 2]]);
// 情况2-A：1文 × 1图 × 3图
ok("情况2-A n", pairRounds(G(1, 1, 3)).n, 3);
ok("情况2-A seq", pairRounds(G(1, 1, 3)).seq, [[0, 0, 0], [0, 0, 1], [0, 0, 2]]);
// 情况2-B：3文 × 1图 × 1图
ok("情况2-B n", pairRounds(G(3, 1, 1)).n, 3);
ok("情况2-B seq", pairRounds(G(3, 1, 1)).seq, [[0, 0, 0], [1, 0, 0], [2, 0, 0]]);
// 情况2-C：3文 × 4图 × 5图 -> 以最少(3)为基数
ok("情况2-C n", pairRounds(G(3, 4, 5)).n, 3);
ok("情况2-C seq", pairRounds(G(3, 4, 5)).seq, [[0, 0, 0], [1, 1, 1], [2, 2, 2]]);
// 1文3图（4方）：1文 × 1图 × 1图 × 4图
ok("1文3图 n", pairRounds(G(1, 1, 1, 4)).n, 4);
ok("1文3图 seq", pairRounds(G(1, 1, 1, 4)).seq,
    [[0, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, 2], [0, 0, 0, 3]]);
// 全是1 -> n=1
ok("全1 n", pairRounds(G(1, 1, 1)).n, 1);
ok("全1 seq", pairRounds(G(1, 1, 1)).seq, [[0, 0, 0]]);
// 任一方为0 -> n=0
ok("有空方 n", pairRounds(G(3, 0)).n, 0);
ok("有空方 seq", pairRounds(G(3, 0)).seq, []);
// 空 groups
ok("空groups", pairRounds([]), { n: 0, seq: [] });
ok("null容错", pairRounds(null), { n: 0, seq: [] });
// 两方都是1张（最常见：1文1图）-> 1轮
ok("1文1图", pairRounds(G(1, 1)), { n: 1, seq: [[0, 0]] });

console.log("=== 接线口径断言（源码）===");
const ok2 = (label, cond) => { if (cond) pass++; else { fail++; console.log("  ✗ " + label); } };
ok2("common.js 导出了 C.pairRounds", /C\.pairRounds\s*=\s*function/.test(src));
const imgSrc = fs.readFileSync(ROOT + "/web/js/txt_buchi_image.js", "utf8");
const txtSrc = fs.readFileSync(ROOT + "/web/js/txt_buchi_text.js", "utf8");
ok2("image.js 定义了统一入口 runMultiGroup（挂到公共模块供跨文件调用）",
    /(window\.TxtBuchiCommon|C)\.runMultiGroup\s*=\s*async/.test(imgSrc));
ok2("image.js 统一入口调用 pairRounds", /pairRounds\s*\(/.test(imgSrc));
ok2("image.js 运行前端/执行后端都接管多方组", (imgSrc.match(/multiGroupFor\(node\)/g) || []).length >= 2);
ok2("text.js 运行后端调用统一入口", /multiGroupFor\(node\)[\s\S]{0,200}?runMultiGroup/.test(txtSrc));

console.log("\n合计：" + pass + " 通过 / " + fail + " 失败");
process.exit(fail ? 1 : 0);
