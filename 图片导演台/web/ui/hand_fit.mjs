/**
 * BUCHI 图片导演台 · 手部 21 点 → 人偶手部状态
 * =============================================
 *
 * 为什么单独成一个模块
 * --------------------
 * 2026-11-01 用户给了《真人图片手部动作识别与人偶姿态精准映射》规范，第 6 条明确要求
 * 「建立独立的手部映射模块」。审计后的真相比预想的尴尬得多：
 *
 *   SAM 3D Body **本来就输出 21 点手部关键点**（2D 的 `hands`、3D 的 `j3dHands`，
 *   左右手分开，233 张里覆盖 225/228 张 = 96.6%/97.9%）。人偶模型也**本来就有
 *   30 根手指骨**（index/middle/ring/pinky/thumb 各 3 节 × 2 手），`app.mjs` 里的
 *   `applyFingers()` 早就能驱动它们。
 *
 *   缺的那一环是：**从来没有人把 21 点算成手指状态**。
 *   `pose_fit3d.mjs` 只取了 `j3dHands[side][9]`（中指根）一个点去定手骨朝向，
 *   其余 20 点直接丢掉；`gallery_poses.mjs` 里 233 张预设的 `curl` 数量是 **0**，
 *   所以每张人偶图的手指都是 `newHand()` 默认的半张开状态 —— 不是"解错了"，
 *   是"从来没设过"。
 *
 * 三条硬约束（都是拿数据量出来的，不是估计）
 * ------------------------------------------
 * ① **坐标系不同源。** `j3d` 是「髋相对」系，`j3dHands` 却是**世界系**：
 *    实测 `j3dHands.l[0] - j3dHip == j3d[7]`（差值恰好 = j3dHip 的 0.907m）。
 *    旧代码只用 `nz(sub(mcp, wrist))` 取方向，两点同差一个平移所以侥幸没错；
 *    但任何要用**位置**的地方都会差 90.7cm。这里统一减根（`toHipRelative`）。
 *
 * ② **手部尺度与身体不同源。** 照片侧掌长（腕→中指根）中位 **7.5cm**，
 *    人偶自身 **10.0cm**（doll.v1.bin 实测），约 0.75 倍；掌长/掌宽照片 1.32、
 *    人偶 1.52。所以**绝对不能搬坐标**，只能搬**角度** —— 弯曲角是尺度无关量，
 *    这是唯一不会因为比例差而把人偶手指拉变形做法。
 *
 * ③ **"哪面是掌心"不需要判断。** 只需要把照片里的手掌朝向搬到人偶上，
 *    不需要知道它叫掌心还是手背。照片和人偶用**同一个公式**
 *    `cross(食指根−腕, 小指根−腕)`，两边解剖定义一致，符号自然一致。
 *    额外判号反而危险：判错了就是"手背贴脸"。
 *
 * 输出什么
 * --------
 *   palmN     世界系单位向量（掌面法向）。调用方要按身体坐标系转三分量再给人偶，
 *             见 contact.mjs 的 `photoFrame` / `bodyFrameDir` —— 那套已经验证过
 *             「照片右-0.32/上-0.92/前+0.24 → 人偶右-0.33/上-0.92/前+0.24」。
 *   fingerDir 腕 → 中指根，表示手掌指向。
 *   curl      每根手指 0–1（1 = 完全握紧），直接对应 `data.mjs` 的 FINGERS.max 角度。
 *   spread    每根手指 0–1（0.5 = 中性），配合 SPREAD_MAX 用。
 *   grade     HIGH / MEDIUM / LOW —— LOW 时**不生成手指姿势**（规范第七章）。
 */
import { v, nz, clamp } from "./engine.mjs";
import { SPREAD_MAX, FINGERS } from "./data.mjs";

/* ═══════════════ 1. 21 点编号（OpenPose 约定，不可改） ═══════════════
 *
 * 编号顺序已实测自检：459/466 只手符合「中指(9-12) 全手最长」，
 * 其余 7 例是手指弯曲导致直线距离变化，不是编号错。
 * 保留原始定义，不做任何重排 —— 规范第三章要求「必须保留其原始关键点定义和编号映射」。
 */
export const HAND_PTS = {
  wrist: 0,
  thumb: [1, 2, 3, 4],   // CMC → MCP → IP → TIP
  index: [5, 6, 7, 8],   // MCP → PIP → DIP → TIP
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  pinky: [17, 18, 19, 20],
};
export const FINGER_IDS = ["thumb", "index", "middle", "ring", "pinky"];

/** 腕 → 中指根（掌长）的真人参考值，用来判「这只手的数据可不可信」 */
const PALM_LEN_RANGE = [0.055, 0.135];

/* ═══════════════ 手型六档模板（2026-11-04，GPT 评审 P0） ═══════════════
 *
 * 为什么要有这个：以前 MediaPipe 没结果时，代码给五指**同一个** curl 值
 * （`curl[id] = base`），conf 不足时更是直接 0.20 —— 那是「有值但没信息」：
 * 既不像张开也不像握拳，人偶会摆出一只莫名其妙半蜷的手，而且 UI 还当识别结果显示。
 *
 * 现在改成人工调过的六档向量（逐指不同值）。数值来源：data.mjs 的 HAND_PRESETS
 * （「完全张开 / 自然放松 / 半握拳 / 握拳 / 指向前方」是人手调好的，直接复用），
 * 「捏合」是本次新增。⚠️ 改这里要同步 data.mjs 的 HAND_PRESETS（那是 UI 下拉用的）。
 *
 * s = 整手张合基准（0 收拢 / 1 张开），逐指夹角只在可信时叠 +/-0.10。
 */
export const HAND_TIERS = {
  open: { c: { thumb: 0.05, index: 0.03, middle: 0.03, ring: 0.03, pinky: 0.04 }, s: 1.00 },
  relax: { c: { thumb: 0.18, index: 0.22, middle: 0.24, ring: 0.26, pinky: 0.28 }, s: 0.32 },
  soft: { c: { thumb: 0.30, index: 0.55, middle: 0.58, ring: 0.56, pinky: 0.50 }, s: 0.20 },
  fist: { c: { thumb: 0.52, index: 0.98, middle: 1.00, ring: 0.98, pinky: 0.92 }, s: 0.06 },
  point: { c: { thumb: 0.42, index: 0.04, middle: 0.50, ring: 0.66, pinky: 0.74 }, s: 0.24 },
  pinch: { c: { thumb: 0.46, index: 0.60, middle: 0.18, ring: 0.14, pinky: 0.12 }, s: 0.18 },
};

/**
 * 按整手离散度选档。
 *
 * 阈值来源：`s3` 的实测范围是 0.45（收拢）~1.05（张开），人偶静止张开手 = 0.825。
 * 所以 ≥0.70 当张开、0.55~0.70 自然半屈、0.42~0.55 轻握、<0.42 握拳。
 *
 * ⚠️ `conf !== "high"` 时**一律给自然半屈**，不按 s3 硬选 —— 那时 s3 本身是噪声
 * （2D/3D 两个视图张开度相关只有 r=0.082，见 analyzeHand 注释），按它选档
 * 等于让手指每张卡随机换形状。
 */
/* ── 三节分配表（2026-11-05 · D-02，GPT 第 9 轮裁定 E3）──────────────
 *
 * 旧行为（已删）：tier 回退把档位模板的**单个** curl 复制给三节
 * `{mcp:c, pip:c, dip:c}`，再各自乘 `FINGERS.max[i]`。三节同值 → 等比例缩放，
 * 而三节上限并不等比（食指 84/100/74），结果 DIP 相对过度、指尖外翘成爪状。
 *
 * 新行为：**档位总屈曲不变，按解剖比例分给三节**，PIP 承担主要屈曲。
 *   open  近伸直，三节近似均分（本来总角就只有 8° 量级）
 *   soft  MCP 收、PIP 主导、DIP 跟随
 *   fist  三节都接近各自上限（握拳本来就该三节全屈）
 * relax 不用比例，直接给 GPT 批准的绝对值 20/32.5/15（见 TIER_RELAX_DEG）。
 *
 * ⚠️ 拇指**不在此表内**：`thumb_01/02/03` 是掌骨/近节/远节（CMC/MCP/IP），
 * 现行 `[mcp, ip, 0.85×ip]` 喂给这三段是**错位一位**的，且 `[52,68,44]` 不符解剖。
 * GPT 明确「本轮不批准给拇指编造四档数值」，要求先核对骨骼轴向，所以拇指
 * 保持原样不动，等拇指独立标定后再改。
 */
const TIER_JOINT_RATIO = {
  open: [0.36, 0.40, 0.24],
  soft: [0.28, 0.48, 0.24],
  fist: [0.335, 0.39, 0.275],
  point: [0.28, 0.48, 0.24],
  pinch: [0.28, 0.48, 0.24],
};
/** relax 的三节目标角（度）：GPT 第 9 轮批准的 D 方案绝对值 */
const TIER_RELAX_DEG = [20, 32.5, 15];
/** 哪几个档位走绝对值；其余走比例 */
const TIER_ABS_DEG = { relax: TIER_RELAX_DEG };

/**
 * 档位 + 整手 curl → 三节归一化屈曲 `[MCP, PIP, DIP]`（**唯一实现**，2026-11-05）。
 *
 * 抽出来的原因：两处都要同一套分配，不能各写一份。
 *   · `jointsOf()` 的 tier 回退（识别链路，写进卡）
 *   · `app.mjs` 的 `charHandOf()`（载入卡片时按 `fingers2.tier` 现算）
 * 两份实现一旦漂移，同一张卡"识别时"和"载入时"的手型就不一样了。
 *
 * `max` = 该指三节最大屈曲（度），来自 FINGERS[*].max。
 * `isThumb` = 拇指保持旧行为（三节同值），因为 `thumb_01/02/03` 是
 * CMC/MCP/IP，与 `{mcp,pip,dip}` 错位一位，GPT 未批准给拇指编四档数值。
 */
/* 拇指独立三节比例（CMC / MCP / IP），不再与四指共用或三节同值。
 * thumb_01 = CMC（掌骨根，偏小幅对掌/内收），thumb_02 = MCP（主弯），thumb_03 = IP（跟随）。 */
const THUMB_TIER_RATIO = {
  open: [0.30, 0.40, 0.30],
  relax: [0.26, 0.42, 0.32],
  soft: [0.24, 0.44, 0.32],
  fist: [0.28, 0.42, 0.30],
  point: [0.26, 0.44, 0.30],
  pinch: [0.32, 0.40, 0.28],
};

export function tierTriple(tierKey, max, c, isThumb, fid) {
  const cc = Number.isFinite(c) ? c : 0.2;
  if (isThumb) {
    const tr = (tierKey && THUMB_TIER_RATIO[tierKey]) || THUMB_TIER_RATIO.relax;
    const T = cc * (max[0] + max[1] + max[2]);
    return [
      clamp((T * tr[0]) / max[0], 0, 1),
      clamp((T * tr[1]) / max[1], 0, 1),
      clamp((T * tr[2]) / max[2], 0, 1),
    ];
  }
  const absDeg = tierKey ? TIER_ABS_DEG[tierKey] : null;
  if (absDeg) {
    /* 2026-11-10 · 半身手势专项（用户任务书 WP3）：**绝对值分支原来完全忽略逐指 curl**。
     *
     * 现场：「下巴下比双V」的卡里逐指 curl 明明是 V —— 食指 0.085 / 中指 0.10 /
     * 无名指 0.617 / 小指 0.704，但 relax 档返回的是写死的 [20, 32.5, 15]，
     * 四根指头拿到**同一组角**，V 手势被抹成「四指均匀半屈的手」。
     * 全库实测：466 只手里有 251 只是 relax 档，其中 64 只逐指 curl 与档位标称值
     * 偏离 >0.15 —— 也就是这 64 只的形状信息在载入时被丢掉了。
     *
     * 修法（不改编解剖比例、只改幅度）：三节比例仍是档位批准的 20/32.5/15，
     * 整体幅度按 `c / 该指在该档位的标称 curl` 缩放。
     *   · c ≈ 标称 → 缩放 ≈ 1，输出与改动前逐位一致（251 只里的 187 只不受影响）；
     *   · c 远小于标称（伸指）→ 折角变小，手指真的伸直；
     *   · c 远大于标称（蜷指）→ 折角变大直到各自上限。
     * 不传 `fid` 时退回整手标称均值（0.25），行为仍是「幅度缩放」，不会变成老行为，
     * 避免有调用点忘了传就静默退化。 */
    const nom = (tierKey && HAND_TIERS[tierKey] && HAND_TIERS[tierKey].c) || null;
    const cNom = (nom && fid && Number.isFinite(nom[fid])) ? nom[fid] : 0.25;
    const s = cNom > 1e-6 ? cc / cNom : 1;
    return [
      clamp((absDeg[0] * s) / max[0], 0, 1),
      clamp((absDeg[1] * s) / max[1], 0, 1),
      clamp((absDeg[2] * s) / max[2], 0, 1),
    ];
  }
  const ratio = (tierKey && TIER_JOINT_RATIO[tierKey]) || TIER_JOINT_RATIO.soft;
  const T = cc * (max[0] + max[1] + max[2]);
  return [
    clamp((T * ratio[0]) / max[0], 0, 1),
    clamp((T * ratio[1]) / max[1], 0, 1),
    clamp((T * ratio[2]) / max[2], 0, 1),
  ];
}

function tierOf(s3, conf) {
  if (conf !== "high" || s3 == null) return "relax";
  if (s3 >= 0.70) return "open";
  if (s3 >= 0.55) return "relax";
  if (s3 >= 0.42) return "soft";
  return "fist";
}

