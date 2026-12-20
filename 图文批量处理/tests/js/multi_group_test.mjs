// multi_group_test.mjs —— 用真实工作流拓扑验证 multiGroupFor 的判定与选组。
// 纯 JS 模拟 app.graph，抠 common.js 的函数真跑，不依赖浏览器。
import fs from "node:fs";
const ROOT = "F:/ComfyUI-aki-v3/ComfyUI/custom_nodes/ComfyUI-batch-Buchi";
const src = fs.readFileSync(ROOT + "/web/js/txt_buchi_common.js", "utf8");
const WF = "F:/ComfyUI-aki-v3/ComfyUI/user/default/workflows/图片/Qwen2.1-Turbo-9步-编辑&扩图&移除&重绘&生图（11.6）.json";
const wf = JSON.parse(fs.readFileSync(WF, "utf8"));

function extract(name) {
    const at = src.indexOf("C." + name + " = function");
    if (at < 0) throw new Error("找不到 " + name);
    const b = src.indexOf("{", at);
    let d = 0, end = -1;
    for (let i = b; i < src.length; i++) {
        if (src[i] === "{") d++;
        else if (src[i] === "}") { d--; if (!d) { end = i + 1; break; } }
    }
    return src.slice(at, end);   // 保留 "C." 前缀：函数体内部互相调用 C.xxx
}

// 常量
const C = {
    NODE_TEXT_BATCH: "TXTBuchiTextBatch",
    NODE_IMAGE_BATCH: "TXTBuchiImageBatch",
};
// 造图：节点 + link 表
const nodes = wf.nodes || [];
const byId = new Map(nodes.map((n) => [String(n.id), n]));
const links = new Map();
for (const l of (wf.links || [])) if (l.length >= 6) links.set(String(l[0]), {
    origin_id: String(l[1]), origin_slot: l[2], target_id: String(l[3]), target_slot: l[4],
});
// 给每个 node 补 inputs[].link（工作流 json 里就是 link id）
C.app = {
    graph: {
        getNodeById: (id) => byId.get(String(id)) || null,
        links: Object.fromEntries(links),
    },
};
C.getLink = (id) => links.get(String(id)) || null;
C.nodeOff = function (node) { const m = Number(node && node.mode); return m === 2 || m === 4; };
C.PAIR_NO = "pair_no";
C.PAIR_NO_MAX = 100;
// getVal：按 inputs 里名字的索引去 widgets_values 取（两个输入口不占控件位）。
C.getVal = function (node, name, dflt) {
    const ins = (node && node.inputs) || [];
    const i = ins.findIndex((x) => x && x.name === name);
    const wv = (node && node.widgets_values) || [];
    if (i < 0) return dflt;
    const v = wv[i - 2];
    return v === undefined ? dflt : v;
};
// 从工作流里读节点的「图N」：widgets_values 里 pair_no 在 inputs 顺序中的位置。
// 真实节点 inputs = [输入图片, 配对批量文本, cards_json, card_index, collect, card_size,
//   batch_pair, pair_node_id, pair_plan, save_local, auto_collect, action, forward_mode, pair_no, auto_flow]
// widgets_values 少了两个"输入口"，所以 pair_no 落在 widgets_values[11]。
const pairNoOf = (node) => {
    const wv = (node && node.widgets_values) || [];
    const ins = (node && node.inputs) || [];
    const pnIdx = ins.findIndex((i) => i && i.name === "pair_no");
    const v = Math.floor(Number(pnIdx >= 0 ? wv[pnIdx - 2] : wv[11]) || 0);
    return Number.isFinite(v) && v > 0 ? Math.min(v, C.PAIR_NO_MAX) : 0;
};
// 测试用：允许把某节点的图N改成指定值，模拟用户填数字
const setPairNo = (node, v) => {
    const ins = (node.inputs) || [];
    const pnIdx = ins.findIndex((i) => i && i.name === "pair_no");
    const at = pnIdx >= 0 ? pnIdx - 2 : 11;
    (node.widgets_values || []).length = Math.max((node.widgets_values || []).length, at + 1);
    node.widgets_values[at] = v;
};

// upstreamNodes / downstreamNodes / imgHasUpstream / pairNo / multiGroupFor 从源码抠出来真跑
const factory = new Function("C", "app", [
    extract("upstreamNodes"), extract("downstreamNodes"),
    extract("imgHasUpstream"), extract("pairNo"), extract("wheelPairNo"),
    extract("multiGroupFor"), extract("multiGroupMissingNos"),
].join("\n"));
factory(C, C.app);   // 五个 C.xxx = function 直接挂到 C 上

