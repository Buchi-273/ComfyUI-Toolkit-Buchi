/**
 * 人偶模型数据加载器
 * ==================
 * 读取本插件自己的紧凑人偶资源（web/assets/doll.v1.bin）。
 *
 * 这个格式是我们自己定义的，和任何第三方插件的格式无关：
 *   magic  "PSDOLL01"        8 字节
 *   uint32 json 长度
 *   JSON 头（补空格对齐到 4 字节）
 *   数据区（紧密排列，各段 offset/length 写在 JSON 头里）
 *
 * 数据来源是 MakeHuman body pack（CC0 1.0，公有领域），
 * 由 tools/build_doll_asset.py 从原始文件里抽出基础网格与蒙皮数据
 * （剔除 562 个形变目标，82.2MB -> 1.1MB）。
 *
 * 注意：本文件故意用 .mjs 后缀。
 * ComfyUI 会递归自动加载 WEB_DIRECTORY 下所有 **.js**，但不会碰 .mjs ——
 * 这样 three.js（1.3MB）就不会在每次打开 ComfyUI 时白拖一遍，
 * 只有真正打开操作台面板时才按需 import。
 */

export const MAGIC = "PSDOLL01";

/** 取某个数据段的 TypedArray 视图（零拷贝） */
function sectionView(buffer, dataStart, sec, kind) {
  const off = dataStart + sec.offset;
  const n = sec.length;
  const need = kind === "u16" ? 2 : 4;
  if (off % need !== 0) {
    // 对齐不满足就只能拷贝一份（build 脚本已保证对齐，这里留着是防御）
    const bytes = new Uint8Array(buffer, off, n * need);
    return pick(bytes.slice().buffer, kind, n);
  }
  return pick(buffer, kind, n, off);
}

function pick(buf, kind, n, off) {
  off = off || 0;
  if (kind === "f32") return new Float32Array(buf, off, n);
  if (kind === "u16") return new Uint16Array(buf, off, n);
  if (kind === "u32") return new Uint32Array(buf, off, n);
  throw new Error("未知的数据类型: " + kind);
}

/**
 * 解析人偶资源。
 * @param {ArrayBuffer} buffer
 */
export function parseDoll(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 12) throw new Error("人偶资源文件太短，可能没下载完整");

  let magic = "";
  for (let i = 0; i < 8; i++) magic += String.fromCharCode(bytes[i]);
  if (magic !== MAGIC) {
    throw new Error("人偶资源格式不对（magic 是 " + magic + "，应为 " + MAGIC + "）");
  }

  const dv = new DataView(buffer);
  const jsonLen = dv.getUint32(8, true);
  const jsonStart = 12;
  const jsonEnd = jsonStart + jsonLen;
  if (jsonEnd > bytes.length) throw new Error("人偶资源的 JSON 头越界，文件可能不完整");

  const jsonText = new TextDecoder("utf-8").decode(bytes.subarray(jsonStart, jsonEnd));
  const header = JSON.parse(jsonText);

  const dataStart = jsonEnd;
  const secs = header.sections;
  for (const k of ["positions", "uvs", "indices", "skinIndices", "skinWeights"]) {
    if (!secs[k]) throw new Error("人偶资源缺少数据段: " + k);
  }

  const bones = header.bones || [];
  const boneIndex = {};
  bones.forEach((b, i) => { boneIndex[b.name] = i; });

  return {
    version: header.version,
    vertexCount: header.vertexCount,
    triCount: header.triCount,
    upAxis: header.upAxis || "Y",
    positions: sectionView(buffer, dataStart, secs.positions, "f32"),
    uvs: sectionView(buffer, dataStart, secs.uvs, "f32"),
    indices: sectionView(buffer, dataStart, secs.indices, "u32"),
    skinIndices: sectionView(buffer, dataStart, secs.skinIndices, "u16"),
    skinWeights: sectionView(buffer, dataStart, secs.skinWeights, "f32"),
    bones,
    boneIndex,
    attribution: header.attribution || null,
    /** 方便调试：取出某根骨 */
    bone(name) {
      const i = boneIndex[name];
      return i === undefined ? null : bones[i];
    },
  };
}

/** 从 URL 加载（浏览器用） */
export async function loadDoll(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("人偶资源读取失败（HTTP " + res.status + "）");
  return parseDoll(await res.arrayBuffer());
}

// 顺带挂到全局，方便在浏览器控制台里手动排查
if (typeof globalThis !== "undefined") {
  globalThis.PoseStationDoll = { MAGIC, parseDoll, loadDoll };
}