/* ── 逐指形态分类（2026-11-04，GPT 评审 T2）──
 *
 * 为什么单靠 `s3` 不够：s3 是**整手张合度**，它分不出
 *   「张开但五指并拢」/「只伸食指(point)」/「拇指食指对捏(pinch)」——
 * 这三种手的张合度可以完全一样（point 其余四指收拢时 s3 甚至比 relax 更低）。
 * 只有拿到**逐指 curl** 才能分，所以这条分类器只在有 MediaPipe 逐指时启用；
 * 没逐指就诚实地停在 4 档（open/relax/soft/fist），不猜 point/pinch。
 *
 * 判据（阈值取 MP 实测 curl 分布的直觉分界，不是拟合出来的）：
 *   point : 食指伸(≤0.30) 且 中/无名/小指都蜷(≥0.55)
 *   fist  : 四指全蜷(≥0.60)
 *   open  : 四指全伸(≤0.35)
 *   其余按均值落 relax / soft
 *
 * 【pinch 不进自动分类（2026-11-04 实测否决）】
 * 先按「拇指与食指都在中间段 + 其余指较伸」写过一版，270 只可判手上触发 36 只 13.3%，
 * 逐只核对后全是**抓握类**（抱膝/抱腿/握脚踝/撑地），不是捏。
 * 收紧到「拇指≥0.40、食指≥0.45、差≤0.20、其余≤0.30」后触发 **0 只**。
 * 也就是说这批素材里没有真捏的手，这两组数字证明的是同一件事：
 * 现有特征（5 个 curl）**分不出捏合**，松判只会在抓握手上误报。
 * 所以 pinch 只保留为模板（手动选/UI 用），自动路径不产出。
 */
export function tierByCurl(curl) {
  const g = (id) => (curl && typeof curl[id] === "number" ? curl[id] : null);
  const f = [g("index"), g("middle"), g("ring"), g("pinky")];
  if (f.some((x) => x == null)) return null;
  const ext = f.filter((x) => x <= 0.30).length;
  const flex = f.filter((x) => x >= 0.55).length;
  const mean = f.reduce((a, b) => a + b, 0) / 4;
  if (f[0] <= 0.30 && f[1] >= 0.55 && f[2] >= 0.55 && f[3] >= 0.55) return "point";
  if (flex === 4) return "fist";
  if (ext === 4) return "open";
  if (mean >= 0.55) return "soft";
  return "relax";
}

/* ── 逐指档位（2026-11-05 · D-01）──────────────────────────────────────
 *
 * 为什么要有这一层：`tier` 是**整手一个标签**，它回答不了
 * 「食指点唇、其余四指半握」这类混合手型 —— 整手判 open，五指就一起放平。
 * 而 `joints` 本来已经是逐指的（rtmw2d 实测 / mp），有证据就该按指表达，
 * 不该被整手档压平。
 *
 * 判据刻意**复用 tierByCurl 的同一套阈值**（≤0.30 伸 / ≥0.55 蜷），
 * 只是把「四指统计」换成「单指代表值」，保证两处口径可追溯、不各说各话：
 *   rep = 拇指 ip ?? mcp；其余 pip ?? mcp
 *   （PIP 屈曲幅度最大、也最不容易被掌弓/投影污染，是最稳的整指代表值）
 *
 * ⚠️ 没有逐指观测（`observed=false`）时**一律返回 null，不猜**。
 * 那批手（全库 189/462 = 40.9%）的 joints 本来就是整手档模板，
 * 再给它编一套逐指档 = 把模板包装成观测，违反「不可信手指不套模板」。
 */
export function tierOfFinger(rep) {
  if (!Number.isFinite(rep)) return null;
  if (rep <= 0.30) return "open";
  if (rep <= 0.55) return "relax";
  if (rep <= 0.80) return "soft";
  return "fist";
}

/**
 * 逐指档位。
 * @param {object|null} joints  jr.joints（{mcp,pip,dip} / 拇指 {mcp,ip}）
 * @param {boolean} observed    joints 是否来自实测（rtmw2d / mp）
 * @returns {{tiers:object, src:string, mixed:boolean, rep:object|null}}
 *   src  "obs" = 由逐指实测判出；"none" = 无观测，全部 null（不是"全 relax"）
 *   mixed true = 五指至少两种档（= 整手单一 tier 表达不了的手型）
 */
export function fingersTierOf(joints, observed) {
  const tiers = {};
  for (const id of FINGER_IDS) tiers[id] = null;
  if (!observed || !joints) return { tiers, src: "none", mixed: false, rep: null };
  const rep = {};
  for (const id of FINGER_IDS) {
    const j = joints[id];
    if (!j) continue;
    const r = id === "thumb"
      ? (Number.isFinite(j.ip) ? j.ip : j.mcp)
      : (Number.isFinite(j.pip) ? j.pip : j.mcp);
    if (!Number.isFinite(r)) continue;
    rep[id] = +r.toFixed(3);
    tiers[id] = tierOfFinger(r);
  }
  const uniq = new Set(Object.values(tiers).filter(Boolean));
  return { tiers, src: uniq.size ? "obs" : "none", mixed: uniq.size >= 2, rep };
}

/* ═══════════════ 手型判据：为什么不用「逐指弯曲角」 ═══════════════
 *
 * 先试过最标准的做法 —— 每根手指「1 − 直线/弧长」，实测结果**不可用**：
 *
 *   全库 466 只手，食指 curl 中位 **0.035**，p99 仅 **0.12**（2D 点 p99 才 0.33）。
 *   连「握拳贴脸（撒娇）」这种明确握拳的手，算出来也只有 0.12；
 *   最大值 0.28 出现在「招财猫猫爪手势」（本来就只是微弯）。
 *
 * 也就是说 SAM 3D Body 的手部 21 点**几乎总是回归到半伸直的平均手型**，
 * 逐关节弯曲的信息基本没有留在数据里。原因很清楚：掌长在 896×1184 的图里
 * 只有 20~30 像素，手部子模型的输入分辨率根本撑不住 15 个指关节。
 *
 * 再试第二个判据 —— **指尖离散度**（五个指尖两两距离均值 ÷ 掌长），它有区分力：
 *
 *   实测 3D 范围 0.45（收拢）~ 1.05（张开），中位 0.67；
 *   最低端正是「双臂过头」「背后交握」「招财猫猫爪」，最高端正是「V字」「踮脚张开」。
 *   人偶静止的张开手实测 **0.825**（doll.v1.bin 指骨）。3 倍动态范围，可用。
 *
 * 所以最终方案（对应规范第七章：可靠的就用，不可靠的不许装）：
 *   · 掌向     三点叉乘         —— 基线宽，可靠
 *   · 整手张合 指尖离散度       —— 只在「grade=HIGH 且 2D/3D 一致」时采用，
 *                                  否则给人偶静止手型（见 analyzeHand 的 conf）
 *   · 逐指差异 **已删除（2026-11-02）** —— 第二轮实测：各指指尖伸展度的
 *                                  P10~P90 跨度只有 0.05，且食指恒为最伸
 *                                  （解剖上该是中指），是子模型噪声不是手型。
 *   · 单指独立动作（比心、指人）—— **明确做不到**，见 `limits` 字段，交用户手调
 */
const TIPS = [4, 8, 12, 16, 20];

/** 把 `[x,y,z]` 或 `{x,y,z}` 统一成对象（2D 点只有两维，z 补 0）。
 *  ⚠️ 不能直接用 `.x` 取数组元素 —— 会得到 NaN，然后整只手的 `open` 悄悄退回默认值，
 *  表现为"所有手型一模一样"（2026-11-01 踩过：466 只手 curl 全是 0.20）。 */
function asVec(q) {
  if (!q) return null;
  if (Array.isArray(q)) {
    return q.length >= 2 && Number.isFinite(q[0]) && Number.isFinite(q[1])
      ? { x: q[0], y: q[1], z: Number.isFinite(q[2]) ? q[2] : 0 }
      : null;
  }
  return Number.isFinite(q.x) && Number.isFinite(q.y)
    ? { x: q.x, y: q.y, z: Number.isFinite(q.z) ? q.z : 0 }
    : null;
}

/** 指尖离散度：五指尖两两距离均值 ÷ 掌长（腕→中指根）。无量纲，尺度无关。 */
function tipSpread(pts, dist) {
  const w = asVec(pts[HAND_PTS.wrist]);
  const m = asVec(pts[HAND_PTS.middle[0]]);
  if (!w || !m) return null;
  const palm = dist(w, m);
  if (!(palm > 1e-6) || !Number.isFinite(palm)) return null;
  let sum = 0, n = 0;
  for (let i = 0; i < TIPS.length; i++) {
    for (let j = i + 1; j < TIPS.length; j++) {
      const a = asVec(pts[TIPS[i]]), b = asVec(pts[TIPS[j]]);
      if (!a || !b) continue;
      sum += dist(a, b);
      n++;
    }
  }
  return n ? sum / n / palm : null;
}

const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** 参照值（都是实测） */
const SPREAD_TIGHT = 0.45;    // 收拢：照片侧 3D 离散度最低档
const SPREAD_OPEN = 1.05;     // 张开：照片侧 3D 离散度最高档
const DOLL_OPEN = 0.825;      // 人偶静止张开 hand = 这个值（doll.v1.bin 指骨实测）


/* ═══════════════ 2. 向量小工具（与 contact.mjs 同约定，不导出以免耦合） ═══════════════ */
const sub = (a, b) => v(a.x - b.x, a.y - b.y, a.z - b.z);
const add = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
const mul = (a, k) => v(a.x * k, a.y * k, a.z * k);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a) => Math.hypot(a.x, a.y, a.z);
const cross = (a, b) => v(
  a.y * b.z - a.z * b.y,
  a.z * b.x - a.x * b.z,
  a.x * b.y - a.y * b.x,
);

/* ═══════════════ 3. 坐标系：世界系 → 髋相对系 ═══════════════
 *
 * `j3dHands` 是**世界系**（y 从地面算），`j3d` / `j3dHip` 是**髋相对**。
 * 后端 `_kp3d_doll` 里 `return body - hip_mid[None, :], hands, hip_mid` —— body 减了根，
 * hands **原样返回**，所以两者差一个髋高。这是后端的疏漏，但改后端会动到
 * photo_export / 别的消费方的契约，所以在**前端统一转**，后端契约保持不变。
 *
 * @param {{l?:number[][], r?:number[][]}} j3dHands  后端契约里的双手 21 点
 * @param {number[]|null} j3dHip                     髋中点（= 世界系减多少）
 * @returns {{l|null, r|null, shifted:boolean}}
 */