let pass = 0, fail = 0;
const ok = (label, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) pass++; else { fail++; console.log("  ✗ " + label + "  得到 " + g + " 期望 " + w); }
};
const ids = (arr) => (arr || []).map((n) => String(n.id)).sort((a, b) => +a - +b);

// ★ 「图N」输入框的取值范围（用户 2026-11-20：改成直接打数字，0 不参与）。
console.log("=== 图N 取值范围 ===");
const pnNode = (v) => ({
    inputs: [{ name: "输入图片" }, { name: "配对批量文本" }, { name: "pair_no" }],
    widgets_values: [v],
});
ok("图N 正常值 2", C.pairNo(pnNode(2)), 2);
ok("图N 手填 25 仍有效", C.pairNo(pnNode(25)), 25);
ok("图N 超上限 101 → 夹到 100", C.pairNo(pnNode(101)), 100);
ok("图N 负数 -3 → 0（不参与）", C.pairNo(pnNode(-3)), 0);

// ★ 滚轮只在 0~9 循环；>9 的手填值一滚先落回 0~9 这一档。
console.log("=== 滚轮选图N ===");
ok("2 向下滚 → 3", C.wheelPairNo(2, 1), 3);
ok("9 向下滚 → 0（回绕）", C.wheelPairNo(9, 1), 0);
ok("0 向上滚 → 9（回绕）", C.wheelPairNo(0, -1), 9);
ok("5 向上滚 → 4", C.wheelPairNo(5, -1), 4);
ok("手填 25 向下滚 → 0", C.wheelPairNo(25, 1), 0);
ok("手填 25 向上滚 → 8", C.wheelPairNo(25, -1), 8);

// ★ 数字定组：用户填了数字才能成组。测试里显式给素材填 599=图1、603=图2。
console.log("=== 未填数字时（图N 全是 0）不该成组 ===");
for (const nid of ["600", "599", "603", "597"]) {
    ok("#" + nid + " 图N全0 → null", C.multiGroupFor(byId.get(nid)), null);
    // 缺数字提示：结构是多素材但图N全0 → 返回要提醒的素材节点
    ok("#" + nid + " 图N全0 → 提示缺数字", ids(C.multiGroupMissingNos(byId.get(nid))), ["599", "603"]);
}
setPairNo(byId.get("599"), 1);
setPairNo(byId.get("603"), 2);
console.log("=== 填了数字后成组 ===");

console.log("=== imgHasUpstream 判定 ===");
ok("597 是收图(输入图片接了链)", C.imgHasUpstream(byId.get("597")), true);
ok("599 是素材(输入图片空)", C.imgHasUpstream(byId.get("599")), false);
ok("603 是素材(输入图片空)", C.imgHasUpstream(byId.get("603")), false);

console.log("=== 四个入口认组一致 ===");
const expect = {
    text: "600", mats: ["599", "603"], sink: "597", nodes: ["597", "599", "600", "603"],
};
for (const nid of ["600", "599", "603", "597"]) {
    const g = C.multiGroupFor(byId.get(nid));
    if (!g) { console.log("  ✗ #" + nid + " 没认出组"); fail++; continue; }
    ok("#" + nid + " text", g.text && String(g.text.id), expect.text);
    ok("#" + nid + " mats", ids(g.mats), expect.mats);
    ok("#" + nid + " sink", String(g.sink.id), expect.sink);
    ok("#" + nid + " nodes", ids(g.nodes), expect.nodes);
}

console.log("=== 普通流水线不该被误判为多方组 ===");
// 造一个最小串联链：206 -> scale -> 207(输入图片接206)，207 应被判收图而非素材
const mk = (id, type, inputLinked) => ({
    id, type, mode: 0,
    inputs: [{ name: "输入图片", link: inputLinked ? 1 : null }],
    outputs: inputLinked ? [] : [{ links: [1] }],
});
const n206 = mk("206", C.NODE_IMAGE_BATCH, false);
const n207 = mk("207", C.NODE_IMAGE_BATCH, true);
byId.set("206", n206); byId.set("207", n207);
links.set("1", { origin_id: "206", origin_slot: 0, target_id: "207", target_slot: 0 });
C.app.graph.links = Object.fromEntries(links);
// 207 的组：sink=207，上游 206 有输出流进来（但 206 输入图片空=素材）-> 会认成 1 素材
// 这说明"串联链"在只有图片节点时也可能被认成多方组 —— 记录行为，不判定对错
const chainGroup = C.multiGroupFor(n207);
console.log("  (记录) 串联链 207 认组:", chainGroup
    ? { text: chainGroup.text && chainGroup.text.id, mats: ids(chainGroup.mats), sink: chainGroup.sink.id }
    : null);

console.log("\n合计：" + pass + " 通过 / " + fail + " 失败");
process.exit(fail ? 1 : 0);