export function toHipRelative(j3dHands, j3dHip) {
  if (!j3dHands) return { l: null, r: null, shifted: false };
  const hip = Array.isArray(j3dHip) && j3dHip.length >= 3 ? j3dHip : null;
  const conv = (pts) => {
    if (!Array.isArray(pts) || pts.length < 21) return null;
    const out = [];
    for (const q of pts) {
      if (!q || q.length < 3) { out.push(null); continue; }
      const x = +q[0], y = +q[1], z = +q[2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { out.push(null); continue; }
      out.push(hip ? [x - hip[0], y - hip[1], z - hip[2]] : [x, y, z]);
    }
    return out;
  };
  return { l: conv(j3dHands.l), r: conv(j3dHands.r), shifted: !!hip };
}

/* ═══════════════ 4. 单只手 → 掌向 + 手指状态 ═══════════════ */

const P3 = (pts, i) => {
  const q = pts[i];
  return q && q.length >= 3 && Number.isFinite(q[0]) ? v(q[0], q[1], q[2]) : null;
};

/**
 * 一根手指的「收拢程度」原始值：`1 − 直线/弧长`。
 *
 * ⚠️ 这个量**不能直接当 curl 用** —— 实测全库中位仅 0.035、p99 只有 0.12，
 * 连「握拳贴脸」都只有 0.12（详见文件头「手型判据」一节）。它留在这里的唯一用途
 * 是给**同一只手的五根手指之间做相对排序**：哪根更弯、哪根更直。
 * 绝对值一律由 `tipSpread` 的整手张开度给。
 *
 * 用它的原因：全程只有距离运算，不需要知道掌面朝哪，也就不受法向符号影响。
 *
 * ⚠️ 2026-11-02 起它**不再参与 curl 计算**（逐指差异被证明是噪声，见 analyzeHand），
 * 导出只为了让诊断脚本能继续量「逐指到底有没有信息」，别删。
 *
 * @returns {number|null} 0–1（越大越弯）
 */
export function curlOf(pts, chain) {
  const p = chain.map((i) => P3(pts, i));
  if (p.some((q) => !q)) return null;
  let arc = 0;
  for (let i = 1; i < p.length; i++) arc += len(sub(p[i], p[i - 1]));
  const straight = len(sub(p[p.length - 1], p[0]));
  if (!(arc > 1e-6)) return null;
  return clamp(1 - straight / arc, 0, 1);
}

/**
 * 掌面法向：`cross(食指根−腕, 小指根−腕)`。
 *
 * 只取方向，不判「掌/背」—— 照片与人偶用同一公式，符号自动一致。
 * 用食指根与小指根（而不是中指根）张成的平面最"宽"，对关键点抖动最不敏感。
 */
export function palmNormal(pts) {
  const w = P3(pts, HAND_PTS.wrist);
  const i = P3(pts, HAND_PTS.index[0]);
  const p = P3(pts, HAND_PTS.pinky[0]);
  if (!w || !i || !p) return null;
  const n = cross(sub(i, w), sub(p, w));
  return len(n) > 1e-9 ? nz(n) : null;
}

/* ═══════════ 掌向「可不可判」的几何可靠度（第 67 轮 · 2026-11-15）═══════════
 *
 * 为什么需要这一层
 * ----------------
 * `palmNormal` 只保证「叉积能算出来」，不保证「算出来的方向是对的」。
 * 它的门槛是 `len(n) > 1e-9`，而掌宽 7cm 的手在任何姿态下叉积长度都是 1e-3 量级
 * —— 等于**这个门槛永远通过**。于是「手掌几乎侧对镜头、根本判不出朝向」的那些手，
 * 会拿到一个由噪声决定的方向，然后被下游当成真值去转腕。
 *
 * 几何原理（决定该量什么）
 * ------------------------
 * 掌面法向 n = cross(index_mcp − wrist, pinky_mcp − wrist)。
 *   · n 的**深度分量**由 (x, y) 差分决定 → 2D 像素级精度，准；
 *   · n 的**横向分量**由深度差分决定 → 单目深度是全链路最不可靠的一维，噪声大。
 * 所以：**手掌正对/正背镜头时（|n_z| → 1），n 由 2D 主导，最可靠；
 *       手掌侧对镜头时（|n_z| → 0），n 完全由深度噪声决定，方向不可信。**
 *
 * ⚠️ 别把这里写成 `sqrt(1 − dot(n, view)²)`。`pose_fit3d.mjs` 里那个公式量的是
 * 「**骨头长度**被透视缩短的程度」，语义与掌向**正好相反**：骨头垂直于视线时最准，
 * 而掌面法向垂直于视线时（侧对镜头）最不准。这两个量不可混用。
 *
 * 符号：这里只用 `|n_z|`，**不涉及掌心/手背的符号判断**。第 63 轮的教训是
 * 「符号只能由独立判据定」，而这一层问的是「可不可判」，天然与符号无关 ——
 * 所以它不可能因为符号假设而整体反向。
 *
 * 坐标系：`analyzeHand` 收到的 21 点是后端 `_kp3d_doll` 的 conv() 输出，
 * 约定 **Y-up、+Z 朝镜头**（`sam3d_backend.py` 该函数 docstring）。`toHipRelative`
 * 只做平移，不改轴向，所以到这里的 +Z 仍朝镜头。
 */
export const PALM_VIS = {
  /* 阈值全部有几何含义，不是调出来的手感值（2026-11-15 全库 466 只手实测分布定标）：
   *   vis = |n_z| = sin(φ)，φ = 掌面法向偏离画面平面的角度。
   *   φ = 45° → vis 0.707 → 法向至少离画面平面 45°，朝向可靠
   *   φ = 10° → vis 0.174 → 掌面与视线夹角不足 10°，几乎完全侧对 → 不可判
   * 实测分布（466 只手）：p5 0.036 / p25 0.221 / p50 0.460 / p75 0.786 / p95 0.996。
   * ⚠️ 中位数只有 0.46 —— 「手掌侧对镜头」是常态而不是边角情况，
   *    所以边界不能往高取：0.40 会拦掉 44% 的手（等于半个库失去掌向约束）。
   *    现在的 0.18 拦 20.4%（95/466）。 */
  front: 0.70,   // = sin(45°)：采信，2D/3D 交叉校验在这个档才做
  tilt: 0.18,    // = sin(10.4°)：低于此值判 edge，下游不采纳掌向
};

/**
 * 掌面法向的几何可靠度。
 *
 * @param {{x:number,y:number,z:number}|null} n  `palmNormal` 的输出（单位向量）
 * @returns {{vis:number, level:"front"|"tilt"|"edge"}|null}
 *   vis   = |n_z|，0（侧对镜头）→ 1（正对镜头）
 *   level = front / tilt / edge
 */
export function palmReliability(n) {
  if (!n) return null;
  const vis = Math.abs(n.z);
  const level = vis >= PALM_VIS.front ? "front"
    : vis >= PALM_VIS.tilt ? "tilt" : "edge";
  return { vis: +vis.toFixed(4), level };
}

/**
 * 2D / 3D 两视图对掌向的**一致度**（尺度无关，不判符号）。
 *
 * 原理：手掌刚性，「食指根—腕」与「小指根—腕」的夹角（指根张角）在 3D 里是
 * 解剖常数（约 30–50°）。若 3D 说这手掌几乎正对镜头（|n_z| 高），那投影到 2D
 * 后这个夹角**几乎不会缩短**；若 2D 里这个角塌到接近 0，说明 2D 与 3D 至少有一份
 * 是坏的 —— 此时掌向不该被采信。
 *
 * 只在 |n_z| 高（front 档）时才做这个比对：侧对镜头时 2D 张角本来就该塌，
 * 塌了不代表矛盾（那是真正的 edge-on，由 palmReliability 单独标记）。
 *
 * @returns {"agree"|"differ"|"no2d"|"skip"}
 */
export function palmCrossView(pts, pts2, rel) {
  if (!rel || rel.level !== "front") return "skip";
  if (!Array.isArray(pts2) || pts2.length < 21) return "no2d";
  const ang = (a, b) => {
    const la = Math.hypot(a[0], a[1]), lb = Math.hypot(b[0], b[1]);
    if (la < 1e-6 || lb < 1e-6) return null;
    const c = (a[0] * b[0] + a[1] * b[1]) / (la * lb);
    return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
  };
  const w3 = P3(pts, HAND_PTS.wrist), i3 = P3(pts, HAND_PTS.index[0]), p3 = P3(pts, HAND_PTS.pinky[0]);
  const w2 = pts2[HAND_PTS.wrist], i2 = pts2[HAND_PTS.index[0]], p2 = pts2[HAND_PTS.pinky[0]];
  if (!w3 || !i3 || !p3 || !w2 || !i2 || !p2) return "no2d";
  const fan3 = ang([i3.x - w3.x, i3.y - w3.y, i3.z - w3.z], [p3.x - w3.x, p3.y - w3.y, p3.z - w3.z]);
  const fan2 = ang([i2[0] - w2[0], i2[1] - w2[1]], [p2[0] - w2[0], p2[1] - w2[1]]);
  if (fan2 == null || fan3 == null || fan3 < 8) return "no2d";
  /* 0.45 是宽容阈值：透视缩短 + 关键点抖动都会让 2D 张角略小，
     只有塌掉一半以上才算真矛盾（宁可漏报，也不误杀好数据）。 */
  return fan2 >= 0.45 * fan3 ? "agree" : "differ";
}

/**
 * 每根手指相对中指的**带符号夹角**（度），已投影到掌平面。
 *
 * 只算角度、不在这里归一化 —— 归一化的尺度要跟「整手张开度」挂钩（见 analyzeHand），
 * 因为「与中指夹角超过 SPREAD_MAX」是张开手的常态（大/小指可到 20~25°，
 * 而 SPREAD_MAX 只有 12~16°），直接按上限除会让所有张开的手一律饱和成 1。
 */
function fingerAngles(pts, n) {
  const out = {};
  const mid = HAND_PTS.middle;
  const midM = P3(pts, mid[0]), midT = P3(pts, mid[3]);
  if (!midM || !midT || !n) return null;
  const refRaw = sub(midT, midM);
  const flatRef = sub(refRaw, mul(n, dot(refRaw, n)));
  if (len(flatRef) < 1e-9) return null;
  const ref = nz(flatRef);
  const sideAxis = nz(cross(n, ref));
  for (const id of FINGER_IDS) {
    const ch = HAND_PTS[id];
    const a = P3(pts, ch[0]), b = P3(pts, ch[ch.length - 1]);
    if (!a || !b) { out[id] = 0; continue; }
    const raw = sub(b, a);
    const flat = sub(raw, mul(n, dot(raw, n)));
    if (len(flat) < 1e-6) { out[id] = 0; continue; }
    const d = nz(flat);
    out[id] = Math.atan2(dot(d, sideAxis), dot(d, ref)) * 180 / Math.PI;
  }
  return out;
}

/**
 * 分析一只手。
 *
 * @param {number[][]|null} pts  21 点（**必须是髋相对系**，见 toHipRelative）
 * @param {"l"|"r"} side
 * @returns {object|null} 见文件头的「输出什么」
 */
export function analyzeHand(pts, side, opt = {}) {
  /* ── 2026-11-05 · GPT 第 8 轮 Q1/Q2：完全没有手部数据时不许返回 null ──
   *
   * 原来这里 `return null`。上层只能看到「空」，分不清是「这张图没有手」
   * 还是「调用出错 / 模块没加载」。T9 的 N7 就是踩这个：24/24 全返回 null。
   *
   * 现在返回一个结构完整的占位：state=UNKNOWN、几何全 null，
   * 但 curl / spread 仍给 relax 档模板值 —— 这样画布预览不会突然变成 NaN 或五指同值，
   * 同时 `fingerNotObserved=true` 明确说明「这套手指是模板，不是识别结果」。
   * `grade: "LOW"` 保持与旧行为一致（旧代码靠 null 跳过，现在靠 LOW 跳过）。
   */
  if (!Array.isArray(pts) || pts.length < 21) {
    const tpl0 = HAND_TIERS.relax;
    const curl0 = {}, spread0 = {};
    for (const id of FINGER_IDS) {
      curl0[id] = +tpl0.c[id].toFixed(3);
      spread0[id] = +tpl0.s.toFixed(3);
    }
    const srcByFinger = {};
    for (const id of FINGER_IDS) srcByFinger[id] = "tier";
    return {
      side, grade: "LOW", conf: "low",
      state: "UNKNOWN", stateWhy: "无手部 21 点数据（不是「没识别到」，是根本没给）",
      occlusionEvidence: false,
      occlusionWhy: "连 21 点都没有，无从判断手在不在",
      why: "无手部 21 点数据", points: 0, cross: "no2d",
      palmLen: null, palmN: null, fingerDir: null,
      /* 第 67 轮：没有点就没有掌向，可信度如实给 none（不是"低"，是"没有"）。 */
      palmVis: null, palmCross: "no2d", palmConf: "none",
      open: null, tipSpread: null,
      curl: curl0, spread: spread0, curlSrc: "legacy",
      tier: "relax", tierSrc: "fallback", curlWhy: "",
      fingerPrecision: "coarse",
      joints: null, jointSrc: "tier", jointWhy: "无手部数据", jointAspect: null,
      jointSrcByFinger: srcByFinger,
      /* 第 20 轮第 4 批（L3）：连 21 点都没有 → 五根指全无观测 */
      unobservedFingers: FINGER_IDS.slice(), fingerObservedCount: 0,
      /* 逐指档位：**全 null**，不是"全 relax"。没有观测就没有逐指结论。 */
      fingersTier: srcByFinger && Object.fromEntries(FINGER_IDS.map((id) => [id, null])),
      fingersTierSrc: "none", tierMixed: false,
      palm: null, palmSide: null,
      fingerObserved: false, fingerNotObserved: true, sideUnconfirmed: true,
      sourceTrace: { points: "none", joints: "tier", palm: "none", arb: "unknown", rtSeen: false },
    };
  }

  const ok = pts.map((q) => !!(q && q.length >= 3 && Number.isFinite(q[0]) && Number.isFinite(q[1])
    && Number.isFinite(q[2])) && len(v(q[0], q[1], q[2])) > 0);
  const valid = ok.filter(Boolean).length;
  /* 后端的 `_hand_ok` 只要求 ≥6 点，那可能只剩半只手。这里按规范第七章分三级：
   *   HIGH   21 点齐全、掌长在人类范围、法向可解 —— 直接映射
   *   MEDIUM ≥15 点，允许有限推断（缺的指给中性值）
   *   LOW    <15 点或几何异常 —— **不生成手指姿势**，保留人偶当前手型，让用户手调
   * 注意后端 conf 只有 0/1，且 0 的含义是「**出画**」而不是「不可信」——
   * 出画点的坐标仍然有效（`_pack2d` 只对 NaN 置零）。所以这里不拿 conf 当可信度，
   * 改用「点数 + 几何合理性」判。 */
  const w = P3(pts, HAND_PTS.wrist);
  const midM = P3(pts, HAND_PTS.middle[0]);
  const palmLen = w && midM ? len(sub(midM, w)) : null;
  const n = palmNormal(pts);
  /* 掌向可靠度（第 67 轮）：`n` 算得出来 ≠ 方向可信，见 palmReliability 头注。 */
  const palmRel = palmReliability(n);
  const palmX = palmCrossView(pts, opt.pts2, palmRel);
  /* 最终掌向可信度：几何退化或双视图矛盾，都降级为「不采纳」。
     这不是保守 —— 侧对镜头的手，单视图在数学上就判不出掌面朝左还是朝右。 */
  const palmConf = !palmRel ? "none"
    : palmRel.level === "edge" ? "edge"
      : palmX === "differ" ? "doubt"
        : palmRel.level === "front" ? "high" : "mid";

  const geoOk = palmLen != null && palmLen >= PALM_LEN_RANGE[0] && palmLen <= PALM_LEN_RANGE[1] && !!n;
  let grade;
  if (valid >= 21 && geoOk) grade = "HIGH";
  else if (valid >= 15 && geoOk) grade = "MEDIUM";
  else grade = "LOW";

  /* ── 整手张开度（唯一可靠的手型量） ── */
  const s3 = tipSpread(pts, dist3);
  const open = s3 == null ? null : clamp((s3 - SPREAD_TIGHT) / (SPREAD_OPEN - SPREAD_TIGHT), 0, 1);

  /* 2D 交叉校验：2D 点偶尔会被甩飞（实测最大离散度 14.1，是正常值的 10 倍），
     两个视图对不上就说明这只手的数据不可信，降级而不是硬算。 */
  let cross = "no2d";
  if (Array.isArray(opt.pts2) && opt.pts2.length >= 21) {
    const s2 = tipSpread(opt.pts2, dist2);
    if (s2 != null && s3 != null) {
      if (s2 > 1.6 || s2 < 0.15) { cross = "bad2d"; if (grade === "HIGH") grade = "MEDIUM"; }
      else cross = Math.abs(s2 - s3) < 0.45 ? "agree" : "differ";
    }
  }

  /* ── 手型可信度：不可信就给人偶默认手型，不许按噪声抖动（2026-11-02 v3）──
   *
   * 【为什么加这一层】`curl` 以前无条件用 `s3` 推出来。可 `s3` 是从 21 点算的，
   * 而 21 点在很多卡上并不可信 —— 同一只手，3D 与 2D 两个视图算出的张开度
   * 相关系数只有 **r = 0.082**（466 只，e12 实测），等于两个视图各说各的。
   * 那种情况下 `curl` 落在 0.08~0.78 之间随机跳，人偶每张卡的手指弯曲程度都是
   * 掷骰子 —— 用户看到的就是「手指莫名其妙一会儿攥一会儿松」。
   *
   * 所以要求两个条件同时成立才用手型：`grade === HIGH`（21 点齐全、掌长合理、
   * 法向量可解）且 `cross === "agree"`（2D 与 3D 两个视图对得上）。
   * 不成立时给人偶 HAND_TIERS.relax（自然半屈，逐指不同值 —— 不是旧的五指同值 0.20），
   * 这是「确认没有信息」的诚实结果，不是保守。
   */
  /* 旧的 `NEUTRAL = 0.20`（五指同值）已废弃 —— 改用 HAND_TIERS 的 relax 档。
     0.20 的问题是它既不是张开也不是握拳，而是一只手「什么都不是」的形状。 */
  const conf = (grade === "HIGH" && cross === "agree") ? "high" : "low";

  /* ── curl：整手基准 ──
   * 基准用离散度线性映射：
   *   s3 = 0.825（= 人偶静止张开手）→ 0.15（接近人偶默认手型，不硬把张开手掰弯）
   *   s3 = 0.45（收拢）            → 0.72
   *
   * 【逐指微调已删（2026-11-02）】以前还叠了 `d * 0.45` 的逐指相对差异。
   * 本轮实测把它也否掉了：各指「指尖伸展度」的 P10~P90 跨度只有 **0.05**
   * （466 只手，e11），且食指恒为五指的"最伸"—— 而解剖上最远的应该是中指。
   * 这说明 21 点描述的是**整只手开合**，逐指差异是子模型输出噪声，不是被拍到的手型。
   * 继续按 ±0.12 调制，只是把人偶的五根手指按随机数掰开，比统一值更糟。
   * 需要单指动作（比心 / 指人 / OK）请用手动逐指编辑，这里不假装能识别。 */
  /* 档位取代「五指同一个 base」（2026-11-04，GPT 评审 P0）：
     逐指值来自 HAND_TIERS，不再由 s3 线性推一个值再复制给五根手指。 */
  const tierBase = tierOf(s3, conf);
  const tpl = HAND_TIERS[tierBase];
  const curl = {};
  for (const id of FINGER_IDS) curl[id] = +tpl.c[id].toFixed(3);

  /* ── MediaPipe 逐指覆盖（2026-11-03）──
   * 21 点那套只能给「整手一个值」（逐指信息是噪声，见上）。MediaPipe 能分开每根手指，
   * 所以只要它算得出来就以它为准 —— 包括给到 0 或 1 的极端值（握拳真的攥紧）。
   * 算不出来（没装 / 没检出 / 几何不自洽）就退回上面的整手基准，行为与 2026-11-02 一致。
   *
   * ⚠️ 位置、掌长、掌宽、掌向仍然全部来自 21 点，这里**只覆盖 curl**。 */
  const mpc = curlFromMP(opt.mp);
  const curlSrc = mpc.curl ? "mp" : "legacy";
  if (mpc.curl) {
    for (const id of FINGER_IDS) curl[id] = mpc.curl[id];
  }

  /* ── 档位：有逐指就用逐指形态分类，没有才退回 s3 四档 ──
     `tierSrc` 要如实标出来：mp-fingers = 由自己的逐指判的；
     s3 = 只有张合度（4 档）；fallback = 连张合度都不可信，给自然半屈。 */
  let tier = tierBase, tierSrc = "s3";
  if (mpc.curl) {
    const t2 = tierByCurl(mpc.curl);
    tier = t2 || "relax";
    tierSrc = t2 ? "mp-fingers" : "fallback";
  } else if (conf !== "high") {
    tierSrc = "fallback";
  }
  const tplF = HAND_TIERS[tier] || tpl;

  /* ── spread：档位基准 + 有证据时 ±0.10 微调 ──
   *
   * 【2026-11-04 回退】上一版把 spread 完全绑死在档位基准上（丢掉 `rel` 修正），
   * GPT 指出这是退步：档位只给整体基调，同档内「张开但并指」和「张开且分指」
   * 仍然要靠实测夹角区分。所以恢复 `基准 + rel`，但幅度从 0.12 收到 0.10。
   *
   * 拇指单独一套：它的 spread 在骨骼里是**对掌**（转向掌心），不是四指的扇形张开，
   * 用同一个夹角曲线会把「拇指内收」误判成「拇指张开」。所以拇指只给一半权重。 */
  const ang = n ? fingerAngles(pts, n) : null;
  const spread = {};
  for (const id of FINGER_IDS) {
    const a = (conf === "high" && ang && Number.isFinite(ang[id])) ? ang[id] : 0;
    const cap = SPREAD_MAX[id] || 16;
    const wGain = id === "thumb" ? 0.05 : 0.10;
    const rel = clamp(a / (2 * cap), -1, 1) * wGain;
    spread[id] = +clamp(tplF.s + rel, 0, 1).toFixed(3);
  }

  const fingerDir = w && midM && len(sub(midM, w)) > 1e-6 ? nz(sub(midM, w)) : null;

  /* ── E4：逐关节（MCP / PIP / DIP 各自独立）──
   *
   * 优先级 RTMW 2D 实测 > MediaPipe 角度 > 档位比例分配。
   * 前两者是**观测**，第三者只是「按整手基调摊到三节」，src 里如实标出来，
   * 上层（出图校验 / 报告）能区分「这是拍的」还是「这是猜的」。
   *
   * ⚠️ 与上面 `curl` 的关系：curl 仍然是**整手基调**（给档位、给 UI、给老卡片兼容），
   * `joints` 是**逐关节**。两者不冲突，applyFingers 优先读 joints，没有才退回 curl。
   */
  const jr = jointsOf(opt.person, opt.side || side, mpc.raw, tplF);
  /* 逐关节与档位的一致性：**观测优先**。
   *
   * 不这么做会出现自相矛盾的卡：`tier` 判「半握拳(soft)」而逐关节实测五指全攥到 1.0，
   * UI 显示"半握拳"、人偶却是紧拳头。既然逐关节是拍的、tier 是猜的，就让 tier 跟着观测走。
   *
   * 观测的「整指代表值」取 PIP（拇指取 IP）：PIP 是屈曲幅度最大、也最不容易被
   * 掌弓/投影污染的关节，拿它代表这根手指蜷到什么程度最稳。
   */
  let tierFinal = tier;
  if (jr.src !== "tier") {
    const byFinger = {};
    for (const id of FINGER_IDS) {
      const j = jr.joints[id];
      if (!j) continue;
      const v = id === "thumb" ? (j.ip ?? j.mcp) : (j.pip ?? j.mcp);
      if (Number.isFinite(v)) byFinger[id] = v;
    }
    const t3 = tierByCurl(byFinger);
    if (t3) { tierFinal = t3; tierSrc = "obs"; }
  }

  /* 手掌局部坐标系（三轴 + 拇指侧符号）：给 orientHand 的完整右手系，
     消掉「绕掌法向还有一个滚转自由度」的歧义（捂脸 vs 手背贴脸）。*/
  const pf3 = palmFrameOf(pts);
  /* 手为什么被降级 —— 给结论用，不弹窗（用户 2026-10-13：「这些提醒都不要」） */
  const why = [];
  if (valid < 21) why.push(`只有 ${valid}/21 点`);
  if (!geoOk) why.push(palmLen == null ? "掌长算不出" : `掌长 ${(palmLen * 100).toFixed(1)}cm 不合理`);
  if (cross === "bad2d") why.push("2D 手部点异常");
  /* 掌向为什么没被采纳（第 67 轮）：这两句必须能出现在报告里，
     否则「手是反的」这类问题永远查不到根 —— 以前是静默给一个方向。 */
  if (palmConf === "edge") {
    why.push(`掌面几乎侧对镜头（|n_z| ${palmRel.vis.toFixed(2)} < ${PALM_VIS.tilt}），掌向不可判`);
  } else if (palmConf === "doubt") {
    why.push("2D 与 3D 的指根张角对不上，掌向不采信");
  }

  /* ── 数据可信度契约（2026-11-05 · GPT 第 8 轮 Q1/Q2 授权的第 1 步）──
   *
   * `state` 是**唯一真源**，下游只读、不许自己再推一套：
   *   VISIBLE   手指真观测（rtmw2d / mp）+ 几何可用 → 可以当识别结果
   *   OCCLUDED  有「手在但形状看不到」的**证据**，关节由档位模板补齐 → 只能当预览
   *   UNKNOWN   几何不可用 / 冲突未消解 / 侧别不可确认 / 无任何证据 → 不能当识别结果
   *
   * ⚠️ 2026-11-05 第 9 轮 GPT 纠正（本文件最重要的一条语义约束）：
   *   **「没有手指观测」不等于「被遮挡」。** 旧写法 `OCCLUDED ⟸ jointSrc=tier` 是错的，
   *   它把「我们没看到」直接说成「它被挡住了」，是最典型的把未知伪装成已知。
   *   现在 OCCLUDED 必须有 `occlusionEvidence`，判据见下方。
   *
   * 注意 UNKNOWN ≠ 没有几何。模板几何照样保留给画布预览，但必须带
   * `fingerNotObserved`，且不许进「识别成功」的统计。
   */
  /* 第 4 批：`card21` = 素材卡自带的 21 点（21 点齐全且均分够），同样算**观测**；
     它跟实时 RTMW 的区别只是"数据什么时候采的"，不是"有没有看到"。 */
  const observed = jr.src === "rtmw2d" || jr.src === "mp" || jr.src === "card21";
  /* 侧别/冲突这两件事和「手指看没看到」是两个轴：
   *   · 冲突未消解（Q3）→ 形状没有归属，必须 UNKNOWN，不许退成 OCCLUDED；
   *   · 侧别不可确认（R-03）且没有独立形状证据 → 同样 UNKNOWN；
   *   · 侧别不可确认但有 MediaPipe 形状 → 形状可用，但仍要标 sideUnconfirmed，
   *     让审计层能提示「这只手可能被装到另一边」。 */
  const arbState = String(jr.arb || "unknown");
  const sideUnconfirmed = arbState === "rt_side_missing" || arbState === "unknown";
  const conflictUnsolved = arbState === "conflict" && jr.src === "tier";

  /* ── OCCLUDED 的证据（2026-11-05 第 9 轮 GPT Q3 纠正后新增）──
   *
   * 必须同时满足两条，缺一条就只能是 UNKNOWN：
   *   1. `jr.rtSeen`：RTMW 在这张图上**确实检测到了这只手**（独立 2D 检测器给的证据，
   *      说明手在画面里、不是我们凭空补的）；
   *   2. `arbState === "agree"`：2D 与 3D 的位置判断一致（说明检到的就是这只手）。
   *
   * 这两条成立时，我们能说的最准确的话是：
   *   「手确实在，位置有证据，但 3D 指节形状不可解 —— 可能是被挡、也可能是角度太偏，
   *     本系统没有区分。」
   * 所以 OCCLUDED 在这里是**「手在但形状不可见」的代理语义，不是「确认被身体/衣物遮挡」**。
   * 语义边界写进 `occlusionWhy`，报表照此措辞，不许升级成「确认遮挡」。
   *
   * 明确**不**作为证据的：`jointSrc=tier`（那只是「没算出来」）、点不够（可能是出画）、
   * 仲裁 unknown / conflict / rt_side_missing（连是不是这只手都没定）。
   */
  const occlusionEvidence = !observed && !!jr.rtSeen && arbState === "agree";
  const state = !geoOk ? "UNKNOWN"
    : (conflictUnsolved || (sideUnconfirmed && !observed)) ? "UNKNOWN"
      : (observed ? "VISIBLE" : (occlusionEvidence ? "OCCLUDED" : "UNKNOWN"));
  const stateWhy = state === "VISIBLE" ? ""
    : state === "UNKNOWN"
      ? (conflictUnsolved ? `仲裁冲突未消解，且无独立形状证据（${jr.why || "无 RTMW/MP"}）`
        : !geoOk ? `几何不可用（${why.join("，") || "掌面不可解"}）`
          : sideUnconfirmed ? `侧别不可确认（${arbState}）且无独立形状证据`
            : `无手指观测，且无「手在」的证据（2D 检测器未确认这只手，仲裁 ${arbState}）`)
      : "手已被 2D 检测器确认且位置仲裁一致，但 3D 指节不可解；遮挡与视角过偏未区分";
  const occlusionWhy = occlusionEvidence
    ? "RTMW 检出该手 + 位置仲裁 agree（形状不可见的代理证据，不是遮挡检测）"
    : (observed ? ""
      : (!jr.rtSeen ? "2D 检测器未检出该手，无法区分「被挡」与「没检测到」"
        : `位置仲裁为 ${arbState}，检到的未必是这只手`));
  /* ── WP1（2026-11-07 · GPT 第 24 轮 Q12）：掌向准入的独立真源 ──
   *
   * `state` 回答的是「手指有没有真观测」，而 card21 也算观测（第 4 批裁定），
   * 所以只要打开 CARD21_ENABLED，`state` 就会从 UNKNOWN 变 VISIBLE，
   * 连带把下游的 `palmOk` 推成真 —— 这就是「只想识别手指，却把腕转了 150°」的
   * 完整机制：两个语义被一个总闸耦合在一起。
   *
   * 掌向需要的是**独立的 3D 掌向证据**，不是「手指被看过」这件事。所以这里把它
   * 拆成单一真源，下游（pose_fit3d 的 palmOk）只读这个字段，不再按 state 自己推：
   *
   *   observed   rtmw2d / mp 实时识别 → 掌向可准入
   *   occluded   手在、形状不可解（原 OCCLUDED 语义）→ 沿用原行为，可准入
   *   card-only  只有素材卡烘焙的 21 点 → 逐指照用，掌向**不**准入
   *   none       无任何观测证据 → 不准入
   *
   * 关闭 CARD21_ENABLED 时 `jr.src` 不可能是 card21，四值与 state 一一对应，
   * 因此默认路径行为逐位不变（这一点由 WP1 的 40 只手腕部测地角回归验证）。
   */
  const palmTrust = observed
    ? (jr.src === "card21" ? "card-only" : "observed")
    : (occlusionEvidence ? "occluded" : "none");

  /* 逐关节来源：**第 20 轮第 4 批（L3）改成逐指判定**。
   *
   * 以前是一行写死：整手是观测 → 五根指全标 `rtmw2d`。但 `bend2DOf` 里
   * 任一点缺失 / 分数不够就把 `joints[id]` 置 null（手贴身体时远端指节塌缩很常见），
   * 那根指其实**没有观测** —— 标成 rtmw2d 等于把「没看到」记成「看到了」。
   * 现在：`jr.joints[id]` 有值才算这根指有观测，否则记 `tier` 并进 `unobservedFingers`。
   *
   * 数值上这一批**不改任何东西**：`app.mjs` 418–433 运行时 `jraw` 为 null 时
   * 已经走 `tierTriple()` 现算（不是整手平均），L3 只是把这件事**说清楚**。 */
  const srcByFinger = {};
  const unobservedFingers = [];
  for (const id of FINGER_IDS) {
    const has = !!(jr.joints && jr.joints[id]);
    if (observed && has) srcByFinger[id] = jr.src;
    else { srcByFinger[id] = "tier"; if (observed) unobservedFingers.push(id); }
  }
  /* ── 第 20 轮第 1 批（GPT §7）：识别状态与显示状态分开 ──
   *
   * `handState` 回答「这只手到底有没有被识别到」：
   *   OBSERVED    手指来自真实观测（rtmw2d / mp）且几何可用 → 可当识别结果
   *   PARTIAL     有手部点位/几何，但手指不是观测（模板补的，或几何只部分可用）
   *   UNOBSERVED  连点位都几乎没有 —— 画面上看到的手**完全是默认手型**
   *
   * `displaySrc` 回答「用户看到的手是从哪来的」：
   *   observed      = 与 handState=OBSERVED 等价
   *   default-tier  = 手指是默认/档位模板，**不是这只手的样子**
   *
   * 为什么必须分成两个字段：GPT 第 20 轮明确要求"真实识别状态与默认显示状态
   * 分开记录"。只写一个 `conf: "low"` 时，界面和审计都分不清
   * 「识别到了但不可信」与「压根没识别到，给你一个占位手型」，
   * 而后者在 233 张里占 46.8%（109 张两手都不可用）。 */
  const handState = (state === "VISIBLE" && observed) ? "OBSERVED"
    : (geoOk || valid >= 6) ? "PARTIAL" : "UNOBSERVED";
  const displaySrc = observed ? "observed" : "default-tier";
  /* 逐指档位（D-01）：从**同一份** jr.joints 读，不另起一套判据。 */
  const ft = fingersTierOf(jr.joints, observed);

  return {
    side,
    grade,
    /* 手型可信度：high = 直接采用；low = curl/spread 是**中性默认值**，
       不代表照片里的手型（见上方「手型可信度」注释）。 */
    conf,
    why: why.join("，"),
    points: valid,
    cross,
    palmLen: palmLen == null ? null : +palmLen.toFixed(4),
    palmN: n,
    /* ── 掌向可信度（第 67 轮 · 2026-11-15）──
       palmVis  |n_z|：0 = 掌面侧对镜头（判不出朝向），1 = 正对/正背镜头（最可靠）
       palmCross 2D/3D 指根张角比对：agree / differ / no2d / skip
       palmConf  high（采纳）· mid（采纳，精度下降）· edge / doubt（**下游不采纳**）· none
       ⚠️ palmConf 的含义是「这个方向可不可判」，不是「是掌心还是手背」。
          符号仍由 palmNormal 的同一公式带出，不在这里判。 */
    palmVis: palmRel ? palmRel.vis : null,
    palmCross: palmX,
    palmConf,
    fingerDir,
    /* 整手张开度 0–1（0=收拢，1=张开），手型判断的原始量 */
    open: open == null ? null : +open.toFixed(3),
    tipSpread: s3 == null ? null : +s3.toFixed(3),
    curl,
    spread,
    /* curl 来源：mp = MediaPipe 逐指（每根手指单独算）；legacy = 21 点整手一个值 */
    curlSrc,
    /* 手型档位（2026-11-04）：open/relax/soft/fist/point/pinch，
       `tierSrc` 说明这档是凭逐指形态/整手张合度/兜底判出来的 */
    tier: tierFinal,
    tierSrc,
    curlWhy: mpc.why || "",
    /* 如实标注精度：mp 时逐指可信；legacy 时只有整手开合，单指动作还原不了 */
    fingerPrecision: mpc.curl ? "per-finger" : "coarse",
    /* ── E4 新增 ──
       joints  逐关节弯曲 0–1（{mcp,pip,dip} / 拇指 {mcp,ip}），applyFingers 直接吃
       jointSrc 这些值从哪来：rtmw2d = 图像实测 / mp = MediaPipe / tier = 无观测（按档位摊）
       jointWhy 为什么没用上 RTMW（掌面正对镜头、点数不够…），报告里要说清楚
       palm    手掌局部坐标系 {n,dir,side,aspect,thumbSign}，定掌向用的完整右手系 */
    joints: jr.joints,
    jointSrc: jr.src,
    jointWhy: jr.why || "",
    jointAspect: jr.aspect,
    palm: pf3,
    palmSide: pf3 ? pf3.side : null,
    /* ── 第 2 步 C1/C2/C5：掌面侧轴的真实来源 ──
       palmSideSrc   thumb = 真用拇指 MCP 投影 / orthogonal = 退回 n×dir / degenerate / conflict
       palmSideWhy   为什么不是 thumb，直接给人看
       palmSideDev   拇指投影与 ±正交轴的偏离角（度），越小越说明两种算法一致
       palmSideDirDeg 拇指侧轴与掌长轴的实际夹角（解剖上不可能是 90°）
       chiralityInvariant 手性哨兵（det[拇指, n, dir] 符号），镜像不变，只能查自洽，不能判左右手 */
    palmSideSrc: pf3 ? pf3.sideSrc : "none",
    palmSideWhy: pf3 ? pf3.sideWhy : "无掌面坐标系",
    palmSideDev: pf3 ? pf3.sideDevDeg : null,
    palmSideDirDeg: pf3 ? pf3.sideDirDeg : null,
    palmSideFlatRatio: pf3 ? pf3.sideFlatRatio : null,
    thumbAnchor: pf3 ? pf3.thumbAnchor : -1,
    chiralityInvariant: pf3 ? pf3.chiralityInvariant : 0,
    /* 「有没有真的看到手指」的唯一判据：rtmw2d / mp 才算，tier 不算。 */
    fingerObserved: observed,
    /* ── 可信度契约（2026-11-05 第 1 步新增，第 9 轮补 OCCLUDED 证据）──
       state             VISIBLE / OCCLUDED / UNKNOWN，唯一真源
       stateWhy          为什么不是 VISIBLE，直接给人看，不用再推
       occlusionEvidence true = OCCLUDED 有证据支撑（2D 检到手 + 位置仲裁一致）
       occlusionWhy      这条证据到底证明了什么、没证明什么（措辞边界）
       fingerNotObserved true = 这套手指是模板补的，不能当识别结果
       jointSrcByFinger  逐关节来源，混合来源时也能追到每根手指
       sourceTrace       位置 / 关节 / 掌面 / 仲裁 / 2D 检测 五条来源线，报告与审计用 */
    state,
    stateWhy,
    /* WP1：掌向准入真源（observed / occluded / card-only / none） */
    palmTrust,
    /* ── 第 20 轮第 1 批：识别状态（与 `state` 是两个轴）──
       `state` 说「手指可不可信」；`handState` 说「有没有识别到这只手」。
       两者都不许被上层重新推导（单一真源）。 */
    handState,
    displaySrc,
    occlusionEvidence,
    occlusionWhy,
    fingerNotObserved: !observed,
    /* 侧别是否确认。true = 这只手可能被装到另一边，审计层要提示。 */
    sideUnconfirmed,
    jointSrcByFinger: srcByFinger,
    /* 第 20 轮第 4 批（L3）：整手有观测、但**这几根指没观测**（点位缺失或分数低）。
       空数组 = 五根指都有观测（或整手都没观测，看 handState）。 */
    unobservedFingers,
    fingerObservedCount: FINGER_IDS.length - unobservedFingers.length,
    /* 卡里带了 21 点、但这次**没用**（CARD21_ENABLED=false）。如实标出来，
       否则「手型是模板」会被误读成「这张照片没有手部数据」。 */
    card21Available: !!jr.card21Available,
    /* ── D-01（2026-11-05）：逐指档位 ──
     * `tier` 是整手一个标签，表达不了混合手型；这里给每根手指自己的档位。
     * 只在有逐指实测时成立（src="obs"），无观测一律 null。
     * `tierMixed=true` 时，UI/审计显示「混合[...]」而不是整手的那一个档。 */
    fingersTier: ft.tiers,
    fingersTierSrc: ft.src,
    tierMixed: ft.mixed,
    sourceTrace: {
      points: valid >= 21 ? "sam3d" : `sam3d_partial_${valid}`,
      joints: jr.src,
      palm: pf3 ? "sam3d" : "none",
      arb: jr.arb || "unknown",
      /* 2D 独立检测器有没有看到这只手 —— OCCLUDED 的判据就靠它 */
      rtSeen: !!jr.rtSeen,
    },
  };
}

/* ═══════════════ 4b. MediaPipe 逐指（2026-11-03 接入） ═══════════════
 *
 * 上面那套「逐指差异已删」的结论（2026-11-02）只对 **SAM 3D Body 的 21 点** 成立：
 * 蜷指时它的点会塌缩到掌心，各指伸展度 P10~P90 跨度只有 0.05，是噪声。
 * MediaPipe 的手部子模型不一样 —— 实测 world 指节内角 P5~P95 跨度：
 * 食指 99.6°~173.3°、中指 93.4°~171.2°，3 倍动态范围，能分开「伸」和「蜷」。
 *
 * 所以现在分工是：
 *   位置 / 掌长 / 掌宽 / 掌向  → 现有 21 点（不动，已验证）
 *   逐指 curl                 → MediaPipe 的 world 指节角
 *
 * 【两级映射：真人归一化 ≠ 人偶活动范围】（2026-11-03 12:50 按 GPT 评审改）
 * 第一版拿「180 − 人偶 FINGERS.max」当真人 curl=1 的端点，把两个独立的东西混成一个：
 *   真人能弯到多少（人体） ≠ 人偶被允许弯到多少（骨骼参数）
 * 后果举例：拇指 MCP 人偶 max 只有 52°，`180−52=128°`，于是真人拇指只要弯到 128°
 * （一个放松的手就有 135°）就被算成 curl≈1，拇指直接折进掌心。
 * 现在拆成两步：
 *   ① 真人侧：c = clamp((θ_open − θ) / (θ_open − θ_closed), 0, 1)，端点取实测分布
 *   ② 人偶侧：applyFingers 里 `bend = curl * FINGERS.max[i]`，本身已经是
 *      `open + c·(closed − open)` 的线性映射（open=0、closed=max），不用改。
 * 端点（315 只手 / 3150 个关节角度统计）：θ_open = 每关节 P95，θ_closed = 每关节 P3。
 * ⚠️ 这两个端点是**素材库实测**的，不是解剖学极限 —— 库里几乎没有真握拳的图，
 * 所以 P3 会比解剖极限浅一些（宁可让人偶弯不满，也不能让它提前折死）。
 *
 * ⚠️ 没有用 `e_w`（腕点差）做门控。实测反例：「辣妹V」右手 e_w=0.436（最差档），
 * 但那正是 MediaPipe 判得最准的手（中指 2.02 / 无名指 0.91）。腕点差与手指质量
 * **不相关**，拿它筛会砍掉最好的样本。这里只看 MP 自己的几何自洽 + 角度是否在
 * 解剖范围内。
 */
const CURL_W = { mcp: 0.2, pip: 0.5, dip: 0.3 };   // MCP 受掌弓影响，权重压低

/* 每根手指每个关节的真人参考角 [θ_open, θ_closed]（度，内角，180=伸直）。
 * open  = 全量 315 只手的 P95（实测）
 * closed = 人工校准参考内角（MCP 90 / PIP 75 / DIP 105）；拇指单独处理，仍用实测 P3。
 *
 * 为什么 closed 不用实测 P3：素材库里几乎没有真握拳的图（index.pip 的 P3 只到 81.6°），
 * 拿它当闭合端点会让人偶「永远弯不到真人那么紧」。但也不能把解剖参考当成已验证 ——
 * 所以 closed_verified 固定为 false，等补了真实握拳样本再翻。
 * ⚠️ 改这里必须重跑 backfill_gallery_mp.mjs。 */
const CURVE = {
  thumb:  { mcp: [176.7, 131.5], ip: [176.2, 134.4] },
  index:  { mcp: [172.4, 90], pip: [173.7, 75], dip: [172.5, 105] },
  middle: { mcp: [170.4, 90], pip: [171.5, 75], dip: [174.7, 105] },
  ring:   { mcp: [168.9, 90], pip: [173.0, 75], dip: [175.3, 105] },
  pinky:  { mcp: [169.2, 90], pip: [174.2, 75], dip: [174.6, 105] },
};

/* 端点来源标记：给前端/报告用，别把未验证的参考角说成识别精度。 */
export const CURL_REF = {
  openSource: "dataset_p95",
  closedSource: "calibrated_reference",
  closedVerified: false,
  /* c_dip ≤ c_pip + δ（拇指不适用）。δ 不是拍的：
     实测 270 只手 / 1080 根手指，D = c_dip − c_pip 的分布是
     P50 0.036 / P90 0.314 / P95 0.393 —— 用 0.25 会砍掉 15.6% 的手指
     （超过 P90），不是「只截异常」。所以按实测 P95 取 0.39，只动 5%。 */
  dipCoupling: 0.39,
};

/** 把 MP 的内角折成 0–1 的 curl（0 = 伸直，1 = 真人实测最大屈曲）。 */
function curlOne(id, ang) {
  const t = CURVE[id];
  if (!t || !ang) return null;
  const parts = id === "thumb"
    ? [["mcp", 0.5], ["ip", 0.5]]             // 拇指只有 MCP / IP 两个量
    : [["mcp", CURL_W.mcp], ["pip", CURL_W.pip], ["dip", CURL_W.dip]];
  const raw = {};
  let sum = 0, wsum = 0;
  for (const [k, w] of parts) {
    const th = ang[k];
    const ref = t[k];
    if (!Number.isFinite(th) || !ref) continue;
    /* clamp 两头都夹住：θ > open 是估计噪声（不该给负 curl），
       θ < closed 说明比参考端点还弯（封顶 1，不要外推）。 */
    const c = clamp((ref[0] - th) / (ref[0] - ref[1]), 0, 1);
    raw[k] = +c.toFixed(3);
    sum += c * w;
    wsum += w;
  }
  if (wsum <= 0) return null;
  /* 关节耦合（软约束）：DIP 不该单独弯得比 PIP 还狠 —— 真人 DIP 屈曲总是跟着 PIP。
     拇指结构不同，不套这条。保留未耦合原值，方便以后对照。 */
  let coupled = false;
  if (id !== "thumb" && raw.dip != null && raw.pip != null) {
    const lim = raw.pip + CURL_REF.dipCoupling;
    if (raw.dip > lim) { raw.dipRaw = raw.dip; raw.dip = +lim.toFixed(3); coupled = true; }
  }
  let sum2 = 0, wsum2 = 0;
  for (const [k, w] of parts) {
    if (raw[k] == null) continue;
    sum2 += raw[k] * w;
    wsum2 += w;
  }
  return { c: wsum2 > 0 ? sum2 / wsum2 : null, raw, coupled };
}

/**
 * MediaPipe 一只手 → {curl, conf, why}。
 *
 * @param {object|null} mp  后端契约 `handsMP[side]`（含 angles / ok / palm_ratio）
 * @returns {{curl:object|null, conf:"mp"|"none", why:string}}
 */
export function curlFromMP(mp) {
  if (!mp || !mp.angles) return { curl: null, conf: "none", why: "没有 MediaPipe 角度" };
  /* 几何自洽：掌宽/掌长比、最短骨段。不成立说明这套点自己就变形了，不能用。 */
  if (mp.ok === false) {
    return { curl: null, conf: "none", why: "MediaPipe 几何不自洽（掌宽/掌长比异常）" };
  }
  const curl = {};
  const raw = {};
  let got = 0, coupled = 0;
  for (const f of FINGERS) {
    const r = curlOne(f.id, mp.angles[f.id]);
    if (r == null || r.c == null) { curl[f.id] = null; continue; }
    curl[f.id] = +r.c.toFixed(3);
    raw[f.id] = r.raw;
    if (r.coupled) coupled++;
    got++;
  }
  if (got < 3) return { curl: null, conf: "none", why: `只算出 ${got}/5 根手指` };
  /* 缺指用已算出的中位数补，别留 null（人偶那边 null 会跳成默认 0.2，看着像断指） */
  const vals = Object.values(curl).filter((x) => x != null).sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)];
  for (const f of FINGERS) if (curl[f.id] == null) curl[f.id] = med;
  return { curl, raw, coupled, conf: "mp", why: "" };
}

/* ═══════════════ 4c. E4：逐关节弯曲 + 手掌局部坐标系（2026-11-04） ═══════════════
 *
 * 为什么必须逐关节：`applyFingers` 以前是 `bend = curl × FINGERS.max[i]` ——
 * 一个 curl 撑三节，三节按**固定比例**动。真人不是这样：攥拳时 MCP 先弯到 80~90°、
 * PIP 再叠 100°，而「手在头后放松」是 MCP 弯、PIP 半弯；「指尖抵唇」则是 MCP 直、
 * PIP/DIP 弯。同一个整手 curl 值在这三种情况下可能完全一样，但形状完全不同。
 * 实测证据：MediaPipe 的 `curlOne` 早就算出了 raw.mcp/pip/dip 三个独立值，
 * 只是最后被**加权平均成一个 c** 丢掉了 —— 信息一直在，只是没往上传。
 *
 * 为什么用 RTMW 而不是 SAM3D 的 21 点：SAM3D 的手点是**解算**的，蜷指时整只手
 * 塌缩成半伸直的平均手型（curl 中位 0.035、p99 0.12，见上方「手型判据」）。
 * RTMW 是**纯图像检测**，指节在不在照片里拍到的位置就是那个位置。
 *
 * ⚠️ 2D 指节角有一个物理陷阱，必须先处理，否则会在「掌心正对镜头」的手上判反：
 *   手指弯曲是绕掌平面的横轴转，指尖朝**垂直掌面**的方向走。
 *   · 掌面侧对镜头（像刀切）→ 弯曲完全可见，2D 角 ≈ 真实角
 *   · 掌面正对镜头      → 指尖朝镜头走，2D 里手指只是"变短"，2D 角 → 0
 *   所以「2D 角 ≈ 0」既可能是真伸直、也可能是真攥拳。判据是**掌宽/掌长**（`ratio`）：
 *   掌面正对镜头时掌宽是真实宽度、掌面侧对时掌宽被压扁。
 *   实测 436 只手：ratio P5 0.10 / P50 0.62 / P95 1.49；ratio ≥ 0.9 的那 99 只
 *   中指 PIP 的 P90 只有 40°（弯曲被投影吃掉），而 ratio < 0.9 的是 79°。
 *   所以 **ratio ≥ 0.9 一律不用 2D 指节角** —— 宁可退回 MediaPipe / 档位，不编造。
 *
 * 闭合端点取「2D 观测口径的 P95」而不是解剖角，理由：这套量的用途是
 * **让人偶看起来和照片一样**，不是还原真实角度。2D 本身系统性低估（MCP 实测 P95
 * 只有 58~66°，解剖能到 90°），如果拿 90° 当分母，攥拳的手只能算到 curl≈0.7，
 * 人偶会显得"拳头没攥紧"。用 P95 当分母，最弯的那批手正好映射到人偶最紧的拳。
 */

/** 每关节的 2D 闭合端点（度）。来源：`e4_calib.json` 可信箱（ratio<0.9, n≈330 只手）P95。 */
const BEND_2D_MAX = {
  thumb:  { mcp: 60, ip: 53 },
  index:  { mcp: 58, pip: 131, dip: 119 },
  middle: { mcp: 65, pip: 107, dip: 90 },
  ring:   { mcp: 66, pip: 127, dip: 108 },
  pinky:  { mcp: 62, pip: 120, dip: 91 },
};
/** 伸直基线：实测可信箱各关节 P10 在 2~8°，低于这个一律当 0（不把噪声算成微屈）。 */
const BEND_BASE_DEG = 7;
/** 指节段相对掌长的下限（0.08）。低于它说明远端点塌缩到掌心，该关节的角度是噪声。
 *  解剖尺子：中指 MCP→PIP ≈ 0.38 掌长 / DIP→TIP ≈ 0.19 / 小指最短 0.11，取 0.08 留余量。 */
const SEG_MIN_PALM = 0.08;
/** 掌宽/掌长超过这个 → 掌面正对镜头，2D 弯曲角不可用（实测分界，见上）。 */
const PALM_ASPECT_TRUST = 0.90;
/** 单只手指至少要有两个关节算出来才算「这根手指有观测」。 */
const BEND_MIN_JOINTS = 2;
/** 拇指锚点投影到掌平面后，「投影长度 / 拇指矢量长度」的下限。
 *  低于它说明拇指几乎垂直掌面（指尖朝镜头），投影方向是噪声，不能拿它定侧轴。 */
const PALM_SIDE_FLAT_MIN = 0.35;
/** 拇指投影与掌宽轴（±(n×dir)）偏离多少度，就认为「符号不可信」（度）。
 *
 *  ⚠️ 这里只判**符号**，不判方向：侧轴方向由掌宽轴给。实测（462 手）：
 *    旧 side = −(n×dir) 与掌宽轴 P2−P17 夹角 P50 **12.2°**、与 P5−P17 **16.1°**；
 *    而「腕→拇指 MCP」方向与 P2−P17 夹角 P50 **64.1°** —— 它是拇指张开方向，不是侧向轴。
 *  所以 C1 的正确实现是：方向取 n×dir，拇指投影只决定取 +x 还是 −x 那一侧。
 *  偏离接近 90° 时点积≈0、符号是噪声 → 判 conflict，宁可不给侧轴。
 *  实测偏离角 P50 52.3°、max 67.3°，阈值 75° 对正常样本 0 拦截。 */
const PALM_SIDE_MAX_DEV = 75;

/**
 * 手掌局部坐标系：三根轴 + 拇指侧来源。
 *
 *   n    掌面法向（`cross(食指MCP−腕, 小指MCP−腕)`，照片与人偶同一公式，符号天然一致）
 *   dir  手掌指向（腕 → 中指 MCP，与 n 严格正交）
 *   side 掌平面内、指向拇指那一侧的向量：方向取掌宽轴 n×dir，正负由拇指 MCP 投影决定
 *
 * 2026-11-05 第 2 步（C1/C2）：先按 GPT Q1 试了 `side = 拇指投影归一化`，**实测否掉了**：
 *   与掌宽轴 P2−P17 的夹角，旧 −(n×dir) 是 12.2°，拇指投影是 64.1° —— 后者是「腕→拇指」
 *   方向，手指并拢/握拳时几乎与掌长轴同向，根本不是侧向轴。所以方向仍用掌宽轴。
 * 真正要补的是「符号从哪来、什么时候不可信」，现在显式标出来：
 *   · thumb      拇指投影与掌宽轴偏离 < 75°，符号可信
 *   · conflict   偏离 ≥ 75°（点积≈0），符号是噪声 → side = null，宁可不给
 *   · degenerate 拇指几乎垂直掌面，投影长度趋 0 → 同上
 *   · orthogonal 没有拇指锚点，按约定给 −(n×dir)，但标记为未验证
 * `thumbSign` 恒 −1 不是 bug：右手系 + 掌宽轴约定下符号本来只有一个取值。
 * 它的真实身份是手性哨兵（chiralityInvariant），镜像不变，只能查自洽，不能判左右手。
 *
 * @returns {{n,dir,side,aspect,sideSrc,sideWhy,sideDevDeg,sideFlatRatio,thumbAnchor,sideDirDeg,chiralityInvariant,thumbSign}|null}
 */
export function palmFrameOf(pts) {
  const w = P3(pts, HAND_PTS.wrist);
  const m = P3(pts, HAND_PTS.middle[0]);
  const n = palmNormal(pts);
  if (!w || !m || !n) return null;
  const dv = sub(m, w);
  if (len(dv) < 1e-6) return null;
  const dir = nz(dv);
  const cand = cross(n, dir);
  if (len(cand) < 1e-6) return null;
  const side0 = nz(cand);

  /* 拇指锚点：优先 MCP(2)（拇指根部，屈指不改变它的位置），退化 CMC(1)。
     绝不用指尖 —— 指尖一弯，整个掌面坐标系跟着转。 */
  const a2 = P3(pts, 2);
  const a1 = a2 ? null : P3(pts, 1);
  const thumbAnchor = a2 ? 2 : (a1 ? 1 : -1);
  const th = a2 || a1;

  let side = side0;            // 方向 = 掌宽轴 n×dir
  let sideSrc = "orthogonal";  // thumb | orthogonal | degenerate | conflict
  let sideWhy = "无拇指锚点，符号未经验证（按 −(n×dir) 约定）";
  let devDeg = null;           // 拇指投影与掌宽轴的偏离角（只影响符号可信度）
  let flatRatio = null;        // 投影长度 / 拇指矢量长度
  let chiralityInvariant = 0;  // det[拇指矢量, n, dir] 的符号，镜像不变

  if (th) {
    const tv = sub(th, w);
    const l0 = len(tv);
    const flat = sub(tv, mul(n, dot(tv, n)));
    const lf = len(flat);
    flatRatio = l0 > 1e-6 ? lf / l0 : 0;
    /* 手性不变量：三向量混合积。镜像（反射）变换下 det 变号、n 也变号，两者抵消，
       所以它对镜像不变 —— 只能当「点序 / 法向 / 坐标约定是否自洽」的哨兵，
       不能用来判左右手（人体手性恒定，它必然恒为同一符号）。 */
    chiralityInvariant = dot(tv, cross(n, dir)) >= 0 ? 1 : -1;

    if (lf > 1e-6) {
      const u = nz(flat);
      const c = Math.max(-1, Math.min(1, dot(u, side0)));
      devDeg = (Math.acos(Math.abs(c)) * 180) / Math.PI;
      if (flatRatio < PALM_SIDE_FLAT_MIN) {
        sideSrc = "degenerate";
        sideWhy = `拇指几乎垂直掌面（投影/拇指 ${flatRatio.toFixed(2)}），符号不可判`;
      } else if (devDeg > PALM_SIDE_MAX_DEV) {
        /* 拇指投影几乎垂直于掌宽轴 → 点积≈0，符号是噪声。
           冲突时不选边（GPT 第 9 轮 Q1「不允许强行选择一方」）：给 null，
           让上层知道这根轴没有可信值，而不是拿一条靠猜的符号去定掌向。 */
        sideSrc = "conflict";
        sideWhy = `拇指投影几乎垂直于掌宽轴（偏离 ${devDeg.toFixed(1)}°），正负号不可信`;
        side = null;
      } else {
        /* 方向仍取掌宽轴：实测它比「腕→拇指」方向准 50°（对 P2−P17 是 12.2° vs 64.1°）。
           拇指点在这里的作用是**定符号**，不是定方向。它其实一直在定符号，
           只是实测符号恒为 −1，看起来像「没参与」—— 那是右手系约定的必然结果。 */
        side = c >= 0 ? side0 : mul(side0, -1);
        sideSrc = "thumb";
        sideWhy = "";
      }
    } else {
      sideSrc = "degenerate";
      sideWhy = "拇指锚点落在掌面法向上，投影长度为 0，符号不可判";
    }
  }

  const i5 = P3(pts, 5), p17 = P3(pts, 17);
  const aspect = i5 && p17 ? len(sub(i5, p17)) / len(dv) : null;
  return {
    n,
    dir,
    side,
    aspect: aspect == null ? null : +aspect.toFixed(3),
    sideSrc,
    sideWhy,
    sideDevDeg: devDeg == null ? null : +devDeg.toFixed(2),
    sideFlatRatio: flatRatio == null ? null : +flatRatio.toFixed(3),
    thumbAnchor,
    /* 拇指侧轴与掌长轴的实际夹角。实测 462 只手 P50 38.3°、P95 43.5°（不是 90°）——
       旧实现靠 n×dir 强行正交，把这个角硬扭成 90°，所以它指的从来不是拇指侧。
       side 为 null（冲突）时这个角也给 null，不编一个数出来。 */
    sideDirDeg: side ? +((Math.acos(Math.max(-1, Math.min(1, dot(side, dir)))) * 180) / Math.PI).toFixed(2) : null,
    chiralityInvariant,
    /* 兼容旧字段名：取值同 chiralityInvariant，语义已改为「手性哨兵」，禁止再用于翻 side。 */
    thumbSign: chiralityInvariant,
  };
}

/**
 * RTMW 21 点 → 逐关节弯曲量（0–1）。
 *
 * 链：四指补腕点 `[0, mcp, pip, dip, tip]`（5 点 / 4 段 / 3 个段间角 = mcp·pip·dip）；
 *     拇指补 CMC `[1, 2, 3, 4]`（补 0 会让三个角错位成 CMC/MCP/IP）。
 * 角度 = 相邻两段的**方向夹角**，伸直 0°、攥紧越大 —— 不需要知道掌面朝哪，也不受
 * 法向符号影响，这是它比「法线夹角」稳的原因。
 *
 * @param {number[][]} pts2  21 点（原图像素，任意尺度）
 * @param {number[]}  score  RTMW 每点 score（simcc 峰值，≥5.5 才算检到）
 * @returns {{joints, aspect, nFinger, why, trust}|null}
 */
export function bend2DOf(pts2, score) {
  if (!Array.isArray(pts2) || pts2.length < 21) return null;
  const ok = (i) => {
    const q = pts2[i];
    if (!q || q.length < 2) return null;
    if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return null;
    if (score && !(score[i] >= 5.5)) return null;
    return [q[0], q[1]];
  };
  const w = ok(0), mid = ok(9), i5 = ok(5), p17 = ok(17);
  if (!w || !mid) return null;
  const palmL = Math.hypot(mid[0] - w[0], mid[1] - w[1]);
  if (!(palmL > 2)) return null;
  const aspect = i5 && p17 ? Math.hypot(i5[0] - p17[0], i5[1] - p17[1]) / palmL : null;
  /* 掌面正对镜头 → 2D 角被投影吃平，直接不用。 */
  if (aspect == null) return { joints: null, aspect: null, nFinger: 0, trust: false, why: "掌宽算不出" };
  if (aspect >= PALM_ASPECT_TRUST) {
    return { joints: null, aspect: +aspect.toFixed(3), nFinger: 0, trust: false, why: "掌面正对镜头（掌宽/掌长 " + aspect.toFixed(2) + "）" };
  }

  const ang = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1];
    const vx = c[0] - b[0], vy = c[1] - b[1];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (!(lu > 0.5) || !(lv > 0.5)) return null;   // 段太短 → 方向不可靠
    const c0 = (ux * vx + uy * vy) / (lu * lv);
    return Math.acos(Math.max(-1, Math.min(1, c0))) * 180 / Math.PI;
  };
  const rel = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) / palmL;

  const joints = {};
  let nFinger = 0;
  const pipObs = [];     // 可信的 PIP 观测，用来算整手基准
  for (const id of FINGER_IDS) {
    const chain = HAND_PTS[id];
    /* 四指：HAND_PTS 给的是 [MCP,PIP,DIP,TIP]（4 点 / 3 段 / 2 个段间角），
       必须补腕点才凑得出 MCP 的基准段 → [0,5,6,7,8] = 5 点 4 段 3 角 = mcp/pip/dip。
       拇指：HAND_PTS 给的是 [CMC,MCP,IP,TIP]，**本身就是一条完整链**，
       再补一个点会重复（段长 0 → 角度算不出，2026-11-04 实测导致 462 只手的
       拇指全部作废）→ 直接用 [1,2,3,4] = 4 点 3 段 2 角 = mcp/ip。 */
    const p = id === "thumb"
      ? chain.map((i) => ok(i))
      : [w, ...chain.map((i) => ok(i))];
    if (p.some((q) => !q)) { joints[id] = null; continue; }
    const names = id === "thumb" ? ["mcp", "ip"] : ["mcp", "pip", "dip"];
    const mx = BEND_2D_MAX[id];
    const o = {};
    let good = 0;
    for (let k = 0; k < names.length; k++) {
      const d = ang(p[k], p[k + 1], p[k + 2]);
      /* 段长门控（2026-11-04 实测加的，解决 PIP 饱和）：
         手**贴着身体**时（抱胸 / 抱头 / 抚后颈），RTMW 的远端指节点会塌缩到
         手掌上，「PIP→DIP」「DIP→TIP」两段变成几个像素，夹角就是随机数 ——
         实测「双臂抱胸」左手四指 PIP 全部顶到 1.0、DIP 全部掉到 0，
         渲染出来是一只爪子。用人手解剖比例当尺子：中指 MCP→PIP ≈ 0.38 掌长、
         DIP→TIP ≈ 0.19、小指最短也有 0.11。取 0.08（留 27% 余量，只拦明显塌缩）。 */
      const segA = k + 2 < p.length ? rel(p[k + 1], p[k + 2]) : null;
      const segB = k + 1 < p.length ? rel(p[k], p[k + 1]) : null;
      const segOk = (segA == null || segA >= SEG_MIN_PALM) && (segB == null || segB >= SEG_MIN_PALM);
      if (d == null || !segOk) { o[names[k]] = null; continue; }
      const cap = mx[names[k]] || 90;
      o[names[k]] = clamp((d - BEND_BASE_DEG) / (cap - BEND_BASE_DEG), 0, 1);
      good++;
    }
    if (id !== "thumb" && o.pip != null) pipObs.push(o.pip);
    joints[id] = good >= BEND_MIN_JOINTS ? o : null;
  }

  /* ── 第二道：不可信的关节用「整手基准」补，绝不编造 ──
   *
   * 只补**观测确认失败的**关节（段长塌缩 / 点缺失），不是拿平均值糊一遍：
   * PIP 是屈曲最明显、段最长、最不容易被掌弓影响的关节，所以整手基准取
   * 四指 PIP 的**中位数**（不是均值 —— 单指跳变不该拖动整只手）。
   *
   * 补的规则按解剖走：
   *   · MCP 在攥拳时至少跟着 PIP 走一半（掌指关节不可能在 PIP 满弯时全直）
   *   · DIP 跟随 PIP 的 0.55（正常握拳 PIP≈100° / DIP≈70°，比值 0.7；
   *     取 0.55 是留余地 —— 宁可少弯一点，也不要「PIP 直角 + 指尖伸直」的鹅颈畸形）
   */
  const pipMed = pipObs.length >= 2
    ? pipObs.slice().sort((a, b) => a - b)[Math.floor(pipObs.length / 2)]
    : null;
  let nFinger2 = 0;
  if (pipMed != null) {
    for (const id of FINGER_IDS) {
      const o = joints[id];
      if (!o) continue;
      if (id === "thumb") {
        if (o.ip == null) o.ip = +pipMed.toFixed(3);
        if (o.mcp == null) o.mcp = +Math.min(pipMed * 0.6, 1).toFixed(3);
      } else {
        if (o.pip == null) o.pip = +pipMed.toFixed(3);
        if (o.mcp == null) o.mcp = +Math.min(pipMed * 0.5, 1).toFixed(3);
        if (o.dip == null) o.dip = +Math.min(o.pip * 0.55, o.pip + CURL_REF.dipCoupling).toFixed(3);
      }
      /* DIP 不能比 PIP 还直得离谱（实测 DIP 段最短、最容易塌成 0）：
         抬到 PIP 的 0.45 以上。这一步专治「PIP 卷满、指尖直插」的畸形。 */
      if (id !== "thumb" && o.dip != null && o.pip != null) {
        o.dip = +Math.max(o.dip, Math.min(o.pip * 0.45, o.pip + CURL_REF.dipCoupling)).toFixed(3);
        if (o.dip > o.pip + CURL_REF.dipCoupling) o.dip = +Math.min(o.dip, o.pip + CURL_REF.dipCoupling).toFixed(3);
      }
    }
  }
  /* ── 第三道：关节分配的解剖可行域（E4 核心约束）──
   *
   * 为什么必须有这一道：RTMW 的手在 450×595 的缩略图上只有 20~40 像素，
   * 2D 指节角能可靠给出「整手弯到什么程度」，但**分不清 MCP / PIP / DIP 各占多少** ——
   * 实测同一只手在不同卡片上，这三者的角色会互换：
   *   · 「双臂抱胸」左手食指  [mcp 0.24, pip 1.00, dip 0.01]  根部直、中节折成直角 → 爪形
   *   · 「招财猫」  左手食指  [mcp 1.00, pip 0.51, dip 0.23]  根部折满、中节半弯 → 根部脱臼
   * 两者都不是真手，但**都不能靠调阈值解决**，因为错的是分配、不是幅度。
   *
   * 所以按解剖比值把分配夹回可行域（真人实测：攥拳 MCP/PIP ≈ 0.7~0.9，
   * 半握 ≈ 0.6，指尖抵唇时 MCP 可以很低但 PIP 不会满）：
   *   MCP ∈ [0.35·PIP, 0.90·PIP]      —— 掌指关节既不脱臼也不僵直
   *   DIP ∈ [0.45·PIP, PIP+0.39]      —— 远节跟着中节走，但不许超过耦合上限
   * PIP 本身不动：它是三个角里段最长、最可靠的那个，幅度就该它说了算。
   */
  for (const id of FINGER_IDS) {
    const o = joints[id];
    if (!o) continue;
    if (id === "thumb") {
      /* 拇指 MCP / IP 大体同步（对掌动作里两者一起走），比值放宽到 [0.4, 1.6] */
      if (o.mcp != null && o.ip != null) {
        o.mcp = +clamp(o.mcp, o.ip * 0.4, Math.min(1, o.ip * 1.6)).toFixed(3);
      }
      /* 四指都攥紧了，拇指不可能还完全伸直 —— 这是解剖硬约束，不是"补数据"。
         实测反例「双臂抱胸」：拇指两点被手掌自己挡住，测得 ip=0，
         渲染出来四指紧握、一根拇指翘在侧面。 */
      if (pipMed != null && pipMed >= 0.55 && !(o.ip > 0.15)) {
        o.ip = +Math.min(pipMed * 0.55, 1).toFixed(3);
        o.mcp = +Math.min(pipMed * 0.35, 1).toFixed(3);
      }
      continue;
    }
    if (o.pip == null) continue;
    if (o.mcp != null) {
      /* 下限 0.50 而不是 0.35（2026-11-04 渲染实测改的）：
         0.35 时「双臂抱胸」渲染出来仍是**爪形** —— PIP 折满 100°、MCP 只 29°，
         手指根部直挺挺伸出去再突然折下来，像鹰爪。真人攥拳 MCP/PIP ≈ 0.7，
         半握 ≈ 0.6；MCP 单独很低的只有「指尖抵唇」这一类（素材库 233 张里没有）。
         所以这里用先验把噪声压下去，代价是抵唇类会略显僵直 —— 明确记在这里，
         以后真加了抵唇素材要回来放宽。
         上限 0.90：MCP 折得比 PIP 还狠一定是错的（招财猫实测 mcp 1.00 / pip 0.51）。 */
      o.mcp = +clamp(o.mcp, o.pip * 0.50, Math.min(1, o.pip * 0.90)).toFixed(3);
    }
    if (o.dip != null) {
      o.dip = +clamp(o.dip, Math.min(o.pip * 0.45, 1), Math.min(1, o.pip + CURL_REF.dipCoupling)).toFixed(3);
    }
  }

  for (const id of FINGER_IDS) {
    const o = joints[id];
    if (!o) continue;
    /* 统一收尾：所有值 clamp 到 0–1 且保留三位 */
    for (const k of Object.keys(o)) o[k] = +clamp(o[k], 0, 1).toFixed(3);
    nFinger2++;
  }
  const trust = nFinger2 >= 3;
  return {
    joints: trust ? joints : null,
    aspect: +aspect.toFixed(3),
    nFinger: nFinger2,
    trust,
    why: trust ? "" : `只有 ${nFinger2}/5 根手指的指节可算`,
  };
}

/** 逐关节 → 三个"整指"标量（给人偶三节骨用的退化形）。
 *  人偶每指只有 3 节：01=MCP / 02=PIP(拇指 IP) / 03=DIP。
 *  拇指只有 mcp/ip 两个观测，末节跟随 IP（×0.85，避免末节比中节还弯）。 */
export function jointTriple(id, j) {
  if (!j) return null;
  const g = (k) => (Number.isFinite(j[k]) ? j[k] : null);
  const mcp = g("mcp");
  const mid = id === "thumb" ? g("ip") : g("pip");
  const tip = id === "thumb" ? (mid == null ? null : +(mid * 0.85).toFixed(3)) : g("dip");
  if (mcp == null && mid == null && tip == null) return null;
  const fill = mcp ?? mid ?? tip;
  return [mcp ?? fill, mid ?? fill, tip ?? mid ?? fill];
}

/* ═══════════════ 4d. MediaPipe 逐关节（复用已有角度，不再压成一个均值） ═══════════════ */

/** 把 MP 的 raw（已算好的 mcp/pip/dip 三个独立 c）包成 joints 结构。 */
export function jointsFromMPRaw(raw) {
  if (!raw) return null;
  const out = {};
  let n = 0;
  for (const id of FINGER_IDS) {
    const r = raw[id];
    if (!r) { out[id] = null; continue; }
    const o = id === "thumb"
      ? { mcp: r.mcp ?? null, ip: r.ip ?? null }
      : { mcp: r.mcp ?? null, pip: r.pip ?? null, dip: r.dip ?? null };
    const got = Object.values(o).filter((x) => Number.isFinite(x)).length;
    out[id] = got >= BEND_MIN_JOINTS ? o : null;
    if (out[id]) n++;
  }
  return n >= 3 ? { joints: out, src: "mp", nFinger: n } : null;
}

/* ═══════════════ 4e. 一支手的逐关节结论（RTMW > MediaPipe > 档位比例） ═══════════════ */

/* 素材卡（历史数据）里**没有** `handsRT`，只有 `hands[side]` = 21 点 `[x, y, score]`。
 *
 * ⚠️ 2026-11-06 第 4 批查出来的断链：`jointsOf` 只认 `handsRT`，于是
 * 「点素材卡载入」这条路**手部永远是 tier 模板**。实测 233 张：
 * handState 全是 PARTIAL/UNOBSERVED、逐指来源全是 tier、审计 100% 报
 * 「只可当预览」—— 可卡里明明有 21 点（均分 ≥0.4 的可用手共 **194 只**，
 * 双手可用 66 张 / 单手 58 张）。等于把已经采到的数据丢掉不用。
 *
 * 这里把 `hands` 当成 `handsRT` 的**降级来源**接进来：
 *   · 只在 `handsRT` 不存在时启用（实时链路优先，行为不变）；
 *   · 分数从 0–1 折算成 0–100（`bend2DOf` 的口径是百分制）；
 *   · 有效点（分数 ≥40）不足 15 个就直接返回 null —— 宁可走模板，也不拿
 *     半只手去解五指。
 */
function card21Of(p, side) {
  const q = p && p.hands && p.hands[side];
  if (!Array.isArray(q) || q.length < 21) return null;
  const pts = [];
  const score = [];
  for (let i = 0; i < 21; i++) {
    const a = q[i];
    if (!a || !Number.isFinite(a[0]) || !Number.isFinite(a[1])) { pts.push(null); score.push(0); continue; }
    pts.push([a[0], a[1]]);
    score.push(Number.isFinite(a[2]) ? a[2] * 100 : 0);
  }
  const valid = score.filter((s) => s >= 40).length;
  if (valid < 15) return null;
  return { ok: true, pts, score, src: "card21", valid };
}

/* 开关：**2026-11-07 S8/WP1 正式启用（默认 true）**。
 *
 * 历史（2026-11-06 第 4 批）：接好但默认关。当时不开的理由有两条 ——
 *   ①打开后 pose 变化 181/233 张（手型→接触点→腕精修→姿势重解连锁）；
 *   ②卡里的 21 点分数是 0/1 二值，质量没标定过。
 *
 * 2026-11-07 第 25 轮先把「逐指观测」与「掌向准入」拆开（`palmTrust` 单一真源），
 * 掌向不再因为 CARD21 打开而被判可信；S8/WP1 再对全库 233 张做 A/B 实测确认：
 *   · 逐指来源：至少 1 指走 card21 的手 **74.4%**（174/234 + 其余分片同量级）
 *   · 手型指纹（五指三节去重）**4 种 → 314 种**
 *   · 主干 17 骨点：**233/233 张逐位零变化**（p50/p90/max 全 0.00cm）
 *   · 掌向 palmSrc 变化 **0/233**、穿透合计 **0.00 变化**、fitPx **不变**
 * 也就是说 ① 的连锁反应在当前代码下**不再发生**（手型变化不回灌姿势）。
 *
 * 质量门沿用 `card21Of`：21 点齐 + 有效点（分数 ≥40）≥15，否则整手退回模板；
 * `bend2DOf` 原有的段长门控与解剖可行域照旧负责逐指降级。
 * 明确不做的：不把 card21 当掌向证据（`palmTrust = "card-only"` → 掌向不准入）。
 */
const CARD21_ENABLED = true;

/**
 * @param {object} p  person（后端契约，含 handsRT / handArb）
 * @param {"l"|"r"} side
 * @param {object|null} mpRaw  MediaPipe 的 raw 逐关节（curlFromMP 的 raw）
 * @param {object} tpl   档位模板（HAND_TIERS[x]），作为最后回退
 * @returns {{joints, src, aspect, why}}
 *   src: "rtmw2d" = 实时 RTMW 图像实测；"card21" = 素材卡自带的 21 点；
 *        "mp" = MediaPipe world 角；"tier" = 档位比例分配（无观测）
 */
export function jointsOf(p, side, mpRaw, tpl) {
  const arb = (p && p.handArb && p.handArb[side]) || {};
  const rtDirect = p && p.handsRT && p.handsRT[side];
  /* 素材卡 21 点：接好但默认不启用（见 CARD21_ENABLED 的实测数据） */
  const c21 = card21Of(p, side);
  const rt = rtDirect || (CARD21_ENABLED ? c21 : null);
  const rtSrcTag = rtDirect ? "rtmw2d" : "card21";
  let rtWhy = "无 RTMW", rtAsp = null;
  /* ── 2026-11-05 · GPT 第 8 轮 Q3：冲突必须降级，不能拿冲突来源的形状继续用 ──
   *
   * 旧行为只在 `rt_side_missing` 时拒绝 RTMW，`conflict` 照样用它的指节角。
   * 理由写得很漂亮（「conflict 是位置冲突，形状只看这只手自己」），但实测站不住：
   * 三源仲裁的 conflict 恰恰意味着「这只手到底是不是这只手」还没定 —— 位置都不确定，
   * 形状就没有归属。继续用等于把不可信的东西往下游传，违反 R-03。
   *
   * 现在的规则：conflict 不进 RTMW 分支，往下找 MediaPipe；都没有就落 tier 模板，
   * 并把原因写进 `why`，让上层能区分「没有 RTMW」和「有 RTMW 但冲突没用」。
   */
  const arbConflict = arb.state === "conflict";
  if (arbConflict) rtWhy = "仲裁冲突未消解，RTMW 形状不用";
  /* RTMW 侧：只要检到、且不是"只检到一只手对不上号"、且没有未消解的冲突就用。 */
  if (rt && rt.ok && Array.isArray(rt.pts) && rt.pts.length === 21
    && arb.state !== "rt_side_missing" && !arbConflict) {
    const b = bend2DOf(rt.pts, rt.score);
    rtAsp = b ? b.aspect : null;
    rtWhy = b ? (b.why || "") : "无点";
    if (b && b.trust && b.joints) {
      return { joints: b.joints, src: rtSrcTag, aspect: b.aspect, why: "", arb: arb.state || "unknown", rtSeen: true, card21Available: !!c21 };
    }
  }
  const m = jointsFromMPRaw(mpRaw);
  if (m) return { joints: m.joints, src: "mp", aspect: rtAsp, why: rtWhy, arb: arb.state || "unknown", rtSeen: !!(rt && rt.ok), card21Available: !!c21 };
  /* 最后回退：档位模板按三节独立分配（2026-11-05 · D-02）。
     ⚠️ 旧实现把单个 curl 抄给三节（`{mcp:c,pip:c,dip:c}`）→ 三节等比例缩放、
     DIP 相对过度，是「爪状手」的结构性来源，已按 GPT 第 9 轮裁定删除。
     现在：总屈曲 = c × (三节上限之和) 保持不变，按 TIER_JOINT_RATIO 分配到三节；
     relax 用绝对值 20/32.5/15。拇指保持旧行为不动（骨骼映射错位一位，待独立标定）。
     这仍然不是"逐关节观测"，所以 src 照旧如实标成 tier。 */
  const tierKey = Object.keys(HAND_TIERS).find((k) => HAND_TIERS[k] === tpl) || null;
  const out = {};
  for (const f of FINGERS) {
    const c = tpl && Number.isFinite(tpl.c[f.id]) ? tpl.c[f.id] : 0.2;
    /* 分配式与 app 侧共用 `tierTriple()`（单一实现，避免两条链路漂移）。
       拇指仍是三节同值（isThumb），保持改动前逐位相同。 */
    const t = tierTriple(tierKey, f.max, c, f.id === "thumb", f.id);
    out[f.id] = { mcp: t[0], pip: t[1], dip: t[2] };
  }
  /* `rtSeen` = RTMW 在这张图上**确实检测到了这只手**（`rt.ok`）。
     它是 OCCLUDED 的唯一证据来源：形状算不出来，但手确实在画面里、
     而且位置被独立 2D 检测器确认过 —— 这才能说「手在、形状没看到」。
     没有它（无 RTMW / 没检出）就只能说「不知道」，也就是 UNKNOWN。 */
  return { joints: out, src: "tier", aspect: rtAsp, why: rtWhy, arb: arb.state || "unknown", rtSeen: !!(rt && rt.ok), card21Available: !!c21 };
}

/* ═══════════════ 5. 整张卡片 → 双手 ═══════════════
 *
 * @param {object} person  后端契约里的 people[i]（含 j3dHands / j3dHip）
 * @returns {{l:object|null, r:object|null, shifted:boolean, grade:string}}
 */
export function fitHands(person) {
  const rel = toHipRelative(person && person.j3dHands, person && person.j3dHip);
  const h2 = (person && person.hands) || {};
  /* MediaPipe 逐指（后端 handsMP）。没有就是 undefined，analyzeHand 会走老的整手路径。 */
  const mp = (person && person.handsMP) || {};
  const l = analyzeHand(rel.l, "l", { pts2: h2.l, mp: mp.l, person, side: "l" });
  const r = analyzeHand(rel.r, "r", { pts2: h2.r, mp: mp.r, person, side: "r" });
  const grades = [l, r].filter(Boolean).map((h) => h.grade);
  const worst = grades.includes("LOW") ? "LOW"
    : grades.includes("MEDIUM") ? "MEDIUM"
      : grades.length ? "HIGH" : "LOW";
  /* ── 双手汇总状态（2026-11-05 第 1 步）──
   * 上层（export_audit）只读这个，不许自己按 grade/conf 再推一遍：
   *   VISIBLE       至少一只手真的看到了手指
   *   NONE_VISIBLE  两只手都没有手指观测（几何可能有，但手指是模板）
   *   NO_HANDS      连手部点位都没有（不是「没识别到」，是根本没给）
   */
  const pair = [l, r];
  const observed = pair.filter((h) => h && h.fingerObserved).length;
  const noData = pair.every((h) => h && h.sourceTrace && h.sourceTrace.points === "none");
  const state = noData ? "NO_HANDS" : (observed > 0 ? "VISIBLE" : "NONE_VISIBLE");
  /* ── 第 20 轮第 1 批：覆盖统计（GPT §7：单手不可用也要 warn）──
   * 全库实测 66 / 58 / 109（双手 / 单手 / 都不能用），这是产品的真实上限，
   * 不是实现缺陷。审计必须能看到这三个数，而不是只知道"某只手 grade=LOW"。 */
  const hsL = l ? l.handState : "UNOBSERVED";
  const hsR = r ? r.handState : "UNOBSERVED";
  const nObs = [hsL, hsR].filter((x) => x === "OBSERVED").length;
  const coverage = {
    observed: nObs,                 // 0 / 1 / 2
    both: nObs === 2,
    one: nObs === 1,
    none: nObs === 0,
    l: hsL, r: hsR,
    why: nObs === 2 ? "双手都有真实手部观测"
      : nObs === 1 ? "只有一只手有真实观测，另一只是默认/模板手型"
        : "两手都没有真实观测 —— 画面上的手型是默认值，不是识别结果",
  };
  return {
    l, r, shifted: rel.shifted, grade: worst,
    state, observedHands: observed,
    stateL: l ? l.state : "UNKNOWN", stateR: r ? r.state : "UNKNOWN",
    coverage,
  };
}

/**
 * 人的手在「身体坐标系」里的朝向分量 —— 直接把 `palmN` 交给照片侧基做点积。
 *
 * 为什么不在这里做：身体基的定义（右/上/前取哪几个关节）在 contact.mjs 里已经
 * 有一份经过验证的实现（`photoFrame`），重复实现一份必然两边漂。
 * 这里只做「选择手」，转换交给调用方。
 */
export function handOf(hands, side) {
  return (hands && hands[side]) || null;
}
