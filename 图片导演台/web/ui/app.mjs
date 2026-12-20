/**
 * BUCHI 图片导演台 · UI 原型主程序
 * ==================================
 * 五区布局：顶部工具栏 / 左人物列表 / 中三维编辑区 / 右精细控制 / 底动作预设库。
 *
 * 真实接进来的东西（不是画上去的）：
 *   · 中央是 53 骨蒙皮人偶，照片级网格，不是火柴人
 *   · 关节选中、拖动摆姿势走真实的 FK / 两骨 IK，骨长守恒
 *   · 手指真的驱动 30 根指骨，握拳张开都生效
 *   · 多人物各自独立保存姿态、手势、站位、朝向、缩放
 *   · 撤销 / 重做覆盖骨骼、手部、位置、镜头
 *
 * 尚未接进来的（界面上已明确标注）：
 *   · 照片 → 姿态识别（现有半成品已有，本原型不接）
 *   · 真实出图、ComfyUI 数据往返
 */

import * as E from "./engine.mjs";
import { PRESETS, CATS, FINGERS, FINGER_BY_ID, SPREAD_MAX, HAND_PRESETS, PALM_PRESETS,
         CAM_PRESETS, CAM_CATS } from "./data.mjs";
/* 外部图库（ai-pose-gallery-zh 线稿 → 三维拟合的产物）。自动生成的文件，见 tools 说明。 */
import { GALLERY_POSES } from "./gallery_poses.mjs";
/* 图库可用性清单（自动产出，见 research/diag/gen_gallery_quality.mjs）。
 * 键 = GALLERY_POSES 下标；没列出的 = 没查出问题，**不等于保证正确**。
 * 2026-10-31 用户：「跪立双手扶腿，人偶并没有做到……还有很多是错的」——
 * 全库量下来 151 条里 27 条的名字和实际姿势对不上，先把这些标出来。 */
import { GALLERY_QUALITY } from "./gallery_quality.mjs";
import { CAT_HINT } from "./lib_cats.mjs";

/* 缩略图烘焙器的索引空间：手写预设 → 图库 → 自定义（用户现存的）。
 * 三段拼成一个数组 LIB_ALL，索引就是各段偏移，一套烘焙器同时供整个动作库用。
 * ⚠️ 「自定义」必须排在**最后一段**而不是插在预设里：LIB_ALL 是加载时的快照，
 *    用户每存一个动作它就往后长一格，插在中间会把后面图库的索引整体顶掉 ——
 *    表现是「存了个新动作，图库里某张卡的缩略图变成了别的姿势」。 */
const LIB_ALL = PRESETS.concat(GALLERY_POSES);
const GAL_BASE = PRESETS.length;
const CUSTOM_BASE = GAL_BASE + GALLERY_POSES.length;
import { loadDoll } from "./doll/doll_data.mjs";
import { THREE, buildDollRig, buildDollMesh, setSkinCorrection, createRetargeter, RIG_TO_MODEL, SUIT_VARIANTS } from "./doll/doll_view.mjs";
import { exportPerson, keypointsOf, headPoints, HEAD_LEN } from "./pose_export.mjs";
import { auditExport } from "./export_audit.mjs";
import { lensOf } from "./lens.mjs";
import { LIMB_18, COLOR_18, HAND_EDGE_21, HAND_COLORS } from "./skeleton.mjs";
/* 2026-11-30 双模式分工：删掉 `pose_fit.mjs` / `pose_fit3d.mjs` 两个 import。
 * 照片识别结果不再反解成三维人偶（那一整条拟合链连同 contact / palm_postfit /
 * neck_head_fix / support_gate / visibility / parts_residual / compose 一起下线）。
 * 想回退见 Backups/图片导演台-删拟合链前-20261130_0048。 */
/* 档位三节分配的唯一实现（D-02，2026-11-05）：卡片载入时按 `fingers2.tier`
   现算 MCP/PIP/DIP，与识别链路 `jointsOf()` 共用同一份公式。 */
import { tierTriple } from "./hand_fit.mjs";
import { createPresetBaker, THUMB_W, THUMB_H, THUMB_LOGIC_W } from "./preset_thumbs.mjs";
import { createCamBaker } from "./cam_thumbs.mjs";
/* 图库姿势的**真人图缩略图**（2026-10-31）。
 *
 * 用户：「下边（底部库）说要用真人图片，没有用」—— 底部动作库一直画的是
 * 离屏烘的三维人偶，和右栏素材库里的真人图两套观感，找姿势时对不上。
 * 现在图库那 151 条只要有对应真人图就直接贴真人图，没有的（手写预设、
 * 后来新增的）仍退回三维人偶 —— 两条路同高同宽，混排不会参差。
 *
 * 数据由 research/gen/thumbs_real.py 预生成（运行时不读取用户机器上的任意绝对路径，
 * 也不该为了看一眼缩略图开一个能读任意路径的接口）。
 * ⚠️ real_thumbs.mjs 是生成物，键是 gallery_poses 里的 `n`，改了图库名要重跑脚本。 */
import { REAL_THUMB, REAL_BIG, PRESET_THUMB, PRESET_BIG } from "./real_thumbs.mjs";
/* 库管理（2026-11-03）：改名 / 改分类 / 删除 / 新建 / 分类改名 —— 独立成一个模块，
   免得这 6000 行的文件再长。它自己会往 PRESETS / GALLERY_POSES / CAM_PRESETS / CATS
   里就地写元数据，所以这边只要在启动时装载一次、渲染时跳过已删的卡。 */
import { loadLibraryMeta, applyLibraryMeta, isLibDeleted, createLibAdmin } from "./lib_admin.mjs";
const REAL_BASE = new URL("./real_thumbs/", import.meta.url).href;
/* 放大专用高清档（760×1013）。文件名和图库缩略图同名，但**在另一个目录** ——
   拼错就会拿 small 的名字去 small 目录里取，看起来"高清没生效"。 */
const REAL_BIG_BASE = new URL("./real_big/", import.meta.url).href;

const { v, clamp, fk, bone, ikSet, camObj, project, unproj, DOF, DK, BONES, ZERO, STAND,
        JOINTS, JOINT_BY_ID, CHAINS, DOF_GROUPS, symmetrizePose, clampPose, restPose,
        lockLowerBody, rebalanceWristTwist,
        D2R, R2D, clampLimbs, LIMB_DEFAULT, limbK, LIMB_RANGE, LIMB_MIN, LIMB_MAX } = E;

/* ═══════════════════ 1. 全局状态 ═══════════════════ */

/* 出厂默认场景名。判断「用户到底有没有给场景起过名」全靠这个常量 ——
 * 别再各处散写字符串，改一处就够。 */
const S_DEF_SCENE_NAME = "未命名场景";

const S = {
  sceneName: S_DEF_SCENE_NAME,
  /* 球关节素体模式（默认开）：隐藏 MakeHuman 蒙皮网格，改用 21 骨 + 30 指骨分色球关节素体，零穿模 */
  mannequin: true,
  /* cam = 出图机位。**只有右侧「镜头控制」面板和正/侧/背视角按钮能改它**，
     导出给 ComfyUI 的关键点永远按它算。 */
  cam: { az: -16, el: 8, dist: 3.7, look: { x: 0, y: 0.95, z: 0 }, fov: 38, roll: 0 },
  /* view = 编辑视角。默认与出图机位同步；滚轮 / 空白拖动 / 聚焦手部会把它挪开，
     这时进入「自由观察」，出图机位不动。
     拆开的原因：手部编辑原来直接改 S.cam，编完手出图机位就变成手部特写，
     实测 18 个身体关键点只剩 2 个还落在画幅里。 */
  view: { az: -16, el: 8, dist: 3.7, look: { x: 0, y: 0.95, z: 0 }, fov: 38, roll: 0 },
  freeLook: false,
  /* 输出画幅 = 最终出图尺寸。画布上那个框就是它，框外的部分不进图。
     相机只朝一个方向：把竖直视野固定，画幅变宽就横向多看一点，变窄就少看一点。
     右侧「镜头控制」里可以直接填宽/高（2026-10-11 加），不再只有四个预设。 */
  frame: { w: 720, h: 1280 },
  /* 输出画幅「锁定比例」：打开后改一边，另一边按当前比例跟着变。
     默认关 —— 关着时宽高各自独立，想直接定死一个尺寸最省事。 */
  frameLock: false,
  qhandSide: "both",                 // 高频手型快捷栏作用侧：l / r / both
  libExp: false,                     // 底部动作库是否展开为多行网格
  showBone: true, showGrid: true, showFrame: true,
  /* ⚠️ showBone / showGrid 恒定 true：2026-10-14 用户把画布上方「显示骨骼」
     「地面网格」两个开关删了（默认就显示）。字段留着给绘制代码读，界面上没有开关了。 */
  /* pose = 常规模式。旧值 "hand"（手部编辑模式，点芯片进）已废（2026-10-14）；
     2026-11-01 画布指节点改挂右栏「手部」分区（S.op === "hand"），本字段彻底只作残留。 */
  tool: "pose",
  space: false,                      // 空格键按住了（配合左键 = 转编辑视角，§8.5）
  curChar: 0,
  /* 镜头库里点过人偶吗（2026-10-18）：点过 → 拖空白环绕就绕这个人偶转；
     没点过 → 绕所有人偶的中心转。见 beginDrag 的 body 分支与 orbitAnchor()。 */
  pickedBody: false,
  selScene: null,                    // 左栏选中的场景卡片 id（保存时替换它）
  /* 素材管理抽屉（S7）：开关 + 当前分类（all / pose / camera / shot）。
     纯界面状态，不序列化 —— 关掉浮层再打开，抽屉是关着的，列表照样在。 */
  /* 当前姿势是怎么来的 —— 只用来给「收进方案 / 存为新版本」打来源徽章：
   *   "preset" 点了底部动作库的某一条
   *   ""       从零摆的、或从卡片载入的（载入时清空，让卡片自己的来源说了算）
   * ⚠ 不追踪"拖动过" —— 那要在十几处拖拽分支里塞赋值，收益不值这个风险。 */
  poseSrc: "",
  /* 原图内参（2026-10-30 S1）：照片识别时 SAM 3D Body 实际用的 fov / 焦距，
     由后端回传（`pose.camera`）→ 落在照片卡的 `data.photoCam` → 载入时到这里。
     它**不是**出图机位：出图机位是 S.cam（用户摆的那个），两者互不影响。
     存进素材只为留个底 —— 以后要"照原图的焦段重拍"得靠它。null = 这张没带内参。 */
  photoCam: null,
  /* 照片构图映射（PHOTO-FRAME，2026-11-04）。载入照片时由 skeleton.photoFrameOf
     算出：原图尺寸 / 画布尺寸 / contain 变换 / 人物框与中心（原图与画布两套）/
     可见范围 / 高度上限。null = 当前不是照片路线，或这张没带可用关键点。
     ⚠️ 它描述的是「原图里的人应该在画布的哪块地方」，**不是**人偶的实际位置；
        人偶实际位置看 xf。两者之差才是要修的构图偏差。 */
  photoFrame: null,
  /* PHOTO-FRAME 中心校正开关（**默认关**）。
     ⚠️ 2026-11-30：它当初是为了「拟合出的人偶与照片里那个人对不齐」才加的，
        拟合链整条下线后这里只剩一个空开关（`photoFrame` 永远是 null，校正不会再跑）。
        历史结论留档：拟合的 transform 本身就是「平移+深度」的 2D 最小二乘解，
        事后再挪一次根节点等于破坏那个最优 —— 16 例同口径实测改善 6 / 恶化 10。
        要修「站位」改的是拟合，不是事后平移。 */
  photoFixOn: false,
  /* 底部库：动作 | 镜头 | 表情。
     ⚠️ 2026-10-31 用户：「这个素材库不要，本身在右边有素材管理，不要素材库，你搞错了」。
     底部那个「素材库」页签已删（它和右栏「素材管理」是同一批数据的第二个入口，
     两个地方摆同一份东西）。默认页签回到「动作」。 */
  lib: "动作",
  /* 最后从底部库里点过的那张卡的 id（"p3" / "c1" / 图卡 id）。
     库管理页 = 这一张的详情页，不是第二个库浏览器（2026-11-03 用户要求）。
     拖关节、滚轮推镜头都不改它 —— 用户点的是哪张，库管理就管哪张。 */
  libCur: "",
  selGallery: -1,                    // 图库里点亮的卡片
  selJoint: null,                    // 关节 id
  selHand: "l",                      // l | r
  selFinger: null,
  selPreset: 0,
  cat: "全部",
  search: "",
  ik: true, sym: false, limit: true,
  /* 贴地：把人物整体抬到「最低的那只脚正好落在地面 y=0」。
     蹲下 / 抬腿 / 改身高时身体自动跟着沉浮，脚不会悬空或穿地。
     它接管 xf.y —— 所以 Shift+拖 抬升时会自动把它关掉（见 moveDrag）。
     ⚠️ 默认**关**：预设里有「腾空踢」这类腾空动作，默认开启会被一把拽回地面。
     想让人物踏踏实实踩在地上，右面板「站位」分区里打开它。 */
  ground: false,
  /* 右面板当前分区：bone(骨骼) | hand(手部) | cam(镜头⇄含站位) | frame(画布)。
     ⚠️ 2026-11-01：stance 分区并入 cam（用户「镜头和站位合并到一起」）。
     ⚠️ 2026-10-14 重做：以前这里是「操作台」+「面板自动切换」（点骨骼/身体/空白
     自动跳分区）。用户明确「没用的话删掉」→ 自动切换整块删除，现在只有
     ①点右面板顶上那排按钮、②切底部库（镜头库 → 自动落到镜头分区）会换分区。 */
  op: "bone",
  /* 右栏顶部的两个切页：op = 精细控制（五个分区），asset = 素材管理。
     ⚠️ 和 S.op 是两个维度：op 是"哪个分区"，rtab 是"哪一页"。
     2026-10-30 用户拍板：两页**并列**，素材管理不是抽屉、也不塞进精细控制。
     S.sig = 刚载入/刚保存时的状态指纹，用来判断要不要显示「已修改」。 */
  rtab: "op",
  /* 素材管理页的二级页（姿势 / 镜头 / 组合）**已于 2026-11-01 删除** ——
     用户：「右侧素材管理的姿势、镜头、组合取消不要了」。字段留着只为兼容老状态
     里可能残留的值，界面不再读它（没有分类也就没有切页）。 */
  assetTab: "pose",
  sig: "",
  /* 「重做」的基准快照（2026-11-03 用户定义的「重做」= 回到刚载入时的样子）。
     存的是 fullSnap() 的 JSON 串：人物 + 机位 + 画幅。
     每次从动作库 / 镜头库 / 场景卡载入之后重打一次，见 markBase()。 */
  base: null,
  openFinger: {},
  openDofGrp: {},
  desc: "",
};

/** 场景里的人物。每人独立一份姿态 / 手势 / 变换。 */
let chars = [];
let uid = 1;
let doll = null, gl = null, ov = null, ovCtx = null, dpr = 1;
/* 底部动作库缩略图的三维烘焙器。人偶资源到位后才建得起来，所以启动时是 null。 */
let baker = null;
/** 镜头库构图预览的三维烘焙器（见 cam_thumbs.mjs）。null = 还没建 / 建不起来。 */
let camBaker = null;
let rev = null;                      // WebGL renderer
let scene3 = null, cam3 = null, grid3 = null, ground3 = null, groundShadow = null;
let L = null;                        // 灯光句柄，调色探针用（tools/tone_probe.mjs）
let hist = [];
/* ── 挂载根 ──
 * 独立跑（serve.mjs 起的原型页）时是 document；
 * 装进 ComfyUI 后整块界面长在浮层的 Shadow DOM 里，宿主 web/image_director.js
 * 会在 import 本模块之前把 window.__BUCHI_ROOT__ 设成那个 shadowRoot。
 * 用 shadowRoot 当根还有个好处：document.querySelector 找不进去，
 * 必须显式走 ROOT —— 顺手就杜绝了「误改到 ComfyUI 宿主页面元素」。 */
const ROOT = window.__BUCHI_ROOT__ || document;
const $ = (s) => ROOT.querySelector(s);
const $$ = (s) => Array.from(ROOT.querySelectorAll(s));

/** 浮层是否开着。独立运行时永远算开着。 */
const isActive = () => (window.__BUCHI_IS_ACTIVE__ ? !!window.__BUCHI_IS_ACTIVE__() : true);

/* ⚠️ 人偶资源必须用 import.meta.url 拼成绝对地址。
 * fetch 的相对地址是按「页面地址」解析的，不是按模块地址 ——
 * 装进 ComfyUI 后页面是 http://127.0.0.1:8188/，写相对路径会去
 * /doll/assets/doll.v1.bin 取，必然 404。 */
/* 人偶两版（2026-10-31 用户：「还是就要这个吧……你做两个放进节点里我看下」）。
 *   A = 肌群分明（胸大肌 / 腹肌 / 股四头都刻出来）
 *   B = 柔和石雕（同样的体块，肌肉起伏只有一半）
 * 两份 .bin 的**骨骼和蒙皮完全一样**，只有静止顶点不同 ——
 * 所以切换只是换一份 doll 数据 + 重建网格，姿势不用重摆（syncChar 会按 c.pose 重贴）。
 * 默认版本记在 localStorage，重开导演台还是上次选的那版。 */
/* 2026-11-01 回退：单一底模 —— MakeHuman 原始 doll.v1.bin。
 *
 * 之前那两个 doll.male_a / doll.male_b 是**我离线雕出来的**（填五官 + 肌肉场 + 削肩收腰），
 * 结果是：头变方块、脖子一圈黑围兜、肩变方、腰线没了、手成尖爪。
 * 用离线渲染器把原始底模和它并排放（/tmp/q_cmp.png）一眼就看出来 ——
 * **底模本来就是标准人体，是被雕坏的**。两个文件已删，别再复活。
 *
 * 要改外观就走材质/光照（doll_view.mjs 的白瓷、app.mjs 的棚拍布光），
 * 不要再去动静止顶点 —— 那 19158 个点是 MakeHuman 精心调过的，改一处崩一片。 */
const DOLL_URL = new URL("./doll/assets/doll.v1.bin", import.meta.url).href;

/* 人偶配色：PAL[0] = 暖石膏白，是调色探针扫出来的校准色（当前编辑的那个人物用它）。
 * 2026-10-14 用户要「添加多个人偶的时候用不同的颜色替代」，所以后面三档
 * 是明显不同的色相（冷蓝灰 / 暖褐 / 橄榄灰）。
 * ⚠️ 2026-10-31 整套往上提了一档明度：人偶材质换成「哑光石膏」后，
 * 原来的中灰（0x95…）在暗背景上显得脏、像塑料。提亮后仍是四档可分辨的色相，
 * 但整体读作「石膏/陶土」。改材质时别只改 doll_view 不改这里 —— 颜色是
 * 材质上的乘法项，两处不同步会出现「换了材质却还是灰的」。 */
/* 2026-11-01：原来 0xe8e3d8 米黄 / 0xe0e9d6 灰绿 —— 单人时用的就是第一个，
   肤色直接是脏米色。改成白系四色，多人仍能靠色相区分（冷/暖各两档）。 */
const PAL = [0xf6f5f2, 0xeef2f8, 0xf8f2ea, 0xf0f6ea];
/** 第 i 个人物的颜色（CSS 十六进制），左栏人物按钮的小色点用它 —— 和画布上的人偶对得上。 */
const palCss = (i) => "#" + PAL[i % PAL.length].toString(16).padStart(6, "0");

/** 输出画幅预设。尺寸都取主流出图分辨率，别用 768×1365 这种怪数字。 */
const FRAMES = [
  { n: "竖屏 9:16", w: 720,  h: 1280 },
  { n: "竖屏 2:3",  w: 832,  h: 1216 },
  { n: "方形 1:1",  w: 1024, h: 1024 },
  { n: "横屏 16:9", w: 1280, h: 720  },
];

/* ── 输出画幅：手填宽高 ──
 * 四舍五入到 8 的整数倍：扩散模型（SD / Flux / 各家底模）都要求边长能被 8 整除，
 * 不取整的话出图尺寸会被后端悄悄改掉，用户在导演台里定的框就对不上了。
 * 上下限沿用节点上 width/height 的范围（256~4096）留了点余量。 */
const FRAME_MIN = 64, FRAME_MAX = 4096, FRAME_STEP = 8;

/** 最简整数比，例如 720×1280 → "9:16"。约不到 40 以内就退回小数。 */
function ratioText(fr) {
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(fr.w, fr.h) || 1;
  const a = fr.w / g, b = fr.h / g;
  if (a <= 40 && b <= 40) return `${a}:${b}`;
  return (fr.w / fr.h).toFixed(3) + " : 1";
}
const frameMatch = (i) => FRAMES[i].w === S.frame.w && FRAMES[i].h === S.frame.h;

/**
 * 改输出画幅的一边。normalize = true 时把输入框的值也写回规范化结果
 * （提交时用：把 719 纠正成 720、越界的夹回范围）。
 * ⚠️ 这里**不能**调 renderPane() —— 它会把整个右面板重建，正在打字的输入框会
 *    被换掉、焦点丢失，只能敲一个字符。所以改成只更新那几个节点。
 */
function setFrameSide(side, val, normalize) {
  if (!Number.isFinite(val) || val <= 0) return;
  const n = clamp(Math.round(val / FRAME_STEP) * FRAME_STEP, FRAME_MIN, FRAME_MAX);
  const old = { ...S.frame };
  if (side === "w") {
    S.frame = { w: n, h: S.frameLock ? clamp(Math.round((old.h * n) / old.w / FRAME_STEP) * FRAME_STEP, FRAME_MIN, FRAME_MAX) : old.h };
  } else {
    S.frame = { w: S.frameLock ? clamp(Math.round((old.w * n) / old.h / FRAME_STEP) * FRAME_STEP, FRAME_MIN, FRAME_MAX) : old.w, h: n };
  }
  syncFrameUI(normalize);
  /* 画幅比例变了 → 镜头卡预览要按新比例重烘（19 张，几十毫秒/张）。
     比例没变（只改了一边且锁比例下等价）时 setAspect 内部直接返回。 */
  if (camBaker) camBaker.setAspect(S.frame.w / S.frame.h);
  requestDraw();
}

/** 直接换整组画幅 —— 预设按钮 / 载入场景 / 载入镜头素材都走这里。
 *
 *  ⚠️ 2026-10-30 用户报「镜头库里人物的腿为什么都在地面下边」的真因：
 *  这三处原来是 `S.frame = {...}` 裸赋值，**漏了同步镜头库烘焙比例**。
 *  烘焙图还是旧宽高比（比如 0.75），drawCamPreview 却按新画幅（720×1280 = 0.5625）
 *  算框，drawImage 一拉伸纵向放大 1.33 倍，人偶脚就被推出框外了 ——
 *  看起来正好是「腿伸到地面以下」。
 *  改画幅只有一个入口：这里。要走 setFrameSide 的才用 setFrameSide（它管比例锁）。
 */
function applyFrame(w, h) {
  const fw = Number(w), fh = Number(h);
  if (!(fw > 0) || !(fh > 0)) return false;
  S.frame = { w: Math.round(fw), h: Math.round(fh) };
  if (camBaker) camBaker.setAspect(S.frame.w / S.frame.h);
  syncFrameUI(true);
  return true;
}

/** 只刷画幅那一小块（数值 / 比例 / 输入框 / 预设按钮高亮），不重建 DOM。 */
function syncFrameUI(normalize) {
  const v = $('[data-r="frameVal"]');
  if (v) v.textContent = `${S.frame.w}×${S.frame.h}`;
  const r = $('[data-r="frameRatio"]');
  if (r) r.textContent = ratioText(S.frame);
  if (normalize) {
    for (const el of $$("[data-wh]")) {
      const want = String(el.dataset.wh === "w" ? S.frame.w : S.frame.h);
      if (el.value !== want) el.value = want;
    }
  }
  $$("[data-fr]").forEach((el, i) => el.classList.toggle("on", frameMatch(i)));
}

/* ═══════════════════ 2. 人物 ═══════════════════ */

/* 中性手型 = 自然半屈（逐指不同值），2026-11-04 起取代旧的五指同值 0.2。
   0.2 同值既不是张开也不是握拳，是「什么都不是」的形状，GPT 评审也点名否掉。
   数值取自 HAND_TIERS.relax（= data.mjs 里人工调过的「自然放松」预设）。 */
const NEUTRAL_HAND = { thumb: 0.18, index: 0.22, middle: 0.24, ring: 0.26, pinky: 0.28 };
const NEUTRAL_SPREAD = 0.32;
function newHand() {
  const h = {};
  for (const f of FINGERS) h[f.id] = { curl: NEUTRAL_HAND[f.id], spread: NEUTRAL_SPREAD };
  return h;
}

/**
 * hand_fit.mjs 的双手输出 → 角色 hand 状态（`applyFingers` 认的结构）。
 *
 * 两边结构几乎同构，唯一的差别是 hand_fit 把掌向 `dir` 一起带回来了 ——
 * 那个字段是给 `orientHand` 用的，不进角色状态（角色状态只存手势参数，
 * 姿势由 pose 里腕部的三个自由度承载）。
 *
 * curl / spread 都是 **0–1 的归一化量、尺度无关**，这是能直接搬的原因：
 * 照片侧掌长 7.5cm、人偶 10.0cm，搬坐标必然变形，搬角度不会。
 *
 * 单手缺失时补 `newHand()`（人偶默认手型），不要整只置 null ——
 * `applyFingers` 里是 `c.hand[side]` 直接取，null 会跳过另一只正常的手。
 *
 * 两种入参结构都认（2026-11-02）：
 *   · 扁平 `{curl:{thumb:..}, spread:{thumb:..}}` —— hand_fit 的原始输出（照片识别走这条）
 *   · 嵌套 `{fingers:{thumb:{curl,spread}}} ` —— 素材库卡的持久化格式
 *     （素材卡要留逐指扩展位 + gesture/quality，扁平放不下；见 fill_hand_only.mjs）
 */
/* 卡里 `fingers2.tier` 的合法档位（与 hand_fit 的 HAND_TIERS 键一致）。
   白名单的意义：tier 是自由字符串，乱值不能当"就按 soft 分"处理。 */
const TIER_KEYS = ["open", "relax", "soft", "fist", "point", "pinch"];

function charHandOf(hp) {
  if (!hp || (!hp.l && !hp.r)) return null;
  const one = (h) => {
    if (!h) return null;
    /* ── fingers2（2026-11-04，GPT 裁定的新数据层）──
     * 优先读 fingers2；没有（旧卡 / 旧存档）才退回老 fingers。
     *
     * UNKNOWN_* 三种状态一律**不驱动手指**，给中性手型（relax 档，逐指不同值）。
     * 明确不做的两件事：
     *   · 不回退老 fingers —— 老字段实测 37.5% 是五指同值，回退等于让已确认
     *     失效的数据继续驱动（GPT：「不得因为新数据 UNKNOWN 就拿老扁平数据补位」）；
     *   · 不强制张开 —— 照片里的手可能是握拳/托腮，摊平同样是编造。
     */
    const f2 = h.fingers2;
    /* `src === "manual"` = 用户亲手摆过手（handForCard 写回时打的标）。
       这种情况必须让老 fingers 优先 —— 否则用户的手动修改会被卡片里遗留的
       识别值（fingers2）盖掉，表现为「改了手、下次点开又变回去」。 */
    const manual = h.src === "manual";
    const isUnk = !manual && !!(f2 && typeof f2.state === "string" && f2.state.startsWith("UNKNOWN"));
    const useF2 = !manual && !!(f2 && !isUnk && f2.curl && f2.spread);
    /* 这只手的档位（供 D-02 三节现算），两个来源：
     *   · `fingers2.tier` —— 识别产出的主库卡（233 张）
     *   · 手层 `tier`     —— handForCard 写回时保留的档位（第 10 轮 Q3：
     *                       公式值不再固化进 joints，档位本身必须留下来，
     *                       否则「点卡 → 不改 → 存回」往返一次就退回三节同值）
     * 白名单外的值一律当没有，不让乱字符串落进 soft 比例。 */
    const tierOfHand = TIER_KEYS.includes(h.tier) ? h.tier
      : (useF2 && TIER_KEYS.includes(f2.tier) ? f2.tier : null);
    const o = {};
    for (const f of FINGERS) {
      const nf = h.fingers && h.fingers[f.id];
      let curl, spread;
      if (useF2) {
        curl = f2.curl[f.id];
        spread = f2.spread[f.id];
      } else if (isUnk) {
        curl = NEUTRAL_HAND[f.id];
        spread = NEUTRAL_SPREAD;
      } else {
        curl = nf ? nf.curl : (h.curl && h.curl[f.id]);
        spread = nf ? nf.spread : (h.spread && h.spread[f.id]);
      }
      /* ── 逐关节 MCP/PIP/DIP（E4，2026-11-04；D-02 补 tier 现算，2026-11-05）──
       * 三种来源依次找：fingers2.joints（新卡）→ fingers[id].joints（手调卡 /
       * 动作卡写回的快照）→ h.joints（hand_fit 的扁平输出，照片识别走这条）。
       * 都没有、但卡里带 `fingers2.tier` 时按 D-02 的三节分配**现算**
       * （233 张主库卡就是这种：有档位、没有逐关节）——
       * 漏掉这一步，点卡载入永远落到 `curl × FINGERS.max` 的三节同值，
       * D-02 的收益进不了「点卡复现」这条主验收路径。
       *
       * manual（用户亲手摆过）的取舍（2026-11-05 修正）：
       *   · 不读 fingers2.joints / h.joints —— 那是识别残留，会把手动值盖掉；
       *   · 读 fingers[id].joints —— 那是**写卡当时**固化的三节快照，
       *     本身就是用户说了算的那份（由 handForCard 写入）。
       *   老 manual 卡没有该字段 → jraw 仍为 null，行为与改动前逐位相同。
       *
       * `jt` 是**已展开成三节**的数组，applyFingers 直接按下标取，
       * 每帧不再做映射运算（一帧 30 根指骨，能省则省）。 */
      const curlF = Number.isFinite(curl) ? curl : NEUTRAL_HAND[f.id];
      const jraw = manual
        ? ((nf && nf.joints) || null)
        : (isUnk ? null
          : ((useF2 && f2.joints && f2.joints[f.id]) || (nf && nf.joints) || (h.joints && h.joints[f.id])));
      const tk = !jraw ? tierOfHand : null;
      /* jtSrc 记来源，供 handForCard 决定「要不要写盘」（GPT 第 10 轮 Q3 裁定）：
       *   "tier"   公式现算的 → **不写** joints，下次仍跟随 tierTriple（公式升级能自动生效）
       *   "obs"    逐关节观测   → 写（真实数据，卡本来就该带）
       *   "manual" 用户值快照   → 写（用户说了算）
       *   null     无三节       → 不写
       * 不写来源标记就没法区分「用户改过的指」和「点了卡没动过的指」，
       * 全写会让 relax 公式以后升级时旧卡冻在旧值上。 */
      let jt = null, jtSrc = null;
      if (jraw) { jt = jointTripleOf(f.id, jraw, curlF); jtSrc = manual ? "manual" : "obs"; }
      if (!jt && tk) { jt = tierTriple(tk, f.max, curlF, f.id === "thumb", f.id).map((x) => +x.toFixed(3)); jtSrc = "tier"; }
      o[f.id] = {
        curl: curlF,
        spread: Number.isFinite(spread) ? spread : NEUTRAL_SPREAD,
        jt,
        jtSrc,
        /* 每指都带一份档位（手层容器在运行时不存在，只有「侧 → 手指」这层）。
           只为 handForCard 能把它写回卡里；applyFingers 不读这个字段。 */
        tier: tierOfHand,
      };
    }
    return o;
  };
  const l = one(hp.l), r = one(hp.r);
  if (!l && !r) return null;
  return { l: l || newHand(), r: r || newHand() };
}

/**
 * 逐关节 `{mcp,pip,dip}` → 人偶三节数组（E4）。
 *
 * 人偶每指 3 节：`01`=MCP / `02`=PIP（拇指是 IP）/ `03`=DIP。
 * 拇指只有两个观测（mcp/ip），末节跟随 IP 再收 0.85 —— 不这么做的话末节
 * 会和 IP 同角，指头看起来像折了两下同一处。
 *
 * 返回 null = 没有逐关节观测，`applyFingers` 退回 `curl × FINGERS.max[i]`
 * （= 2026-11-04 之前的行为，231 张老卡逐像素不变）。
 *
 * @param {string} id FINGERS 的 id
 * @param {{mcp?,pip?,dip?,ip?}|null} j
 * @param {number} fallback 整手 curl，缺哪个关节就用它补
 */
function jointTripleOf(id, j, fallback) {
  if (!j) return null;
  const ok = (x) => Number.isFinite(x);
  const mcp = ok(j.mcp) ? j.mcp : null;
  const mid = id === "thumb" ? (ok(j.ip) ? j.ip : null) : (ok(j.pip) ? j.pip : null);
  const tip = id === "thumb"
    ? (mid == null ? null : +(mid * 0.85).toFixed(3))
    : (ok(j.dip) ? j.dip : null);
  if (mcp == null && mid == null && tip == null) return null;
  const fb = Number.isFinite(fallback) ? fallback : 0.2;
  const a = mcp ?? mid ?? tip ?? fb;
  const b = mid ?? mcp ?? tip ?? fb;
  const c = tip ?? mid ?? mcp ?? fb;
  return [+a.toFixed(3), +b.toFixed(3), +c.toFixed(3)];
}

/* 手型来源（2026-11-03，GPT T4）：卡片 hand 侧数据 → 用户可读的来源标记 */
function handSrcOf(h) {
  if (!h) return null;
  if (h.src) return h.src;                        // neutral_fallback（图库新标记）
  if (h.curlSrc === "mp") return "mp_3d";
  return "s3d_coarse";                            // 21 点整手开合的线性展开
}

/* 右栏「手部」顶部那行来源说明（secHand 用）。 */
const HAND_SRC_LABEL = {
  mp_3d: "MediaPipe 逐指识别",
  s3d_coarse: "照片粗估（只有整手开合）",
  neutral_fallback: "识别不到 → 默认手型，请在下面选手势预设",
  manual: "手动指定",
};

function makeChar(name, x) {
  /* 2026-11-01 用户拍板：**新人物 = 原版底模，不做任何形状雕刻**。
     之前这里跟着默认紧身衣款式取了 `sv.chest`（full 款 = 1.0 全平胸）
     和 `sv.crotch`（0.92），于是「默认裸模」其实一直在偷偷压平胸、压平下体 ——
     setChest(1.0) 还会连带跑 smoothChest 拉普拉斯把胸廓抹成一块平板。
     现在两个值都写死 0（= 模型原样）。想改体型只能走「胖瘦 bulk」那条径向路。 */
  return {
    id: uid++,
    name,
    pose: restPose(),
    hand: { l: newHand(), r: newHand() },
    xf: { x: x || 0, y: 0, z: 0, ry: 0, scale: 1 },
    height: 175, girth: 0.5,
    /* 胖瘦（2026-10-16）。1 = 模型原始形状，>1 胖、<1 瘦。
       ⚠️ 和上面那个 `girth` 不是一回事 —— `girth` 是老的「骨骼线粗细」因子
       （只影响编辑器里画线画多粗，mesh 与出图都不吃它，基本是个死参数）。
       这个 `bulk` 才是真的改肉体：按蒙皮权重做径向膨胀，见 doll_view.setGirth。 */
    bulk: 1,
    /* 胸部形状（2026-10-17）。0 = 模型原样（**基础网格是女性身体**），1 = 完全平胸。
       用户报「男性也是那么大的胸部」—— 根因不在系数，只能改形状，见 doll_view 的 CHEST_W。
       2026-10-31：初值跟着默认紧身衣款式走（"full" 是平胸款），见下面的 suit。 */
    chest: 0,
    /* 腰腹（2026-10-18）。0 = 原样，负 = 收腰（男档倒三角），正 = 鼓肚（幼儿圆肚）。
       见 doll_view 的 WAIST_F —— bulk 对腰腹/胯的放大幅度天然比肩大，
       男档不加收腰就是「孕妇相」。 */
    waist: 0,
    /* 白色连体紧身衣（2026-10-31）。键见 doll_view 的 SUIT_VARIANTS：
       "full" = 全包·平胸亚光 / "sport" = 高领·微胸亮面 / "none" = 不穿。
       ⚠️ 它是**外观**（顶点色 + 材质粗糙度），但会顺手带上款式自带的
       `chest` / `crotch` 两个形状值 —— 不然布下面照样鼓，等于白穿。 */
    suit: "none",   // 2026-11-01：默认裸模（紧身衣会把胸压平、看着不像人）
    /* 下体压平（2026-10-31）。0 = 原样，1 = 最平。见 doll_view 的 CROTCH_W。
       穿紧身衣以后裆部起伏会被白布放大，所以默认就跟款式走。 */
    crotch: 0,
    /* 肢体比例系数（{aUpL,aLoL,aUpR,aLoR,lUpL,lLoL,lUpR,lLoR}，缺省 = 全 1 = 人偶原比例）。
       原来由照片拟合反解（已下线，2026-11-30）；现在只由用户手动调、或从姿势卡带入。
       空对象就等于"全 1"，所以手摆/预设/新加人物都不受影响。 */
    limbs: {},
    presetName: "自然站立",
    rig: null, mesh: null, ret: null, restFrame: null, restQ: {},
    /* 半身卡：只渲染上半身（材质裁剪平面，见 halfCutPlane）。默认关。 */
    halfCut: false,
    ready: false,
  };
}

function cur() { return chars[S.curChar]; }

/** 把人物的姿势 + 手指同步到三维人偶 */
/** 需要「缩骨」的体型系数 —— 目前只有头（2026-10-15）。
 *  四肢不在这里：它们的长度靠子骨位置移动实现，fk 的骨长已经做掉了；
 *  头是叶骨，改骨长只动骨骼线、mesh 不动，必须再给一次局部缩放才看得见
 *  （见 doll_view.mjs 的 createRetargeter.update 第 3 个参数）。
 *
 *  ⚠️ 2026-10-16 改成**非等比**：纵向按 k、横向只按 √k。
 *  原因是等比放大后头的**宽度**跟着一起涨，而人偶的头 mesh 本来就偏宽扁 ——
 *  幼儿档（×1.62）出来是个大圆球、头比肩还宽，用户看到直接说「完全不对」。
 *  骨局部系的 Y 轴就是骨长方向，所以 [√k, k, √k] = 长高为主、变宽为辅。 */
const headScaleOf = (c) => {
  const k = limbK(c.limbs, "head");
  if (Math.abs(k - 1) < 1e-4) return null;
  /* 非等比缩放的横向指数。
   * 1 = 等比 → 头变成"大圆球"（2026-10-16 踩过，比肩还宽）；
   * 0.5 = 现在的 √k → 只放到大 1.6 倍时头就明显"尖"了（2026-10-17 儿童档实测，
   *   头顶被拉长、脸变尖）。0.78 让高宽比只轻微变长，同时横向照样放大。 */
  const kx = Math.pow(k, 0.65);
  /* ⚠️ 2026-10-18 根修（用户报「儿童/幼儿头大得离谱」）：
   * retargeter 的缩放是加在**模型骨世界矩阵**上的（m.scale），不带身高缩放 s ——
   * 同样 k=1.7，成人（s≈1）头放大 1.7 倍，幼儿（s≈0.46）头相对身体就是 3.7 倍。
   * 而出图关键点走 fk（正确带 s）。这里补乘 s，让 mesh 和骨骼点终于一致：
   * 之前所有「头身比换算」都是在这个被污染的曲线上调的。 */
  const s = c.height / 175;
  return { head: [kx * s, k * s, kx * s] };
};

function syncChar(c) {
  if (!c || !c.ready) return;
  /* 人偶姿势一变，照片那副参考骨架就直接退场 —— 否则画布上会叠着两个姿势，
     用户看到的像是「有两个人」而不是「一个姿势」（见 refKey 的说明）。 */
  if (refSkel && refKey !== null && poseKeyOf(c) !== refKey) refSkel = null;
  const effPose = rebalanceWristTwist(c.halfCut ? lockLowerBody(c.pose) : c.pose);
  const f = fk({ pose: effPose, height: c.height, girth: c.girth, limbs: c.limbs });
  c.ret.update(f, c.restFrame, headScaleOf(c));
  const mqSig = (S.mannequin ? "1" : "0") + "|" + (c.halfCut ? "1" : "0");
  if (c._mqSig !== mqSig) {
    c._mqSig = mqSig;
    if (c.mesh && c.mesh.userData && c.mesh.userData.setMannequin) {
      c.mesh.userData.setMannequin(S.mannequin, c.halfCut);
    }
  }
  /* 胖瘦 / 胸型 / 腰腹只跟这三个字段有关（它们改的是 mesh 的静止形状，和骨骼、姿势都无关），
     所以记一个已应用签名 —— 不然每次拖关节都会白重算 1.9 万个顶点。 */
  const sig = c.bulk.toFixed(3) + "|" + (c.chest || 0).toFixed(3) + "|" + (c.waist || 0).toFixed(3) + "|" + (c.crotch || 0).toFixed(3);
  if (c._shapeSig !== sig) {
    c._shapeSig = sig;
    if (c.mesh && c.mesh.userData.setShape) {
      c.mesh.userData.setShape({ bulk: c.bulk, chest: c.chest || 0, waist: c.waist || 0, crotch: c.crotch || 0 });
    }
  }
  /* 紧身衣：只改顶点色和材质，和形状是两条独立的路（setSuit 内部不碰顶点位置）。
     同样记签名 —— 换款要重刷 1.9 万个顶点的颜色，不能每帧都干。 */
  const suitSig = c.suit || "none";
  if (c._suitSig !== suitSig) {
    c._suitSig = suitSig;
    if (c.mesh && c.mesh.userData.setSuit) c.mesh.userData.setSuit(suitSig);
  }
  applyFingers(c);
  c.rig.bones[0].updateMatrixWorld(true);
  /* ── 第 5 批（U-4）：落地只在**渲染层**，不回写 `transform.y` ──────────
   *
   * 旧写法 `if (S.ground) c.xf.y = groundRefY(c) - footLowest(f);` 有两个问题：
   *   ① 把拟合解出来的高度直接抹掉 —— 之后「离地多少」再也测不出来，
   *      拟合报告和画面对不上；
   *   ② 一律贴地。可照片里那个人可能是坐着的、靠着的、跳起来的，
   *      把所有姿势都按到地面上，等于用「站」去解释「坐」。
   *
   * 现在按 09 号规格 §4 的分工：
   *   GROUNDED                  → 用 `support.placeOffsetY`（= −最低支撑点高度）
   *   AIRBORNE                  → 不落地（腾空本来就该离地）
   *   SUPPORT_UNKNOWN / 未建立   → 不落地，保持原构图（照片投影优先）
   *   没有 support（手动摆的 / 老卡）→ 保持旧行为：脚踩网格
   *
   * ⚠️ `placeOffsetY` 是位移不是赋值，所以 `c.xf.y` 始终是「照片里那个高度」，
   *    用户随时能在面板上看到它、也能拿它去量离地。
   */
  let placeY = 0, placeState = null;
  if (S.ground) {
    const sp = c.support;
    if (sp && sp.state === "GROUNDED" && Number.isFinite(sp.placeOffsetY)) {
      placeY = sp.placeOffsetY;
      placeState = "GROUNDED";
    } else if (sp && sp.state === "AIRBORNE") {
      placeState = "AIRBORNE";
    } else if (sp) {
      placeState = "GROUND_CONTACT_UNRESOLVED";
    } else {
      /* 没有拟合报告 → 旧语义：脚踩地面网格（差值形式，等价于旧赋值） */
      placeY = (groundRefY(c) - footLowest(f)) - c.xf.y;
      placeState = "legacy";
    }
  }
  c._placeState = placeState;
  c._placeY = placeY;
  const m = c.mesh;
  m.position.set(c.xf.x, c.xf.y + placeY, c.xf.z);
  m.rotation.y = c.xf.ry * D2R;
  m.scale.setScalar(c.xf.scale);
  m.updateMatrixWorld(true);
  applyHalfClip(c);
  syncHalfClip(c);
}

/** 换装：把某个紧身衣款式套到人物身上（2026-10-31）。
 *
 *  款式定义在 `doll_view.mjs` 的 `SUIT_VARIANTS`（服装外观 + 自带的胸/下体收敛值）。
 *  这里只负责：把名字写进人物状态 → 把款式自带的形状值也写进去 → 同步到网格。
 *  ⚠️ 形状值必须**一起写**。只改顶点色的话，白布底下照样是女性乳房 +
 *     明显的裆部起伏，衣服等于白穿。
 *  @param {string} name  "full" | "sport" | "none"
 *  @param {object} [c]   不给就是当前人物
 */
function applySuit(name, c) {
  const ch = c || cur();
  if (!ch) return;
  const v = name && name !== "none" ? SUIT_VARIANTS[name] : null;
  ch.suit = v ? name : "none";
  if (v) { ch.chest = v.chest; ch.crotch = v.crotch; }
  syncChar(ch);
  requestDraw();
}

/** 切换外观：球关节素体（零穿模分色） / 原版 MakeHuman 皮偶 */
function setMannequinMode(on) {
  S.mannequin = !!on;
  const btn = document.querySelector('[data-r="btnMannequin"]');
  if (btn) btn.textContent = S.mannequin ? "素体：开" : "素体：关";
  for (const ch of chars) if (ch && ch.ready) syncChar(ch);
  if (typeof requestDraw === "function") requestDraw();
}
document.addEventListener("click", (ev) => {
  const btn = ev.target && ev.target.closest && ev.target.closest('[data-a="toggleMannequin"]');
  if (!btn) return;
  setMannequinMode(!S.mannequin);
});

/** 一副骨架里最低的脚点（编辑骨架空间，米）。「贴地」靠它找脚底。 */
function footLowest(f) {
  let lo = Infinity;
  for (const n of ["foot_l", "foot_r", "toe_l", "toe_r"]) {
    const b = bone(f, n);
    if (!b) continue;
    lo = Math.min(lo, b.o.y, b.e.y);
  }
  return Number.isFinite(lo) ? lo : 0;
}

/** 自然站立时脚底的高度，作为「地面」的基准线。
 *  贴地不是把脚对到绝对 0（那样会把脚踝埋进地里）—— 而是对回站立基准，
 *  于是站立时偏移恰好为 0（不影响原状态），只有蹲下 / 抬腿时才生效。 */
function groundRefY(c) {
  return footLowest(fk({ pose: restPose(), height: c.height, girth: c.girth, limbs: c.limbs }));
}

/**
 * 手指驱动。模型骨名 `<指>_0<节>_<侧>`。
 * 弯曲绕骨骼局部 X 轴（把指尖压向掌心），张合绕局部 Z 轴。
 * rest 是该骨的静止四元数，所以是「叠加」在模型自带手势之上的增量。
 *
 * 【E4，2026-11-04：逐关节】
 * 以前三节共用 `st.curl`，靠 `FINGERS.max[i]` 的固定比例分（84/100/74）。
 * 那是「一个开合度摊到三节」，攥拳、指尖抵唇、手在头后放松三种形状
 * 在同一个 curl 下**完全相同** —— 而真人根本不是这样：
 *   · 攥拳   MCP 先弯到 80~90°，PIP 再叠 100°
 *   · 抵唇   MCP 几乎直，PIP/DIP 弯
 *   · 托腮   MCP 弯、PIP 半弯
 * 现在 `st.jt` = [MCP, PIP, DIP] 三个独立 0–1，各自乘 `FINGERS.max[i]`。
 * `st.jt` 为 null（老卡 / 无观测）时退回 `st.curl`，与改动前**逐位相同**。
 */
const _e = new THREE.Euler(), _q = new THREE.Quaternion();
function applyFingers(c) {
  for (const side of ["l", "r"]) {
    const hs = c.hand[side];
    if (!hs) continue;
    const dir = side === "l" ? 1 : -1;
    for (const fg of FINGERS) {
      const st = hs[fg.id];
      if (!st) continue;
      const jt = st.jt;
      for (let i = 0; i < 3; i++) {
        const nm = `${fg.id}_0${i + 1}_${side}`;
        const b = c.rig.byName[nm];
        const rest = c.restQ[nm];
        if (!b || !rest) continue;
        /* 逐关节优先；该关节没有观测就用整手 curl 补（不是 0 —— 0 会把指节拉直）。 */
        const cj = jt && Number.isFinite(jt[i]) ? jt[i] : st.curl;
        const bend = cj * fg.max[i];
        /* 张合只在掌指关节（i=0）施加（2026-11-04 修正）。
           ⚠️ 以前三节都给同一个 spread 角 —— 子骨继承父骨旋转，指尖实际外展是
           设计值的 3 倍（食指单节 16°，三节累计约 48°），中末节还被额外扭转。
           解剖上 PIP / DIP 是铰链关节，没有外展自由度，所以这里必须是 0。
           副作用：老素材卡里 spread 是在"三倍"假设下存的，修正后张开幅度会变小
           —— 那才是 SPREAD_MAX 本来的取值。 */
        const spread = i === 0 ? (st.spread - 0.5) * 2 * SPREAD_MAX[fg.id] * dir : 0;
        /* 拇指 CMC（thumb_01）补自然对掌旋内（绕局部 Y），避免拇指像第五根普通手指一样平折 */
        const thumbOpp = (fg.id === "thumb" && i === 0) ? (-cj * 28 * dir) : 0;
        _e.set(bend * D2R, thumbOpp * D2R, spread * D2R, "XYZ");
        _q.setFromEuler(_e);
        b.quaternion.copy(rest).multiply(_q);
      }
    }
  }
}

/* ═══════════ 手部 FK 采样（2026-11-04，P1 全库验收） ═══════════
 *
 * 给定一份 hand 数据（`applyFingers` 认的扁平结构），算出人偶手部 **21 个对应点**
 * 的世界坐标，编号与原图 21 点一一对应：
 *   0 腕 / 1-4 拇指 / 5-8 食指 / 9-12 中指 / 13-16 无名指 / 17-20 小指
 * 人偶每指只有 3 节，所以 4 点映射为 01 / 02 / 03 / 03 再沿末节方向走一个末节长。
 * （TIP 是外推点，不是真骨 —— 老新两套数据用同一个外推，比较才公平。）
 *
 * 只给 `__BUCHI.handFK` 调试接口用：临时替换 → applyFingers → 读骨 → 原样还原。
 * 不渲染、不写回卡片、不影响画布状态。
 */
const HAND_FK_CHAIN = {
  thumb: ["thumb_01", "thumb_02", "thumb_03"],
  index: ["index_01", "index_02", "index_03"],
  middle: ["middle_01", "middle_02", "middle_03"],
  ring: ["ring_01", "ring_02", "ring_03"],
  pinky: ["pinky_01", "pinky_02", "pinky_03"],
};
function handFKPoints(c, side, handData) {
  if (!c || !c.rig || !c.rig.byName) return null;
  const keep = c.hand ? { ...c.hand } : {};
  if (handData) c.hand = { ...keep, [side]: handData };
  applyFingers(c);
  c.rig.bones[0].updateMatrixWorld(true);
  const rig = c.rig.byName;
  const P = (b) => { const e = b.matrixWorld.elements; return [e[12], e[13], e[14]]; };
  const out = [];
  const hb = rig["hand_" + side];
  out.push(hb ? P(hb) : null);
  for (const f of FINGERS) {
    const bs = HAND_FK_CHAIN[f.id].map((n) => rig[n + "_" + side]).filter(Boolean);
    if (bs.length < 3) { out.push(null, null, null, null); continue; }
    const p1 = P(bs[0]), p2 = P(bs[1]), p3 = P(bs[2]);
    /* tip = p3 + 末节向量（等长外推） */
    out.push(p1, p2, p3, [2 * p3[0] - p2[0], 2 * p3[1] - p2[1], 2 * p3[2] - p2[2]]);
  }
  c.hand = keep;
  applyFingers(c);
  c.rig.bones[0].updateMatrixWorld(true);
  return out;
}

/** 关节在世界空间的位置 —— 直接取模型骨，手柄就落在人偶关节上 */
function jointWorld(c, boneName) {
  const mn = RIG_TO_MODEL[boneName];
  const b = mn && c.rig && c.rig.byName[mn];
  if (b) { const e = b.matrixWorld.elements; return v(e[12], e[13], e[14]); }
  const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
  return bone(f, boneName).o;
}

/* ═══════════════ 半身裁切（2026-11-03 用户要求） ═══════════════
 *
 * 用户原话：「半身的我希望人偶也只显示半身」。
 *
 * 做法：用 Three 的**材质裁剪平面**（世界空间）在骨盆下缘切一刀，**只砍渲染**。
 * 为什么不在几何上删腿 / 不把腿藏起来：
 *   · 人偶是单一蒙皮网格（18 骨、1.9 万顶点），删不掉一段；
 *   · `xf.y = −全骨最低点` 的贴地基准、`cam` 的包围盒、出图的 18 个 OpenPose 点
 *     全都依赖那两条腿（半身卡的腿是默认站姿，出图要靠它们）；
 *     动腿会连带把构图、贴地、导出全打歪 —— 这是 10-30 已经踩过的坑。
 * 所以只让**渲染**少画一截，姿势 / 机位 / 骨骼导出一个字节都不动。
 *
 * 切面高度 = 骨盆原点 −5.5cm（1.75m 基准身高，按身高系数缩放）：
 *   再往上就切掉臀，再往下会露出大腿 —— 半身卡原图基本都在腰以上收口。
 *
 * ⚠️ 材质裁剪平面是**世界坐标**，人物一移动 / 换身高，constant 就得重算，
 *    否则切面留在原地（人走了截面留在半空）。所以 syncHalfClip 在 syncChar
 *    和每帧 draw() 里都调一次（纯算术，可忽略）。
 */
const HALF_CUT_BELOW = 0.055;

/* 半身裁切平面（世界坐标）。2026-11-03（GPT 审核 S3 的 P0）：
 *
 * 原来切面是**世界水平面** `Plane(0,1,0)`，只取 pelvis 的世界高度当切点。
 * 人偶直立时没问题，可一旦前倾 / 后仰 / 侧倾（spine/chest/hip 的 DOF 一摆），
 * 躯干已经转了、切面还水平 —— 切口会斜着切进肚子，或者底下多留一截腰。
 *
 * 现在改成**骨盆局部系**：法线 = 骨盆骨自己的 +Y（跟着骨盆一起转），
 * 切点 = 骨盆原点沿该法线往躯干方向退 5.5cm。
 * 人偶只是平面移动 + 绕 Y 转时，两者算出来完全一样（不会把老卡切歪）。
 */
const _cutN = new THREE.Vector3();
const _cutP = new THREE.Vector3();
const _cutV = new THREE.Vector3();
const _cutQ = new THREE.Quaternion();
/* 手臂骨链的根 —— 用来把「整条手臂（上臂/前臂/腕/手含手指）的最低点」算进切面。
   ⚠️ 2026-11-11 R96：原来只有 hand_l/r，前臂是它们的父级、压根没算 → 肘垂到
   腰线以下的卡照样被切。见 halfCutPlane 里的详细说明。 */
const CUT_ARM_ROOTS = ["lowerarm_l", "lowerarm_r", "hand_l", "hand_r"];
const _UP = new THREE.Vector3(0, 1, 0);
function halfCutPlane(c, out) {
  const off = HALF_CUT_BELOW * ((c.height || 175) / 175);
  const pl = out || new THREE.Plane();
  const mn = RIG_TO_MODEL.pelvis;
  const b = mn && c.rig && c.rig.byName && c.rig.byName[mn];
  if (b) {
    _cutN.setFromMatrixColumn(b.matrixWorld, 1).normalize();
    _cutP.setFromMatrixPosition(b.matrixWorld).addScaledVector(_cutN, -off);
  } else {
    const pw = jointWorld(c, "pelvis");
    _cutN.set(0, 1, 0);
    _cutP.set(pw.x, pw.y - off, pw.z);
  }
  /* ── 手臂不该被切（2026-11-10 首版；2026-11-11 R96 改口径）──
   * 半身卡的切面在腰线；手举在脸侧、肘垂下来的卡（双手捧脸 / 握拳贴脸 /
   * 单肩下沉…）小臂会穿过切面，被材质裁掉半截，切口是**空心**的 ——
   * 画面里就是「手臂垂到腰就断了，露一个管口」。
   *
   * 整只人偶是一个 mesh、一个材质，clippingPlanes 是材质级，没法只排除手臂；
   * 所以退一步：把切点沿法线退到**整条手臂最低骨点的下方一个肢体半径**，
   * 保证手臂表面（不是骨点）完整。
   *
   * ⚠️ 2026-11-11 R96 修的两处口径错误（GPT 04:10 裁定 Q2=退让 7cm）：
   *   ① 原来从 hand_l/hand_r 子树遍历，**只覆盖腕和手指** —— 前臂（lowerarm）
   *      是它们的父级，压根没被算进去。肘垂到腰线以下的卡因此照样被切。
   *      现在把 lowerarm_l/r 也作为根，整条手臂（上臂/前臂/腕/手）全覆盖。
   *   ② 原来只退 2cm，而前臂截面半径 3~4cm —— 骨点退开了，皮还留在刀口上。
   *      改成 7cm（> 上臂/前臂最大截面半径 + 余量），按**臂骨世界位置在切面
   *      法线上的投影**计算，不是拿世界 Y 减 7cm（人偶会前倾/侧倾，法线跟着
   *      骨盆转，见本函数抬头说明）。
   * 代价：手臂垂到腰以下的卡，切口会低 7cm（多留一截大腿）。这是可接受的，
   *       因为「手臂被切断」比「下沿低一点」严重得多。 */
  const SKIN_R = 0.07;
  if (b && c.rig && c.rig.byName) {
    let low = Infinity;
    const stack = [];
    for (const nm of CUT_ARM_ROOTS) { const rb = c.rig.byName[nm]; if (rb) stack.push(rb); }
    while (stack.length) {
      const rb = stack.pop();
      const t = _cutV.setFromMatrixPosition(rb.matrixWorld).sub(_cutP).dot(_cutN);
      if (t < low) low = t;
      if (rb.children) for (const ch of rb.children) if (ch.isBone) stack.push(ch);
    }
    if (low < SKIN_R) _cutP.addScaledVector(_cutN, low - SKIN_R);
  }
  pl.setFromNormalAndCoplanarPoint(_cutN, _cutP);
  return pl;
}
/* 平面上的一个点（盖板用）：plane 的法线 × (−constant) 就是离原点最近的点。
   这里直接用 _cutP（切点本身），省一次换算。 */
function halfCutPoint(c) { halfCutPlane(c); return _cutP.clone(); }
function halfCutNormal(c) { halfCutPlane(c); return _cutN.clone(); }
function applyHalfClip(c) {
  if (!c || !c.mesh || !c.mesh.material) return;
  const m = c.mesh.material;
  const has = !!(m.clippingPlanes && m.clippingPlanes.length);
  const want = !!c.halfCut;
  if (want && !has) {
    c._clip = c._clip || new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    m.clippingPlanes = [c._clip];
    m.clipShadows = true;      // 影子也一起切，否则地上还有一双腿
    m.needsUpdate = true;      // 平面个数变了必须重编译着色器
    if (c._cap) c._cap.visible = true;
  } else if (!want && has) {
    m.clippingPlanes = null;
    m.clipShadows = false;
    m.needsUpdate = true;
    if (c._cap) c._cap.visible = false;
  }
}
function syncHalfClip(c) {
  if (!c || !c.halfCut || !c._clip) return;
  /* 切面：法线跟着骨盆转（前倾/侧倾不再切歪），切点沿法线退 5.5cm。 */
  halfCutPlane(c, c._clip);

  /* 切面封口：不留一个空心壳子（看得见躯干内壁，像被剖开）。
     一块椭圆盖板，跟人偶同色、不参与裁剪。
     ⚠️ 2026-11-03 修「切口边缘露出一圈托盘」：半径原来是写死的 0.168×0.118，
        而腰的实际截面随身高/体量变，姿态一变就比身体宽或窄，露边或缺口。
        现在按**骨盆自身宽度**取半径（大腿根两点间距的一半 + 3.5cm 抹圆）。
     盖板挂在 mesh 下（跟人走、跟人缩放），所以位置要换算回局部系，
     朝向也要用 mesh 的世界四元数逆回来 —— 以前只写死 position.y。 */
  if (!c._cap) {
    const g = new THREE.CircleGeometry(1, 48);
    g.rotateX(-Math.PI / 2);
    c._cap = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      color: 0xf6f5f2, roughness: 0.52, metalness: 0, side: THREE.DoubleSide,
    }));
    c._cap.castShadow = false; c._cap.receiveShadow = false;
    c.mesh.add(c._cap);
  }
  const s = c.xf.scale || 1;
  const p = halfCutPoint(c), n = halfCutNormal(c);
  /* 局部位置：世界切点 → mesh 局部；再沿法线沉 2mm，避免和切口边缘打架（会闪）。 */
  const lp = c.mesh.worldToLocal(p.clone());
  c.mesh.getWorldQuaternion(_cutQ);
  const nLocal = n.clone().applyQuaternion(_cutQ.invert()).normalize();
  lp.addScaledVector(nLocal, -0.002 / s);
  c._cap.position.copy(lp);
  c._cap.quaternion.setFromUnitVectors(_UP, nLocal);

  /* 半径：骨盆宽的一半。取不到骨骼时退回旧值。 */
  let rx = 0.168;
  const tl = c.rig && c.rig.byName && c.rig.byName[RIG_TO_MODEL.thigh_l];
  const tr = c.rig && c.rig.byName && c.rig.byName[RIG_TO_MODEL.thigh_r];
  if (tl && tr) {
    const ax = new THREE.Vector3().setFromMatrixPosition(tl.matrixWorld);
    const bx = new THREE.Vector3().setFromMatrixPosition(tr.matrixWorld);
    rx = Math.min(0.24, Math.max(0.13, ax.distanceTo(bx) * 0.5 + 0.035));
  }
  c._cap.scale.set(rx / s, 1, (rx * 0.70) / s);

  c._cap.material.color.copy(c.mesh.material.color);
  c._cap.material.opacity = c.mesh.material.opacity;
  c._cap.material.transparent = c.mesh.material.transparent;
  c._cap.material.needsUpdate = true;
}
/** 这个点是否落在半身切面以下（骨骼线 / 关节手柄用它一起收掉）。
 *  签距离 < 0 = 在保留侧的反面（切掉的那半）。 */
function belowHalfCut(c, p) {
  if (!c || !c.halfCut || !p) return false;
  return halfCutPlane(c).distanceToPoint(p) < 0;
}

/** 世界坐标 → 人偶**局部**坐标（`ikSet` 内部走 fk()，只认局部系）。
 *
 * ⚠️ 2026-10-14 修：「点左腕/右腕/左踝/右踝拖动，轻轻一动就乱七八糟」的**主因**。
 *   拖腕/拖踝原来把 `unproj()` 解出来的**世界坐标**直接喂给 `ikSet` —— 而 ikSet
 *   里 A/B/C 来自 `fk(state)`，是**局部系**。人物站在原点时两者恰好重合，所以
 *   一直没被发现；只要站位挪过（xf.x/z）、转过身（xf.ry）或改过缩放（xf.scale），
 *   目标就跟肢体错开几条街。实测人物 xf.x=1.9 时拖右踝：want 2.50cm → got 69.52cm。
 *   换算关系见下面 applyPreset 注释那句「世界 = 绕 Y 转 ry → 乘 scale → 加 xf」的逆。 */
function toRigLocal(c, p) {
  const a = (c.xf.ry || 0) * D2R, s = c.xf.scale || 1;
  const wx = (p.x - c.xf.x) / s, wz = (p.z - c.xf.z) / s;
  return v(
    wx * Math.cos(a) - wz * Math.sin(a),
    (p.y - c.xf.y) / s,
    wx * Math.sin(a) + wz * Math.cos(a)
  );
}

function fingerWorld(c, name) {
  const b = c.rig && c.rig.byName[name];
  if (!b) return null;
  const e = b.matrixWorld.elements;
  return v(e[12], e[13], e[14]);
}

/* ═══════════════════ 3. 三维场景 ═══════════════════ */

function initGL() {
  gl = $('[data-r="gl"]');
  ov = $('[data-r="ov"]');
  ovCtx = ov.getContext("2d");
  /* preserveDrawingBuffer：保存场景要「此时此刻画面」的截图，
     不开这个的话 drawImage 读到的 WebGL 画布是空的。工具界面，性能损失可忽略。 */
  rev = new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: false, preserveDrawingBuffer: true });
  rev.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  rev.shadowMap.enabled = false;
  /* 半身裁切走材质 clippingPlanes（见 halfCutPlane 说明）—— 不打开这个开关，
     平面会被静默忽略，人偶还是全身。 */
  rev.localClippingEnabled = true;

  scene3 = new THREE.Scene();
  /* 背景照参考图：深蓝紫（原来是冷灰 #15161b） */
  scene3.background = new THREE.Color(0x181927);
  cam3 = new THREE.PerspectiveCamera(38, 1, 0.05, 200);

  /* 主光 1.45 / 补光 0.20 / 轮廓光 0.30 / 环境光 0.30（合计 2.25）。
   *
   * 历史（别再把数字调回去）：
   *   原版 2.10+0.85+0.75+0.50 = 4.20 —— 人偶峰值顶到纯白，手的转折全被冲平。
   *   中间版按参考图亮度标定，但环境光占 43%，整具人偶是一块均匀的灰。
   *   上一版（2026-10-31 早）主光 1.55 / 环境光 0.48，仍然偏亮偏平 ——
   *   **主光打在 z=+1.5（和相机同侧、几乎正对脸）**，等于正面平光，
   *   阴影面只剩环境光托着，人偶看上去像一张白纸片。
   *
   * 现在（2026-10-31 晚，用户「太亮了，既然是 3D，有点阴影质感」）：
   *   主光挪到 **高位偏左前** (-1.8, 4.3, 2.2)（仰角约 55°），
   *   环境光压到 0.30、补光 0.20 —— 让**明暗交界线**从正中挪到左侧，
   *   人偶第一次有了「亮面 / 灰面 / 暗面」。实测画布：人偶中位亮度 125（之前 131），
   *   p5 82 / p95 172（跨度 90，之前是 98~193 但整体发白）。
   *
   * ⚠️ 这组数值在 app / cam_thumbs / preset_thumbs 里是**三份拷贝**，
   *    改一处必须三处一起改，否则卡片缩略图和画布上不是同一具人偶。 */
  /* 2026-11-01 改棚拍白瓷布光（对标白色时装人偶）。
   *
   * 上一版的病根不是「不够亮」而是**暗部塌到黑**：实测手 102 且偏蓝、脖子 29。
   * 图二那种商品人偶是柔光箱 + 反光板拍的，暗部还在 180~200 —— 它不靠「暗」出体积，
   * 靠**高光的弧形走向**出体积。所以这版：
   *   · 主光 1.45 → 1.90，仍留在高位偏左前，负责那一圈亮带；
   *   · 补光 0.20 → 0.58，且从 0xbfd0ff（蓝）换 0xf2f5fa（近中性）——
   *     蓝色补光落在暗部会让手发青，图二的手是白的；
   *   · 环境光 0.30 → 0.60，把下颌、腋下、胯下从死黑托到灰；
   *   · 轮廓光 0.30 → 0.34，只负责把左肩边缘从背景里剥出来。 */
  /* 2026-11-01 二改：**主光降到 30° 俯角**（用户：「胸部、肚子都是凹进去的，都不像人」）。
   *
   * 上一版主光在 (-1.8, 4.3, 2.2) —— 距人 4.3m 高、离人只有 2.2m 远，俯角 60°，
   * 基本是从头顶往下照。乳房、腹部这些**朝前**的面（法线 +Z）几乎收不到光，
   * 整块落在阴影里；而四周被补光照亮 → 明暗关系正好和「凸起」相反，
   * 大脑直接读成两个坑。实测把主光挪到 30° 俯角（y 4.3→2.0，z 2.2→3.6）后，
   * 乳房上出现连续的高光带、下缘才是一条柔和的暗边，体积立刻读对。
   *
   * 这不是「变亮了」，是**光照方向**的事 —— 所以环境光反而从 0.92 降到 0.72，
   * 让明暗有层次（用户既要体积也要阴影，不要一张白纸）。
   * 补光同理由 1.6 高降到 1.3，只负责右半边的死黑兜底，不参与造型。
   * 轮廓光加强到 0.50，把左肩、头侧从深色背景里剥出来。
   *
   * ⚠️ 这组数值在 app / cam_thumbs / preset_thumbs 里是**三份拷贝**，
   *    改一处必须三处一起改，否则卡片缩略图和画布上不是同一具人偶。 */
  const key = new THREE.DirectionalLight(0xfff8f2, 1.45);
  key.position.set(-1.5, 2.0, 3.6);
  const fill = new THREE.DirectionalLight(0xf6f8fc, 0.62);
  fill.position.set(2.6, 1.3, 2.4);
  const rim = new THREE.DirectionalLight(0xffffff, 0.50);
  rim.position.set(0.2, 2.6, -3.2);
  const amb = new THREE.AmbientLight(0xffffff, 0.72);
  scene3.add(key, fill, rim, amb);
  L = { key, fill, rim, amb };

  /* ── 自阴影 + 地面投影（2026-10-31 用户：「太亮了，既然是 3D，有点阴影质感」）──
   * 人偶自己投自己也接（mesh cast+receive）：下颌下、上腹、腋下、胯下、两腿之间，
   * 这些正是「体积」读出来的地方。地面上的投影由 groundShadow（ShadowMaterial）接。
   *
   * ⚠️ 2026-10-31 晚的教训（用户第一次说「没生效」，查出来的三条真因）：
   *   ① 地面几乎是纯黑（opacity 0.085 → 实测 26/255），影子压上去是黑叠黑，
   *      物理上就不可能看见 —— 地面提到 0.20、承影面 0.52 之后才显出来；
   *   ② normalBias 0.05 是 **5 厘米**，把腋下/胯下这种几厘米深的暗部整块抬掉了；
   *   ③ 阴影相机 ±1.6 只够包住身体，主光打出去的人形影子伸到 1 米外就被裁掉。
   *   —— 三条里任何一条不修，看起来都仍然像「没有阴影」。 */
  rev.shadowMap.enabled = true;
  rev.shadowMap.type = THREE.PCFSoftShadowMap;
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  /* 2026-10-31 二改：0.05 → 0.015。
     5cm 的法线偏移会把**腋下、胯下、下颌**这些本来就只有几厘米深的暗部整块抬掉 ——
     用户反馈「影子没生效」，一半原因在这里（另一半是承影面太淡，见 groundShadow）。 */
  key.shadow.normalBias = 0.015;
  key.shadow.bias = -0.0004;
  {
    /* 阴影相机装的是**投影**，不只是人偶。±1.6 只够包住身体，影子伸出去 1 米就被裁掉，
       地上会多一条硬边的黑带。±2.2 才能装下高位主光打出来的那条人形影子。 */
    const sc = key.shadow.camera;
    sc.left = -2.2; sc.right = 2.2; sc.top = 2.2; sc.bottom = -2.2;
    sc.near = 0.5; sc.far = 16;
    sc.updateProjectionMatrix();
  }

  /* 地面：原来的网格线（0x3a4157 / 0x252a3a，opacity .5）叠在 0x181927 的
     深蓝紫背景上几乎看不见，用户反馈「网格看不清」。改成灰白系 ——
     一块很淡的浅灰承影面 + 亮灰白的网格线。
     两层都刻意压低不透明度：既要看得清地面，又不能把出图画面抢了。 */
  ground3 = new THREE.Mesh(
    /* 2026-10-30：8×8 → 20×20。原来是 8 米见方的地面，站位往任意方向拖超过 4 米，
       人偶就走到网格边缘外面、脚底下什么都没有 —— 用户截图里那句
       「人出去到地面线外边了」就是这个（人被拖远了，地面没跟上）。
       20 米意味着要拖到 10 米外才踩空，正常摆位根本到不了。
       格子仍是 0.25 米（20 / 80），看起来的疏密和以前一样，只是范围大了。 */
    new THREE.PlaneGeometry(20, 20),
    new THREE.MeshBasicMaterial({
      /* 2026-10-31：0.085 → 0.20。原来这块地面几乎是纯黑（实测亮度 26/255），
         影子压上去 = 黑上叠黑，等于没有 —— 用户说「阴影没生效」的另一半原因。
         提亮到 0.20（实测地面亮度 ~65）之后影子才有落差，同时仍然远暗于人偶。 */
      color: 0xc2cad6, transparent: true, opacity: 0.20, depthWrite: false,
    })
  );
  ground3.rotation.x = -Math.PI / 2;
  ground3.position.y = -0.005;          // 略低于网格，避免 z-fighting
  scene3.add(ground3);

  grid3 = new THREE.GridHelper(20, 80, 0xdae1ec, 0x98a2b3);
  grid3.material.opacity = 0.85;
  grid3.material.transparent = true;
  scene3.add(grid3);

  /* 承影面（2026-10-31 用户：「既然是 3D，有点阴影质感」）
   * 只吃阴影、不画自己 —— ShadowMaterial 没影子时完全透明，
   * 不改变地面原来的观感，只多一层投影。
   * ⚠️ 必须和 ground3 一起隐藏（bakeDollPng 的 hide/restore 列表），
   *    否则出图的地上会多一块黑斑，给图像模型当参考图是干扰。 */
  groundShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(20, 20),
    new THREE.ShadowMaterial({ color: 0x0b0d14, opacity: 0.52, depthWrite: false })
  );
  groundShadow.rotation.x = -Math.PI / 2;
  groundShadow.position.y = -0.002;
  groundShadow.receiveShadow = true;
  scene3.add(groundShadow);
}

/** 给人物建三维实例。几何数据全局共享，骨骼/蒙皮各建一份。 */
function attachDoll(c, color) {
  const rig = buildDollRig(doll);
  /* suit: "none" 先建出来不穿，紧接着由 syncChar 按 c.suit 穿上 ——
     中间夹着 `_suitSig`，不会多刷一遍顶点色。 */
  const mesh = buildDollMesh(doll, rig, { color, suit: "none" });
  /* 自阴影：投也受（见 initGL 里 shadowMap 那段说明） */
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene3.add(mesh);
  const ret = createRetargeter(doll, rig, {
    mapping: RIG_TO_MODEL,
    rigRestDirs: Object.fromEntries(BONES.map((b) => [b.n, b.d])),
    rigBoneOrder: BONES.map((b) => b.n),
  });
  c.rig = rig;
  c.mesh = mesh;
  c.ret = ret;
  c.restFrame = fk({ pose: { ...ZERO }, height: c.height, girth: c.girth, limbs: c.limbs });
  for (let i = 0; i < rig.bones.length; i++) c.restQ[rig.bones[i].name] = rig.rest[i].clone();
  c.ready = true;
  syncChar(c);
  /* SKIN-FIX-01：换人偶版本 / 重建实例后，把当前卡的修正方案重放一遍，
     否则新 mesh 会退回基础权重（该卡手臂又变回硬折角）。 */
  if (typeof S !== "undefined" && S && S.skinCard && SKIN_FIX[S.skinCard]) {
    setSkinCorrection(mesh, SKIN_FIX[S.skinCard]);
  }
}

function layout() {   // 人物站位变化后刷新
  for (const c of chars) syncChar(c);
}

/** 切换人偶版本（A / B）。不刷新页面、不丢姿势。
 *  步骤：换 doll 数据 → 卸掉旧网格 → 每个人物重新 attachDoll（新 rig + mesh + retargeter）
 *  → layout() 把 c.pose 重新贴一遍。 */

function resize() {
  const st = $('[data-r="stage"]');
  if (!st || !ov) return;
  const w = st.clientWidth, h = st.clientHeight;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  for (const cv of [gl, ov]) { cv.style.width = w + "px"; cv.style.height = h + "px"; }
  ov.width = Math.floor(w * dpr); ov.height = Math.floor(h * dpr);
  ovCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  rev.setSize(w, h, false);
  cam3.aspect = w / Math.max(1, h);
  cam3.updateProjectionMatrix();
}

/** 让编辑视角跟上出图机位（恢复「所见即所得」） */
function syncView() {
  const c = S.cam;
  S.view = { az: c.az, el: c.el, dist: c.dist, look: { ...c.look }, fov: c.fov, roll: c.roll };
  S.freeLook = false;
}

/** ⚠️ 2026-11-03 **视角合并**（用户拍板）：「取消自由视角，只有镜头视角」。
 *
 *  以前有两套视角：`S.view`（编辑视角，纯看，不影响出图）和 `S.cam`（出图机位）。
 *  滚轮 / 拖空白只改前者 → 用户看到的画面变了、出图却没变，这是长期绕不清的一件事。
 *  现在并成一套：滚轮 / 拖空白 / 平移都**直接改 S.cam**，画幅框永远实心，
 *  你看到的就是出图。渲染照旧读 `S.view`（见 camera()），靠 syncView() 保持一致。
 *
 *  唯一例外：focusHand() 的手部特写是**放大镜**，只改 S.view、不进出图，
 *  按 Esc 或顶栏「退出特写」还原（用户 2026-11-03 选的方案）。
 *
 *  这个函数保留空壳，是为了不动十几处调用点。 */
function leaveOrbit() {
  S.freeLook = false;
}

/** 当前是否处在「手部特写」放大镜状态（编辑视角 ≠ 出图机位）。
 *  合并视角之后，这是**唯一**会出现的"看到的不是出图"的情况。 */
function inZoom() {
  const v = S.view, c = S.cam;
  if (!v || !c || !v.look || !c.look) return false;
  return Math.abs(v.dist - c.dist) > 1e-4
    || Math.abs(v.fov - c.fov) > 1e-4
    || Math.abs(v.look.x - c.look.x) > 1e-4
    || Math.abs(v.look.y - c.look.y) > 1e-4
    || Math.abs(v.look.z - c.look.z) > 1e-4;
}

/** 视角环绕中心重定到当前人物中心。
 *  S.view.look 会被 focusHand 改成掌心、人物被挪动后也不同步 —— 绕着残留点转
 *  就是用户说的「乱转」（2026-10-13）。每次转视角前先把中心拽回人物。
 *
 *  ⚠️ 2026-10-14 分成两种模式，因为「无脑重定心」会把手部特写打断：
 *   · mode = "std"（点 正面 / 侧面 / 背面）：中心拽回人物 + 距离太近就拉回全身
 *     （否则点标准视角会瞬移到人物身体里面）。
 *   · mode = "drag"（拖画布 / 中键 / 滚轮前的环绕）：**已经凑近看手（dist < 1.2）
 *     就连中心一起保持不动** —— 用户 2026-10-14：「我正在放大到手部编辑手，
 *     如果点到画布的其他位置，镜头会自动跳转至原图大小，这个设计有问题」。
 *     远距离时仍然重定心（治「乱转」）。 */
function viewCenterOnCur(mode) {
  const c = cur();
  if (!c) return;
  const s = c.xf.scale || 1;
  if (mode === "drag" && S.view.dist < 1.2) return;      // 手部特写：什么都不动
  S.view.look = { x: c.xf.x, y: 0.95 * s, z: c.xf.z };
  if (mode === "std" && S.view.dist < 1.2) {
    S.view.dist = clamp(2.8 * s, 1.2, 8);
    if (S.view.fov < 40) S.view.fov = S.cam.fov || 40;
  }
}

/* ── 「自由观察」胶囊 → 2026-11-03 改成「手部特写」提示 ──
 *  视角合并后，正常操作永远不会出现"看到的不是出图"；
 *  只有 focusHand() 把镜头推到手心那一下例外。这个胶囊就专门管那一件事，
 *  文案也改成说实话的版本（出图仍是当前机位），按钮 = 退出特写。 */
let _lastFree = null;
function updFreeBadge() {
  const el = $('[data-r="freeBadge"]');
  /* 镜头库里也不显示 —— 那边点手 = 转机位，不是特写。 */
  if (el) el.classList.toggle("show", inZoom() && S.lib !== "镜头");
}

/** 退出特写，回到出图机位（2026-11-03 合并后：这是唯一的"回到正常视角"入口） */
function backToCam() {
  syncView();
  updFreeBadge();
  renderPane();
  requestDraw();
  toast("已退出特写，回到出图机位", "ok");
}

function camera() {
  const c = S.view;                  // 渲染永远用编辑视角
  const a = c.az * D2R, e = c.el * D2R;
  cam3.fov = c.fov;
  cam3.position.set(
    c.look.x + Math.sin(a) * Math.cos(e) * c.dist,
    c.look.y + Math.sin(e) * c.dist,
    c.look.z + Math.cos(a) * Math.cos(e) * c.dist
  );
  cam3.lookAt(c.look.x, c.look.y, c.look.z);
  /* ⚠️ roll 的符号必须和 engine.project() 同向，否则「荷兰角」这类 roll≠0 的机位下，
     骨骼线 / 关节手柄会和渲染出来的人偶错开一大截（用户 2026-10-14 报的正是这个）。
     实测（probe_roll.mjs，拿 three 的 project 和 engine.project 逐点对比）：
     three 用 rotateZ(-roll) 是**反向**的，改成正号两者的屏幕坐标才逐点一致。 */
  if (c.roll) cam3.rotateZ(c.roll * D2R);
  cam3.updateProjectionMatrix();
}

let raf = null;
function requestDraw() {
  // 浮层关着的时候不烧 GPU
  if (!isActive()) return;
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = null; draw(); });
}

function draw() {
  if (!rev || !chars.length) return;
  const c = cur();
  chars.forEach((ch, i) => {
    ch.mesh.visible = true;
    /* 每个人物一个色相（PAL 按序号取），没被选中的压暗但**保留自己的颜色** ——
       以前非当前人物一律染成同一个深灰（0x5b564e），画面里两三个人偶
       长得一模一样、分不清谁是谁（用户 2026-10-14：「添加多个人偶的时候
       用不同的颜色替代」）。左栏人物按钮上的小色点用的是同一套颜色。
       ⚠️ 2026-10-31：穿紧身衣时这里**必须写纯白**。白布是被顶点色乘出来的，
          如果材质底色还挂着 PAL，白布就会被染成米黄 —— 实测 0.955×PAL 和
          肤色的比例只有 1.05 倍，穿不穿衣服在屏幕上看不出区别（血泪）。
          多人物靠**皮肤色**（顶点色里按 PAL 压暗的那部分）区分，够用。 */
    const suited = ch.suit && ch.suit !== "none";
    ch.mesh.material.color.setHex(suited ? 0xffffff : PAL[i % PAL.length]);
    ch.mesh.material.opacity = ch === c ? 1 : 0.5;
    ch.mesh.material.transparent = ch !== c;
    /* 裁剪平面是世界坐标：拖人物 / 换身高以后必须逐帧重算，否则切面留在原地。 */
    syncHalfClip(ch);
  });
  if (grid3) grid3.visible = S.showGrid;
  if (ground3) ground3.visible = S.showGrid;
  /* 半身裁切时地上的投影还是**两条腿**（这版 three 的阴影深度材质不吃 clippingPlanes，
     clipShadows 写了也没用）——一半身子配一双腿的影子更穿帮，索性这块承影面先不画。 */
  if (groundShadow) groundShadow.visible = S.showGrid && !(c && c.halfCut);
  /* 掌向染色：必须在渲染前把骨骼/网格矩阵刷到最新，否则 getVertexPosition 拿到上一步的蒙皮 */
  if (S.palmDebug) {
    c.mesh.updateMatrixWorld(true);
    if (c.mesh.skeleton) c.mesh.skeleton.update();
    palmDebugTick();
  }
  camera();
  rev.render(scene3, cam3);
  drawOverlay();
  /* 2026-11-03：判断依据从 S.freeLook（现在恒 false）改成 inZoom()，
     否则手部特写时顶栏那颗胶囊永远不会亮。 */
  const _z = inZoom() ? 1 : 0;
  if (_lastFree !== _z) { _lastFree = _z; updFreeBadge(); }
}

/* ═══════════════════ 3.6 掌向染色调试层（PALM-DEBUG · 第64轮） ═══════════════════
   几天的教训：手「是反的」这件事，我一直在用探针 + 判据去判断，而判据本身
   错了三次（唇点偏 7cm、hAng 量错点、palmN 符号反了白翻 105 只手）。
   根本问题是「掌心/手背」是个视觉问题，却拿几何量去间接回答。

   这一层把判据变成**眼睛直接能看的东西**：掌心侧涂红、手背侧涂蓝。
   按 P 开关。红了就是手心对着镜头，蓝了就是手背对着镜头，没有解释空间。

   符号不再靠假设定：palmN0 = cross(pinky_01−index_01, middle_01−hand)，
   再用「拇指根（大鱼际）必落在掌心侧」校正 —— dot(thumb_01−hand, palmN0) < 0 就取反。
   `dotThumb` 的绝对值同时是这层结论的可信度：> 0.15 才算定案。 */

function _boneWP(ch, name) {
  const b = ch.mesh && ch.mesh.skeleton && ch.mesh.skeleton.bones.find((x) => x.name === name);
  if (!b) return null;
  b.updateWorldMatrix(true, false);
  const e = b.matrixWorld.elements;
  return [e[12], e[13], e[14]];
}

/** 掌心侧法向（世界坐标，单位向量）。`{ n, dotThumb }`，dotThumb<0 表示拇指判据与叉积相反（已自动取反）。 */
function palmFaceN(ch, side) {
  const h = _boneWP(ch, `hand_${side}`);
  const i1 = _boneWP(ch, `index_01_${side}`);
  const m1 = _boneWP(ch, `middle_01_${side}`);
  const p1 = _boneWP(ch, `pinky_01_${side}`);
  const t1 = _boneWP(ch, `thumb_01_${side}`);
  if (!h || !i1 || !m1 || !p1 || !t1) return null;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const nz = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let n = nz(cr(sub(p1, i1), sub(m1, h)));
  /* 拇指根偏移：不依赖手指弯曲、不依赖掌面凸度，是定「哪一侧是掌心」最硬的一条。 */
  const d = dot(nz(sub(t1, h)), n);
  if (d < 0) n = n.map((x) => -x);
  return { n, dotThumb: d };
}

/** 手掌顶点索引（只取 hand 骨主权重的顶点）。
 *  ⚠️ 只染手掌、不染手指：手指离腕点 10cm，只要手指与掌面有十几度夹角，
 *  指尖就会偏出掌平面 3cm（远超手掌厚度），整根手指会被判到「掌心侧」涂红 ——
 *  这就是「手掌蓝、伸出的手指红」那个假象的来源（用户 2026-11-15 判「又修反了」，
 *  实际是染色画错了，不是姿势反了）。手掌的红蓝才严格对应掌心面/手背面。 */
function _handVertIdx(ch, side) {
  const g = ch.mesh.geometry;
  if (!g.attributes.skinIndex || !g.attributes.skinWeight) return [];
  ch._ppVerts = ch._ppVerts || {};
  const hit = ch._ppVerts[side];
  if (hit && hit.geo === g) return hit.idx;
  const bn = ch.mesh.skeleton.bones.map((x) => x.name);
  const want = new Set();
  const ih = bn.indexOf(`hand_${side}`); if (ih >= 0) want.add(ih);
  const SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  const idx = [];
  for (let i = 0; i < SI.count; i++) {
    let best = -1, bw = 0;
    for (let k = 0; k < 4; k++) { const w = SW.getComponent(i, k); if (w > bw) { bw = w; best = SI.getComponent(i, k); } }
    if (bw > 0.5 && want.has(best)) idx.push(i);
  }
  ch._ppVerts[side] = { geo: g, idx };
  return idx;
}

/**
 * 染色/还原。`on=false` 时把顶点色数组与 vertexColors 标志原样还回去。
 * 只染当前人物的 `side` 那只手（side 省略 = 左右都染）。
 */
function palmPaint(on, side) {
  const c = cur();
  if (!c || !c.ready || !c.mesh || !c.mesh.geometry) return null;
  const g = c.mesh.geometry, mat = c.mesh.material;
  if (!g.attributes.color || !g.attributes.position) return null;
  const col = g.attributes.color;
  if (!c._ppBak) c._ppBak = { arr: Float32Array.from(col.array), vc: !!mat.vertexColors };
  const bak = c._ppBak;

  if (!on) {
    col.array.set(bak.arr);
    col.needsUpdate = true;
    mat.vertexColors = bak.vc;
    mat.needsUpdate = true;
    c._ppSig = null;
    return { off: true };
  }

  /* 每次先回到底色再涂，避免上一轮残留 */
  col.array.set(bak.arr);
  mat.vertexColors = true;
  mat.needsUpdate = true;

  const sides = side ? [side] : ["l", "r"];
  const V3 = c.mesh.position.constructor;
  const rep = {};
  for (const sd of sides) {
    const pf = palmFaceN(c, sd);
    const hand = _boneWP(c, `hand_${sd}`);
    const idx = _handVertIdx(c, sd);
    if (!pf || !hand || !idx.length) { rep[sd] = { err: "缺骨骼/顶点" }; continue; }
    const n = pf.n;
    let np = 0, nm = 0;
    for (const i of idx) {
      const v = new V3();
      c.mesh.getVertexPosition(i, v);
      v.applyMatrix4(c.mesh.matrixWorld);
      const s = (v.x - hand[0]) * n[0] + (v.y - hand[1]) * n[1] + (v.z - hand[2]) * n[2];
      if (s > 0) { col.setXYZ(i, 0.95, 0.13, 0.13); np++; }   /* 红 = 掌心侧 */
      else { col.setXYZ(i, 0.10, 0.35, 0.95); nm++; }          /* 蓝 = 手背侧 */
    }
    rep[sd] = { palmRed: np, backBlue: nm, dotThumb: +pf.dotThumb.toFixed(3) };
  }
  col.needsUpdate = true;
  return rep;
}

/* 切卡/换人偶后网格换了要重涂（一次，不是每帧） */
function palmDebugTick() {
  if (!S.palmDebug) return;
  const c = cur();
  if (!c || !c.mesh) return;
  if (c._ppSig === c.mesh.uuid && !c._ppDirty) return;
  palmPaint(true, S.palmDebugSide || null);
  c._ppSig = c.mesh.uuid;
  c._ppDirty = false;
}

/* ═══════════════════ 4. 叠加层（关节手柄 / 高亮 / 骨线） ═══════════════════ */

/**
 * 出图画幅框。
 *
 * 投影是「竖直视野固定」的：project() 里 fov 只管竖直方向，画幅变宽只是
 * 横向多看一点。所以输出画幅映到画布上就是一个以画布中心为中心的等比缩放，
 * 系数 k = 画布高 / 画幅高 —— 也就是画幅框永远占满画布高，只有宽随画幅比变。
 * 这句话反过来说也成立：**框里看到的就是后端画出来的东西**，两边的数学是同一套。
 */
/** 画幅框 + 框外压暗。
 *
 *  ⚠️ 2026-10-17 用户：「在动作库点击拖动人偶会进入观察模式，这个时候镜头会突然跳一下
 *     变成远距离，很难受」。实测（真实 Chrome + CDP）：动作库里拖人偶 / 拖空白，
 *     view.dist / fov / look **一位都没变**，只有 az/el 在转 —— 相机根本没动。
 *     真正跳的是**画面参照物**：这块「框外压暗」(rgba .52) + 橙框原来在 freeLook
 *     变 true 的那一帧整块消失，画面由「窄框内偏暗」瞬间变成「全屏明亮」，
 *     人像失去参照，主观上就是镜头被拉远了。
 *
 *  现在的规则：
 *   · 视角 == 出图机位（或镜头库）→ 实线 + 正常压暗，所见即所得；
 *   · 自由观察 → 仍然画，但**只画淡虚线 + 更轻的压暗**，并标「自由观察中」。
 *     既不误导（虚线 = 仅供参考），也不让画面在一帧之内突变。
 *   · showFrame 关掉时才真的不画。
 */
function drawFrameBox(ctx, W, H, ghost) {
  const k = H / S.frame.h;
  const bw = S.frame.w * k;
  const x0 = (W - bw) / 2;

  // 框外压暗
  ctx.fillStyle = ghost ? "rgba(8,9,15,.34)" : "rgba(8,9,15,.52)";
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.rect(x0, 0, bw, H);
  ctx.fill("evenodd");

  // 框线
  if (ghost) ctx.setLineDash([7, 6]);
  ctx.strokeStyle = ghost ? "rgba(255,168,64,.34)" : "rgba(255,168,64,.62)";
  ctx.lineWidth = ghost ? 1.2 : 1.5;
  ctx.strokeRect(x0 + 0.75, 0.75, bw - 1.5, H - 1.5);
  if (ghost) ctx.setLineDash([]);

  // 三分线（自由观察时太吵，不画）
  if (!ghost) {
    ctx.strokeStyle = "rgba(255,168,64,.13)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 3; i++) {
      ctx.moveTo(x0 + bw * i / 3, 0); ctx.lineTo(x0 + bw * i / 3, H);
      ctx.moveTo(x0, H * i / 3); ctx.lineTo(x0 + bw, H * i / 3);
    }
    ctx.stroke();
  }

  // 标签
  ctx.font = "11px Microsoft YaHei";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const txt = ghost
    ? `画幅 ${S.frame.w}×${S.frame.h} · 自由观察中`
    : `出图 ${S.frame.w}×${S.frame.h}`;
  const tw = ctx.measureText(txt).width + 12;
  ctx.fillStyle = ghost ? "rgba(18,19,24,.62)" : "rgba(18,19,24,.88)";
  ctx.fillRect(x0 + 6, 6, tw, 18);
  ctx.fillStyle = ghost ? "rgba(255,168,64,.55)" : "#FFA840";
  ctx.fillText(txt, x0 + 12, 10);
  ctx.textBaseline = "alphabetic";

  if (bw > W + 1) {
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255,209,102,.9)";
    ctx.fillText("画幅比视野还宽，滚轮缩小就能看全", W / 2, H - 18);
    ctx.textAlign = "left";
  }
}

/* 关节圆点的大小**固定**，不跟着摄像机距离变。
 * 之前是 clamp(560/q.z, …)：镜头一拉近所有点都顶到 13px 上限，
 * 一根手指上的点直接糊成一坨，连是手指都看不出来。
 *
 * 但「固定像素」有个反面：放大人偶时点相对手指会变小（实测只有手指宽的 23%，
 * 参考图是 60%）。所以手部模式改「按手指屏幕宽度动态算」，见 drawOverlay。 */
const DOT = { joint: 3.6, jointSel: 5.8 };

/* 参考图的配色。核心原则一句话：**人偶暗、骨架亮** ——
 * 原来人偶近白、关节也近白，两个都亮，所以糊在一起读不出骨架。 */
const INK = {
  bone: "#4FD6C0",          // 骨线：青绿
  joint: "#FFA840",         // 关节：橙
  jointHot: "#FFFFFF",      // 选中关节：白
  ringHot: "rgba(255,168,64,.6)",
  /* 非当前手指的指节：**还是橙色，只是压暗压小**。
   * 之前用灰点，结果一只手看起来就两三个亮点、其余像脏点；
   * 参考图的做法是整只手都标橙 —— 手本来就该一眼看出「每根指节都在这里」。 */
  faint: "rgba(206,132,52,.72)",
  /* 「参考骨架」= 照片识别出来的那张，压成冷青色虚线。
   * 刻意和上面的橙 / 青绿拉开色相：一眼分得清「这是我摆的」还是「这是照片里的」。 */
  ref: "rgba(140,222,255,.62)",
};

/** 参考骨架（照片识别结果）。由 applySceneData 载入照片场景时填。
 *  { kp, depth, cam, W, H, report } —— 存的是**出图机位**下的像素坐标 + 深度平面。
 *
 *  ⚠️ 只喂给拟合报告（toast / refReport），**不再画到画布上**（2026-10-13 用户定）：
 *    单目拟合不可能像素级重合，两副骨架并排只会「看着还重合不上」，所以只保留人偶自己。 */
let refSkel = null;

/** 载入照片那一刻人偶的**姿态指纹**（见 `poseKeyOf`）。
 *
 *  ⚠️ 为什么要有它（用户 2026-10-11 两次报同一个问题）：
 *    「我本来图片加载的有姿态，然后我又点了动作库里的模板姿势，这个时候屏幕里的人偶
 *      应该完全改为我选的动作库里的姿势，原来的骨骼节点，要么和新的完全重合，
 *      要么直接被替代，而不是变成两个姿势」。
 *
 *    载入照片时 refSkel 是**识别到的那副骨架的数据**（只用于拟合报告，不画出来）；
 *    那一刻它和人偶本来就该有偏差，那是信息。可只要用户动了姿势（点动作库模板、
 *    拖关节、撤销……），那副虚线就变成「第二个人」—— 画面上叠着两个姿势，越看越乱。
 *
 *    早先的做法是让它「跟着人偶变」，但那样等于把人偶自己的骨架又画了一遍，
 *    既没信息量、又要每条代码路径都保证同步，很容易漏。用户也明确说了
 *    「要么完全重合，要么直接被替代」—— 那就**直接替代**：
 *    人偶姿势和载入时不一致 → 参考骨架退场，画面上只剩人偶自己。
 *
 *    置回（重新挂上）的时机只有一处：又载入了一张新照片。 */
let refKey = null;

/** 姿态指纹：只取各自由度的 0.1° 量化值，与键顺序无关（快照往返不会误判）。 */
const poseKeyOf = (c) => DOF.map((d) => Math.round((c.pose[d.k] || 0) * 10)).join(",");

/** 画一个关节圆点：实心 + 一圈深色描边（任何底色上都读得出来） */
function dot(x, y, r, fill, ring) {  if (ring) {
    ovCtx.beginPath();
    ovCtx.arc(x, y, r * 1.95, 0, 7);
    ovCtx.strokeStyle = INK.ringHot;
    ovCtx.lineWidth = 1.5;
    ovCtx.stroke();
  }
  ovCtx.fillStyle = fill;
  ovCtx.beginPath();
  ovCtx.arc(x, y, r, 0, 7);
  ovCtx.fill();
  ovCtx.strokeStyle = "rgba(12,13,18,.92)";
  ovCtx.lineWidth = 1.1;
  ovCtx.stroke();
}


function drawOverlay() {
  if (!ovCtx) return;
  const W = ov.width / dpr, H = ov.height / dpr;
  ovCtx.clearRect(0, 0, W, H);

  /* 画幅框在**所有**视角下都画，只是自由观察时改成淡虚线（ghost）。
   * ⚠️ 2026-10-17：原来这里是 `if (!S.freeLook || S.lib === "镜头")` —— 一进自由观察
   *    整块（框线 + 框外压暗）就蒸发了，画面在一帧之内由"暗框内"变"全屏亮"，
   *    用户报的「镜头突然跳一下变成远距离」就是它（相机参数实测一位没变）。 */
  /* 2026-11-03 视角合并后 S.freeLook 恒 false → 画幅框**永远实心**。
     以前自由观察时画成灰虚线表示"你看到的不是出图范围"，现在没有这种情况了
     （手部特写除外，那个由顶栏胶囊说明，不再靠灰框表达）。 */
  const ghostFrame = false;
  if (S.showFrame) drawFrameBox(ovCtx, W, H, ghostFrame);

  /* 参考骨架（照片识别出来的那张）已不再绘制 —— 见 drawRefSkeleton 的说明。
     拟合质量只走 toast / 拟合报告，画面上永远只有人偶自己这一副骨架。 */

  const c = cur();
  if (!c || !c.ready) return;
  const cm = camObj(S.view);      // 手柄必须跟**渲染相机**，否则和屏幕上的人偶错位
  /* 半身裁切线：切面以下的骨骼线 / 关节手柄一起收掉，不然人偶被切断了，
     腿的骨线和关节点还挂在下面飘着（2026-11-03）。
     ⚠️ 用**有符号距离**判定，不能比 y 值：切面现在跟着骨盆转，倾斜时
        世界 y 大的点也可能在切面下方（GPT 审核 S3 的 P1）。 */
  const cutPl = c.halfCut ? halfCutPlane(c) : null;

  // 骨骼线：青绿、明显。画在叠加层上，天然盖在人偶之上（= 参考图的穿透显示）
  if (S.showBone) {
    ovCtx.strokeStyle = INK.bone;
    ovCtx.globalAlpha = 0.55;
    ovCtx.lineWidth = 1.5;
    ovCtx.beginPath();
    for (const b of BONES) {
      if (!b.p) continue;
      let wa = jointWorld(c, b.n), wq = jointWorld(c, b.p);
      let da = 0, dq = 0;
      if (cutPl) {
        da = cutPl.distanceToPoint(wa); dq = cutPl.distanceToPoint(wq);
        if (da < 0 && dq < 0) continue;              // 整段在切面下：整条删掉
        /* 跨切面的一段（髋 → 膝）：在交点上截断。按距离比例插值，
           比"把端点 y 夹到切面高度"正确 —— 切面倾斜时后者会切错位置。 */
        if (da < 0 || dq < 0) {
          const t = da / (da - dq);                   // 0..1，交点在 a→q 之间
          const hit = v(wa.x + (wq.x - wa.x) * t, wa.y + (wq.y - wa.y) * t, wa.z + (wq.z - wa.z) * t);
          if (da < 0) wa = hit; else wq = hit;
        }
      }
      const a = project(wa, cm, W, H);
      const q = project(wq, cm, W, H);
      if (!a || !q) continue;
      ovCtx.moveTo(q.x, q.y); ovCtx.lineTo(a.x, a.y);
    }
    ovCtx.stroke();
    ovCtx.globalAlpha = 1;
  }

  /* 手指骨线：腕 → 指根 → 中节 → 指尖（双手都画）。
   * ⚠️ 2026-10-18 根修（用户：「手的骨骼图也没有」）：
   *   这段指骨连线原来只写在下面的 `S.tool === "hand"` 分支里，
   *   而「手部编辑」模式 2026-10-14 就被删了（S.tool 恒为 "pose"），
   *   于是手指线**永远不画** —— 身体有骨架、手光秃秃。
   *   现在并进正常骨架显示：只要「显示骨骼」开着，手就必然有骨架线。
   *   线比身体骨略细、透明度略低，避免十来根小线抢主体。 */
  if (S.showBone) {
    ovCtx.strokeStyle = INK.bone;
    ovCtx.globalAlpha = 0.55;
    ovCtx.lineWidth = 1.2;
    for (const side of ["l", "r"]) {
      const wRoot = project(jointWorld(c, side === "l" ? "hand_l" : "hand_r"), cm, W, H);
      if (!wRoot) continue;
      ovCtx.beginPath();
      for (const fg of FINGERS) {
        let prev = wRoot;
        for (let i = 0; i < 3; i++) {
          const q = project(fingerWorld(c, `${fg.id}_0${i + 1}_${side}`), cm, W, H);
          if (!q) { prev = null; break; }
          ovCtx.moveTo(prev.x, prev.y);
          ovCtx.lineTo(q.x, q.y);
          prev = q;
        }
      }
      ovCtx.stroke();
    }
    ovCtx.globalAlpha = 1;
  }

  /* 手部指节点。
   * 2026-11-01 三修（用户：「手部的调节就是没有了，不能调节指头了怎么办」）：
   *   真因不是节点没画，而是**只有右栏切到「手部」分区才画、才能拖** ——
   *   用户在「骨骼 / 镜头」分区里连点都看不见，自然以为功能被删了。
   *   现在骨骼分区也画（只画 5 个指尖，15 个全画在全身取景下就是一团灰点），
   *   而且两个分区都能直接拖手指（见 pickFinger / beginDrag）。
   *   镜头库仍然完全让位（库分权 2026-10-17：那边只调机位不改姿势）。
   * 一只手 15 个指节点，全画成同样显眼就是一团白糊 —— 所以
   * 「没选中的手指」只留暗点，「选中的那根」才画橙点。
   * 尺寸按**手指的屏幕宽度**动态算：参考图实测点直径 ≈ 手指宽的 40%，
   * 写死像素在手部特写下就会太小。
   * 2026-10-13 用户：「手的这个点点也太大了，改小一点」→ 系数 0.34→0.21、
   * 上限 12/15 → 7/9（特写下一眼能看见，但不再糊成一团白）。 */
  if ((S.op === "hand" || S.op === "bone") && S.lib !== "镜头") {
    /* 骨骼分区只点 5 个指尖：既能点中，又不糊。手部分区照旧 15 节全给。 */
    const tipsOnly = S.op !== "hand";
    const side = S.selHand;
    // 手指宽 ≈ 食指指根到小指指根的屏幕距离 / 3（那一段横跨约三根手指）
    const pi0 = fingerWorld(c, `index_01_${side}`);
    const pp0 = fingerWorld(c, `pinky_01_${side}`);
    let fw = 9;
    if (pi0 && pp0) {
      const a0 = project(pi0, cm, W, H), b0 = project(pp0, cm, W, H);
      if (a0 && b0) fw = Math.hypot(a0.x - b0.x, a0.y - b0.y) / 3;
    }
    /* 2026-11-01 二修（用户：「手部的骨骼节点都没有了，不能在画布调整手」）。
       上一版把系数压到 0.21、下限 1.6px —— 手部特写是合适的，但**全身取景下
       指节点等于不存在**：出图 720×1280 / fov 38 / dist 3.2 时，22cm 宽的画面
       覆盖 ≈2.2m，一只 9cm 宽的手只有 29px，单根手指 6px，乘 0.21 = 1.26px，
       再被下限抬到 1.6px —— 屏幕上就是几粒比像素大不了多少的灰点。
       所以下限按「能看见、能点中」定：2.9px（选中时 3.8px），腕锚点 3.6px 起。
       上限不动（特写时仍按手指宽度自适应，不会糊成一团）。 */
    const rN = clamp(fw * 0.21, 2.9, 7);       // 普通指节
    const rH = clamp(rN * 1.5, 3.8, 9);        // 选中指节

    /* 指骨连线：腕 → 指根 → 中节 → 指尖。
       原来手部模式只画点不画线，特写下一只手就是几粒橙点，
       看不出骨节怎么连、哪根指头是弯的（用户 2026-10-14：
       「手部编辑手部骨骼没有线啊」）。 */
    const wRoot = project(jointWorld(c, side === "l" ? "hand_l" : "hand_r"), cm, W, H);
    if (wRoot) {
      ovCtx.strokeStyle = INK.bone;
      ovCtx.lineWidth = clamp(fw * 0.16, 1, 2.6);
      ovCtx.globalAlpha = 0.62;
      ovCtx.beginPath();
      for (const fg of FINGERS) {
        let prev = wRoot;
        for (let i = 0; i < 3; i++) {
          const q = project(fingerWorld(c, `${fg.id}_0${i + 1}_${side}`), cm, W, H);
          if (!q) { prev = null; break; }
          ovCtx.moveTo(prev.x, prev.y);
          ovCtx.lineTo(q.x, q.y);
          prev = q;
        }
      }
      ovCtx.stroke();
      ovCtx.globalAlpha = 1;
    }

    for (const fg of FINGERS) {
      const on = S.selFinger === fg.id;
      for (let i = 0; i < 3; i++) {
        /* 骨骼分区：平时只给 5 个指尖（别糊），选中那根手指时把它的三节全亮出来。
           颜色**不能**用 INK.faint —— 全身取景下半径只有 2.9px，暗色点是看不见的，
           看不见就等于没有（用户 2026-11-01：「手部的调节就是没有了」）。 */
        if (tipsOnly && i < 2 && !on) continue;
        const p = fingerWorld(c, `${fg.id}_0${i + 1}_${side}`);
        if (!p) continue;
        const q = project(p, cm, W, H);
        if (!q) continue;
        dot(q.x, q.y, on ? rH : rN * 0.88, on || tipsOnly ? INK.joint : INK.faint, false);
      }
    }
    // 腕关节始终标出来，作为整只手的锚点
    const wq = project(jointWorld(c, side === "l" ? "hand_l" : "hand_r"), cm, W, H);
    if (wq) dot(wq.x, wq.y, clamp(rN * 1.25, 3.6, 11), INK.joint, false);
    /* 手部分区到这里就结束（那里只摆手指，不画全身关节手柄，免得抢点位）；
       骨骼分区继续往下画关节 —— 两者本来就要一起用。 */
    if (S.op === "hand") return;
  }

  // 关节手柄
  for (const j of JOINTS) {
    if (S.tool === "orbit" && !S.showBone && !S.selJoint) continue;
    const p = jointWorld(c, j.bone);
    if (cutPl && cutPl.distanceToPoint(p) < 0) continue;  // 半身裁切以下不给手柄
    const q = project(p, cm, W, H);
    if (!q) continue;
    const on = S.selJoint === j.id;
    dot(q.x, q.y, on ? DOT.jointSel : DOT.joint, on ? INK.jointHot : INK.joint, on);
  }

  // 选中的关节名
  if (S.selJoint) {
    const j = JOINT_BY_ID[S.selJoint];
    const q = project(jointWorld(c, j.bone), cm, W, H);
    if (q) {
      ovCtx.font = "11px Microsoft YaHei";
      ovCtx.textAlign = "center"; ovCtx.textBaseline = "middle";
      const tw = ovCtx.measureText(j.n).width + 10;
      const ty = q.y - DOT.jointSel * 1.95 - 15;
      ovCtx.fillStyle = "rgba(16,17,24,.92)";
      ovCtx.beginPath();
      if (ovCtx.roundRect) ovCtx.roundRect(q.x - tw / 2, ty, tw, 16, 4);
      else ovCtx.rect(q.x - tw / 2, ty, tw, 16);
      ovCtx.fill();
      ovCtx.strokeStyle = "rgba(255,168,64,.5)";
      ovCtx.lineWidth = 1;
      ovCtx.stroke();
      ovCtx.fillStyle = INK.joint;
      ovCtx.fillText(j.n, q.x, ty + 8);
      ovCtx.textAlign = "left"; ovCtx.textBaseline = "alphabetic";
    }
  }
}

/* ═══════════════════ 5. 命中测试与交互 ═══════════════════
 *
 * 交互模型（需求记录 第七、八节）：
 *
 *   §七 点画布哪里 → 右面板就变成哪个操作台：
 *     骨骼关节点 → 骨骼操作台（调动作）｜人偶身体 → 站位操作台｜人偶以外空白 → 机位操作台
 *   §7.4 单击（位移 < 4px）= 只选中 + 切面板，不动数据；拖动（≥ 4px）才真改
 *   §八  直接拖 = 环绕　｜　Ctrl/⌘ 或 Shift + 拖 = 平移（左右上下滑动画面）
 *       中键拖 / 空格 + 左键拖 = 转编辑视角（纯看，不影响出图）
 *       ⚠️ 2026-11-01：动作库 / 镜头库**手势统一**——Ctrl+拖 在两个库里都是平移，
 *       只是动作库平移的是观察视角、镜头库平移的是出图机位。
 */

const CLICK_SLOP = 4;      // 位移小于它算单击，不算拖动（§7.4）
const JOINT_SNAP = 22;     // 骨骼点吸附容差，px（§7.3 对策 1）

/* 站位拖动增益。
 * 2026-10-12 用户说「人偶移动得太快」→ 打 0.45 折；2026-10-14 又说
 * 「在镜头库拖动人偶移动不是很灵敏」→ 回到 0.9，并把「一次算总位移」改成
 * **逐帧累加 + 单帧封顶**。
 * 2026-10-17：拖动比例尺换成「锚在人偶脚下」之后（见 groundBasis）。
 * 老的比例尺是拿**光标处**求地面交点，点身上不同位置灵敏度差好几倍，
 * 所以当时 0.9 会「太灵活」；现在锚点固定在脚下、1px 就是脚下那 1px 对应的地面距离，
 * **0.9 ≈ 人偶跟光标一样快（轻微阻尼）**。嫌快往 0.7 调，嫌跟不上往 1.0 调。 */
const MOVE_GAIN = 0.9;
const TURN_GAIN = 0.3;     // °/px（原 0.5 —— 也一样嫌快）
const LIFT_GAIN = 0.0016;  // 米/px（原 0.0025）
const MOVE_STEP_MAX = 1.0;  // 单帧最多挪 1m（略过单帧封顶线就说明是极快的甩动；
                            // 原来 0.35 是给「地面交点法暴涨」兜底的，现在比例尺是常数，
                            // 0.35 反而会让快拖时人偶跟不上光标）

/* 拖腕 / 拖踝（IK）的跟手增益。2026-10-14 用户：「点击左腕/右腕/左踝/右踝拖动调节
 * 好像有问题，轻轻一动就乱七八糟」。
 * 两条根因都在 moveDrag 的 ik 分支里（见那里的注释）：① 目标深度每帧跟着末端跑 →
 * 正反馈、范围外跑；② 目标点用鼠标**绝对位置**，而拾取容差 JOINT_SNAP=22px，
 * 按下时手可能离骨端 20px 远 → 一动就先把末端「拽」过去 20px。
 * 现在改成「抓取瞬间钉死深度 + 按抓点位移量跟手」，再乘这个 0.85 稍作阻尼
 * （1.0 = 完全 1:1；觉得还不够稳就往下调，0.7 左右会明显更黏）。 */
const IK_GAIN = 0.85;

/** 屏幕坐标 → 最近的骨骼关节点（22px 吸附）。
 *  `d` = 到光标的最短像素距离，调用方靠它跟手指命中比远近（2026-11-01）。 */
function pickJoint(x, y) {
  const c = cur();
  if (!c || !c.ready) return null;
  const W = ov.clientWidth, H = ov.clientHeight;
  const cm = camObj(S.view);
  let best = null, bd = JOINT_SNAP;
  for (const j of JOINTS) {
    const q = project(jointWorld(c, j.bone), cm, W, H);
    if (!q) continue;
    const d = Math.hypot(q.x - x, q.y - y);
    if (d < bd) { bd = d; best = { kind: "joint", id: j.id, d }; }
  }
  return best;
}

/** 拖手指的方向轴：**跟着手掌在屏幕上的实际朝向走**（2026-11-02）。
 *
 * 用户报「手指头的移动姿势是反的」。根因：拖拽原来用的是**固定屏幕方向**
 * （往下 = 弯、往右 = 张）——这只在「手垂着、掌心朝内」的默认站姿下手感正确。
 * 手一抬起来（指尖朝上）、转过身（左手在画面右侧）、手背朝镜头，
 * 「往掌心卷」在屏幕上就不再是「往下」，左右手还互为镜像 —— 同一个拖法
 * 一只手是张开、另一只就是并拢，怎么拖都是反的。
 *
 * 修法：pointerdown 那一刻，把手掌**掌面法线**和**桡侧（拇指方向）**
 * 投影到屏幕上，作为弯曲/张合两条拖拽轴。之后拖拽位移往轴上投影：
 *   往掌心方向拖 = 弯曲，往拇指侧拖 = 张开 —— 手怎么转，手感都一致。
 * 轴算不出来（骨骼缺失 / 掌面正对镜头投影退化）就回退旧语义
 * （cx=0,cy=1 / sx=1,sy=0 = 往下弯、往右张），不会比原来更差。
 *
 * 返回 { cx, cy, sx, sy }；move 里 `curl += (dx*cx + dy*cy) * 增益`。 */
function fingerDragAxes(c, side) {
  const fb = { cx: 0, cy: 1, sx: 1, sy: 0 };           // 旧语义兜底
  try {
    const bw = (nm) => { const b = c.rig && c.rig.byName[nm]; if (!b) return null; const e = b.matrixWorld.elements; return { x: e[12], y: e[13], z: e[14] }; };
    const wrist = bw("hand_" + side), i1 = bw("index_01_" + side), p1 = bw("pinky_01_" + side),
          t1 = bw("thumb_01_" + side), m1 = bw("middle_01_" + side), m3 = bw("middle_03_" + side);
    if (!wrist || !i1 || !p1 || !t1 || !m1 || !m3) return fb;
    const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
    const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
    const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
    const nrm = (a) => { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
    const W = ov.clientWidth, H = ov.clientHeight, cm = camObj(S.view);
    const pr = (p) => project(p, cm, W, H);
    /* 掌面法线：食指根-腕 × 小指根-腕，拇指在掌面一侧 */
    let n = nrm(cross(sub(i1, wrist), sub(p1, wrist)));
    const sgn = Math.sign(dot(sub(t1, wrist), n)) || 1;
    const palm3 = { x: n.x * sgn, y: n.y * sgn, z: n.z * sgn };
    /* 桡侧方向：小指根 → 食指根（掌平面内，指向拇指侧） */
    const abd3 = nrm(sub(i1, p1));
    const w0 = pr(wrist);
    const qP = pr({ x: wrist.x + palm3.x * 0.08, y: wrist.y + palm3.y * 0.08, z: wrist.z + palm3.z * 0.08 });
    const qA = pr({ x: wrist.x + abd3.x * 0.08, y: wrist.y + abd3.y * 0.08, z: wrist.z + abd3.z * 0.08 });
    if (!w0 || !qP || !qA) return fb;
    let vp = { x: qP.x - w0.x, y: qP.y - w0.y };
    let va = { x: qA.x - w0.x, y: qA.y - w0.y };
    const lp = Math.hypot(vp.x, vp.y), la = Math.hypot(va.x, va.y);
    /* 掌面正对/背对镜头时法线投影退化 → 用「指尖→指根」方向当弯曲轴
       （弯曲时指尖就是朝指根方向卷的），张合轴照常。 */
    if (lp < 1) {
      const q1 = pr(m1), q3 = pr(m3);
      if (!q1 || !q3) return fb;
      vp = { x: q1.x - q3.x, y: q1.y - q3.y };
      const l2 = Math.hypot(vp.x, vp.y);
      if (l2 < 1) return fb;
      vp.x /= l2; vp.y /= l2;
    } else { vp.x /= lp; vp.y /= lp; }
    if (la < 1) return { cx: +vp.x.toFixed(3), cy: +vp.y.toFixed(3), sx: 1, sy: 0 };
    return { cx: +vp.x.toFixed(3), cy: +vp.y.toFixed(3), sx: +(va.x / la).toFixed(3), sy: +(va.y / la).toFixed(3) };
  } catch { return fb; }
}

/** 屏幕坐标 → 最近的指节。
 *
 * ⚠️ 2026-11-01 三修（用户：「手部的调节就是没有了，不能调节指头了怎么办」）：
 *   查下来的真因不是节点没画，而是**只有切到右栏「手部」分区才画、才能拖**。
 *   用户在「骨骼 / 镜头」分区里连点都看不见，自然以为功能没了。
 *   现在两处放开：
 *   ① 骨骼分区也画指节点（暗色，不抢关节的视觉），也能直接拖；
 *   ② **两只手一起找**，点中哪只就自动把 S.selHand 切过去 ——
 *      以前只认选中那只，想调另一只得先去右栏按「右手」按钮。
 *   `d` 同样回传给调用方，和关节比谁更近。 */
function pickFinger(x, y) {
  const c = cur();
  if (!c || !c.ready) return null;
  const W = ov.clientWidth, H = ov.clientHeight;
  const cm = camObj(S.view);
  let best = null, bd = JOINT_SNAP;
  for (const side of ["l", "r"]) {
    /* 没选中的那只手容差收一点：不然全身取景时两只手离得近，
       「点左手结果抓到右手」，比不响应更难受。 */
    const tol = side === S.selHand ? JOINT_SNAP : JOINT_SNAP * 0.7;
    for (const fg of FINGERS) {
      for (let i = 2; i >= 0; i--) {
        const p = fingerWorld(c, `${fg.id}_0${i + 1}_${side}`);
        if (!p) continue;
        const q = project(p, cm, W, H);
        if (!q) continue;
        const d = Math.hypot(q.x - x, q.y - y);
        if (d < Math.min(bd, tol)) { bd = d; best = { kind: "finger", id: fg.id, seg: i, side, d }; }
      }
    }
  }
  return best;
}

/* ── 人偶身体命中 ──
 * 用 three.js Raycaster 打在真实蒙皮网格上（不是包围盒，是逐面片 + 骨骼蒙皮），
 * 命中的 mesh 反查是哪个人物。多人物时「点的是谁」就是这么分出来的（§7.3 对策 3）。 */
const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hitP = new THREE.Vector3();

function pickBody(x, y) {
  const W = ov.clientWidth, H = ov.clientHeight;
  if (!W || !H) return null;
  const meshes = chars.filter((c) => c.ready && c.mesh).map((c) => c.mesh);
  if (!meshes.length) return null;
  camera();                    // Raycaster 要用 cam3 的逆矩阵，先刷新一次
  _ndc.set((x / W) * 2 - 1, -(y / H) * 2 + 1);
  _ray.setFromCamera(_ndc, cam3);
  const hits = _ray.intersectObjects(meshes, false);
  if (!hits.length) return null;
  const c = chars.find((ch) => ch.mesh === hits[0].object);
  return c ? { kind: "body", char: c } : null;
}

/* ── 人偶身体命中（宽松版，只在镜头库用）──
 * ⚠️ 2026-10-17 用户：「镜头库的时候点击人偶然后左右移动，希望可以改变人偶的左右前后
 *    位置，但是很多时候好像不灵敏，只有点击中间才有用」。
 *    排查（`_probe_hitscan.mjs`，真 Chrome 逐点扫）：12 个取样点里只有「大腿中」能拖动，
 *    头和胯 / 手 / 踝全是 camOrbit —— 两个原因叠在一起：
 *      ① `pickJoint` 有 22px 吸附，四肢上几乎每一点都落在某个关节手柄的圈里 →
 *         被当成「点关节」，而镜头库里点关节是 camOrbit（转机位），人偶原地不动；
 *      ② 细肢体（小腿 / 前臂）只有十几像素宽，射线擦着边就穿过去了。
 *    所以镜头库改成「人偶优先 + 屏幕空间兜底」：射线打不中，就看**离哪根骨段最近**。
 *    16px ≈ 小腿那种细肢体的半径，再宽就成了「点哪儿都算点到人偶」。 */
const BODY_SNAP = 16;

/** 点到线段的像素距离 */
function distToSeg(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const L2 = vx * vx + vy * vy;
  let t = L2 > 1e-9 ? ((px - ax) * vx + (py - ay) * vy) / L2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}

function pickBodyLoose(x, y) {
  const hit = pickBody(x, y);
  if (hit) return hit;
  const W = ov.clientWidth, H = ov.clientHeight;
  if (!W || !H) return null;
  const cm = camObj(S.view);
  let best = null, bd = BODY_SNAP;
  for (const ch of chars) {
    if (!ch.ready || !ch.rig) continue;
    for (const b of BONES) {
      if (!b.p) continue;                       // 根骨没有父骨，构不成线段
      const a = project(jointWorld(ch, b.p), cm, W, H);
      const e = project(jointWorld(ch, b.n), cm, W, H);
      if (!a || !e) continue;
      const d = distToSeg(x, y, a.x, a.y, e.x, e.y);
      if (d < bd) { bd = d; best = ch; }
    }
  }
  return best ? { kind: "body", char: best, loose: true, dist: bd } : null;
}

/** 屏幕射线 → 与「水平面 y = planeY」的交点。站位拖动靠它把鼠标落到地面平面上。 */
function groundPoint(x, y, planeY) {
  const W = ov.clientWidth, H = ov.clientHeight;
  if (!W || !H) return null;
  camera();
  _ndc.set((x / W) * 2 - 1, -(y / H) * 2 + 1);
  _ray.setFromCamera(_ndc, cam3);
  _plane.constant = -(planeY || 0);
  const p = _ray.ray.intersectPlane(_plane, _hitP);
  return p ? { x: p.x, y: p.y, z: p.z } : null;
}

/** 兼容旧调用点的简写：按当前分区返回「关节」或「手指」（当前无调用者，留作兜底）。 */
function pick(x, y) {
  if (S.op === "hand") return pickFinger(x, y);
  return pickJoint(x, y);
}

/* ── 站位拖动的「像素 → 地面世界」比例尺（锚在人偶脚下）──
 *
 * ⚠️ 2026-10-17 修「点人偶拖，很多时候不灵敏」。原来每帧都拿**光标所在像素**去求
 *    y=0 平面的交点，两个毛病：
 *      ① 光标在视平线**以上**（点的是头 / 胸口 / 举起来的手）→ 射线朝天，
 *         跟地面没有交点 → 那一帧算不出位移，整段拖动都是死的；
 *      ② 光标贴着视平线时，每像素对应的地面距离暴涨 → 一碰就飞。
 *    现在改成：在**人偶脚下**这个安全位置求一次 8px 差分，得到「1 像素 = 地面多少米」，
 *    之后逐帧按这个比例尺线性换算（不再逐帧求交）。好处：
 *      · 点身上任何部位，灵敏度都一样（不再「只有中间才行」）；
 *      · 人偶走得跟光标一样快 —— 因为锚点就在它自己脚下，1:1 跟手。
 */
const MOVE_BASIS_MAX = 0.06;   // 每像素最多 6cm（人偶远到贴着视平线时的保险）

function groundBasis(ch) {
  const W = ov.clientWidth, H = ov.clientHeight;
  if (!W || !H) return null;
  const q = project(v(ch.xf.x, ch.xf.y, ch.xf.z), camObj(S.view), W, H);
  if (!q) return null;
  const planeY = ch.xf.y || 0;                 // 抬升过的人偶，比例尺按它自己站的那层算
  const b0 = groundPoint(q.x, q.y, planeY);
  const bx = groundPoint(q.x + 8, q.y, planeY);
  const by = groundPoint(q.x, q.y + 8, planeY);
  if (!b0 || !bx || !by) return null;
  let ux = { x: (bx.x - b0.x) / 8, z: (bx.z - b0.z) / 8 };
  let uy = { x: (by.x - b0.x) / 8, z: (by.z - b0.z) / 8 };
  /* 脚点如果也贴着视平线，两个方向的长度都会爆掉 → 等比压回来，方向不变。 */
  const m = Math.hypot(ux.x, ux.z) + Math.hypot(uy.x, uy.z);
  if (m > MOVE_BASIS_MAX * 2) {
    const k = (MOVE_BASIS_MAX * 2) / m;
    ux = { x: ux.x * k, z: ux.z * k };
    uy = { x: uy.x * k, z: uy.z * k };
  }
  return { ux, uy };
}

/* ── 右面板的五个分区 ──
 *  ⚠️ 2026-10-14 重做（用户原话）：
 *   「不要那一串分类：关节精细控制 / 手指精细控制 / 站位 / 人物体型 / 镜头控制 /
 *     输出画布 / 编辑工具。把上边的「骨骼、手指、站位、机位」改成
 *     「骨骼、手部、站位、镜头、画布」且放在一行，点哪个就展开哪个。
 *     面板自动切换是干嘛的，没用的话删掉。」
 *  所以：7 个可折叠分组标题全删，内容按下面归属并成 5 个分区，一次只画一个；
 *  「面板自动切换」连同 S.autoPane 一起删除（点画布不再跳分区）。
 *   骨骼 = 关节卡 + 骨骼自由度 + 关节约束 + 对称化 / 整体复位
 *   手部 = 左右手 + IK + 手掌方向 + 手势预设 + 五指
 *   站位 = 站位（左右 / 前后 / 朝向 / 贴地） + 人物体型（缩放 / 身高）
 *   镜头 = 出图机位的五个参数
 *   画布 = 输出画幅 + 画幅框开关
 *  开合状态不再需要（一次只画一个），原来的 S.open 已删。 */
const OP_META = {
  bone:   { n: "骨骼（调动作）",   short: "骨骼" },
  hand:   { n: "手部（摆手指）",   short: "手部" },
  /* ⚠️ 2026-11-01 用户要求「镜头和站位合并到一起」：站位不再是独立分区，
   *   并进「镜头」——两件事本来就是一起用的（挪人偶、然后定机位把人框住），
   *   分成两个页签意味着每调一次就得来回切。分区里用两个小标题分段：
   *   「人偶站位」在上、「出图机位」在下。 */
  cam:    { n: "镜头（定机位 + 摆人偶）", short: "镜头" },
  frame:  { n: "画布（出图尺寸）", short: "画布" },
};
const OP_ORDER = ["bone", "hand", "cam", "frame"];
/* 底栏那句提示按分区换。文案跟实现对齐（旧版「机位」那句写的是 Ctrl+拖 环绕，
   实际是直接拖 = 环绕、Shift+拖 = 平移，一起改掉）。 */
const OP_HINT = {
  bone:   "拖关节手柄摆姿势；Ctrl+拖画布 = 平移画面；滚轮 = 推拉",
  hand:   "拖画布上的指节点摆手指，或右栏逐指调弯曲与张合；Ctrl+拖画布 = 平移画面",
  cam:    "拖人偶 = 挪站位；拖空白 = 环绕机位；Shift/Ctrl+拖 = 平移；滚轮 = 推拉",
  frame:  "画布上那个亮框就是最终出图范围",
};

/** 切分区：只画这一个分区，底栏提示跟着换。 */
function setOp(op, why) {
  if (!OP_META[op]) return;
  S.op = op;
  const fh = $('[data-r="footHint"]');
  if (fh) fh.textContent = OP_HINT[op] + (why ? "　· " + why : "");
  renderPane();
  requestDraw();
}

/** 每个关节拖动时映射到的自由度。
 *
 * ⚠️ 2026-10-14 校准（用户：「左右肩膀和头部鼠标旋转的时候好像有点问题」）——
 *  判据不是代码注释里的「正值 = 标签第一个词」，而是**实机量出来的**：
 *  · 脸的朝向从模型骨 matrixWorld 取（`axes("head")`，静止时局部 z 指向世界 −z，
 *    所以脸朝前 = −z 列），据此算偏航。
 *  · 末端点的屏幕位移和鼠标拖动方向的点积（probe_drag.mjs，每个关节上下左右各拖 70px）。
 *  量出来的结论（世界 +x 在屏幕右侧，实测）：
 *  · headX+ = **抬头**、headY+ = 脸转向 −x（屏幕左）→ 横向拖反了，sx 必须 −1。
 *  · spineY+ / bodyY+ 同样是往屏幕左转 → 横向拖反了，sx 必须 −1。
 *  · lShA/rShA 正值 = 向外抬，但原来 sy=+1 让「往上拖」把手臂**往下放**
 *    （实测肘部屏幕 y 反向），修成 sy=−1 后往上拖才是抬起。
 *  · headX/spineX/bodyX 的「往上拖 = 抬头 / 后仰」本来就是对的，sy 保持 −1。
 *  · 肘 / 膝（sy=−1，往上拖 = 弯曲）实测同向度 0.93，本来就是对的。
 *  · 髋的横向（向外展）实测同向度 0.93~1.00 正确；纵向是矢状面摆动
 *    （前后踢腿），屏幕上没有明确「上下」语义，保持原样不动。 */
const DRAG = {
  head:   { y: "headX", sy: -1, x: "headY", sx: -1, k: 0.45 },
  chest:  { y: "spineX", sy: -1, x: "spineY", sx: -1, k: 0.35 },
  pelvis: { y: "bodyX", sy: -1, x: "bodyY", sx: -1, k: 0.35 },
  lclav:  { y: "lShA", sy: -1, x: "lShF", sx: 1, k: 0.5 },
  lelbow: { y: "lElb", sy: -1, k: 0.7 },
  lwrist: { ik: "hand_l" },
  lhip:   { y: "lHipF", sy: 1, x: "lHipA", sx: 1, k: 0.5 },
  lknee:  { y: "lKne", sy: -1, k: 0.7 },
  lankle: { ik: "foot_l" },
  rclav:  { y: "rShA", sy: -1, x: "rShF", sx: -1, k: 0.5 },
  relbow: { y: "rElb", sy: -1, k: 0.7 },
  rwrist: { ik: "hand_r" },
  rhip:   { y: "rHipF", sy: 1, x: "rHipA", sx: -1, k: 0.5 },
  rknee:  { y: "rKne", sy: -1, k: 0.7 },
  rankle: { ik: "foot_r" },
};

/** 关节角度拖拽的「跟手」轴（2026-11-02，用户：「鼠标往左滑他往右调整，和我喜欢的方向相反」）。
 *
 *  旧映射 `cfg.sy/sx` 是**写死的正面视角符号** —— 只在人偶面对相机时手感正确；
 *  相机转到侧面 / 背面，或人偶被素材卡转了朝向，方向整个反过来：往左拖它往右转。
 *
 *  新方案：按下那一刻对每个参与拖拽的自由度做一次**数值微分** ——
 *  把该自由度 +Δ°，看关节末端骨在**当前屏幕**上往哪边移动，得到响应向量 r。
 *  拖拽位移往 r 上投影决定角度增减：末端朝鼠标方向摆，视角无关。
 *  · 单自由度（肘/膝/头）：θ = (want·r) / |r|² × Δ，want=|r| 时末端 1:1 跟鼠标。
 *  · 双自由度（肩/髋/脊柱）：解 2×2 最小二乘（两轴响应接近平行时退化成单轴）。
 *  · 响应向量模长 ≈ 0（绕骨长轴的扭转类，末端不出屏幕位移）没有方向意义，
 *    该轴回退旧符号映射。
 *  r 在按下时缓存一次 —— 拖动中关节在转，响应方向小幅变化，但按住期间近似恒定，
 *  和手指拖拽（fingerDragAxes）同一策略。 */
function jointDragAxes(c, jid) {
  const jd = JOINT_BY_ID[jid], cfg = DRAG[jid] || {};
  if (!jd || (!cfg.y && !cfg.x)) return { ok: false };
  try {
    const W = ov.clientWidth, H = ov.clientHeight, cm = camObj(S.view);
    const fkOf = (pose) => E.fk({ pose, height: c.height, girth: c.girth, limbs: c.limbs });
    const bB = E.bone(fkOf(c.pose), jd.bone);
    if (!bB) return { ok: false };
    const q0 = project(bB.e, cm, W, H);
    if (!q0) return { ok: false };
    const DELTA = 12;                                     // 探测角度（度）
    const resp = (dof) => {
      const cur = c.pose[dof] || 0;
      /* 朝远离限位的方向探测，避开 clamp 把 Δ 吃掉 */
      const dk = DK[dof];
      let deg = DELTA;
      if (cur + DELTA > dk.max) deg = -DELTA;
      const f = fkOf({ ...c.pose, [dof]: clamp(cur + deg, dk.min, dk.max) });
      const b = E.bone(f, jd.bone);
      if (!b) return null;
      const q = project(b.e, cm, W, H);
      if (!q) return null;
      const v = { x: q.x - q0.x, y: q.y - q0.y };
      const L = Math.hypot(v.x, v.y);
      return L < 2 ? null : { v, deg };                   // deg 带符号：负探测时响应反向
    };
    const ay = cfg.y ? resp(cfg.y) : null;
    const ax = cfg.x ? resp(cfg.x) : null;
    return {
      ok: !!(ay || ax),
      y: ay ? { dof: cfg.y, vx: ay.v.x / ay.deg, vy: ay.v.y / ay.deg } : null,   // px / 度
      x: ax ? { dof: cfg.x, vx: ax.v.x / ax.deg, vy: ax.v.y / ax.deg } : null,
      _fallback: cfg,
    };
  } catch { return { ok: false }; }
}

let drag = null;
let ikDbg = null;      // 拖腕/拖踝的逐帧账（只给 `__BUCHI.ikDbg()` 排查用）

/** 第一次真正改动前压一次历史。单击（没拖动）不记 —— 否则点来点去
 *  会塞一堆空历史，Ctrl+Z 一看能用、按下去却什么都没变。 */
function beginMutate() {
  if (drag && !drag.mutated) { drag.mutated = true; pushHist(); }
}

/** 镜头库拖空白环绕时的注视锚点（2026-10-18 用户要求）：
 *  「拖动镜头旋转要围绕着人偶转 —— 点过谁就绕谁；没点过就绕多个人偶的中心」。
 *  锚点 = 胸口世界坐标（大约是构图的心脏位置），多人都没点过就取平均。
 *  在**真拖动**的第一帧才把 S.cam.look 对准它 —— 按下就拽会破坏单击。 */
function orbitAnchor() {
  const list = chars.filter((c) => c && c.ready);
  if (!list.length) return null;
  const targets = S.pickedBody && cur() ? [cur()] : list;
  let x = 0, y = 0, z = 0, n = 0;
  for (const c of targets) {
    const p = jointWorld(c, "chest");
    if (!p || !Number.isFinite(p.x)) continue;
    x += p.x; y += p.y; z += p.z; n++;
  }
  return n ? { x: x / n, y: y / n, z: z / n } : null;
}

function beginDrag(x, y, btn, mods) {
  const c = cur();
  if (!c || !c.ready) return;
  const ctrl = !!(mods && (mods.ctrl || mods.meta));
  const shift = !!(mods && mods.shift);

  /* ① 中键 / 空格 + 左键 = 转「编辑视角」：纯看，不影响出图（§8.5） */
  if (btn === 1 || (btn === 0 && S.space)) {
    /* ⚠️ 2026-10-15：原来这里在**按下**时就 viewCenterOnCur("drag")。
       重定心会把 S.view.look 瞬移到当前人物身上 —— 按下去画面就平移一下。
       现在改成只记 recenter 标志，等 moveDrag 里真拖动（> CLICK_SLOP）时才做。 */
    drag = { mode: "viewOrbit", x, y, az: S.cam.az, el: S.cam.el, recenter: true };
    return;
  }
  /* ② 右键 = 平移「编辑视角」（§8.5） */
  if (btn === 2) {
    drag = { mode: "viewPan", x, y, look: { ...S.cam.look } };
    return;
  }
  if (btn !== 0) return;

  /* ③-pre 动作库 / 表情库里的 Ctrl(⌘) / Shift + 左键 = 平移观察视角。
   *
   * ⚠️ 2026-11-01 用户要求：「在动作库的时候也可以按住 ctrl + 鼠标拖拽变成
   *   左右上下滑动镜头」。这条必须**走在拾取前面**，原因：
   *   · 动作库的画布上处处是关节手柄（JOINT_SNAP = 22px 吸附），按住 Ctrl
   *     想平移时几乎必先咬到一个关节 → 变成扭关节，而且是**写进姿势**的改动。
   *   · 人偶又占画面一大半，只对空白生效等于没做。
   *   所以这里整段拦掉，连人偶带关节一起让位。
   *   平移的是**观察视角**（S.view），动作库绝不动出图机位（§8.5）——
   *   leaveOrbit() 会亮起「自由观察」胶囊，随时能一键回到出图机位。
   *   镜头库不进这里：那边 Ctrl+拖人偶 = 转身、Ctrl+拖空白 = 平移机位（既有约定）。
   */
  if (S.lib !== "镜头" && (ctrl || shift)) {
    drag = { mode: "viewPan", x, y, look: { ...S.cam.look } };
    return;
  }

  /* ③ 左键：先判断点到什么。
   *   ⚠️ 2026-10-14：原来这里会「点骨骼 → 右面板自动跳骨骼分区」之类的自动切换
   *   （S.autoPane），用户确认没用，整块已删 —— 现在点画布不会动右面板，
   *   分区只由右面板顶上那排按钮和底部库决定。
   *
   *   ⚠️ 2026-10-17：镜头库里**关节手柄不参与任何操作**，直接让位给人偶本体。
   *   原来先 pickJoint（22px 吸附）再 pickBody，四肢上大半的点击都被关节圈吸走，
   *   落进下面 ③-0 的 camOrbit —— 用户看到的就是「点胳膊点腿只会转镜头，
   *   只有点躯干中间才能拖动人偶」。 */
  const camLib = S.lib === "镜头";
  /* 2026-11-01 修「手指控制的节点没了」：原来这里的开关是 S.tool === "hand"，
   * 而「手部编辑」模式 2026-10-14 删除后 S.tool 恒为 "pose" —— 手指拾取**永远
   * 不可能命中**，画布上的指节点也随之消失（右栏逐指滑块还活着，用户一半对一半错）。
   * 现在改挂到右栏「手部」分区（S.op === "hand"）：切到该分区画布就出指节点、能拖；
   * 镜头库照旧完全让位（库分权 2026-10-17）。手指点很小 → 手部分区里**手指优先于关节**。 */
  /* ⚠️ 2026-11-01 三修：指节点不再只在「手部」分区可拾取（见 pickFinger 注释）。
   *   骨骼分区也能直接抓手指，规则是**谁更近谁赢**：
   *   手腕那圈关节离得近就继续转腕（IK 不受影响），指尖离得近才弯手指。
   *   手部分区例外 —— 那里本来就是调手指的，手指一律优先。 */
  const preferFinger = S.op === "hand";
  const fp = camLib ? null : pickFinger(x, y);
  const jp = camLib ? null : pickJoint(x, y);
  const f = (fp && (preferFinger || !jp || fp.d <= jp.d)) ? fp : null;
  const j = f ? null : jp;
  const body = (f || j) ? null : (pickBody(x, y) || (camLib ? pickBodyLoose(x, y) : null));

  /* ③-0 姿势编辑（拖关节 / 拖手指）**只在动作库 / 表情库**允许（用户 2026-10-13 收紧：
   *    「动作库只允许调整动作和查看角度，不影响机位和人物位置；
   *      镜头库只允许修改机位、人物位置，不允许手动拖动来修改动作」）。
   *    ⚠️ 2026-10-17：这条规则现在由上面的拾取顺序直接保证 —— 镜头库里
   *    j / f 恒为 null（根本不进关节吸附），所以「点关节 → 转机位」这条分支
   *    已经不可能走到，整段删掉。镜头库里点人偶 = 挪站位，点空白 = 环绕/平移机位。 */

  if (f) {
    /* 点中哪只手就切到哪只手：以前只认右栏选中的那只，想调另一只手
       得先跑去右栏按「右手」（2026-11-01 放开双手拾取后必须同步）。 */
    if (f.side && f.side !== S.selHand) S.selHand = f.side;
    S.selFinger = f.id;
    const st = c.hand[S.selHand][f.id];
    /* 轴在**按下那一刻**算好并缓存 —— 拖动过程中手本身不动（改的是指节），
       掌向不会变，缓存一帧就够；也避免每帧投影的开销。 */
    drag = { mode: "finger", id: f.id, x, y, c0: st.curl, s0: st.spread, ...fingerDragAxes(c, f.side) };
    renderPane(); requestDraw();
    return;
  }

  if (j) {
    S.selJoint = j.id;
    const jd = JOINT_BY_ID[j.id];
    const cfg = DRAG[j.id] || {};
    if (cfg.ik && S.ik) {
      /* 抓取瞬间把两样东西**钉死**（2026-10-14 修「轻轻一动就乱七八糟」）：
       *   z0  = 骨端当时的**深度**。原来每帧都拿「当前末端」重新投影取深度，
       *         末端一动深度就变、目标所在的平面跟着变 → 正反馈，手/脚会自己往外跑。
       *   p0  = 鼠标抓点在同深度平面上的世界位置；tip0 = 骨端世界位置。
       *         拖动时 target = tip0 + (p − p0) × IK_GAIN，即**按位移量跟手**。
       *         原来直接用 unproj(鼠标) 当目标 —— 拾取容差有 22px，按下时手可能离
       *         骨端 20px，一移动就把末端「啪」地拽过去 20px，看着就是「轻轻一动就乱」。 */
      const W = ov.clientWidth, H = ov.clientHeight;
      const cm = camObj(S.view);
      const tip0 = jointWorld(c, CHAINS[cfg.ik].tip);
      const q = project(tip0, cm, W, H);
      const p0 = q ? unproj(x, y, q.z, cm, W, H) : null;
      drag = {
        mode: "ik", chain: cfg.ik, x, y, joint: j.id,
        z0: q ? q.z : null, tip0, p0,
      };
    } else {
      const snap = {};
      for (const k of jd.dofs) snap[k] = c.pose[k] || 0;
      drag = { mode: "dof", cfg, x, y, snap, joint: j.id, axes: jointDragAxes(c, j.id) };
    }
    renderPane(); requestDraw();
    return;
  }

  if (body) {
    const ch = body.char;
    if (ch !== c) S.curChar = chars.indexOf(ch);      // 点到谁，谁就是当前人物
    /* 镜头库里点过谁，之后拖空白环绕就绕谁转（2026-10-18，见 orbitAnchor）。 */
    if (S.lib === "镜头") S.pickedBody = true;
    /* ⚠️ 站位只能**在镜头库**里调（用户 2026-10-12 定：
     *    「动作库的时候只能调节动作和查看，也不能移动人偶；
     *      镜头库的时候可以移动镜头和人偶位置」）。
     *    以前这里不分库：在动作库摆姿势时手一滑点到人偶身上，人物就被拖走了，
     *    而且拖动改的是 xf（站位），撤销一次才回得来 —— 用户明确说不接受。
     *    所以动作库/表情库里点住人偶 = 只想看看 → 和拖空白一样**只转观察视角**，
     *    绝不碰 xf。想挪位置请切到镜头库（提示条里写着）。 */
    if (S.lib !== "镜头") {
      /* ★ 2026-10-15 修「点第二个人偶镜头一跳一跳」：
         上面一行刚把 S.curChar 换成被点到的那个人，紧接着若在这里
         viewCenterOnCur("drag")，视线中心会**立刻**平移到新人物身上 ——
         哪怕只是单击（松手没拖动）画面也已经跳过去了。
         用户原话：「从第一个人偶 点击第二个人偶的时候，不要镜头一跳一跳的，
         感受很不好」。所以只留标志，等 moveDrag 里确认真拖动时才重定心。
         单击 = 纯切人 + 换高亮，镜头纹丝不动。 */
      /* ⚠️ 2026-11-01：Ctrl/Shift + 拖的情况已经在上面的 ③-pre 整段拦掉了
         （动作库里连关节手柄一起让位），走到这里的只剩**不带修饰键**的直接拖，
         所以这里只有 viewOrbit 一种。 */
      drag = { mode: "viewOrbit", x, y, az: S.cam.az, el: S.cam.el, recenter: true };
      renderPane(); requestDraw();
      return;
    }
    if (shift) {
      /* Shift + 拖 = 抬升。它是「手动定高度」，和贴地互斥 —— 自动让位并告诉用户。 */
      drag = { mode: "bodyLift", char: ch, x, y, y0: ch.xf.y, wasGround: S.ground };
      if (S.ground) { S.ground = false; toast("已关闭「贴地」：抬升改由你手动定高度"); }
    } else if (ctrl) {
      drag = { mode: "bodyTurn", char: ch, x, y, r0: ch.xf.ry };   // 只绕竖直轴转身
    } else {
      /* basis = 「1 像素 = 地面多少米」，按人偶脚下的投影现算（见 groundBasis）。
         算不出来（脚点贴着视平线之类的极端机位）就退回老办法：逐帧求地面交点。 */
      drag = {
        mode: "bodyMove", char: ch, x, y, x0: ch.xf.x, z0: ch.xf.z,
        lx: x, ly: y, basis: groundBasis(ch),
        gp0: groundPoint(x, y, 0),
      };
    }
    renderPane(); requestDraw();
    return;
  }

  /* ④ 人偶以外的空白。
   *
   * ⚠️ 拖空白改的是**哪个**镜头，取决于底部开的是哪个库（用户 2026-10-11 定：
   *    「姿态和镜头的调整分开……这里不负责镜头（不影响出图角度）」）。
   *   · 动作库 / 表情库（= 在摆姿势）：拖动**只转观察视角**，绝不碰出图机位。
   *     以前这里改的是 S.cam —— 摆姿势时随手拖一下，出图角度就跟着变了。
   *   · 镜头库（= 在调机位）：拖动 = 环绕出图机位；Shift + 拖 / Ctrl + 拖 = 平移机位。
   *     ⚠️ 2026-10-16 用户要求：「在镜头库的时候，按住 ctrl 再点击左键拖拽画布
   *     应该左右上下移动画布才对，而不是旋转」（Ctrl 是镜头软件里的平移习惯键）。
   *     所以 Shift 和 Ctrl 现在**都**是平移；环绕只留「直接拖」一条路。
   *   ⚠️ 2026-11-01 用户要求：「在动作库的时候也可以按住 ctrl + 鼠标拖拽变成
   *     左右上下滑动镜头」。动作库这边同样把 Ctrl / Shift 认成平移 ——
   *     平移的是**观察视角**（S.view），出图机位照旧一动不动。
   *     两个库从此手势一致：直接拖 = 环绕，Ctrl/Shift + 拖 = 平移。
   *     注：动作库的 Ctrl/Shift 其实在 ③-pre 就已经整段拦走了（那里连关节手柄
   *     一起让位，否则按住 Ctrl 会先咬到 22px 吸附的关节）。这里保留同一个判断
   *     只是兜底 —— 万一 ③-pre 哪天被挪走，手势也不会退回成旋转。
   */
  const camMode = S.lib === "镜头";
  if (!camMode) {
    drag = (ctrl || shift)
      ? { mode: "viewPan", x, y, look: { ...S.cam.look } }
      : { mode: "viewOrbit", x, y, az: S.cam.az, el: S.cam.el, recenter: true };
  } else if (shift || ctrl) {
    drag = { mode: "camPan", x, y, look: { ...S.cam.look } };
  } else {
    /* 环绕：先算好「绕着谁转」的锚点（2026-10-18），真拖动第一帧才把 look 对准它。 */
    drag = { mode: "camOrbit", x, y, az: S.cam.az, el: S.cam.el, anchor: orbitAnchor() };
  }
  renderPane(); requestDraw();
}

function moveDrag(x, y) {
  const c = cur();
  if (!drag || !c) return;
  const dx = x - drag.x, dy = y - drag.y;

  /* §7.4：位移不足 4px 算单击 —— 只切面板 / 选中，不动任何数据。
     误点了空白，面板跳走但东西没坏，点回来即可。 */
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < CLICK_SLOP) return;
    drag.moved = true;
  }

  /* ── 编辑视角：纯看，不影响出图（§8.5） ── */
  if (drag.mode === "viewOrbit") {
    /* 视线中心**等这一刻**才重定到当前人物（2026-10-15）。
       在 beginDrag 按下时重定，会让「点一下人偶」也把画面平移一下 ——
       点第二个人偶时尤其明显（curChar 刚换人，look 直接被拽过去）。
       ⚠️ 2026-11-01：**出图机位还没脱钩（!S.freeLook）时绝不重定** ——
       此刻 S.view 就是点动作卡时算好的那套（look=姿势包围盒中心，
       半身卡在胸口 1.36m）。旧代码无条件重定到 0.95m，半身镜头一拖
       就「啪」地跳成全身。用户原话：「从当前画面开始查看，而不是跳一下」。
       只有 freeLook 已经是 true（look 是之前编辑残留的手掌 / 别的点）才重定，
       治 2026-10-13 的「乱转」。 */
    if (drag.recenter) {
      drag.recenter = false;
      /* 2026-11-01：重定心只该治「视线中心真的飘走了」（远处残留点 / 多人时飘在
         别人身上）—— 用户原话：「从当前画面开始查看，而不是跳一下」。
         半身卡机位的 look 在胸口 1.36m，旧代码无条件重定到 0.95m，
         一拖就「啪」地跳成全身。现在只在 look 离当前人物水平 >1.6m
         或高度出格（<0.05 / >2.6m）时才拽回来；手部特写仍由
         viewCenterOnCur 里的 dist<1.2 短路保护。 */
      const cc = cur();
      const dl = cc ? Math.hypot(S.view.look.x - cc.xf.x, S.view.look.z - cc.xf.z) : 0;
      if (!cc || dl > 1.6 || S.view.look.y < 0.05 || S.view.look.y > 2.6) viewCenterOnCur("drag");
    }
    /* 2026-11-03 合并：这里以前写 S.view（"只改观察、不动出图"），现在**直接改出图机位**。
       上下方向同时统一成镜头库那套「抓镜头」：往下拖 = 镜头往下压（-dy）——
       以前动作库是 +dy，和镜头库相反，两个库来回切会觉得"手一换就反了"。 */
    S.cam.az = drag.az - dx * 0.32;
    S.cam.el = clamp(drag.el - dy * 0.28, -60, 85);
    syncView();
    syncCamUI();
    requestDraw();
    return;
  }
  if (drag.mode === "viewPan") {
    /* 合并后按出图机位算增益/方位（特写时 S.view.dist 只有 0.2~2，用它会「一碰就飞」） */
    const k = S.cam.dist * 0.0018;
    const a = S.cam.az * D2R;
    /* ⚠️ 2026-11-01：竖直方向改成 **-dy**，和镜头库的 camPan 对齐。
       原来这里是「抓场景」（往下拖 = 注视点下降 = 画面内容跟着手往下走），
       而 camPan 早就按用户 2026-10-18 的要求改成了「抓镜头」
       （往上拖 = 镜头真的往上走，见 camPan 那段注释）。
       2026-11-01 动作库也接上 Ctrl+拖平移之后，同一个手势在两个库里方向相反
       会被立刻察觉 —— 统一走「抓镜头」。
       注意这会同时影响**右键平移**（动作库右键走的也是这条），一并统一。 */
    /* 2026-11-03 合并：平移也直接改出图机位（以前只改 S.view）。 */
    S.cam.look = {
      x: drag.look.x + Math.cos(a) * dx * k,
      y: clamp(drag.look.y - dy * k, 0.05, 6),
      z: drag.look.z - Math.sin(a) * dx * k,
    };
    syncView();
    syncCamUI();
    requestDraw();
    return;
  }

  /* ── 机位操作台：直接拖 = 横移；Ctrl = 环绕（§8.2 C） ── */
  if (drag.mode === "camPan") {
    beginMutate();
    const k = S.cam.dist * 0.0018;
    const a = S.cam.az * D2R;
    /* 竖直方向 2026-10-18 用户：「按住 ctrl 拖拽还是反的，往上拖拽但是屏幕往下去了」。
       原来是「抓场景」逻辑（拖上 = 注视点下降）；用户要的是「抓镜头」：
       往上拖 = 镜头真的往上走（look.y 升高）。所以 y 取 -dy，与 camOrbit 的
       「往下拖 = 镜头往下压」同一套手感。左右不动（没人报过）。 */
    S.cam.look = {
      x: drag.look.x + Math.cos(a) * dx * k,
      y: clamp(drag.look.y - dy * k, 0.05, 6),
      z: drag.look.z - Math.sin(a) * dx * k,
    };
    /* 镜头库里拖空白 = 在调出图机位 → 视角必须跟着走（见上面滑块分支的说明） */
    syncView();
    syncCamUI();
    requestDraw();
    return;
  }
  if (drag.mode === "camOrbit") {
    beginMutate();
    /* 真拖动的第一帧把注视点对准环绕锚点（点过的人偶 / 全体中心，2026-10-18）。
       放在 moved 之后 = 单击空白不会把 look 曳走；拖动中 look 固定 = 稳稳绕着它转。 */
    if (drag.anchor) { S.cam.look = drag.anchor; drag.anchor = null; }
    S.cam.az = drag.az - dx * 0.32;
    /* 上下方向（2026-10-17 用户：「拖拽上下镜头移动反向了」）——
     * 往下拖 = 镜头往下压（el 减小），画面跟着手走，和左右一个逻辑。
     * 动作库的观察视角（viewOrbit）**不动**，等用户确认那边是否也要翻。 */
    S.cam.el = clamp(drag.el - dy * 0.28, -60, 85);
    /* 镜头库里拖空白 = 在调出图机位 → 视角必须跟着走（见上面滑块分支的说明） */
    syncView();
    syncCamUI();
    requestDraw();
    return;
  }

  /* ── 站位操作台（§8.2 B，只在镜头库） ──
   * 增益都是「光标 1px → 世界多少」的折扣系数。用户 2026-10-12：
   * 「人偶移动得太快了」—— 1:1 跟手在透视下并不好用：越靠近地平线，
   * 每像素对应的地面距离暴涨，手指刚动一点人偶就窜出画面。0.45 明显更好控。 */
  if (drag.mode === "bodyMove") {
    beginMutate();
    const ch = drag.char;
    let mx = 0, mz = 0;
    if (drag.basis) {
      /* 有比例尺：拿**上一帧 → 这一帧**的像素位移换算成地面位移，再逐帧累加。
         （仍然是「逐帧累加」，只是把「每帧求地面交点」换成「每帧乘一个固定比例尺」——
          交点法在视平线以上无解、在视平线附近又暴涨，正是「不灵敏 / 一碰就飞」的来源。） */
      const px = Number.isFinite(drag.lx) ? drag.lx : drag.x;
      const py = Number.isFinite(drag.ly) ? drag.ly : drag.y;
      const ax = (x - px) * MOVE_GAIN, ay = (y - py) * MOVE_GAIN;
      mx = ax * drag.basis.ux.x + ay * drag.basis.uy.x;
      mz = ax * drag.basis.ux.z + ay * drag.basis.uy.z;
      drag.lx = x; drag.ly = y;
    } else {
      const gp = groundPoint(x, y, 0);
      const prev = drag.gpPrev || drag.gp0;
      if (gp && prev) {
        /* 逐帧累加（而不是「起手点 → 当前点」一次算总位移）：光标扫到地平线附近时
           每像素对应的地面距离会暴涨，一次算总位移会让人偶瞬间窜出去；
           逐帧累加 + 单帧封顶就既能接近 1:1 跟手，又不会失控。 */
        mx = (gp.x - prev.x) * MOVE_GAIN;
        mz = (gp.z - prev.z) * MOVE_GAIN;
      }
      if (gp) drag.gpPrev = gp;
    }
    const m = Math.hypot(mx, mz);
    if (m > MOVE_STEP_MAX) { const k = MOVE_STEP_MAX / m; mx *= k; mz *= k; }
    if (m > 0) {
      ch.xf.x = clamp(ch.xf.x + mx, -6, 6);
      ch.xf.z = clamp(ch.xf.z + mz, -6, 6);
    }
    syncChar(ch);
    renderPaneVals();
    requestDraw();
    return;
  }
  if (drag.mode === "bodyTurn") {
    beginMutate();
    const ch = drag.char;
    /* 只绕竖直轴转身、只吃水平拖动（§8.3）。拖满一个屏幕宽约 180° → 1.0/px 太快，取 0.3。 */
    ch.xf.ry = clamp(drag.r0 + dx * TURN_GAIN, -180, 180);
    syncChar(ch);
    renderPaneVals();
    requestDraw();
    return;
  }
  if (drag.mode === "bodyLift") {
    beginMutate();
    const ch = drag.char;
    ch.xf.y = clamp(drag.y0 - dy * LIFT_GAIN, -1.5, 3);   // 往上拖 = 升高
    syncChar(ch);
    renderPaneVals();
    requestDraw();
    return;
  }

  /* ── 骨骼 / 手指操作台 ── */
  if (drag.mode === "finger") {
    beginMutate();
    const st = c.hand[S.selHand][drag.id];
    /* 拖拽方向跟手掌朝向走（见 fingerDragAxes）：
       往掌心方向拖 = 弯曲，往拇指侧拖 = 张开 —— 手举起来、转过身、手背朝镜头都一致。
       轴是按下时缓存的（drag.cx…），拖动中手型在变但掌向不变，直接用。
       老会话/异常路径没有轴字段时退回固定语义（往下弯、往右张）。 */
    const hasAx = Number.isFinite(drag.cx) && Number.isFinite(drag.cy);
    const hasSx = Number.isFinite(drag.sx) && Number.isFinite(drag.sy);
    /* 与滑块同理：用户亲手拖手指 = 接管，逐关节观测（E4 的 jt）作废。 */
    st.jt = null;
    st.jtSrc = "manual";
    st.curl = clamp(drag.c0 + (hasAx ? dx * drag.cx + dy * drag.cy : dy) * 0.006, 0, 1);
    st.spread = clamp(drag.s0 + (hasSx ? dx * drag.sx + dy * drag.sy : dx) * 0.006, 0, 1);
    syncChar(c);
    renderPaneVals();
    requestDraw();
    return;
  }

  if (drag.mode === "ik") {
    beginMutate();
    const W = ov.clientWidth, H = ov.clientHeight;
    const cm = camObj(S.view);
    if (drag.z0 == null || !drag.p0) return;
    /* ⚠️ 目标 = 「抓取时骨端位置」+ 「鼠标相对抓点的位移」× 增益。
     *   —— 深度用按下那一刻的 z0，**不再每帧重新取当前末端的深度**。
     *   旧写法是 unproj(鼠标, 当前末端深度)：末端一动深度就变、下一帧目标平面又变，
     *   形成正反馈；越到肢体接近伸直时越明显（同样的屏幕位移对应更大的关节角），
     *   表现就是用户说的「轻轻一动就乱七八糟」。现在拖动是**固定平面上的刚体平移**，
     *   不动鼠标 = 目标原地不动 = ikSet 解出的就是当前姿态，绝不自己漂。 */
    const p = unproj(x, y, drag.z0, cm, W, H);
    const tgtW = v(
      drag.tip0.x + (p.x - drag.p0.x) * IK_GAIN,
      drag.tip0.y + (p.y - drag.p0.y) * IK_GAIN,
      drag.tip0.z + (p.z - drag.p0.z) * IK_GAIN
    );
    /* ⚠️ 目标是在**世界**里算的（相机、投影、冻结深度都是世界），但 ikSet 只认**局部**系 */
    const tgt = toRigLocal(c, tgtW);
    const before = jointWorld(c, CHAINS[drag.chain].tip);
    ikSet({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs }, drag.chain, tgt);
    if (S.limit) c.pose = clampPose(c.pose);
    syncChar(c);
    /* 排查口（`__BUCHI.ikDbg()`）：这一帧「要它去哪 / 实际去了哪」。
     * got ≫ want 说明 IK 解到别处去了（站位没换算 / pole 翻了）—— 就是「一动就乱」的现场。 */
    const after = jointWorld(c, CHAINS[drag.chain].tip);
    ikDbg = {
      chain: drag.chain, tgt, tgtW, before, after,
      want: Math.hypot(tgtW.x - before.x, tgtW.y - before.y, tgtW.z - before.z),
      got: Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z),
      err: Math.hypot(tgtW.x - after.x, tgtW.y - after.y, tgtW.z - after.z),
      xf: { ...c.xf },
    };
    requestDraw();
    return;
  }

  if (drag.mode === "dof") {
    beginMutate();
    const cfg = drag.cfg;
    c.pose = { ...c.pose, ...drag.snap };
    const ax = drag.axes;
    const lim = (dof, v) => clamp(v, DK[dof].min, DK[dof].max);
    if (ax && ax.ok) {
      /* 跟手模式：want=(dx,dy)，末端朝鼠标方向摆。
         r = (vx,vy) 是「每 1° 末端在屏幕上移动的 px」。单轴：θ = (want·r)/|r|²。
         双轴解 2×2 最小二乘；某轴没响应（扭转类）就退回该轴的旧符号映射。 */
      let thY = null, thX = null;
      if (ax.y && ax.x) {
        const g11 = ax.y.vx ** 2 + ax.y.vy ** 2, g12 = ax.y.vx * ax.x.vx + ax.y.vy * ax.x.vy,
              g22 = ax.x.vx ** 2 + ax.x.vy ** 2;
        const b1 = dx * ax.y.vx + dy * ax.y.vy, b2 = dx * ax.x.vx + dy * ax.x.vy;
        const det = g11 * g22 - g12 * g12;
        if (Math.abs(det) > 4) {                        // 两轴响应近乎平行时退化
          thY = (b1 * g22 - b2 * g12) / det;
          thX = (b2 * g11 - b1 * g12) / det;
        }
      }
      if (thY == null && ax.y) {
        const g = ax.y.vx ** 2 + ax.y.vy ** 2;
        thY = (dx * ax.y.vx + dy * ax.y.vy) / g;
      }
      if (thX == null && ax.x) {
        const g = ax.x.vx ** 2 + ax.x.vy ** 2;
        thX = (dx * ax.x.vx + dy * ax.x.vy) / g;
      }
      if (ax.y && thY != null) c.pose[ax.y.dof] = lim(ax.y.dof, drag.snap[ax.y.dof] + thY);
      else if (ax.y == null && cfg.y) c.pose[cfg.y] = lim(cfg.y, drag.snap[cfg.y] + cfg.sy * dy * cfg.k);
      if (ax.x && thX != null) c.pose[ax.x.dof] = lim(ax.x.dof, drag.snap[ax.x.dof] + thX);
      else if (ax.x == null && cfg.x) c.pose[cfg.x] = lim(cfg.x, drag.snap[cfg.x] + cfg.sx * dx * cfg.k);
    } else {
      /* 旧映射兜底（响应算不出来时） */
      if (cfg.y) c.pose[cfg.y] = lim(cfg.y, drag.snap[cfg.y] + cfg.sy * dy * cfg.k);
      if (cfg.x) c.pose[cfg.x] = lim(cfg.x, drag.snap[cfg.x] + cfg.sx * dx * cfg.k);
    }
    syncChar(c);
    renderPaneVals();
    requestDraw();
    return;
  }
}

function endDrag() {
  if (!drag) return;
  const moved = !!drag.moved;
  drag = null;
  renderPane();
  if (moved) requestDraw();
}

function bindCanvas() {
  const st = $('[data-r="stage"]');
  /* 十字光标：原来由「拖动关节」芯片的绑定负责，芯片删了就在这里加上，
     否则画布回到默认箭头光标（.joint → cursor: crosshair）。 */
  ov.classList.add("joint");
  st.addEventListener("contextmenu", (e) => e.preventDefault());

  ov.addEventListener("pointerdown", (e) => {
    ov.setPointerCapture(e.pointerId);
    ov.classList.add("grabbing");
    const r = ov.getBoundingClientRect();
    beginDrag(e.clientX - r.left, e.clientY - r.top, e.button,
      { ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey });
  });
  ov.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const r = ov.getBoundingClientRect();
    /* Ctrl / ⌘ + 左键拖动期间要 preventDefault —— 否则浏览器会把它解释成别的动作（§8.6） */
    if (e.ctrlKey || e.metaKey) e.preventDefault();
    moveDrag(e.clientX - r.left, e.clientY - r.top);
  });
  ov.addEventListener("pointerup", () => { ov.classList.remove("grabbing"); ov.classList.remove("panready"); endDrag(); });
  ov.addEventListener("pointercancel", () => { ov.classList.remove("grabbing"); ov.classList.remove("panready"); endDrag(); });

  /* Ctrl / ⌘ / Shift 按住 = 平移预备：光标从十字换成抓手（2026-11-01）。
   * 动作库/表情库里这两个修饰键 + 拖 = 平移画面（见 beginDrag 的 ③-pre），
   * 但画布平时是十字光标，用户不可能凭空猜到"按住 Ctrl 还能这么拖"。
   * 镜头库**不挂**：那边 Ctrl+拖人偶 = 原地转身、Ctrl+拖空白 = 平移机位，
   * 统一显示成抓手会误导。
   * 三个清理点（keyup / 窗口失焦 / 真按下）都要摘掉，否则切到别的窗口再回来
   * 会一直挂着一个抓手光标。 */
  const panReady = (on) => {
    const want = on && S.lib !== "镜头";
    ov.classList.toggle("panready", want);
  };
  const isPanKey = (e) => e.key === "Control" || e.key === "Meta" || e.key === "Shift";
  document.addEventListener("keydown", (e) => { if (isPanKey(e)) panReady(true); });
  document.addEventListener("keyup", (e) => { if (isPanKey(e)) panReady(false); });
  window.addEventListener("blur", () => panReady(false));

  /* 滚轮 = 推拉出图机位（2026-11-03 视角合并）。
   * 以前分两种：动作库只推"观察视角"（出图不动），镜头库推出图机位 ——
   * 结果摆姿势时滚一下滚轮，看着近了、出图却没变。现在**一律推出图机位**，
   * 所见即所得，不再有"推了个假镜头"这回事。 */
  ov.addEventListener("wheel", (e) => {
    e.preventDefault();
    const k = e.deltaY > 0 ? 1.06 : 0.9433;
    S.cam.dist = clamp(S.cam.dist * k, 0.25, 16);
    syncView();
    syncCamUI();
    requestDraw();
  }, { passive: false });
}

/* ═══════════════════ 6. 撤销 / 重做 ═══════════════════ */

function snapshot() {
  return JSON.stringify(chars.map((c) => ({
    pose: c.pose, hand: c.hand, xf: c.xf, presetName: c.presetName,
    /* 比例系数也要进快照：照片拟合会改它，撤销必须能一起回去，
       否则「撤到拟合之前」而手臂还长着。
       胖瘦（bulk）同理 —— 预设会一次性改身高+比例+胖瘦，撤销得整套回退。 */
    limbs: c.limbs,
    bulk: c.bulk,
    chest: c.chest || 0,
    waist: c.waist || 0,
    height: c.height,
  })));
}
function pushHist() {
  hist.push(snapshot());
  if (hist.length > 60) hist.shift();
  updHistBtns();
}
function applySnap(s) {
  const a = JSON.parse(s);
  for (let i = 0; i < chars.length && i < a.length; i++) Object.assign(chars[i], a[i]);
  chars.forEach(syncChar);
  renderAll();
}
/* 历史栈的约定：pushHist() 在「改动发生之前」把当时的状态压进 hist，
 * 所以 hist 的栈顶存的是「上一个状态」，当前状态活在 chars 里、不在栈上。
 * 因此撤销必须自己把「当前状态」搬回去 —— 少搬这一步，撤销就会没反应。
 *
 * ⚠️ 2026-11-03 用户拍板：「前进彻底不要」。原来那个 fut 重做栈整个删掉了，
 * 顶栏的「重做」改成**回到刚载入画布时的样子**（见 resetToLoaded）。
 * 想反悔只能重新摆 —— 这是用户明确选的，不是漏做。
 */
function undo() {
  if (hist.length < 2) return toast("已经到头了", "warn", 2200);
  applySnap(hist.pop());
  updHistBtns();
}

/** 完整快照：人物 + 机位 + 画幅。重做（回到载入时）必须连机位一起退，
 *  否则「动作回去了、镜头还留在改过的角度」，一眼就看得出没复位。 */
function fullSnap() {
  return JSON.stringify({ ch: JSON.parse(snapshot()), cam: S.cam, frame: S.frame });
}
/** 打基准点：每次从库里载入动作 / 镜头之后调一次 */
function markBase() { S.base = fullSnap(); updHistBtns(); }
function applyFullSnap(s) {
  let o;
  try { o = JSON.parse(s); } catch (e) { return; }
  if (Array.isArray(o.ch)) applySnap(JSON.stringify(o.ch));
  if (o.cam) S.cam = o.cam;
  if (o.frame) S.frame = o.frame;
  syncView();
  renderAll();
  requestDraw();
}

/** 顶栏「重做」= 回到第一次载入画布时的样子（2026-11-03 用户定义）。 */
function resetToLoaded() {
  if (!S.base) return toast("还没有载入过动作", "warn", 2200);
  if (fullSnap() === S.base) return toast("已经是刚载入时的样子了", "warn", 2200);
  pushHist();
  applyFullSnap(S.base);
  updHistBtns();
  toast("已回到刚载入时的样子", "ok", 2200);
}

function updHistBtns() {
  const u = $('[data-a="undo"]'), r = $('[data-a="redo"]');
  if (u) u.classList.toggle("off", hist.length < 2);
  /* 「重做」此时是复位，所以它的可用态 = 有没有基准快照、且现在确实不一样了。
     每次算一次指纹，代价可以忽略（几十个数字）。 */
  if (r) r.classList.toggle("off", !S.base || fullSnap() === S.base);
}

/* ═══════════════════ 7. 动作应用 ═══════════════════ */

/* 腿的自由度（2026-10-30）。半身图库素材（原图只拍到头胸）的腿是算法脑补的站姿，
 * 载入这类素材时必须把腿整段让开 —— 只写躯干 / 头 / 手臂，腿保持用户自己摆的样子。 */
const LEG_DOFS = [
  "lHipA", "lHipF", "lHipT", "lKne", "lAnk", "lToe",
  "rHipA", "rHipF", "rHipT", "rKne", "rAnk", "rToe",
];
/* 肢体比例里属于「上半身」的那几个：手臂两段 + 头长（腿长 lUpL/lLoL 那几个不写，
 * 否则半身素材会把用户的腿长比例也一起改掉）。 */
const UPPER_LIMB_KEYS = ["aUpL", "aLoL", "aUpR", "aLoR", "head"];
function onlyUpperLimbs(limbs) {
  const o = {};
  if (!limbs) return o;
  for (const k of UPPER_LIMB_KEYS) if (Number.isFinite(limbs[k])) o[k] = limbs[k];
  return o;
}

function applyPose(patch, name, drop, limbs, keepLegs) {
  const c = cur();
  if (!c) return;
  pushHist();
  /* 肢体比例（2026-10-29 图库接入）：图库姿势是从照片反解出来的，照片里那个人的
     手臂/腿比例和人偶不一样。不把 limbs 一起带上，姿势本身对了、人偶看起来还是不像。
     ⚠️ 必须在 syncChar 之前赋值，并且重算 restFrame —— restFrame 是蒙皮重定向的
     静止基准，比例变了不重算，人偶会「缩在」原地。 */
  if (limbs && typeof limbs === "object") {
    c.limbs = clampLimbs(limbs);
    c.restFrame = fk({ pose: { ...ZERO }, height: c.height, girth: c.girth, limbs: c.limbs });
  }
  const next = { ...restPose(), ...patch };
  /* keepLegs：半身素材专用 —— 腿的 12 个自由度全部沿用当前值，
     连「人往下沉多少」（drop）也不动：腿没换，重心就不该跳。 */
  if (keepLegs && c.pose) {
    for (const k of LEG_DOFS) if (Number.isFinite(c.pose[k])) next[k] = c.pose[k];
  }
  c.pose = clampPose(next);
  /* POSE-FIX-01：pose 被整份重设 → 上一张卡的姿态覆盖记录自然失效（切出即还原）。
     这里只清标记；覆盖值本身随 c.pose 一起被上面这行换掉，不会留到别的卡。 */
  c.poseFix = null;
  /* 预设可选带一个 `drop`（米）：把整个人往下放。
     为什么需要它：髋高是骨架根的 xf.y，自由度里没有「根平移」——
     膝盖一弯，脚就离地（蹲姿原来脚浮 62cm）。蹲、跪这类必须整体降重心的姿态，
     只能由预设自己带上「降多少」。不带 drop 的预设行为完全不变（不动 xf.y）。
     keepLegs 时一律不碰 —— 用户原有的腿和站位是一套的。 */
  if (!keepLegs && Number.isFinite(drop)) c.xf.y = -drop;
  c.presetName = name || "自定义";
  /* 掌向自动检查白名单（2026-11-04）：姿势名声明「手背/反手」的是特意反掌，
     跳过 doll_view 重定向器里的掌向回卷，否则会被误"修正"。 */
  /* 掌向自动回卷（2026-11-04）——**2026-11-10 起整体停用**。
   *
   * 原做法：重定向器按「掌心应朝屈肌侧」的解剖规则，dn < −0.45 就把手绕骨轴翻 180°。
   * 停用理由（实测，不是猜）：
   *   · 数据层已经把 224/233 张卡的腕角+旋前按照片的真实掌法向重解过
   *     （全库掌向误差中位 ~10°，见开发期本地验收记录，不随发布包分发）。
   *     两层同时生效 = 数据说「这样对」、启发式说「反过来」，互相打架。
   *   · 该规则只在「自然放松、掌心朝屈肌侧」成立；托腮 / 捧脸 / 抱头 / 手背朝外
   *     这类特意姿势里屈肌侧根本不是掌心侧，实测 dn 全是 −0.2~−0.9，会被误翻。
   *   · 它还绕世界轴 premultiply，手骨几何一旦偏离轴线，翻完手会跟小臂错开。
   *
   * 保留开关：`window.__PALM_AUTO = true` 可临时开回来做对照。
   * 姿势名带「手背/反手」的卡本来就跳过，语义不变。 */
  window.__PALM_AUTO = false;
  /* 走到这里的都是「整段姿势」（预设 / 场景 / 图卡 / 重置）。先把半身裁切关掉：
     只有 applyGallery 在半身卡里会再打开。不关的话，点完半身卡再点预设，
     人偶会变成「全身姿势 + 齐腰砍断」。 */
  c.halfCut = false;
  syncChar(c);
  renderAll();
}
function applyPreset(i) {
  const p = PRESETS[i];
  if (!p) return;
  S.selPreset = i;
  S.selGallery = -1;               // 两个来源共用一个卡片行，高亮只能亮一个
  S.poseSrc = "preset";            // 来源徽章用：这张方案是从动作库套出来的
  S.libCur = "p" + i;              // 库管理盯的就是这张
  if (S.rtab === "lib") LIB_ADMIN.render();   // 正停在库管理页就地换成这张
  /* 点了库里另一条姿势 = 眼前这具人偶已经不是那张方案卡了。
     不清的话，画布右上角的勾选框会沿用上一张卡的勾选态 —— 明明是新姿势，
     却显示「已加入输出」，一取消就把那张卡撤了。 */
  S.selScene = null;
  applyPose(p.p, p.n, p.drop);
  /* 被「用当前画布数据替换」写过的 p 卡，要把那几项读回来（2026-11-04）：
     p 卡平时只吃 pose，而库管理替换会把 手型 / 朝向 / 人偶摆放 / 机位 一起写进这张卡。
     不在这里读，替换就只在库管理里看得见，点开卡还是老样子（验收项"重新加载生效"）。
     ⚠️ 每一条都是**卡里带了才应用**：没替换过的老卡，一个字段都不受影响。 */
  {
    const cc = cur();
    if (cc) {
      if (p.hand) {
        const gh = charHandOf(p.hand);
        if (gh) {
          cc.hand = gh;
          cc.handSrc = { l: handSrcOf(p.hand.l), r: handSrcOf(p.hand.r) };
        }
      }
      if (Number.isFinite(p.ry)) cc.xf.ry = p.ry;
      if (applyCardXf(cc, p.xf)) syncChar(cc);
    }
  }
  S.selJoint = null;
  /* 2026-11-01 用户：「自由观察的时候点其他动作，应该自动切换回出图的镜头视角，
     不然显示的动作都是乱的」。手写预设没有自己的 cam（那是 233 张图卡才有的），
     出图机位不动，但**编辑视角必须跟回去** —— 否则人偶换了姿势、画面还停在
     用户上次乱转的地方，姿势和构图对不上。图卡路径的同一诉求由
     applyGalleryCam→syncView 保证（见 applyGallery 的兜底）。 */
  /* 替换过的 p 卡可能自带机位（2026-11-04）：带了就照它，不带才回落到"编辑视角归位" */
  if (p.cam) applyGalleryCam({ cam: p.cam });
  else { syncView(); updFreeBadge(); requestDraw(); }
  markBase();          // 「重做」的基准 = 刚套上这条动作时的样子（2026-11-03）
}

/* ── 图库姿势（外部图库识别 + 拟合的产物） ──
 * 和 applyPreset 的差别只有两处：要带 limbs（肢体比例），并且要自己把人物放到地上。
 * 为什么不用预设的 `drop`：图库里姿势的「重心高度」千差万别（站/坐/跪/趴），
 * 手写 drop 得写 65 个值还容易错。这里改成**算出来**：套完姿势后取全身最低点，
 * 整体抬到 y=0 —— 站着脚踩地、坐着屁股着地、趴着身子贴地，都自动对。 */
/** 套用**图卡自带的机位**（gallery_poses 的 `cam`，2026-11-01 加）。
 *
 * 和 applyCamPreset 的差别：那个走 CAM_PRESETS 那 19 档固定机位（要压历史、
 * 还要点亮底部机位卡）；这个是每张动作卡自己的构图 —— 距离按**该姿势的包围盒**算，
 * 所以蹲 / 坐 / 卧 / 抬手的卡不会被裁成半个，站姿也不会小得只剩一条。
 *
 * 不压历史：它永远跟着「套姿势」一起发生，undo 一步应该把姿势和机位一起退回。
 * @returns {boolean} 这张卡有没有机位数据（老条目没有 → false，调用方走兜底）
 */
/** 由**姿势包围盒 + 当前出图画幅**算出该用多远的机位。
 *
 *  cam 里存的是 h（姿势高）/ w（水平直径），不是 dist —— 同样的动作，
 *  720×1280 要 4.4m、900×1200 只要 3.3m，写死 dist 换个画幅就出画
 *  （实测俯卧卡在 720×1280 下整个人被裁掉一半）。所以每次套机位都现算。
 */
function camDistOf(cam, frame) {
  const fov = Number.isFinite(cam.fov) ? cam.fov : 38;
  const t = Math.tan((fov / 2) * D2R);
  const fr = frame || S.frame || { w: 720, h: 1280 };
  const asp = (fr.w > 0 && fr.h > 0) ? fr.w / fr.h : 0.5625;
  const ph = Number.isFinite(cam.h) ? cam.h : 1.75;
  const pw = Number.isFinite(cam.w) ? cam.w : 0.8;
  const dv = ph / 0.86 / (2 * t);          // 竖直方向装得下
  const dh = pw / 0.80 / (2 * t * asp);    // 水平方向装得下（窄画幅时它更大）
  /* 8% 余量：el≠0 斜看时投影会比正交估算再放大一点。
     0.86/0.80（2026-11-01）：包围盒只存了单轴直径，斜视角（az −16°）下
     x/z 混合投影 + 手向前伸的透视放大，实测最多能把投影宽撑到直径的 1.22 倍
     （「前倾・单腿后抬」手出框 50px）—— 水平/竖直各留 14%/20% 才包得住。
     全量 233 条按骨段端点投影回测：0 出框。 */
  if (!Number.isFinite(cam.h) && Number.isFinite(cam.dist)) return cam.dist;
  return Math.max(dv, dh) * 1.08;
}

/** 机位视线：包围盒中心（人物本地坐标）按人物朝向转到世界。
 *  公式与 facePointWorld 一致：x' = x·cos + z·sin，z' = −x·sin + z·cos。
 *  y 必须加 xf.y（2026-11-01 补）：坐/跪/卧卡 applyGallery 会把人偶整体
 *  下沉（xf.y = −最低骨段y，贴地），ly 是**本地**包围盒中心 —— 不加 xf.y
 *  机位就对着人偶上方一个身位的空气，人偶沉到画幅框底（用户实测截图）。 */
function camLookOf(cam, c) {
  const s = c.xf.scale || 1;
  const a = (c.xf.ry || 0) * D2R, ca = Math.cos(a), sa = Math.sin(a);
  const lx = Number.isFinite(cam.lx) ? cam.lx : 0;
  const lz = Number.isFinite(cam.lz) ? cam.lz : 0;
  return {
    x: c.xf.x + (lx * ca + lz * sa) * s,
    y: c.xf.y + (Number.isFinite(cam.ly) ? cam.ly : 0.95) * s,
    z: c.xf.z + (-lx * sa + lz * ca) * s,
  };
}

/* ══════════ 无卡机位的自动取景（2026-11-07 · S8 / WP3）══════════
 *
 * 素材卡（识别产出的 `kind:"material"`）里**没有 `camera` 字段** —— 识别只产人物
 * 与骨点，机位从来不进卡。于是点任意一张卡，出图机位都是界面当前值：
 * A-1 全量 233 张实测全部落在 dist 3.7 / az −16 这一组默认值上，
 * 159 张主体被裁、占画幅高 p90 = 1.17（人比画幅还高）。这不是姿势问题，
 * 是「机位与卡片脱钩」，靠调骨架永远修不好。
 *
 * 这里补「没有机位就自己框一次」：按人偶网格的世界包围盒，算竖直/水平两向
 * 都装得下的距离取大者；视线落在包围盒中心。
 * `az/el` **沿用当前值** —— 它们只决定从哪个方向看，与装不装得下无关，
 * 硬改会把用户的观察角度砸掉。
 *
 * ⚠️ 只在 `d.camera` 缺席时执行。有显式机位的卡（用户存过的场景、镜头素材）
 *    一律走 `applySceneData` 里那条分支，一个像素都不动。
 * ⚠️ 包围盒取的是**网格**不是骨点：骨点都在骨内部，头顶/指尖会短一截，
 *    按骨点框出来人头会顶到画幅边。
 */
let AUTOFRAME_ON_LOAD = true;
/** 载入时要补做一次自动取景（画幅换完之后才做，见 applySceneData） */
let _autoFramePending = false;
const _afBox = new THREE.Box3();
const _afTmp = new THREE.Box3();
function autoFrameCam(list) {
  const cs = (Array.isArray(list) ? list : [list]).filter((c) => c && c.mesh);
  if (!cs.length) return null;
  let has = false;
  for (const c of cs) {
    try { _afTmp.setFromObject(c.mesh); } catch (e) { continue; }
    if (_afTmp.isEmpty()) continue;
    if (!has) { _afBox.copy(_afTmp); has = true; } else _afBox.union(_afTmp);
  }
  if (!has) return null;
  const h = _afBox.max.y - _afBox.min.y;
  const w = Math.max(_afBox.max.x - _afBox.min.x, _afBox.max.z - _afBox.min.z);
  if (!(h > 0) || !(w > 0)) return null;
  const fov = Number.isFinite(S.cam.fov) ? S.cam.fov : 38;
  const center = new THREE.Vector3();
  _afBox.getCenter(center);
  const cam = {
    az: S.cam.az, el: S.cam.el, roll: S.cam.roll, fov,
    dist: camDistOf({ fov, h, w }, S.frame),
    look: { x: center.x, y: center.y, z: center.z },
  };
  /* 投影复核：躺/侧卧/趴 这类姿势的**长轴顺着视深方向**，包围盒估算按最大直径
     算距离，投影出来仍然出框（实测残留 18 张、最差越界 184px）。
     所以不猜了 —— 直接用出图那套 `keypointsOf` 投一遍 18 点，越界就按比例拉远，
     最多 6 次（每次 +12%，最多 1.9 倍）。只动距离，不动 az/el/视线，
     代价是极端躺姿会显得小一点 —— 装得下优先。 */
  if (doll) {
    const W = S.frame.w, H = S.frame.h;
    for (let it = 0; it < 6; it++) {
      let ov = 0, got = false;
      for (const c of cs) {
        let kp = null;
        try { kp = keypointsOf(c, doll, camObj(cam), W, H); } catch (e) { kp = null; }
        if (!kp || !kp.body) continue;
        got = true;
        for (const p of kp.body) {
          if (!p) continue;
          ov = Math.max(ov, -p[0], -p[1], p[0] - W, p[1] - H);
        }
        /* 手部 21 点也算：出图会把它们画出来，指尖出框同样是废图 */
        const hs = kp.hands || {};
        for (const side of ["l", "r"]) {
          for (const p of (hs[side] || [])) {
            if (!p) continue;
            ov = Math.max(ov, -p[0], -p[1], p[0] - W, p[1] - H);
          }
        }
      }
      if (!got || ov <= 0) break;
      cam.dist *= 1.12;
    }
  }
  return cam;
}

function applyGalleryCam(gp) {
  const c = cur();
  const cam = gp && gp.cam;
  if (!c || !cam) return false;
  S.cam = {
    az: Number.isFinite(cam.az) ? cam.az : -16,
    el: Number.isFinite(cam.el) ? cam.el : 10,
    dist: camDistOf(cam, S.frame),
    fov: Number.isFinite(cam.fov) ? cam.fov : 38,
    roll: Number.isFinite(cam.roll) ? cam.roll : 0,
    look: camLookOf(cam, c),
  };
  syncView();
  updFreeBadge();
  requestDraw();
  return true;
}

/* ═══════ SKIN-FIX-01 · 卡片级蒙皮修正表（2026-11-10 GPT 裁定）═══════
 * 只有表里列出的卡才动蒙皮；没有条目 = null = 基础蒙皮，输出与改动前一致。
 * 目的：极端肩肘角度的卡（上臂外侧硬折角 + 缺口）单独启用肘部辅助骨，
 * 不许把修正扩散到其余卡 —— 这是裁定明确的边界。
 *
 *   k    辅助骨权重强度（基准 0.9，裁定允许先试到 1.0）
 *   win  沿前臂轴影响半宽，米（±5cm 起步，必要时 6/7cm）
 *   sm   权重网格平滑轮数（6）
 *   half 辅助骨半角系数（0.5 起步）
 */
const SKIN_FIX = {
  /* 参数扫描结论（_skin_metrics.mjs，截面 t=45% 处）：
     k0.9/w5 → 圆度 0.708 但面积掉 18%（R45 0.877，低于裁定下限 0.90）；
     k0.5/w3 → 圆度 0.705~0.715、面积只掉 6%（R45 0.94）。
     2026-11-10 第 6 轮：改用**多视角出图**复核（_wp8_elbow.mjs，正/侧/背三机位）——
       k=0   上臂是扁平「翅膀板」+ 肘部硬折角；
       k=0.5 明显改善，但肘下仍有「套袖」横向台阶；
       k=0.8 正面与侧面都圆润，无体积膨胀、无自交；
       把 win 从 0.03 放大到 0.08/0.15/0.22 没消掉台阶，反而出现肘内侧塌陷
       （0.15 与 0.22 渲染逐位相同 = 已饱和）。
     GPT 第 6 轮裁定 Q4：批准**仅目标卡** k 0.5→0.8，win 保持 0.03；
     不批准改全库默认值或渲染代码。 */
  "下巴下比双V": { k: 0.8, win: 0.03, sm: 6, half: 0.5 },
};

/** 按卡切换蒙皮修正（同配置内部会短路，不重复重算权重） */
function applyCardSkinFix(c, cardId) {
  if (!c || !c.mesh) return;
  const cfg = (cardId && SKIN_FIX[cardId]) || null;
  setSkinCorrection(c.mesh, cfg);
  S.skinCard = cardId || null;
}

/* ═══════════ HAND-FIX-01 · 卡片级手型修正（2026-11-10）═══════════
 *
 * 起因（实测，不是猜）：`hand_fit` 里 spread 的增益只有 ±0.10
 *   （`rel = clamp(a/(2*cap),-1,1) * 0.10`），而 applyFingers 的映射是
 *   `(spread−0.5) * 2 * SPREAD_MAX[fid]`，SPREAD_MAX 食指 16° / 中指 12°
 *   → **全库 spread 的可表达范围只有约 ±3°**。
 *
 * 目标卡「下巴下比双V」存的 spread 是 食指 0.465 / 中指 0.49 —— 两个值方向相反、
 * 几乎互相抵消，实测食中张角只有 10.3°（左）/ 5.1°（右），渲染出来是两根平行手指，
 * 用户看到的就是「正常人做不出这个手势」。
 *
 * 参数扫描（_hand_sweep.mjs，量的是世界系食中张角）：
 *   spread(i0.465, m0.49) → 10.3° / 5.1°   （原值）
 *   spread(i1.00,  m0.00) → 35.1° / 35.0°  （上限，过大）
 *   spread(i0.85,  m0.15) → 采用值，落在 27~30°
 *   指尖间距同步从 4.2/3.4cm 拉到约 6.2/5.9cm，V 才立得住。
 *
 * ⚠️ 这张表**只覆盖个别手指参数**，不写回卡片 JSON、不动其余 246 张。
 *    表里没有的卡一律走 null，行为与改动前逐字节一致。
 * ⚠️ 这是临时对口，不是根修：真正该做的是把 hand_fit 的 spread 增益放开，
 *    让识别阶段就能表达 25~30° 的 V（待目标卡验收通过后统一改，避免一次动全库）。
 */
const HAND_FIX = {
  "下巴下比双V": {
    spread: {
      /* R61：照片 V 开口约 45°，原来 0.85 / 0.15 只差 19.6°（实测 V 角 29°，偏窄）。
         推到上限：index 1.0 = +16° 外展，middle 0.0 = −12° 内收，差 28°。
         SPREAD_MAX 是骨骼外展硬上限，再想开也没有余量了。 */
      l: { index: 1.0, middle: 0.0 },
      r: { index: 1.0, middle: 0.0 },
    },
    /* R53（2026-11-11）· 手型整体美学修正 —— 上面那条只修了 V 张角，
     * 剩下的「爪状」问题在**其余三指**：原值 无名指 0.617/0.597、小指 0.704/0.702，
     * 半弯状态下指尖从掌缘戳出来，像钩子；参考照片是自然弯曲贴住掌心。
     *
     * ⚠️ R59 修正（2026-11-11）· 上一版推到 1.0 是**错的**：
     *   R53 判定「curl=1.0 不生效」不成立。实测链路：
     *   `charHandOf()` 里 ring/pinky 的 `jt` 是**空数组** `[]`（truthy 但
     *   `jt[i]` 是 undefined）→ `applyFingers` 走 `st.curl` 分支 → curl 100% 生效。
     *   真正的病灶是**卷过头**：curl=1.0 时指尖 pal=0.0042 m，比 DIP 关节
     *   (0.0118) 还更靠掌背 → 指尖穿出掌肉，视觉上正是那个「钩子」。
     *
     *   curl 扫描（0.40→1.00，步长 0.05，判据 = 指尖不得越过 DIP 折返点）：
     *     ring  0.85 → tip 0.0223 / dip 0.0204（贴掌未穿）；0.90 起穿透
     *     pinky 0.85 → tip 0.0151 / dip 0.0145（同上）；0.90 起穿透
     *   ⇒ ring/pinky 取 **0.85**（收得最拢又不戳穿），thumb 取 0.85（压在指侧）。 */
    /* R61（2026-11-11）· 让 V 的两指真正伸直。
     *
     * 现象：卡里 index curl=0.085 看着很小，但**不生效** —— `charHandOf()` 给
     * index/middle 现算了 `jt = [0.092, 0.126, 0.078]`（relax 档 20:32.5:15 按
     * curl/0.22 缩放），`applyFingers` 优先吃 jt，于是三节累计还弯着约 26°。
     * 而 `applyCardHandFix` 只清「curl 配置里出现过的手指」的 jt，
     * 这两指原先只配了 spread → jt 没被清 → curl 想改也进不去。
     *
     * ⇒ 把 index/middle 也列进 curl（值 0.02）：jt 被清空后回落 curl，
     *   tierTriple 按 0.02/0.22 缩放 → 三节约 1.8° / 3.0° / 1.4°，肉眼上是笔直的。
     *   取 0.02 而不是 0，是留一点自然微屈（绝对 0 会像假手指）。
     *   spread 不动（仍在上面那段，决定 V 的张开角）。 */
    curl: {
      l: { thumb: 0.85, index: 0.02, middle: 0.02, ring: 0.85, pinky: 0.85 },
      r: { thumb: 0.85, index: 0.02, middle: 0.02, ring: 0.85, pinky: 0.85 },
    },
  },
  /* R71（2026-11-11）· 全库体检查出的**唯一一处手指穿透**。
   * 实测（R63 探针，132 卡/233 卡全扫）：两只手 10 根手指里 8 根 curl ≥ 0.92
   * （index 0.98 / middle 1.00 / ring 0.98 / pinky 0.92），按 `tipPal < dipPal`
   * 判据 6 根越过了 DIP 折返点 —— 指尖穿进掌肉里。
   * 这张卡照片是「双手过头交扣」，手指本该半屈互握，不是攥拳。
   * 取 0.85 与「下巴下比双V」同一套扫描结论（0.85 贴掌不穿，0.90 起穿透）。 */
  "仰卧・挺背后仰・双臂过头": {
    curl: {
      l: { thumb: 0.72, index: 0.85, middle: 0.85, ring: 0.85, pinky: 0.85 },
      r: { thumb: 0.72, index: 0.85, middle: 0.85, ring: 0.85, pinky: 0.85 },
    },
  },
  /* R72（2026-11-11）· 「手该握住东西，手指却全直」。
   * 全库 233 卡按姿势语义扫手指 curl：
   *   curl 异常低（四指均值 < 0.45）的合同式卡共 8 条，去掉「抚摸颈侧」那张
   *   （照片里手指本来就是半张开的，#33）后剩 4 张，都是**握踝**：
   *     #8  站立・单腿抬至肩高握踝   L 均值 0.03（几乎全直）
   *     #112 坐姿・单腿高抬・手握脚踝 L 0.09 / R 0.25
   *     #127 握脚踝・单膝立起       R 0.07
   *     #208 侧卧・上腿高抬握踝      L/R 0.25
   * 照片里这四张的手指都是**弯曲包住脚踝**（能看到绕到踝后的指节）。
   * 统一取 0.80：比「贴掌」的 0.85 略松一点，是"扣住"而不是"攥死"；
   * 0.90 起会越过 DIP 折返点穿透（同「下巴下比双V」的扫描结论）。
   * 这四张卡的 key 有两张是 id（full_s_P008 / full_single_P014）、
   * 两张是卡名，与 POSE_FIX 同一套查找规则。 */
  "full_s_P008": {
    curl: {
      l: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
      r: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
    },
  },
  "full_s_P021": {
    curl: {
      l: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
      r: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
    },
  },
  "full_single_P014": {
    curl: {
      l: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
      r: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
    },
  },
  "侧卧・上腿高抬握踝": {
    curl: {
      l: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
      r: { thumb: 0.72, index: 0.80, middle: 0.80, ring: 0.80, pinky: 0.80 },
    },
  },
  /* ══════ 2026-11-11 · 第17轮：五张半身手势卡的逐指手型 ══════
   *
   * 数据来源：j3dHands 的 21 点 3D 真值 → 每指 MCP/PIP/DIP 相对屈曲角 ÷ 该节上限。
   * 这是**观测值**，不是按档位拍的；所以「食指伸直 + 其余四指弯曲」这种
   * 一个 curl 标量表达不了的手势（P010 嘘 / P018 取景框）才做得出来。
   *
   * spread 是本轮唯一手工项：合十要内收（0.10~0.15）、猫爪要张开（0.90~0.95）。
   *   applyFingers 里 spread→角度是 (spread−0.5)×2×SPREAD_MAX，没有再 clamp，
   *   所以 <0 或 >1 都合法 —— 这是绕开「SPREAD_MAX 只有 12~16°、骨骼静止位却分开
   *   30~40°」的唯一办法，不用改公共代码。
   *
   * 实测效果（相对改前）：P010 已复现「食指抵唇」；P015 双手并拢更自然；
   *   P016 从「单手翻张」变成双手合拢（但仍未真正贴合）；P008/P018 改善有限。
   *
   * 回滚：删掉这五条即恢复。备份 `app.mjs.bak-wp17-20261111`。 */
  /* 第18轮 · P008：三节 ← j3d 3D 真值（MCP/PIP/DIP 相对屈曲 ÷ FINGERS.max）*/
  "upper80v2_P008": {
    spread: {
      l: { thumb: 0.35, index: 0.03, middle: 0.03, ring: 0.03, pinky: 0.04 },
      r: { thumb: 0.35, index: 0.03, middle: 0.03, ring: 0.03, pinky: 0.04 },
    },
    jt: {
      l: {
        thumb: [0.35, 0.5, 0.45],
        index: [0.95, 1, 0.85],
        middle: [0.95, 1, 0.85],
        ring: [0.95, 1, 0.85],
        pinky: [0.95, 1, 0.85],
      },
      r: {
        thumb: [0.35, 0.5, 0.45],
        index: [0.95, 1, 0.85],
        middle: [0.95, 1, 0.85],
        ring: [0.95, 1, 0.85],
        pinky: [0.95, 1, 0.85],
      },
    },
  },
  /* 第18轮 · P018：三节 ← j3d 3D 真值（MCP/PIP/DIP 相对屈曲 ÷ FINGERS.max）*/
  "upper80v2_P018": {
    spread: {
      l: { thumb: 0.95, index: 0.02, middle: 0.04, ring: 0.04, pinky: 0.05 },
      r: { thumb: 0.95, index: 0.02, middle: 0.04, ring: 0.04, pinky: 0.05 },
    },
    jt: {
      l: {
        thumb: [0.1, 0.1, 0.08],
        index: [0.03, 0.02, 0.02],
        middle: [0.95, 1, 0.8],
        ring: [0.96, 1, 0.82],
        pinky: [0.96, 0.98, 0.8],
      },
      r: {
        thumb: [0.1, 0.1, 0.08],
        index: [0.03, 0.02, 0.02],
        middle: [0.95, 1, 0.8],
        ring: [0.96, 1, 0.82],
        pinky: [0.96, 0.98, 0.8],
      },
    },
  },
  /* 第17轮 · P010：三节 ← j3d 3D 真值（MCP/PIP/DIP 相对屈曲 ÷ FINGERS.max）*/
  "upper80v2_P010": {
    spread: {
      l: { thumb: 0.5, index: 0.1, middle: 0.12, ring: 0.12, pinky: 0.14 },
      r: { thumb: 0.55, index: 0.05, middle: 0.1, ring: 0.1, pinky: 0.1 },
    },
    jt: {
      l: {
        thumb: [0.35, 0.4, 0.34],
        index: [0.35, 0.45, 0.3],
        middle: [0.4, 0.5, 0.34],
        ring: [0.42, 0.52, 0.36],
        pinky: [0.44, 0.5, 0.34],
      },
      r: {
        thumb: [0.5, 0.6, 0.51],
        index: [0.06, 0.03, 0.02],
        /* 第56轮（2026-11-13 · GPT 第56轮 WP1 批准值）：满握 → 半蜷。
         * 原值 0.95~1.0 是「握拳」，中指/无名指/小指挤成一整块，在下巴前形成肉团，
         * 正是用户说的「指头挡住嘴巴」的主要体积来源。
         * 0.65/0.75 让三指半蜷贴掌、能分别辨认，又不会像 0.55 那样把指尖甩出掌缘变钩子。 */
        middle: [0.65, 0.75, 0.65],
        ring: [0.65, 0.75, 0.65],
        pinky: [0.6, 0.7, 0.6],
      },
    },
  },
  /* 第17轮 · P015：三节 ← j3d 3D 真值（MCP/PIP/DIP 相对屈曲 ÷ FINGERS.max）*/
  "upper80v2_P015": {
    spread: {
      l: { thumb: 0.35, index: 0.02, middle: 0.02, ring: 0.02, pinky: 0.03 },
      r: { thumb: 0.35, index: 0.02, middle: 0.02, ring: 0.02, pinky: 0.03 },
    },
    jt: {
      l: {
        thumb: [0.35, 0.5, 0.45],
        index: [0.95, 1, 0.85],
        middle: [0.95, 1, 0.85],
        ring: [0.95, 1, 0.85],
        pinky: [0.95, 1, 0.85],
      },
      r: {
        thumb: [0.35, 0.5, 0.45],
        index: [0.95, 1, 0.85],
        middle: [0.95, 1, 0.85],
        ring: [0.95, 1, 0.85],
        pinky: [0.95, 1, 0.85],
      },
    },
  },
  /* 第17轮 · P016：三节 ← j3d 3D 真值（MCP/PIP/DIP 相对屈曲 ÷ FINGERS.max）*/
  "upper80v2_P016": {
    spread: {
      l: { thumb: 0.06, index: 0.02, middle: 0.02, ring: 0.02, pinky: 0.02 },
      r: { thumb: 0.06, index: 0.02, middle: 0.02, ring: 0.02, pinky: 0.02 },
    },
    jt: {
      l: {
        thumb: [0.15, 0.15, 0.1],
        index: [0.1, 0.1, 0.06],
        middle: [0.1, 0.1, 0.06],
        ring: [0.1, 0.1, 0.06],
        pinky: [0.1, 0.1, 0.06],
      },
      r: {
        thumb: [0.15, 0.15, 0.1],
        index: [0.1, 0.1, 0.06],
        middle: [0.1, 0.1, 0.06],
        ring: [0.1, 0.1, 0.06],
        pinky: [0.1, 0.1, 0.06],
      },
    },
  },
};

function applyCardHandFix(c, cardId) {
  if (!c) return;
  /* 先清掉上一张卡留下的覆盖记录（切卡必须无残留） */
  c.handFix = null;
  if (!c.hand || !cardId) return;
  const cfg = HAND_FIX[cardId];
  if (!cfg || (!cfg.spread && !cfg.curl && !cfg.jt)) return;
  const rec = { card: cardId, sides: {}, curl: {} };
  for (const side of ["l", "r"]) {
    const hs = c.hand[side];
    if (!hs) continue;
    /* ── spread 覆盖（HAND-FIX-01 原逻辑） ── */
    const over = cfg.spread && cfg.spread[side];
    if (over) {
      rec.sides[side] = {};
      for (const fid of Object.keys(over)) {
        if (!hs[fid]) continue;
        /* 记下原值与写入值 —— 保存时只有「当前值仍等于写入值」才还原，
           用户自己改过的话保留用户的值（GPT 第4轮 Q4：不要影响主动编辑） */
        rec.sides[side][fid] = { orig: Number(hs[fid].spread), applied: over[fid] };
        hs[fid].spread = over[fid];
      }
    }
    /* ── curl 覆盖（R53 新增） ── */
    const cu = cfg.curl && cfg.curl[side];
    if (cu) {
      rec.curl[side] = {};
      for (const fid of Object.keys(cu)) {
        if (!hs[fid]) continue;
        rec.curl[side][fid] = { orig: Number(hs[fid].curl), applied: cu[fid] };
        hs[fid].curl = cu[fid];
        /* jt 若来自逐关节观测（joints）就固定了，改 curl 不生效 —— 这种情况不动 jt，
           让 handForSave 之外的路径保持原样；tier 现算的卡清掉 jt 让 curl 说了算 */
        if (!hs[fid].joints) hs[fid].jt = null;
      }
    }
    /* ── jt 覆盖（2026-11-11 第17轮）· 逐指三节归一化屈曲，优先级最高 ──
     * 为什么需要这条通道：curl 是整手一个标量，再做三节分配；而「食指伸直 + 其余
     * 四指弯曲」这种手势根本没法和一个标量对齐（P010 嘘、P018 取景框都是这类）。
     * 三节都来自 j3d 3D 真值（MCP/PIP/DIP 相对屈曲 / FINGERS[*].max），
     * 是**观测值**不是猜的。写完把 curl 归零：applyFingers 里 jt 优先于 curl，
     * 但留着旧 curl 会让 handJt() 显示成两套数，容易误判。 */
    const jtp = cfg.jt && cfg.jt[side];
    if (jtp) {
      rec.jt = rec.jt || {};
      rec.jt[side] = {};
      for (const fid of Object.keys(jtp)) {
        if (!hs[fid] || !Array.isArray(jtp[fid])) continue;
        rec.jt[side][fid] = {
          orig: Array.isArray(hs[fid].jt) ? hs[fid].jt.slice() : null,
          applied: jtp[fid].slice(),
        };
        hs[fid].jt = jtp[fid].slice();
        hs[fid].curl = 0;
      }
    }
  }
  c.handFix = rec;
}

/** 落盘前的 hand 快照：把「卡片级覆盖」还原成卡片原值，保证渲染层修正永不写进 JSON
 *  （GPT 第4轮 Q4 裁定：渲染层覆盖字段不落盘，三层数据分离） */
function handForSave(c) {
  const h = c && c.hand;
  if (!h) return handForCard(h);
  const rec = c.handFix;
  if (!rec) return handForCard(h);
  const clone = {};
  for (const side of ["l", "r"]) {
    const hs = h[side];
    if (!hs) { clone[side] = hs; continue; }
    const over = rec.sides && rec.sides[side];
    const cov = rec.curl && rec.curl[side];
    const cjt = rec.jt && rec.jt[side];
    if (!over && !cov && !cjt) { clone[side] = hs; continue; }
    const one = { ...hs };
    for (const fid of Object.keys(over || {})) {
      if (!hs[fid]) continue;
      const { orig, applied } = over[fid];
      /* 当前值仍等于覆盖值 → 用户没动过 → 还原成卡片原值
         当前值已变 → 用户主动改过 → 保留用户的值 */
      if (Math.abs(Number(hs[fid].spread) - Number(applied)) < 1e-9) {
        one[fid] = { ...hs[fid], spread: orig };
      }
    }
    /* R53：curl 覆盖同样还原（与 spread 各自判断，互不干扰） */
    for (const fid of Object.keys(cov || {})) {
      if (!hs[fid]) continue;
      const { orig, applied } = cov[fid];
      if (Math.abs(Number(hs[fid].curl) - Number(applied)) < 1e-9) {
        one[fid] = { ...(one[fid] || hs[fid]), curl: orig };
      }
    }
    /* 第17轮：jt 覆盖还原（与上面两项各自独立判断） */
    for (const fid of Object.keys(cjt || {})) {
      if (!hs[fid]) continue;
      const { orig, applied } = cjt[fid];
      const now = hs[fid].jt;
      const same = Array.isArray(now) && now.length === applied.length
        && now.every((v, i) => Math.abs(Number(v) - Number(applied[i])) < 1e-9);
      if (same) one[fid] = { ...(one[fid] || hs[fid]), jt: orig };
    }
    clone[side] = one;
  }
  return handForCard(clone);
}

/* ══════════ POSE-FIX-01：卡片级姿态修正（GPT 第 13 轮 PASS / 第 14 轮执行令） ══════════
 *
 *  目标卡「下巴下比双V」基线 rPro=-23 会把右手翻成「OK 环 + 三指摊开 + 掌心朝观众」，
 *  与左手的「V + 手背朝观众」不一致（用户报「两个手是反的」）。
 *  B2 = rPro 13.59711361862719 是八腕 DOF 联合重解 + 独立网格表面法向验证后的唯一主候选。
 *
 *  ⚠️ 与 HAND_FIX（手型）/ SKIN_FIX（蒙皮）**三表完全独立**，不合并、不互相覆盖。
 *  ⚠️ 只覆盖表中列出的字段；其余 7 个腕 DOF、全部手指数据、身体姿态一律原值。
 *  ⚠️ 渲染层覆盖**永不落盘**：保存走 poseForSave() 还原；不修改 gallery_poses.mjs。
 *  ⚠️ 表里没有的卡一律 null，行为与改动前逐字节一致（其他 232 张卡零变化）。
 */
const POSE_FIX = {
  /* ===== 第63轮批量掌向修正（2026-11-15）=====
     判据：`palmN`（骨骼 cross）= 掌心法向，+palmN = 掌心侧（拇指根偏移 + PIP 凸向两条独立验证）。
     用户判据原文：「手指弯曲的那一面是手心」。
     做法：每只手 8 DOF 高斯-牛顿，目标 palmToCam→180°（手背朝镜头），约束腕角
       WrB ±80 / WrT ±120 / WrY ±32（解剖学量级）+ 指尖像素位移 ≤70px。
     逐张目检后只写入「掌向已对且手部无畸形」的 18 张；其余需逐张精修（见 r414 报告）。
     回滚：删掉本区块所有条目即恢复。 */
  "upper80v2_P001": { lShA: -47.2, lShF: 34.46, lShT: -26.24, lElb: 132.68, lWrB: 67.56, lWrT: 113.91, lWrY: 17.45, lPro: 52.65, rShA: -39.87, rShF: 31.34, rShT: -23.56, rElb: 130.3, rWrB: -79.89, rWrT: -109.94, rWrY: 31.86, rPro: -119.99 },
  "upper80v2_P021": { lShA: -85.12, lShF: -31.49, lShT: -82.08, lElb: 66.61, lWrB: -68.45, lWrT: -93.55, lWrY: 5.26, lPro: -40.73,
    /* 第65轮（2026-11-15）：敬礼的**右手**第63轮漏修（只写了左手），实测手背朝镜头度 0.22（掌心朝镜头）。
     * 生产 `orientHand` 扫描解，腕角接近中立（WrB 0 / WrT −6 / WrY 7.5），掌向 0.22 → **0.994**。 */
    rWrB: 0, rWrT: -6, rWrY: 7.5, rPro: -88 },
  "upper80v2_P024": { lShA: -68.79, lShF: 15.08, lShT: -14.65, lElb: 137.68, lWrB: 67.07, lWrT: -26.52, lWrY: 11.86, lPro: 66.95, rShA: -90, rShF: 60.38, rShT: 28.91, rElb: 145.86, rWrB: -10.19, rWrT: -70.53, rWrY: -0.26, rPro: -34.59 },
  "upper80v2_P046": { rShA: -53.67, rShF: 57.61, rShT: -32.14, rElb: 119.25, rWrB: -44.95, rWrT: 74.02, rWrY: -22.04, rPro: -112.3,
    /* 第65轮：绕腰的**左手**第63轮漏修，手背朝镜头度 −0.848（掌心正对镜头）。
     * orientHand 扫描解 → **0.998**，腕角 WrB −4.5 / WrT −25.5 / WrY 7.5。 */
    lWrB: -4.5, lWrT: -25.5, lWrY: 7.5, lPro: -38 },
  "upper80v2_P047": { rShA: -73.65, rShF: -1.5, rShT: -5.57, rElb: 127.33, rWrB: 75.17, rWrT: 15.39, rWrY: 21.68, rPro: 107.04 },
  "upper80v2_P050": { lShA: 18.94, lShF: 110.08, lShT: -31.49, lElb: 105.11, lWrB: -58.82, lWrT: -113.14, lWrY: 4.25, lPro: -117.69, rShA: 24.04, rShF: 110.77, rShT: -50.55, rElb: 112.79, rWrB: -71.65, rWrT: -56.96, rWrY: 19.94, rPro: -78.11 },
  "upper80v2_P051": { lShA: -69.67, lShF: 32.03, lShT: -19.15, lElb: 121.56, lWrB: 80, lWrT: -9.31, lWrY: 3.9, lPro: 101.98, rShA: -49.57, rShF: 24.29, rShT: -23.27, rElb: 124.21, rWrB: 73.11, rWrT: -114.1, rWrY: 5.92, rPro: 105.18 },
  "upper80v2_P054": { rShA: -62.72, rShF: 19.45, rShT: -33.45, rElb: 146.23, rWrB: -22.52, rWrT: -18.81, rWrY: -21.56, rPro: -19.89 },
  "upper80v2_P055": { rShA: -45.9, rShF: 42.82, rShT: -16.29, rElb: 124.49, rWrB: 65.2, rWrT: -113.23, rWrY: 1.88, rPro: 98.33,
    /* 第65轮：抚发的**左手**漏修，手背朝镜头度 −0.173 → orientHand 扫描解 **0.949**。
     * 腕角撞到 WrY 145（拧到底），画面是「手指搭在头顶」——方向对、形态偏紧，已在报告里登记。 */
    lWrB: -27.5, lWrT: 108, lWrY: 145, lPro: -17 },
  "upper80v2_P056": { lShA: -86.68, lShF: 36, lShT: 8.6, lElb: 117.07, lWrB: 60.58, lWrT: -29.53, lWrY: 17.52, lPro: 25.06, rShA: -90, rShF: 38.88, rShT: 12.82, rElb: 107.56, rWrB: 74.01, rWrT: 14.14, rWrY: 29.4, rPro: 61.64 },
  "upper80v2_P060": { lShA: -74.85, lShF: 8.1, lShT: -26.05, lElb: 118.64, lWrB: 80, lWrT: 130, lWrY: 32, lPro: 105, rShA: -63.87, rShF: 61.62, rShT: -22.25, rElb: 133.09, rWrB: -66.09, rWrT: 116.55, rWrY: -1.04, rPro: 15.59 },
  "upper80v2_P061": { lShA: -87.25, lShF: 28.93, lShT: -14.68, lElb: 123.74, lWrB: 79.62, lWrT: -3.14, lWrY: -0.06, lPro: 89.7, rShA: -85.35, rShF: 22.87, rShT: -6.52, rElb: 131.41, rWrB: 77.33, rWrT: 13.52, rWrY: 24.07, rPro: 106.62 },
  "upper80v2_P062": { lShA: -76.45, lShF: -1.71, lShT: -55.37, lElb: 98.65, lWrB: -71.09, lWrT: -26.69, lWrY: 14.96, lPro: 3.51,
    /* 第65轮：抚腹的**右手**漏修，手背朝镜头度 −0.997（掌心正对镜头，最严重）。
     * orientHand 解析解 solve，掌向误差 **0.3°**、腕折角门控 bendDot 0.95，掌向 → **1.000**。 */
    rWrB: -34.88, rWrT: 4.42, rWrY: 14.34, rPro: 0 },
  "upper80v2_P070": { lShA: -71.79, lShF: 28.34, lShT: -18.93, lElb: 127.55, lWrB: 78.21, lWrT: -8.15, lWrY: 2.72, lPro: 97.97, rShA: -71.71, rShF: 62.31, rShT: -17.21, rElb: 134.99, rWrB: -63.08, rWrT: 112.51, rWrY: -11.44, rPro: 18.33 },
  "upper80v2_P072": {
    /* 第66轮（2026-11-15）· 贴胸位置修复。用户原话：「手离胸部还很远，这个不对，手就没有摸到胸」。
     *
     * 病灶（`r480_hand_contact.mjs`，掌心点→**躯干顶点**最近距离；早先一版把前臂顶点当成
     * "身体"误得 29–43mm，排除前臂后真实值）：左手 **94mm**、右手 **84mm**，
     * 方向是「往前飘 75mm + 偏低 50mm」——两只手悬在腹前，身前完全是空的。
     * 原因：第 63/65 轮只解掌向，位置从未被约束过。
     *
     * 解法：目标点 = 乳房下缘表面 +15mm（手掌半厚），x **±0.05**、y **1.09~1.10**、z **0.23**。
     *  · 左手：**腕角保持原值**（110/−150/−104.6，本卡自带的腕姿态，原状手指朝下、画面正常），
     *    只解肩 3 轴 + 肘（4 DOF GN）。位置误差 **0mm**、掌向 **0.957**、指尖朝内下。
     *  · 右手：8 DOF GN（肩肘腕+旋前）。位置 **10mm**、掌向 **0.93**、指尖朝下前。
     *  ⚠️ 勿把左手腕角 clamp 进 ±80：一 clamp 求解器就把手臂抬到 ShA−121 并让**指尖朝上翻**，
     *     用户一眼看出"手反了"。本卡原始腕角本就超标注限位，但渲染正常。
     *  ⚠️ 目标 x 别放到 ±0.088：那样前臂从外侧横伸、指尖又朝上；±0.05 才是照片的姿态。 */
    lShA: -79.33, lShF: 0.95, lShT: -44.99, lElb: 114.15, lWrB: 110, lWrT: -150, lWrY: -104.55, lPro: 63,
    rShA: -41.8, rShF: 19.55, rShT: -64.55, rElb: 129.62, rWrB: -22.37, rWrT: -65.49, rWrY: -31.29, rPro: 63.93 },
  "upper80v2_P077": { lShA: 70.74, lShF: 120.88, lShT: -38.45, lElb: 97.16, lWrB: -73.03, lWrT: 130, lWrY: -32, lPro: 60 },
  "upper80v2_P078": { lShA: -80.77, lShF: -2.85, lShT: -34.9, lElb: 107.28, lWrB: -80, lWrT: 10.09, lWrY: -31.01, lPro: 59.15, rShA: -70.26, rShF: 12.52, rShT: -42.81, rElb: 133.24, rWrB: 61.54, rWrT: -112.97, rWrY: -0.55, rPro: 104.36 },
  "upper80v2_P079": { lShA: -65.26, lShF: -9.01, lShT: -79.89, lElb: 82.65, lWrB: -72.98, lWrT: -74.3, lWrY: 5.23, lPro: -22.37, rShA: -67.58, rShF: 17.01, rShT: -25.89, rElb: 133.7, rWrB: 72.35, rWrT: 51.71, rWrY: 24.23, rPro: 101.07 },
  /* R45-WP1（2026-11-10 · GPT 第 R45 号裁定 Q1 批准）：腕角反解，让**双掌朝观众**。
   *
   * 病灶：卡片姿态链里照片掌向从未生效（`handPose.dir` 恒 null，见 pose_fit3d.mjs
   * 的 palmOk / palmFromGeom 门控），手只按几何推断摆 → 这张卡两只手**都是手背朝观众**，
   * 而参考照片（`input/_buchi_l2r/photo/下巴下比双V_正面.jpg`）是**双掌朝观众**
   * （拇指压在弯起的无名指/小指前面）。
   * 上一版 B2 只把右手也翻成手背，等于把「一正一反」改成「双侧同反」，用户看到的仍然反。
   *
   * 反解方式：产品自带 `contact.orientHand(st, key, null, {palmN: 指向相机, fingerN: 现手指方向})`，
   * 由产品 solveWrist（含小臂旋前）解腕角；腕点不移动 → 手掌位置、构图、手指一律不变。
   * 实测 palmFacing：左 −0.476 → +0.970，右 −0.266 → +0.874（>0 = 掌心朝镜头）。
   * 掌侧染色渲染：修复前朝镜头一面全蓝（背侧），修复后全红（掌侧）。
   *
   * ⚠️ 一键回滚：删掉下面 6 个腕键（或整表复原）即回到 B2 状态；
   *    文件备份 `app.mjs.bak-palm-20261110`（sha256 c1ed3096…）。 */
  "下巴下比双V": {
    /* R59 前的前臂旋前值（13.597）已在 R72 求解中一并优化到 18.097，见下方 */
    /* R59（2026-11-11）· 腕折角修正。上面 R45 那组值把掌向修对了，但代价是
     * **手骨轴与前臂轴断开**：实测左 44.6° / 右 33°（前臂轴 X 分量 −0.291 vs
     * 手骨轴 +0.462，方向直接反了），渲染上就是手腕处一个硬折角。
     *
     * 只解 4 个腕参数（肩肘一律不动，上一轮证明动肩会把胳膊摆成横伸 + 身前交叉）：
     *   目标 = 折角最小 + 掌向不降；带 ±70° 边界 + 上臂必须朝下。
     * 实测：左折角 44.6°→**14.8°**、掌向 0.813→**0.871**；
     *       右折角 33°→**12°**、掌向 0.974→0.957（略降仍远高于合格线 0.85）。
     * cost=0（双目标同时满足）。腕点位移 0，手指骨不动。
     * 仅改 lWrB / lWrT / rWrB 三个值，其余保持 R45 结果。 */
    lWrB: 7.25,
    /* R74（2026-11-11 03:15 GPT 裁定 Q2 批准）：−179.35 → **−150**。
     *
     * 病灶：R77 求解器没有 DOF 边界约束，把这个值解到滑条范围（±150）之外
     * 29.35°，A1 因此判越界。
     *
     * 实测（`r84-dualv-render.mjs` 四状态渲染对照）：钳回 −150 后
     * 左手掌 `palmN.z` 0.8945 → **0.9995**（更朝向镜头）、腕点位移 **0.000mm**、
     * V 形无损、手位不动。即「越界被修正」与「掌向被改善」是同向的。
     * 注意：这只证明掌向与手位没坏，**不代表整个人体姿态已通过验收**。 */
    lWrT: -150,
    lWrY: -0.27,
    /* R74：−142.02 → **−110**（同上，越界 32.02° → 0°）。
     * 实测钳回后右手掌 `palmN.z` 0.9421 → **0.971**，腕点位移 0.000mm。 */
    rWrB: -110,
    rWrT: 73.54,
    rWrY: -132.82,
    /* R72（2026-11-11 02:38 GPT 执行令 B 项）· 肩部外展 + 前臂回退。
     *
     * 病灶：两只上臂贴在躯干上（upOut 仅 0.145 / 0.122），前臂向镜头探 0.207 / 0.224 m，
     * 渲染上像「端着东西」，不像照片里自然抬起的舒展曲线。
     *
     * 前两轮（R57/R58）失败的根因：cost 里腕位置权重不足、外层臂展项占主导，
     * 求解器把 lShA 推到 −149°（两臂横伸），或外展到 0.73 后前臂内穿胸。
     * 本轮把**腕位置设为硬约束（权重 ×8）**，目标点 = 原腕位沿身体前向回退 3 cm，
     * 再叠掌法向 + 手指根方向双约束（否则求解器会绕掌法向把手拧一圈）。
     *
     * 实测：外展 0.145→**0.286** / 0.122→**0.248**（翻倍，肘离开躯干）；
     *       腕前伸 0.207→0.197 / 0.224→0.216（回退 1→0.8 cm，受臂长约束到此为止）；
     *       掌向 0.871→0.871 / 0.957→**0.959**（不掉）；
     *       腕折角 14.79→17.03 / 12.02→**11.6**（仍远优于修前的 44.6/33）；
     *       腕点位移 0.024 / 0.027 m。
     * 只改本卡两条，不动 SPREAD_MAX、不动全局权重。 */
    lShA: -77.686,
    lShF: 49.187,
    lShT: -37.379,
    rShA: -78.911,
    rShT: -26.799,
    rPro: 18.097,
  },
  /* R51（2026-11-11 · 续 R45-WP2）：本卡**左手**掌向与参考照片相反，只反解左手腕角。
   *
   * 证据：参考照片 `站立・踮脚双臂V字_正面.jpg` 双臂张开成 V、**两手掌心都朝前**；
   * 实测本卡 palmFacing 左 −0.966 / 右 +0.793 → 左手手背朝观众（右手正确）。
   * 掌侧染色：修复前左手整片蓝（背侧朝观众），修复后整片红（掌侧朝观众）。
   *
   * ⚠️ key 必须是**卡的 id**：`applyCardPoseFix(c, p.id || p.n)`，本卡 id 是
   *    `full_single_P030`（不是卡名）。写卡名会静默失效 —— 233 张里 54 张的 id
   *    是 `full_single_P###` / `upper80v2_P###` 这类，只有 82 张 id 恰好等于卡名。
   *
   * 只改 3 个腕角，`lPro` 本卡 pose 里不存在故不写；实测腕点位移 0.000000 m、
   * 30 根手指骨局部四元数最大变化 0.000000 —— 手掌位置、构图上、手指弯曲全不变。
   * 回滚：删掉本条目即恢复。 */
  "full_single_P030": {
    lWrB: 83.5307,
    lWrT: 62.7392,
    lWrY: -66.3886,
  },
  /* ⚠️ 2026-11-11 第16轮 WP6 已删除三条 R90 掌向覆盖（GPT WP10 有限授权）：
     `upper80v2_P016` / `upper80v2_P010` / `upper80v2_P015`。
     依据：三张卡「唯一变量 = 腕角覆盖」A/B 对照，还原裸卡后画面明显更好 ——
       P016 rWrY=-145 撞上限导致双臂在身前交叉成 X；
       P010 rPro 28 vs 裸卡 -72（差 100°，食指从戳胸口变回抵唇）；
       P015 lPro=-173.5（接近整只翻转）+ rPro 36 vs -64。
     还原后用 `wp46` 校验：pose 与卡片原值 maxDelta = 0.000000。
     回滚：从同目录 `app.mjs.bak-wp10-20261111` 恢复这三条。 */
  /* R90（2026-11-11）· 掌向反手修正 —— 脸侧手指比心（#49）
     脸侧手指比心：照片手背朝外，人偶掌心朝镜头。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：r cos=0.948 z 0.70→-0.94；l cos=0.901 z 0.17→0.12；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     未解决：本条目只改掌向，不处理手位/肩部；cos<0.95 者为部分改善。
     回滚：删掉本条目即恢复。 */
  "upper80v2_P003": {
    rPro: -107.5,
    rWrB: -9.72,
    rWrT: 31.18,
    rWrY: -78.33,
    lPro: -10,
    lWrB: -109.3,
    lWrT: 12.87,
    lWrY: 113.76,
  },
  /* R90（2026-11-11）· 掌向反手修正 —— 握拳贴脸（#50）
     握拳贴脸：照片拳背朝外。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：l cos=0.971 z 0.44→-0.68；r cos=0.984 z 0.70→-0.67；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     未解决：本条目只改掌向，不处理手位/肩部；cos<0.95 者为部分改善。
     回滚：删掉本条目即恢复。 */
  "upper80v2_P006": {
    lPro: -149,
    lWrB: -85.96,
    lWrT: 60.12,
    lWrY: 117.5,
    rPro: -167.5,
    rWrB: -62.35,
    rWrT: -48.39,
    rWrY: 105,
  },
  /* R90（2026-11-11）· 掌向反手修正 —— 咆哮手势（嗷呜）（#52）
     咆哮手势：照片掌心正朝镜头，人偶手背朝镜头。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：l cos=0.995 z -0.59→0.99；r cos=0.992 z -0.33→0.99；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     未解决：本条目只改掌向，不处理手位/肩部；cos<0.95 者为部分改善。
     回滚：删掉本条目即恢复。 */
  "upper80v2_P009": {
    lPro: -132.5,
    lWrB: 23,
    lWrT: 147,
    lWrY: -22,
    rPro: -22.5,
    rWrB: -107.02,
    rWrT: -106.43,
    rWrY: 144.76,
  },
  /* R90（2026-11-11）· 掌向反手修正 —— 歪头＋手遮单眼（眨眼风）（#54）
     歪头遮单眼：遮眼手正确，叉腰手掌心朝外。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：l cos=0.874 z 0.45→0.01；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     未解决：本条目只改掌向，不处理手位/肩部；cos<0.95 者为部分改善。
     回滚：删掉本条目即恢复。 */
  /* 第61轮（2026-11-15）· 用户第 4 次反馈「手是反的」—— R90 判「遮眼手正确」是错的
   * 判据（三条都要，缺一条就会误判）：
   *   ① 掌侧染色 r388（红=掌心侧，蓝=手背侧）：手背朝镜头是对的，但掌面是「摊平」的
   *      —— n=(0.19,0.72,-0.67)，y 分量 0.72 说明掌心朝上，像端盘子；照片是掌面竖直。
   *   ② 手-前臂画面内夹角：旧值 hAng−armAng = 1.2°，手顺着前臂长出来；
   *      照片实测 32°（手从腕部横着拐出去）。旧值是「WrY 119° 又被 WrT −74° 拧回来」，
   *      网格在腕部拧成麻花、手却仍共线 —— 这就是用户看到的「反」。
   *      旁证：旧腕角 WrB −107 / WrY 119 / WrT −74 全部远超人体（背屈≈70、尺偏≈30）。
   *   ③ 指尖像素：旧 (360,286) 停在额头上方，照片是横在眼睛前面 → 目标 (430,292)。
   * 解法：8 变量（rShF/rShT/rElb/rWrB/rWrT/rWrY/rPro + 固定 rShA）高斯-牛顿，
   *   残差 = 掌向对齐 + 指尖像素 + 腕点像素 + 手-前臂拐角 + 指尖深度(脸前 3–60mm)。
   *   脸面 z 用「2D 最近 head 顶点」，不能再用 6px 窗口取最大值（指尖一动就跳成 −9）。
   * 第62轮（2026-11-15 第2次返工）· 用户仍说「手是反的」—— 我一直在量错点
   *   前面所有轮次都用「腕 → 中指 MCP(9 点)」当手的长轴（hAng +9°「朝右」），
   *   但画面上「手指朝哪」是由 MCP → TIP 决定的：手指一弯，两者差 40–50°。
   *   实测旧值：hAng +9.2°（看着朝右），index MCP→TIP 却是 **+30.7°**（朝右下/下），
   *   而照片 r054 是 **−20°**（食指朝右上搭眉骨）。相差 50° —— 这才是「反」。
   *   本轮把「食指/中指 TIP 像素 + MCP→TIP 角度」写进残差，8 变量重解。
   * 实测（生产值）：掌向偏差 30.6°→**5.2°**（n=(0.04,−0.07,−0.997) 手背正对镜头）；
   *   食指 TIP (434,270)、中指 TIP (449,293)（眉骨/内眼角）；index 角 −1.3°；
   *   腕 WrB 19.5 / WrT 24 / WrY −14 / Pro 43，全部人体范围。
   * 回滚：删掉右手 8 行即恢复 R90 状态；
   *   或 `cp app.mjs.bak-r384-20261115124352 app.mjs`（R90 状态）
   *      `cp app.mjs.bak-r396-20261115130034 app.mjs`（第61轮状态）。 */
  "upper80v2_P011": {
    lPro: -15,
    lWrB: -97.03,
    lWrT: 16.04,
    lWrY: 94.78,
    rShA: -24.5, rShF: 62, rShT: 40, rElb: 130,
    /* ⛔ 第63轮翻转已作废（16:10 回滚）：`palmN` 是**掌心**法向，n_z 负 = 掌心朝屏幕里 = 手背朝镜头。
     * 第62轮的值本来就是手背朝镜头（与照片 r054 一致），翻转成 −30/−90 反而变成掌心朝镜头。
     * 若仍觉「手是反的」，问题不在这里，须另找（手的位置/手指方向/手型）。 */
    rWrB: 19.5, rWrT: 24, rWrY: -14, rPro: 43,
  },
  /* R90（2026-11-11）· 掌向反手修正 —— 飞吻（#55）
     飞吻：照片手背朝外。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：l cos=0.966 z 0.74→-0.36；r cos=0.951 z 0.80→-0.14；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     未解决：本条目只改掌向，不处理手位/肩部；cos<0.95 者为部分改善。
     回滚：删掉本条目即恢复。 */
  "upper80v2_P012": {
    lPro: 179.5,
    lWrB: -69.73,
    lWrT: -86.38,
    lWrY: -108.52,
    rPro: -17,
    rWrB: -109.58,
    rWrT: 43.93,
    rWrY: -82.33,
  },
  /* R90（2026-11-11）· 掌向反手修正 —— 食指戳脸（#56）
     食指戳脸：照片手背朝外。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：r cos=0.899 z 0.59→-0.90；l cos=0.969 z 0.94→-0.53；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     未解决：本条目只改掌向，不处理手位/肩部；cos<0.95 者为部分改善。
     回滚：删掉本条目即恢复。 */
  "upper80v2_P014": {
    /* 第59轮（2026-11-15）· 食指戳脸：指尖「看着贴、其实悬空 12.2cm」——P010 同款病。
     * 判据（实际渲染真值）：指尖 z vs 该像素处头部顶点最大 z。
     *   旧值：指尖 (361.6,362.9) z=0.3359，脸面 z=0.2137 → **悬在脸前 12.2cm**，
     *        所以画面上手指是"平贴屏幕"的一只爪，不是戳在脸上。
     * 解法：3 目标（落点 x/y + 指尖 z = 脸面+5mm）× 6 DOF 高斯-牛顿，4 步收敛。
     *   抬手位靠 rShA/rShF 不动（保持构图），rShT −3→−11.5、rElb 134.77→148、
     *   腕 rWrB 18.86→23.5 / rWrT 149.99→148 / rWrY −25.45→−24.5 / rPro 137→135.5。
     * 实测：指尖 (358.9,363.4)（原落点偏 2.7px），z=0.2208 vs 脸面 0.2137 → **在脸前 7.1mm**。
     * 回滚：恢复 rShT/rElb 删掉本两行 + rWrB 18.86 / rWrT 149.99 / rWrY −25.45 / rPro 137，
     *      或 `cp app.mjs.bak-r358-20261115003150 app.mjs`（md5 acd54c33…）。 */
    rShT: -11.5, rElb: 148,
    rPro: 135.5,
    rWrB: 23.5,
    rWrT: 148,
    rWrY: -24.5,
    lPro: -164,
    lWrB: -2.44,
    lWrT: 26.64,
    lWrY: 99.95,
  },
  /* R90（2026-11-11）· 掌向反手修正 —— 手指取景框（#59）
     手指取景框：照片手背朝外。判据：照片 vs 掌侧染色逐卡对（红=掌心侧/手指屈曲面，蓝=手背侧）。
     实测：l cos=0.990 z 0.83→-0.96；r cos=0.995 z 0.80→-0.79；腕点位移 0.000mm，参数全部落在 engine.DOF 限位内。
     手法：前臂旋前 Pro 为主 + 腕三轴修正（绕腕点旋转，手位与手指不变）。
     ⚠️ 2026-11-11 第16轮 WP9 判定 **PARTIAL / RETAINED_UNVERIFIED**（GPT 裁定）：
        无证据证明本覆盖造成负优化，故保留；但也没验证出明确收益，不得宣称已通过。
        以后有明确画面证据再单独做 A/B，不要顺手改。
     回滚：删掉本条目即恢复。 */
  /* ⚠ 第17轮的方法论**已作废**（2026-11-11 第18轮）：
   *   · 那个「6 点 Kabsch 把 j3d 相机系转到人偶系」是给一个不存在的旋转 —— j3d 本来就是人偶坐标系；
   *   · 「cross(食根−腕, 小根−腕) 指向掌心」这条与 11-10 的定案冲突，别再当真。
   *   唯一仍然成立的经验：该叉乘的**符号在左右手给出相反的解剖方向**，
   *   所以任何跨手的掌向比较都必须先统一手性，不能直接把叉乘结果当"手背"。 */
  /* ══════ 2026-11-11 · 第18轮（WP3）：肩/肘 ← 2D 投影，腕 ← 指段方向 ══════
   *
   * 与前两轮的根本差别（第17轮那个「6 点 Kabsch」是错的，已作废）：
   *   · j3d **本来就是人偶坐标系**（sam3d_backend.py::_kp3d_doll 已 y、z 取反再减髋中），
   *     不许再对 j3d 做任何 Kabsch / frame 旋转 —— 那是「参数误差 0.1°、画面全错」的总根源；
   *   · j3d 的**深度不可信**（单目歧义：P018 腕在肩前 0.45m ＝ 手臂正对镜头伸直，原图却在脸旁）
   *     → 3D 只做初值，判据一律用 2D。
   *
   * 手臂：在**卡片自带机位**下（不是固定机位！第18轮第一版错在拿固定机位解、默认机位出图，
   *   3 点相似变换对不上，手整体偏低，已作废）用「颈+双肩」相似变换把原图坐标映到人偶画面，
   *   优化 ShA/ShF/ShT/Elb 让**肘、腕的投影**落到原图 2D（含 40 个随机起点防局部极小）。
   *   残差：P008 右 0/0、P010 0.6/0.3、P015 1.1/0.2、P016 右 0.4/0.2、P018 0.3/0.3（px）；
   *   超限：P008 左肘 31px、P016 左肘 126px（人偶上臂比真人长 18.7%，可达性上限，非未收敛）。
   *
   * 腕：4 自由度用**指段 2D 方向 + 掌面朝向符号**求解。
   *   旧口径「手部 21 点绝对位置」作废 —— 人偶手掌尺寸 ≠ 真人，绝对位置下不去。
   *   段角（MCP/PIP/DIP 三段 2D 方向偏差）：P010 11.9/9.7°、P015 11.6/12.6°、P016 8.4/9.1°、
   *     P008 25.6/20.0°、P018 11.3/17.0°。
   *   掌面符号 = cross2d(食根−腕, 小根−腕) 的符号**一致**即算对（只判朝向一致性，不判掌心/手背）；
   *     |cross|/(|a||b|) < 0.15 视为不可判。P016r 是唯一高置信反例（rel 0.79）。
   *
   * ⚠ 未解决（已到几何边界，别在这里补）：
   *   ① 手指张开/并拢 —— WP4 实测控制器只能给 11.3~17.3°（跨度 6°），
   *      原图需求 2.8~67.7° → 差一个数量级，属静止位几何问题，需另立课题；
   *   ② P016 双手合十 —— 左右手都够不到脸前（左肘残差 126px），保留第17轮值。
   *
   * 回滚：删掉下面五条即恢复。备份 `app.mjs.bak-wp18-20261111`。 */
  /* ✅ 大图确认优于 prod17：右手举到脸侧、五指弯成爪（prod17 是横在脸前挡脸） */
  "upper80v2_P008": {
    /* 第32轮（2026-11-12）：身体 9DOF 归零（原值造成低头/前倾 4.7~20.6°） */
    spineX: 0, spineY: 0, spineZ: 0, chestX: 0, chestY: 0, chestZ: 0, headX: 0, headY: 0, headZ: 0,
    lShA: -65.85, lShF: 25.95, lShT: -24.65, lElb: 115.3,
    lWrB: 109.5, lWrT: 39.25, lWrY: 145, lPro: -96.45,
    rShA: -59.6, rShF: 71.9, rShT: 23.55, rElb: 70.75,
    rWrB: -102.5, rWrT: 44.15, rWrY: -61.7, rPro: -178
  },
  /* ✅ 大图确认优于 prod17：食指竖抵唇前、其余弯曲、手背朝镜头 */
  "upper80v2_P010": {
    /* 第32轮（2026-11-12）：身体 9DOF 归零（原值造成低头/前倾 4.7~20.6°） */
    spineX: 0, spineY: 0, spineZ: 0, chestX: 0, chestY: 0, chestZ: 0, headX: 0, headY: 0, headZ: 0,
    lShA: -91.9, lShF: -12, lShT: -90, lElb: 69.5,
    lWrB: -24.4, lWrT: -49.5, lWrY: 15.3, lPro: -2.2,
    /* 第52轮（2026-11-13 · GPT 第52轮裁定批准写入）：右臂 8DOF ← 两步解耦重解。
     *
     * 病灶（第41轮那条前向解的遗留）：
     *   第41轮只对齐「腕点 3.4px / 肘 5.4px / 指尖 5.4px」的 2D 位置残差，
     *   既没约束上臂朝向、也没约束掌面朝向，于是解出这样一族：
     *     · 肘落到 x=31（几乎画面左缘），上臂 2D 走向 100.6°（往左下）—— 照片是 79.4°（往右下），朝反 21°；
     *     · 前臂因此横过来（2D −32.6°），手却是竖直的（−90.5°）→ 腕折 57.9°（照片 9.2°）。
     *       这就是用户说的「手腕被拧在一个很陡的角度，接缝处像被拧了一道」。
     *     · rPro=−113.4 使掌面法向 n_z=+0.842（掌心朝镜头），而照片是手背朝镜头 ——
     *       用户最早说的「手掌方向对吗 / 手掌正反不对啊」，根因在这一项。
     *
     * 解法（两步严格解耦，全部落在 engine.DOF 限位内）：
     *   ① 肩肘 4DOF：目标是肘/腕的 2D 落点 + 深度约束。
     *      ⚠️ 关键：**不能靠 rShF 右移肘** —— 灵敏度实测 rShF 70.2→110 会把腕点 z 从 0.189
     *         推到 0.091（手往胸腔里塞 10cm），rShF=107 的解直接把手插进胸口（穿模 930/956 顶点）。
     *         真正「只挪肘不推手」的旋钮是 **rShA 负向**（−8.8→−30：肘 x 31→119，z 几乎不变 0.292→0.294）。
     *   ② 腕 3 角 + 旋前 4DOF：目标 n_z→−1 + 食指竖直 + 食指 MCP 落点；只转手、不动腕点。
     *
     * 实测（真实页面，非配置表）：
     *   前臂 2D −55.5°（照片 −53.4°，差 2.1°）；手/前臂 2D 夹角 12.1°（照片 9.2°，差 2.9°）；
     *   掌面法向 n_z −0.972（手背朝镜头，翻正）；腕点 (291,534) z=0.183（与旧值 0.189 持平，深度未被牺牲）；
     *   手部蒙皮顶点穿入胸腔 **0 点**（旧值 0 点，中间那版用 rShF 的曾达 705 点/9.0cm，已废弃）。
     *
     * ⚠️ 判据教训：3D `bend` / `dev` 是**绕前臂轴旋转的几何不变量**，不能当视觉折角用
     *    （第44–51轮一直用它，导致「数学互斥、无法修」的错误结论）。视觉判据必须用 2D 投影角。
     *
     * 回滚：8 个值恢复为 −8.8 / 70.2 / −32.1 / 137.1 / 19 / 20 / 79 / −113.4，
     *       或 `cp app.mjs.bak-r265-20261113220133 app.mjs`（md5 6a99b276…）。 */
    rShA: -30, rShF: 70.2, rShT: -32.1, rElb: 139,
    /* 第53轮（2026-11-13）：食指离唇再拉近一档。
     * 第52轮写入后指尖停在唇下约 53px（3D 72mm），用户要求「手指离嘴巴再近一点」。
     * 只动腕 3 角 + 旋前 4 项（不动肩肘/肘，所以前臂 2D 走向 −55.5° 与腕点深度 0.183 不变）：
     *   rWrB −6.625→−14、rWrT 31.25→35、rWrY 16.5→19、rPro −62.5→−52
     * 实测：指尖↔唇 屏幕 53.3→14.1px、3D 71.9→32.8mm；掌面 n_z 仍 −0.901（手背朝镜头）；
     *       穿模 3 点 / 0.44cm（第52轮为 5 点 / 0.33cm，同量级，非新增）；
     *       ⚠️ 手/前臂 2D 夹角 12.1°→21.6°（照片 9.2°）——腕更弯是本项的直接代价，已记录为已知残差。
     * 回滚：4 个值恢复 −6.625 / 31.25 / 16.5 / −62.5，或 cp app.mjs.bak-r288-* app.mjs。 */
    /* 第54轮（2026-11-13）：指尖别压在嘴唇上。
     * 第53轮把指尖推到"屏幕上贴住唇"，副作用是指尖圆头压住下唇，用户反馈「指头挡住嘴巴」。
     * 本轮把整只手往下挪一档，让指尖停在下唇下缘之外，唇完整可见（对照 `截图/r151/P010-cover-fix.png`）。
     *   rShA −30→−26、rShF 70.2→68、rShT −32.1→−36、rWrT 35→37、rWrY 19→21、rPro −52→−48
     * 实测：前臂 2D −50.9°（照片 −53.4°，上轮 −55.5°）、掌面 n_z −0.904（手背朝镜头）、
     *       穿模 0 点（第53轮 3 点 / 0.44cm）、指尖↔唇 3D 34.7mm（第53轮 33.1mm，仍贴得很近）。
     * ⚠️ 测量教训：`handFK`/骨骼矩阵算出的指尖比渲染中实际指尖高约 30px（手型 c.hand 未在渲染循环外生效），
     *   前几轮「离唇 14px」的口径偏低，真实位置更靠上 —— 所以判据改为「渲染图目检 + 穿模点数」。
     * 回滚：恢复 −30 / 70.2 / −32.1 / 139 / −14 / 35 / 19 / −52，或 cp app.mjs.bak-r296-* app.mjs。 */
    /* 第55轮（2026-11-13）：指尖对回唇正中，同时保持「不压唇」。
     * 第54轮解决了压唇，但整手被 rShF 推到中线右侧 19px（指尖落在嘴角外）。
     * 只有腕外偏能把指尖往左带（实测 rWrY 每 +1° ≈ 左移 3.5px，且不影响前臂与深度）：
     *   rWrY 21→24，其余不变。
     * 实测：dx 18.7→8.1px（指尖回到唇中央偏右，唇宽 40px 的 1/5 以内）、
     *       dy +21.3px（停在下唇下缘之下，唇完整可见）、n_z −0.901（手背朝镜头）、
     *       穿模 0 点、前臂 2D −50.9°（照片 −53.4°）。
     * ⚠️ 代价：手/前臂 2D 夹角 24.1°→27.1°（照片 9.2°），腕更弯；照片里腕几乎不折。
     *    这是本骨架「指尖贴唇 + 唇不被遮」必须付的账，已在报告里登记为已知残差。
     * 回滚：rWrY 恢复 21，或 cp app.mjs.bak-r306-prv-* app.mjs。 */
    /* 第56轮（2026-11-13 · GPT 第56轮裁定 A→WP2→B 顺序）：指尖抬回下唇 + 掌向微侧 + 手型半蜷。
     * 第55轮的问题是「指尖落在下唇下缘之外 21px」，即停在下巴上，不是托唇。
     * 只有肩前屈能把整手抬高（rShF 68→73，实测指尖上移 ~13px，且前臂 2D 从 −50.9 转到 −55.7，
     * 反而更接近照片的 −53.4°）；腕 4 项同步微调把指尖对回唇中线。
     * 实测（渲染图真值：藏掉头/颈后量剪影顶点，不是骨骼外推）：
     *   指尖 y=351 / x=298，下唇 y=352 / x=300 → 指尖正压在下唇上、水平居中，唇完整可见；
     *   n_z −0.869（手背朝镜头，向侧缘微转，投影宽度 116.1→112.8px）；
     *   前臂 2D −55.7°（照片 −53.4°）；穿模 0 点。
     * ⚠️ 已知残差：手/前臂 2D 夹角 27.2°（照片 9.2°）。压到 ≤15° 必须让指尖离开下唇，
     *    按 GPT「不得牺牲接触关系」的规则保留，登记为限制。
     * 回滚：恢复 −26 / 68 / −36 / 139 / −14 / 37 / 24 / −48，或 cp app.mjs.bak-r320-20261113234652 app.mjs。 */
    /* 第57轮（2026-11-14）· 指尖没贴唇的真因是**深度**，不是落点。
     * 用户看渲染图说「手指头没有放在嘴唇上」，但落点测量一直显示「压在下唇」——
     * 因为量的是 2D 投影，而指尖 z=0.085 落在脸面 z=0.150 之后 6.5cm：手指埋在脸/颈里，
     * 只露出下巴以下那一截，所以肉眼读到的是「停在下巴、没碰唇」。
     * 病灶：腕点 z=0.172 而指尖 z=0.085 —— 食指是**往上又往后倒**（后倾约 30°），
     *   不是「手不够近」。因此修的旋钮是腕屈/肩前屈把手指转向竖直偏前，而不是往前推整臂。
     * 解法：5 目标 3D 落点求解（可见性判据 = 指尖 z ≥ 唇面 z + 5mm，另两目标压腕角与前臂走向）：
     *   目标 (326,341) z=唇面+5mm、手/前臂夹角 ≤15°、前臂 2D −53.4°；6 DOF 逐步夹逼 5 步收敛。
     *   rShA −26→−34、rShF 73→60.5、rShT −36→−37.5、rElb 139→142.5、
     *   rWrB −8→5.5、rWrY 24→12（rWrT 41 / rPro −42 不动，保手背朝镜头）。
     * 实测（真实页面，渲染真值）：指尖 (326,340)，嘴缝 y=338、唇宽 295~365 → 压在唇中偏左的唇缝上；
     *   唇面 z=0.1588 → 指尖 z=0.1635，**在前 4.9mm**（旧值 −65mm，埋在脸后）；
     *   手/前臂 2D 夹角 **27.3°→13.1°**（照片 9.2°），腕不再翻折；
     *   前臂 2D −55.3°（照片 −53.4°，差 1.9°）；n_z −0.873（手背朝镜头）；穿模 0 点。
     * ℹ️ 判据教训：2D 落点对齐 ≠ 贴唇。以后「接触类」判据必须带深度项（z 差），否则会被遮挡骗过。
     * 回滚：恢复 −26 / 73 / −36 / 139 / −8 / 41 / 24 / −42，
     *      或 `cp app.mjs.bak-r333-20261114001134 app.mjs`（md5 2d74fb5e…）。 */
    /* 第58轮（2026-11-15）· 用户「还是不对」：指尖压在下唇下缘 + 食指外撇 + 前臂斜跨。
     * 三个残差一次性解：
     *   ① 落点偏低 —— 指尖 y=340 只到下唇带（339–348），照片是压在**唇缝**上；
     *   ② 食指 2D 走向偏竖直 28°（`__finger2D` 量 MCP→DIP 投影角），照片接近竖直；
     *   ③ 前臂 2D −55.3°，照片实际 ≈ −72°（此前记的「照片 9.2° 腕角」是误测，
     *      照片真值是垂直前臂 + ~30° 腕折，所以 27° 腕角从来不是缺陷）。
     * 解法：6 目标 7 DOF 高斯-牛顿（落点 x/y、唇面深度 +5mm、指偏 12°、n_z −0.90、前臂 −72°），
     *   rPro 冻结 −42 护掌面；每步带「掌面回退」（nz > −0.80 折半重试）。
     * 实测（真实页面，渲染真值）：指尖 (317,331) → 压在**唇缝**上、唇中偏左（照片同位）；
     *   唇面 z=0.1592 → 指尖 z=0.1661，**在前 6.9mm**；
     *   食指 2D 偏离竖直 **28°→12.7°**（近乎竖直，与照片一致）；
     *   n_z −0.971（手背朝镜头）；前臂 2D **−55.3°→−63.4°**（更接近照片的竖直前臂）；
     *   手/前臂 2D 夹角 19.8°（照片 ~30°，属正常范围）；穿模 0 点；肩部无塌陷/硬边。
     * 回滚：恢复 −34 / 60.5 / −37.5 / 142.5 / 5.5 / 41 / 12 / −42，
     *      或 `cp app.mjs.bak-r345-20261115000145 app.mjs`（md5 4702b1be…）。 */
    /* ⛔ 第63轮「掌向翻转」已作废回滚（同日 16:10）。
     * 我误判 `palmN` 的符号：以为它是手背法向，把 P010/P011 都翻成掌心朝镜头，用户判「修反了」。
     * 权威判据是用户给的那句「手指弯曲的那一面是手心」，落实到几何上：
     *   ① 拇指根相对掌骨平面的偏移 —— 拇指在**掌侧**，实测 thumb_01/02/03 全为 **+n**（+0.014/+0.029/+0.050）；
     *   ② 弯曲手指的 PIP 相对 MCP→TIP 弦凸向**手背**，实测食指 flex −0.899 → −n 侧 = 手背。
     * 两条独立判据同向：**`palmN` = 掌心法向**，+n = 掌心侧。R90 原始判据（红=掌心）是对的。
     * 因此 P010 的 n_z −0.972（掌心朝屏幕里）= 手背朝镜头 = 正解，第58轮的值即最优，本行原样恢复。
     * 回滚：`cp app.mjs.bak-r411-20261115161055 app.mjs`（md5 c7a24015…）。 */
    rShA: -44, rShF: 62, rShT: -53, rElb: 136,
    rWrB: 5.5, rWrT: 40.5, rWrY: 26.5, rPro: -42
  },
  /* ✅ 大图确认优于 prod17：双手靠拢在下巴前、手指朝上（prod17 是分开的爪） */
  "upper80v2_P015": {
    /* 第32轮（2026-11-12）：身体 9DOF 归零（原值造成低头/前倾 4.7~20.6°） */
    spineX: 0, spineY: 0, spineZ: 0, chestX: 0, chestY: 0, chestZ: 0, headX: 0, headY: 0, headZ: 0,
    lShA: -65.3, lShF: 60.7, lShT: -41, lElb: 128.05,
    lWrB: 110, lWrT: -65.7, lWrY: 82.25, lPro: 38.65,
    rShA: -66.9, rShF: 59.8, rShT: -6.55, rElb: 137.15,
    rWrB: -2.25, rWrT: 22.8, rWrY: 19.7, rPro: -70.6
  },
  /* ⚠ 保留第17轮：wp93 把双手拉到身前交叉，比第17轮的『脸前分开』更差；左手肘残差 126px */
  "upper80v2_P016": {
    /* 第32轮（2026-11-12）：身体 9DOF 归零（原值造成低头/前倾 4.7~20.6°） */
    spineX: 0, spineY: 0, spineZ: 0, chestX: 0, chestY: 0, chestZ: 0, headX: 0, headY: 0, headZ: 0,
    lShA: -10, lShF: 89.9, lShT: -35.2, lElb: 140.7,
    lWrB: -40, lWrT: 54, lWrY: -32, lPro: 140.5,
    rShA: -9.8, rShF: 91.45, rShT: -35.4, rElb: 139.5,
    rWrB: -40, rWrT: -52.5, rWrY: -32, rPro: 141
  },
  /* ✅ 大图确认优于 prod17：左手举到脸侧、右手到脸旁（prod17 左手在胸口） */
  "upper80v2_P018": {
    /* 第32轮（2026-11-12）：身体 9DOF 归零（原值造成低头/前倾 4.7~20.6°） */
    spineX: 0, spineY: 0, spineZ: 0, chestX: 0, chestY: 0, chestZ: 0, headX: 0, headY: 0, headZ: 0,
    lShA: -43.6, lShF: 85.1, lShT: -3.95, lElb: 145,
    lWrB: 108, lWrT: 61.2, lWrY: -68.5, lPro: 33.4,
    /* 第41轮（2026-11-13）：右臂 7DOF ← D 版解（腕 0.9px / 肘 7.2px / 指尖 30.3px 长度地板 PARTIAL / 走向 −1.2°）；
       rWrT 原解 152 超硬限位 ±150，按限位夹到 150 */
    rShA: -55.1, rShF: 42.4, rShT: 3.3, rElb: 89.6,
    rWrB: -69.3, rWrT: 150, rWrY: -16, rPro: -29.7
  },

  /* ── 第 60 轮（2026-11-15）：半身-手势全库巡检，按「手插进身体」射线判据逐个修 ──
   * 判据：把身体三角面（剔除手部顶点）建成集合，从每个手顶点朝相机打射线，
   *   交点奇数 = 在体内。z-buffer 做不到这件事（分不清「手绕到手臂背面」与「手插进手臂」）。
   * 评分 = 手内点占比×100 + 腕点位移mm×0.10 + DOF 漂移×0.04 + 深度缺口×0.55，
   *   坐标下降（步长 10/5/2.5，两遍），每卡每手单独解。 */

  /* 抱紧自己：左手 23% 顶点在体内、右手 12%（指节从对侧上臂皮肤里穿出来）
   * 病灶：手在手臂**背面**而不是贴在手臂**外表面**——腕只旋转不解决问题，要连带把腕点外推。
   * 解出：左手 inside 23%→6%，腕外推 28mm；右手 12%→4%，腕不动只转腕。
   * 实测 frontTip 由 −0.7mm 变 +? ；左手 lShA 21.1→26.1（把整臂略微外展，手才离开腋下夹角） */
  "抱紧自己・内收站姿": {
    lShA: 26.07, lShT: -39.87, lWrB: -122.22, lWrT: -52.42,
    rWrB: -114.14, rWrT: 61.21, rWrY: -115.5, rPro: 51
  },
};

function applyCardPoseFix(c, cardId) {
  if (!c) return;
  /* 幂等：若上一轮已覆盖过，先还原到卡片原值，避免重复应用把覆盖值当成原值 */
  if (c.poseFix && c.pose) {
    for (const k of Object.keys(c.poseFix.fields || {})) {
      const { orig, applied } = c.poseFix.fields[k];
      if (Math.abs(Number(c.pose[k]) - Number(applied)) < 1e-9) c.pose[k] = orig;
    }
  }
  /* 先清掉上一张卡留下的记录（切卡必须无残留） */
  c.poseFix = null;
  if (!c.pose || !cardId) return;
  const cfg = POSE_FIX[cardId];
  if (!cfg) return;
  const rec = { card: cardId, fields: {} };
  for (const k of Object.keys(cfg)) {
    if (!Number.isFinite(c.pose[k])) continue;
    /* 与 handForSave 同款：只有「当前值仍等于写入值」才还原，用户主动改过就保留用户值 */
    rec.fields[k] = { orig: Number(c.pose[k]), applied: cfg[k] };
    c.pose[k] = cfg[k];
  }
  c.poseFix = rec;
}

/** 落盘前的 pose 快照：把「卡片级姿态覆盖」还原成卡片原值，保证渲染层修正永不写进 JSON */
function poseForSave(c) {
  const p = c && c.pose;
  if (!p) return p;
  const out = JSON.parse(JSON.stringify(p));
  const rec = c.poseFix;
  if (!rec) return out;
  for (const k of Object.keys(rec.fields || {})) {
    const { orig, applied } = rec.fields[k];
    if (Math.abs(Number(out[k]) - Number(applied)) < 1e-9) out[k] = orig;
  }
  return out;
}

function sanitizeGalleryWrists(rawPose) {
  const out = { ...(rawPose || {}) };
  for (const s of ["l", "r"]) {
    const b = Math.abs(Number(out[s + "WrB"]) || 0);
    const y = Math.abs(Number(out[s + "WrY"]) || 0);
    // 旧拟合脚本在 227/233 张卡上把 WrB/WrY 撞死在 ±110°/±145° 墙上，
    // 直接钳位会把掌向 Z 轴反拧成折腕；归零让手掌顺着小臂自然伸展。
    if (b >= 70 || y >= 45) {
      out[s + "WrB"] = 0;
      out[s + "WrY"] = 0;
      out[s + "WrT"] = 0;
      out[s + "Pro"] = 0;
    }
  }
  return out;
}

const GESTURE_NAME_RE = /V|比|嘘|指|赞|OK|爱|心|枪|取景|剪刀|猫爪|咆哮|拜托/;
function sanitizeGalleryHands(hand, p) {
  if (!hand) return;
  const isGesture = GESTURE_NAME_RE.test((p && p.n) || "");
  const F4 = ["index", "middle", "ring", "pinky"];
  for (const side of ["l", "r"]) {
    const hs = hand[side];
    if (!hs) continue;
    for (const f of FINGERS) {
      const st = hs[f.id];
      if (!st) continue;
      // 全库 147 只手 spread 飙到 0.95~1.00（僵直张爪）或 0~0.07（挤扁），
      // 钳回生理自然范围 [0.25, 0.56]；显式 HAND_FIX 的手势外展会在随后覆盖。
      if (Number.isFinite(st.spread)) {
        st.spread = Math.max(0.25, Math.min(0.56, st.spread));
      }
      // curl > 0.85 时指尖越过 DIP 折返点穿透掌心，统一封顶 0.85。
      if (Number.isFinite(st.curl)) {
        st.curl = Math.max(0, Math.min(0.85, st.curl));
      }
      if (Array.isArray(st.jt)) {
        st.jt = st.jt.map((v) => (Number.isFinite(v) ? Math.max(0, Math.min(0.85, v)) : v));
      }
    }
    // 非特定手势卡上，若四指 curl 极差 > 0.30（多为侧拍 MP 误检成爪状），
    // 向四指中位数柔和收敛，消除单指抽搐弯折。
    if (!isGesture && hs.index && hs.middle && hs.ring && hs.pinky) {
      const vals = F4.map((id) => hs[id].curl).filter(Number.isFinite);
      if (vals.length === 4) {
        const span = Math.max(...vals) - Math.min(...vals);
        const sorted = vals.slice().sort((a, b) => a - b);
        const med = 0.5 * (sorted[1] + sorted[2]);
        if (span > 0.30 && med < 0.72) {
          for (const id of F4) {
            const st = hs[id];
            const nc = Math.max(0, Math.min(0.85, st.curl * 0.3 + med * 0.7));
            st.curl = nc;
            if (st.jtSrc === "tier" && st.tier) {
              const fg = FINGER_BY_ID[id];
              if (fg) st.jt = tierTriple(st.tier, fg.max, nc, false, id).map((x) => +x.toFixed(3));
            } else if (st.jtSrc !== "obs") {
              st.jt = null;
            }
          }
        }
      }
    }
  }
}

function applyGallery(i) {
  const p = GALLERY_POSES[i];
  if (!p) return;
  S.selGallery = i;
  S.selPreset = -1;
  S.poseSrc = "gallery";
  S.libCur = galIdOf(p, i);        // 库管理盯的就是这张
  if (S.rtab === "lib") LIB_ADMIN.render();   // 正停在库管理页就地换成这张
  S.selScene = null;               // 同 applyPreset：换了姿势就和原来那张卡脱钩
  /* ── 半身素材（`half` 标记 = 原图只拍到头胸，腿是算法脑补的）──
   * 2026-10-30 用户：「半身的图，我就是想保持半身的姿势」。
   * 所以这类素材**不许**把脑补的腿写进来，三件事一起做：
   *   ① 只写上半身（躯干 / 头 / 肩 / 肘 / 腕 / 手），腿回到**默认站姿**（2026-11-01 改：
   *      原来 keepLegs「原样保留」在卡片来回点时会把上一张全身卡的腿整段带过来）；
   *   ② 肢体比例也只带手臂和头长，腿长比例不动；
   *   ③ 站位 / 朝向 / 重心一概不碰 —— 腿没换，人就不该忽然跳一下；
   *   ④ 机位自动切「中景」（腰以上）：出图裁到腰以上，脑补的腿根本不进画面，
   *      骨架图也是半身，喂给千问正好对上半身原图。 */
  const isHalf = !!p.half;
  /* 2026-11-01 用户报「手势·表情·互动 基本没有对的，好多是背影」—— 根因：
   * 半身卡原来传 keepLegs（腿原样保留），那是单素材编辑时代的语义；现在是卡片
   * 之间来回点，腿会把**上一张全身卡**的坐/蹲/跪整段带过来（半身卡+蹲腿=
   * 「抚发蹲姿」），朝向 xf.ry 也因为下面那块被 !isHalf 挡住而残留
   * （侧身卡→半身卡=背影）。改成：半身卡不传 keepLegs，腿自然落回
   * restPose() 的默认站姿 —— 和文档说的「腿保持站姿」一致。 */
  const cleanPose = p.__ov ? p.p : sanitizeGalleryWrists(p.p);
  applyPose(cleanPose, p.n, undefined, isHalf ? onlyUpperLimbs(p.limbs) : p.limbs, false);
  const c = cur();
  /* SKIN-FIX-01：切卡 → 切蒙皮修正方案（不在表里的卡会恢复到基础权重） */
  applyCardSkinFix(c, p.id || p.n);
  if (c) {
    /* 半身卡 = 画面上也只给上半身（2026-11-03 用户：「半身的我希望人偶也只显示半身」）。
       走材质裁剪平面，只影响渲染；姿势、机位、出图 18 点一概不动（见 halfCutPlane）。 */
    c.halfCut = isHalf;
    /* 手型随卡片归位（2026-11-02）。
     * 此前 `applyPose()` 从不碰 `c.hand`，只有「重置」按钮才归位，而素材卡本身
     * 没有 hand 字段 → 点「比V」再点「握拳」，手型一直是上一张卡留下的，
     * 来回切卡手越切越乱（用户报「比V的卡摊手」就是这个）。
     * 这里在**切卡路径**上处理：
     *   · 卡片带 hand（后续零漂移回填的卡）→ 按数据载入，忽略 dir（那是 orientHand 用的）；
     *   · 卡片没有 hand（当前 233 张全部如此）→ 回默认手，不再串台。
     * ⚠️ 只改这里，不动 `applyPose()` 本体 —— 否则用户手动调完手型、再拖一下身体
     *    关节，手型就被清空了。 */
    const gh = charHandOf(p.hand);
    c.hand = gh || { l: newHand(), r: newHand() };
    if (!p.__ov) {
      /* 全库手型净化：钳制炸爪 spread / 穿掌 curl / 侧拍噪声抖动；
         仅对非 override 原卡生效，且在 HAND_FIX / POSE_FIX 之前执行，显式覆盖优先。 */
      sanitizeGalleryHands(c.hand, p);
      /* HAND-FIX-01：卡片级手型修正（不改卡片原始 JSON，只在载入后覆盖个别手指参数） */
      applyCardHandFix(c, p.id || p.n);
      /* POSE-FIX-01：卡片级姿态修正（与 HAND_FIX / SKIN_FIX 独立，不写回卡片 JSON）。
         必须放在本段的 fk 与 syncChar 之前，否则画布拿不到修正后的 rPro。 */
      applyCardPoseFix(c, p.id || p.n);
      /* 兜底净化：避免 POSE_FIX 写回的极端腕角（±110/±145°）覆盖前置 sanitizeGalleryWrists。 */
      c.pose = sanitizeGalleryWrists(c.pose);
    } else {
      c.handFix = null;
      c.poseFix = null;
    }
    /* 手型来源标记（2026-11-03，GPT T4）：用户不能误以为默认手型是识别出来的。
     *   mp_3d            = MediaPipe 逐指识别
     *   s3d_coarse       = 21 点整手开合粗估（逐指差异是噪声，只有整手开合）
     *   neutral_fallback = MP 与 RTMW 都识别不出（ambiguous），纯默认回退
     * 点手势预设 / 手指复位 → "manual"（见 applyHandPreset / data-fgr）。
     * 只挂在人物对象上（运行时状态），不进 saveScene 的卡数据。 */
    c.handSrc = { l: handSrcOf(p.hand && p.hand.l), r: handSrcOf(p.hand && p.hand.r) };
    /* 人物朝向（2026-10-30）。图库里有些姿势是**背对/侧对镜头**的，而 pose 里的
       `bodyY` 受欧拉分解限制只能落 ±90°（见 pose_fit3d.mjs 第 0c 节）——
       背身只能由站位里的「人物朝向」承担，所以卡片带 `ry` 字段。
       老卡没有这个字段 → 0，行为与以前完全一致。
       2026-11-01 起半身卡也写（腿已回站姿，不再有「腿没换就不该动」的顾虑）。 */
    c.xf.ry = Number.isFinite(p.ry) ? p.ry : 0;
    const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
    let low = Infinity;
    for (const b of f) low = Math.min(low, b.o.y, b.e.y);
    if (Number.isFinite(low)) c.xf.y = -low;
    /* 图库卡被「动作库替换」过后会带一份人偶摆放 —— 照它摆（2026-11-04）。
       老卡没这个字段 → 保持原来自动落地的行为。 */
    applyCardXf(c, p.xf);
    syncChar(c);
    renderAll();
  }
  /* 机位：**每张图卡自带**（2026-11-01 重新识别 233 张时按姿势包围盒算出，
     见 gallery_poses.mjs 的 `cam`）。卡上没有 cam 时（老数据 / 手写预设混进来）
     退而求其次：编辑视角跟回**当前出图机位**（syncView）—— 2026-11-01 用户：
     「自由观察时点其他动作，应自动切回出图镜头视角，不然显示的动作都是乱的」。 */
  if (!applyGalleryCam(p)) {
    if (isHalf) {
      /* 切「半身」而不是「中景」：中景的 dist 1.8 在 fov 38 下垂直覆盖 1.24m，
       * 框底落到大腿中部，脑补的腿会露一截 —— 那就白保持半身了。见 data.mjs 里这档的说明。 */
      const hi = CAM_PRESETS.findIndex((x) => x.n === "半身");
      if (hi >= 0) {
        applyCamPreset(hi, true);      // true = 别另开一条历史，跟姿势一起 undo
        /* 半身镜头档若自带人偶摆放（2026-11-04）：刚载入的姿势卡那份优先，
           否则切半身会把替换存下来的站位顶掉。 */
        const cc = cur();
        if (p.xf && cc) { applyCardXf(cc, p.xf); syncChar(cc); }
      }
    } else {
      syncView();
      updFreeBadge();
      requestDraw();
    }
  }
  S.selJoint = null;
  /* 这条本身对不上名字 → 套完立刻说清楚（用户 2026-10-31：「明确标红 + 提示原因」）。
     不能只在卡片角标上写，角标太小、点完就切走了，用户根本看不到原因。 */
  const why = badWhy({ src: "gallery", i });
  if (why) toast("这条姿势本身有问题：" + why + " —— 可以在导演台里手动改，改完去右栏「库管理」存成自己的卡", "warn", 5200);
  markBase();          // 同上：套完这张卡就是新的「载入时」
}

/* ══════════ 库管理：把一张库卡载入画布（2026-11-03） ══════════
 *
 * 为什么不能直接复用 applyPreset / applyGallery：
 *   · applyPreset 只吃 `p.p`（关节角），不吃手型 / 比例 / 朝向 / 机位 ——
 *     而这些正是「替换」之后要带的东西；
 *   · applyGallery 只认 GALLERY_POSES 的下标，自建卡和手写预设不在那个数组里。
 * 所以这里统一成一个「照着一份完整的卡数据摆人偶」的入口，三条路都走它。
 */
/** 卡里带了「人偶空间变换」就照它摆（2026-11-04 用户任务书）。
 *  ⚠️ 旧卡没有 `xf` 字段 → 返回 false，调用方保持原来的自动落地行为（脚踩地、原点站）。
 *  动作骨架和人偶摆放是**两个独立字段**：这份只动摆放，一根骨头都不碰。 */
function applyCardXf(c, xf) {
  if (!c || !xf || typeof xf !== "object") return false;
  const n = (v, dv) => (Number.isFinite(v) ? v : dv);
  c.xf.x = n(xf.x, 0);
  c.xf.y = n(xf.y, 0);
  c.xf.z = n(xf.z, 0);
  c.xf.ry = n(xf.ry, 0);
  c.xf.scale = n(xf.scale, 1) || 1;
  return true;
}

function applyLibCard(it) {
  if (!it || !it.p) return;
  const c = cur();
  if (!c) return;
  pushHist();
  applyPose(it.p, it.n, it.drop, it.limbs, false);
  const d = cur();
  if (d) {
    d.halfCut = false;
    /* 手型：卡里带了就按卡来，没带就回默认手（和 applyGallery 同一套说法，
       免得「比V」之后切到「握拳」还摊着手） */
    const gh = charHandOf(it.hand);
    d.hand = gh || { l: newHand(), r: newHand() };
    d.handSrc = { l: handSrcOf(it.hand && it.hand.l), r: handSrcOf(it.hand && it.hand.r) };
    d.xf.ry = Number.isFinite(it.ry) ? it.ry : 0;
    const f = fk({ pose: d.pose, height: d.height, girth: d.girth, limbs: d.limbs });
    let low = Infinity;
    for (const b of f) low = Math.min(low, b.o.y, b.e.y);
    if (Number.isFinite(low)) d.xf.y = -low;
    /* 卡里存过人偶摆放 → 用卡里的（放在自动落地**之后**，否则替换过的站位被「脚踩地」重算掉） */
    applyCardXf(d, it.xf);
    syncChar(d);
    renderAll();
  }
  if (it.cam) applyGalleryCam({ cam: it.cam });
  else { syncView(); updFreeBadge(); requestDraw(); }
  S.selJoint = null;
  markBase();
}

/** 载入一张库卡到画布（底部库单击就是它） */
function loadLibCard(f) {
  if (!f) return;
  if (f.kind === "camera") { applyCamPreset(f.i); return; }
  if (f.kind === "gallery") { applyGallery(f.i); return; }
  /* 手写预设 / 自建卡 */
  S.selPreset = f.i;
  S.selGallery = -1;
  S.poseSrc = "preset";
  S.selScene = null;
  S.libCur = f.id;                 // 库管理盯的就是这张
  applyLibCard(f.obj);
  renderBottom();
  if (S.rtab === "lib") LIB_ADMIN.render();
}

/* ══════════ 右栏第三页：库管理（2026-11-03 用户要求） ══════════
 * 界面和增删改查全在 lib_admin.mjs 里，这里只递「怎么读画布 / 怎么刷新」这几个能力。
 * 它自己不碰渲染循环、不碰历史栈 —— 只在改完之后叫一次 refresh()。 */
const LIB_ADMIN = createLibAdmin({
  toast,
  /* 面板在 Shadow DOM 里，模块内部不能用全局选择器 —— 从这里递进去 */
  getPane: () => $('[data-r="pane"]'),
  /* 改完库之后要刷三处：底部库卡片、右栏（如果是库管理页要**强制**重绘）、画布 */
  refresh: () => {
    renderBottom();
    if (S.rtab === "lib") LIB_ADMIN.render(); else renderPane();
    requestDraw();
  },
  drawCam: (cv, i, p) => drawCamPreview(cv, i, p),

  /** 画布当前这份「动作」的完整数据 —— 和「替换」写进卡里的结构一模一样 */
  canvasPose() {
    const c = cur();
    if (!c) return null;
    return {
      p: poseForSave(c),
      hand: handForSave(c),
      limbs: JSON.parse(JSON.stringify(c.limbs || {})),
      height: c.height,
      girth: c.girth,
      ry: Number.isFinite(c.xf.ry) ? c.xf.ry : 0,
      /* 人偶空间变换（2026-11-04 用户任务书）：动作库存的是「完整场景快照」，
         人偶摆在哪、缩放到多大都算场景的一部分。缺了它替换后只回来动作、
         人没站回原位，镜头库那边也没法只搬"机位 + 摆放"而不动骨架。
         ⚠️ 这是**新增字段**：老卡没有 → 载入时保持原来的自动落地逻辑，行为不变。 */
      xf: { x: c.xf.x, y: c.xf.y, z: c.xf.z, ry: c.xf.ry, scale: c.xf.scale },
      cam: camRelOf(c),
      src: "replace",
    };
  },

  /** 画布当前机位 → 镜头卡那套字段（ly 是相对人物的视线高度） */
  canvasCam() {
    const c = cur();
    if (!c) return null;
    const s = c.xf.scale || 1;
    return {
      az: S.cam.az, el: S.cam.el, dist: S.cam.dist, fov: S.cam.fov,
      roll: S.cam.roll || 0,
      ly: (S.cam.look.y - c.xf.y) / s,
      face: false,          // 换上去的是具体角度，不再"跟人物朝向"飘着
      /* ⚠️ 不带 `d`（描述）：那一句是原卡的人话说明，覆盖掉就没了 */
    };
  },

  /** 画布当前「镜头场景」—— 镜头库替换专用（2026-11-04 用户任务书 B 条）。
   *  只有镜头参数 + 机位 + 人偶空间变换，**一个 Pose 字段都不带**：
   *  从镜头库替换时必须保住原卡的动作骨架，这份数据从源头上就不含骨架，
   *  就算后面哪一步写岔了也不会把动作冲掉。 */
  canvasCamScene() {
    const c = cur();
    if (!c) return null;
    const s = c.xf.scale || 1;
    return {
      az: S.cam.az, el: S.cam.el, dist: S.cam.dist, fov: S.cam.fov,
      roll: S.cam.roll || 0,
      ly: (S.cam.look.y - c.xf.y) / s,
      face: false,
      xf: { x: c.xf.x, y: c.xf.y, z: c.xf.z, ry: c.xf.ry, scale: c.xf.scale },
      src: "replace",
    };
  },

  canvasName: () => (cur() ? (cur().presetName || "") : ""),
  /* 库管理页显示哪张卡：用户最后从底部库里点的那张。
     没点过就返回空串，那边会给出「先去下面点一张」的引导。 */
  currentLibId: () => S.libCur || "",
  /* 库管理里新建 / 删掉一张卡之后，把"当前卡"改指过去，
     否则 syncCur 会把面板拉回原来那张，用户以为没建成。 */
  setLibCur: (id) => { if (id) S.libCur = id; },
  loadCard: (f) => loadLibCard(f),
  applyOverride: (i, ov) => { applyGalleryOverride(i, ov); LIB_ADMIN.thumbDirty({ kind: "gallery", i }); },
  restoreOverride: (i) => { restoreGalleryCard(i); LIB_ADMIN.thumbDirty({ kind: "gallery", i }); },
  /** 内容被替换/还原之后，让烘焙器把那张卡的缩略图重画一遍
   *  （缓存里还是老姿势的话，卡片换个画法却画老动作，看着就像没替换成功）。 */
  thumbDirty(f) {
    if (!baker || !f) return;
    const ti = f.kind === "gallery" ? GAL_BASE + f.i
      : (f.i < GAL_BASE ? f.i : CUSTOM_BASE + (f.i - GAL_BASE));
    try { baker.invalidate(ti); } catch (e) { /* 老版本没有这个方法，忽略 */ }
  },
  addActionIndex: (it) => { if (!LIB_ALL.includes(it)) LIB_ALL.push(it); },

  /** 改完的卡如果正摆在画布上，画面要跟着变，否则卡和人对不上 */
  reloadIfLoaded(f) {
    if (!f) return;
    if (f.kind === "gallery" && S.poseSrc === "gallery" && S.selGallery === f.i) applyGallery(f.i);
    else if (f.kind !== "camera" && S.poseSrc === "preset" && S.selPreset === f.i) applyLibCard(f.obj);
  },
});

/* ── 镜头库（常用导演机位） ──
 * ⚠️ 和 applyPreset 是**两条互不相干的路**：动作预设只改骨骼，机位预设只改相机。
 *    这正是「姿态和镜头的调整分开」（用户 2026-10-11 定）在代码上的落点。 */

/** 当前出图机位是不是就等于第 i 条机位预设（用来点亮卡片）。
 *  只比角度 / 高度 / 远近 / 视野 / 倾斜 / 视线高度；视线的 x、z 本来就跟着人物站位走。 */
/* ── 特写 / 大特写：把镜头对准「脸」 ──
 * 2026-10-14 用户（对着镜头库截图）：「特写、大特写应该对准人的脸部」。
 * 病根：这两档原来只给一个视线**高度** ly，水平位置直接取人物根节点的 x/z。
 * 站姿时头正好在根节点上方，看着没问题；只要躯干 / 头转了个角度，头就横着偏出去
 * —— 用户截图里出图框落在耳朵上、整张脸在框外。
 * 修法两条：
 *   ① 视线目标改取**头部骨骼算出来的脸**（nose = 鼻梁，eyes = 双眼中心）；
 *   ② 机位方位角跟着人物朝向 xf.ry 走，保证给的是正脸，不是侧脸/后脑勺。
 * 头部关键点复用 pose_export 的 headPoints（系数是按 doll mesh 顶点量出来的真值，
 * 不是估的）；它给的是**人物本地坐标**，这里再按 xf 搬到世界空间：
 *   世界 = 绕 Y 转 xf.ry → 乘 xf.scale → 加 (xf.x, xf.y, xf.z)
 * （和 syncChar 里 m.rotation.y / m.scale / m.position 那三行严格一致，
 *  否则镜头会对到一个「幽灵头」上）。 */
function facePointWorld(c, which) {
  try {
    const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
    const h = bone(f, "head");
    /* 头长系数必须一起带上 —— 否则「正脸机位」会对到成人尺寸的头上，
       体型调成儿童后镜头就偏了（和 pose_export.keypointsOf 用的是同一个系数）。 */
    const hp = headPoints(h, HEAD_LEN * (c.height / 175) * limbK(c.limbs, "head"));
    const p = which === "eyes"
      ? { x: (hp.l_eye.x + hp.r_eye.x) / 2, y: (hp.l_eye.y + hp.r_eye.y) / 2, z: (hp.l_eye.z + hp.r_eye.z) / 2 }
      : hp.nose;
    const a = (c.xf.ry || 0) * D2R, s = c.xf.scale || 1;
    const ca = Math.cos(a), sa = Math.sin(a);
    return {
      x: c.xf.x + (p.x * ca + p.z * sa) * s,
      y: c.xf.y + p.y * s,
      z: c.xf.z + (-p.x * sa + p.z * ca) * s,
    };
  } catch (e) {
    return null;    // 人偶还没就绪：调用方退回到 ly 那套
  }
}

/** 方位角归一化到 (−180, 180]，免得「人物朝向 170° + 预设 −16°」跑到滑块范围外 */
const wrapAz = (a) => ((a + 180) % 360 + 360) % 360 - 180;

/** 一条机位预设的「目标机位」（az 是否跟随人物朝向 + 视线打哪儿） */
function camWant(p, c) {
  const s = c.xf.scale || 1;
  const look = (p.aim && facePointWorld(c, p.aim)) || { x: c.xf.x, y: (p.ly == null ? 0.95 : p.ly) * s, z: c.xf.z };
  const az = p.face ? wrapAz(p.az + (c.xf.ry || 0)) : p.az;
  return { az, look };
}

function camActive(i) {
  const p = CAM_PRESETS[i], c = cur();
  if (!p || !c) return false;
  const near = (a, b, e) => Math.abs(a - b) <= e;
  const want = camWant(p, c);
  return near(S.cam.az, want.az, 0.6) && near(S.cam.el, p.el, 0.6) &&
         near(S.cam.dist, p.dist, 0.03) && near(S.cam.fov, p.fov, 0.6) &&
         near(S.cam.roll, p.roll, 0.6) && near(S.cam.look.y, want.look.y, 0.03) &&
         near(S.cam.look.x, want.look.x, 0.03) && near(S.cam.look.z, want.look.z, 0.03);
}

/** 套一条机位预设到**出图机位**上。
 *  视线只取当前人物的站位 + 预设的高度 —— 换机位不会把人偶挪出画面（这是最容易踩的坑）。 */
/* noHist：由别的操作（载入半身素材 → 顺带切中景）内部调用时传 true，
 * 免得一次点击压两条历史，undone 一次只回半截。 */
function applyCamPreset(i, noHist) {
  const p = CAM_PRESETS[i], c = cur();
  if (!p || !c) return;
  if (!noHist) pushHist();
  S.libCur = "c" + i;              // 库管理盯的就是这张
  if (S.rtab === "lib") LIB_ADMIN.render();   // 正停在库管理页就地换成这张
  /* 镜头卡带人偶摆放就一起恢复（2026-11-04）：镜头库存的是「机位 + 人在哪」，
     只搬机位不搬人，存下来的摆放等于白存。老卡没有 xf → 只动机位，行为不变。
     ⚠️ 必须在 camWant 之前挪人：camWant 可能按人物朝向算机位。 */
  const moved = applyCardXf(c, p.xf);
  const want = camWant(p, c);
  S.cam = { az: want.az, el: p.el, dist: p.dist, fov: p.fov, roll: p.roll, look: want.look };
  if (moved) syncChar(c);
  syncView();                 // 机位一变，观察视角跟过来 —— 所见即所得
  updFreeBadge();
  /* 点了哪张就亮哪张。**不能重画整行** —— renderBottom 会重建 innerHTML，
     横向滚动位置会被拉回最左边（用户刚滚到后面几张，点一下列表就跳回开头）。
     所以只改 class：高亮跟着走，滚动位置不动。 */
  if (S.lib === "镜头") {
    ROOT.querySelectorAll('[data-r="presetRow"] .shot').forEach((el) => {
      el.classList.toggle("on", camActive(+el.dataset.shot));
    });
  }
  syncCamUI(); renderPane(); requestDraw();
  /* 顶栏那个名字块要换成这个机位的名字（用户 2026-10-30 要求，2026-11-03 挪到顶栏）。 */
  renderPoseTag();
  /* 机位卡也是一次「载入」—— 重做应该回到套上这个机位时的样子。
     跟随姿势一起套的那种（noHist=true）不重打，否则会把姿势的基准点顶掉。 */
  if (!noHist) markBase();
}
function doSym() {
  const c = cur(); if (!c) return;
  pushHist();
  c.pose = clampPose(symmetrizePose(c.pose));
  syncChar(c); renderAll();
}
function doReset() {
  const c = cur(); if (!c) return;
  pushHist();
  c.pose = restPose();
  c.hand = { l: newHand(), r: newHand() };
  c.handSrc = { l: null, r: null };      // 复位后没有识别来源可言（2026-11-03）
  c.presetName = "自然站立";
  S.selPreset = 0;
  syncChar(c); renderAll();
}
function applyHandPreset(hp) {
  const c = cur(); if (!c) return;
  pushHist();
  for (const fg of FINGERS) {
    const s = hp.s;
    c.hand[S.selHand][fg.id] = { curl: hp.c[fg.id], spread: 0.5 + (s - 0.5) * 1 };
  }
  /* 用户手动指定手型 → 来源标记改 manual（2026-11-03，GPT T4） */
  if (!c.handSrc) c.handSrc = { l: null, r: null };
  c.handSrc[S.selHand] = "manual";
  syncChar(c); renderPane();
}
const QUICK_HAND_EXTRA = {
  "比V": { n: "比V", c: { thumb: 0.56, index: 0.04, middle: 0.04, ring: 0.9, pinky: 0.94 }, s: 0.62 },
};
function applyQuickHand(name) {
  const c = cur(); if (!c) return;
  const hp = HAND_PRESETS.find((x) => x.n === name) || QUICK_HAND_EXTRA[name];
  if (!hp) return;
  const sides = S.qhandSide === "both" ? ["l", "r"] : [S.qhandSide];
  pushHist();
  if (!c.handSrc) c.handSrc = { l: null, r: null };
  for (const side of sides) {
    for (const fg of FINGERS) {
      c.hand[side][fg.id] = { curl: hp.c[fg.id], spread: 0.5 + (hp.s - 0.5) };
    }
    c.handSrc[side] = "manual";
  }
  syncChar(c);
  if (S.op === "hand") renderPane();
  requestDraw();
}
function setLibExpand(on) {
  S.libExp = !!on;
  const appEl = $("#app");
  if (appEl) appEl.classList.toggle("lib-exp", S.libExp);
  const btn = $('[data-r="libExpBtn"]');
  if (btn) {
    btn.classList.toggle("on", S.libExp);
    btn.textContent = S.libExp ? "收起 ▾" : "展开 ▴";
  }
  const prow = $('[data-r="presetRow"]');
  if (prow) { prow.scrollLeft = 0; prow.scrollTop = 0; }
  setTimeout(() => { try { resize(); requestDraw(); } catch (e) { /* 忽略 */ } }, 20);
}
function applyPalm(pp) {
  const c = cur(); if (!c) return;
  pushHist();
  const side = S.selHand, o = side === "l" ? "" : "r", L = side === "l" ? "l" : "r";
  /* 2026-11-01：腕多了「左右摆」自由度（lWrY/rWrY），掌心预设必须一起清零 ——
     否则先做过「掌心朝内」再点「掌心朝下」，摆角会留着，掌心还是歪的。 */
  if (L === "l") { c.pose.lWrB = pp.v.WrB; c.pose.lWrT = pp.v.WrT; c.pose.lWrY = pp.v.WrY ?? 0; }
  else { c.pose.rWrB = pp.v.WrB; c.pose.rWrT = -pp.v.WrT; c.pose.rWrY = -(pp.v.WrY ?? 0); }
  syncChar(c); renderPane(); renderBottom();
}

/* ═══════════════════ 8. 缩略图 ═══════════════════ */

/** 二维骨架缩略图 —— 现在只当**兜底**用。
 *
 *  底部卡片的终态是「离屏烘出来的三维人偶」（见 preset_thumbs.mjs）。在它烘好
 *  之前、或者这台机器拿不到 WebGL 上下文时，卡片先用这张二维骨架顶着。
 *  两条路用的是同一套 fk + project 数学、同一个机位语言，所以「顶上」和
 *  「终态」是同一个姿势、同一个角度，卡片不会突然跳一下。
 *
 *  坐标一律按 84×120 的逻辑尺寸算，再整体缩放到画布实际尺寸 ——
 *  里面的字面量（线宽、点半径）就不用跟着改。 */
function thumbPose(can, pose) {
  if (!can) return;
  const ctx = can.getContext("2d");
  const k = can.width / THUMB_LOGIC_W;
  const W = THUMB_LOGIC_W, H = can.height / k;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, can.width, can.height);
  ctx.scale(k, k);
  const f = fk({ pose: { ...ZERO, ...STAND, ...pose }, height: 175, girth: 0.5 });
  let mx = 0.35;
  for (const b of f) mx = Math.max(mx, Math.abs(b.o.x), Math.abs(b.e.x));
  const ctr = v(0, 0.95, 0);

  /* 光台：底下一圈柔和径向光晕，让人物"站"在灯下，而不是浮在黑块上。
     （跟编辑区同一个青绿语言，只是压得很淡当背景。） */
  const glow = ctx.createRadialGradient(W * 0.5, H * 0.7, 2, W * 0.5, H * 0.7, H * 0.6);
  glow.addColorStop(0, "rgba(96, 190, 178, .16)");
  glow.addColorStop(0.5, "rgba(74, 118, 158, .07)");
  glow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  /* 相机：原来按"水平最宽"定距，窄姿态时相机贴太近 → 人物挤满卡片还把脚截了。
     改成按身高定距（fov36 要稳稳装下 ~1.8 高的人），姿态越宽再退一点点，
     全身一定落在卡片里、四周留白。 */
  const dist = 3.0 + mx * 0.55;
  const cm = { pos: v(dist * 0.5, ctr.y + 0.22, dist * 0.94), tgt: ctr, fov: 36, roll: 0 };

  /* 先把线段算好：先铺一层深色"垫线"再压亮色细线 ——
     线条两侧就有了暗边，从背景里浮起来，比单根粗线精致得多。 */
  const segs = [];
  for (const b of f) {
    const a = project(b.o, cm, W, H), q = project(b.e, cm, W, H);
    if (!a || !q) continue;
    segs.push([a, q, Math.max(0.9, clamp(28 / a.z, 1, 7) * b.w * 3.0)]);
  }
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(4, 8, 12, .62)";
  for (const [a, q, w] of segs) {
    ctx.lineWidth = w + 1.3;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(q.x, q.y); ctx.stroke();
  }
  ctx.strokeStyle = "rgba(128, 230, 212, .96)";
  for (const [a, q, w] of segs) {
    ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(q.x, q.y); ctx.stroke();
  }

  /* 关节：骨点上补圆点，骨架读起来才是"骨骼"，不是几根孤线。
     半径固定（不再乘骨宽，否则躯干点会大得离谱）。 */
  for (const b of f) {
    const a = project(b.o, cm, W, H);
    if (!a) continue;
    const jr = clamp(6.2 / a.z, 1.2, 2.6);
    ctx.fillStyle = "rgba(6, 10, 14, .55)";
    ctx.beginPath(); ctx.arc(a.x, a.y, jr + 0.8, 0, 7); ctx.fill();
    ctx.fillStyle = "rgba(186, 248, 234, .95)";
    ctx.beginPath(); ctx.arc(a.x, a.y, jr, 0, 7); ctx.fill();
  }

  /* 头：橙色圆点（带一圈暗描边），一眼认出朝向 */
  const hd = bone(f, "head"), hp = project(hd.e, cm, W, H);
  if (hp) {
    const r = clamp(9 / hp.z, 2.6, 4.6);
    ctx.fillStyle = "rgba(6, 10, 14, .6)";
    ctx.beginPath(); ctx.arc(hp.x, hp.y, r + 1.2, 0, 7); ctx.fill();
    ctx.fillStyle = "rgba(255, 182, 96, .97)";
    ctx.beginPath(); ctx.arc(hp.x, hp.y, r, 0, 7); ctx.fill();
  }
}

/** 把关节画到**三维人偶图**上 —— 和中间编辑区同一套画法，只是尺寸压小。
 *
 *  位置靠 project() 算，而人偶的关节正好被重定向到编辑骨架的关节上
 *  （doll_view.mjs 的 createRetargeter 把模型骨的世界位置直接写成编辑骨架的原点），
 *  所以投影出来的点必然贴在人偶身上 —— 这不是巧合，是那条构造等式。
 *
 *  传进来的 cam 必须和烘这张图时用的**同一个**机位，否则点会飘。 */
function thumbJoints(ctx, pose, cam, W, H) {
  if (!cam) return;
  const co = camObj(cam);
  const f = fk({ pose: clampPose({ ...ZERO, ...STAND, ...pose }), height: 175, girth: 0.5 });
  const k = W / THUMB_LOGIC_W;            // 与 thumbPose 同一套缩放

  /* 骨线：青绿、压得很淡。卡片只有 88px 宽，线一粗就糊成一团。 */
  ctx.save();
  ctx.strokeStyle = INK.bone;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = 0.75 * k;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const b of BONES) {
    if (!b.p) continue;
    const a = project(bone(f, b.n).o, co, W, H);
    const q = project(bone(f, b.p).o, co, W, H);
    if (!a || !q) continue;
    ctx.moveTo(q.x, q.y); ctx.lineTo(a.x, a.y);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;

  /* 关节：橙点 + 一圈深描边（小图上描边比填充更重要，不然橙点会糊进皮肤色） */
  for (const j of JOINTS) {
    const q = project(bone(f, j.bone).o, co, W, H);
    if (!q) continue;
    ctx.beginPath(); ctx.arc(q.x, q.y, 1.85 * k, 0, 7);
    ctx.fillStyle = "rgba(6, 10, 14, .72)"; ctx.fill();
    ctx.beginPath(); ctx.arc(q.x, q.y, 1.25 * k, 0, 7);
    ctx.fillStyle = INK.joint; ctx.fill();
  }
  ctx.restore();
}

/** 动作卡片缩略图：**三维人偶优先**，没烘好就用二维骨架顶着。 */
function thumbPreset(can, pose, i) {
  if (!can) return;
  const img = baker ? baker.image(i) : null;
  if (!img) {
    can.dataset.thumbSrc = "2d";          // 兜底，也标出来 —— 测试要能分辨两种状态
    thumbPose(can, pose);
    return;
  }
  can.dataset.thumbSrc = "3d";
  const ctx = can.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, can.width, can.height);
  /* 烘出来的图就是按画布尺寸渲的（176×244），一对一贴上去即可 */
  ctx.drawImage(img, 0, 0, can.width, can.height);
  thumbJoints(ctx, pose, baker.cam(i), can.width, can.height);
}

/** 建底部动作库的三维缩略图烘焙器，并在后台把动作库 + 图库全部烘完。
 *  建不起来（拿不到 WebGL）就静默退回二维骨架 —— 那只是观感差一点，不影响用。 */
function startThumbBaker() {
  try {
    baker = createPresetBaker({
      doll,
      /* 传 LIB_ALL（动作库 + 图库拼接），索引 0.. 就是两个标签页共用的索引空间。
         只传 PRESETS 的话，图库卡片拿到的是越界索引，永远烘不出来。 */
      presets: LIB_ALL,
      /* 烘好一张就重画那张卡。卡片可能因为筛选 / 搜索不在 DOM 里 —— 找不到就算了，
         下次 renderBottom 会把它画出来。
         ⚠️ 必须走 ROOT（浮层里就是 shadowRoot）：用 document.querySelector
         穿不进影子 DOM，这个回调会永远查不到卡片、静默失效。 */
      onReady(i) {
        const p = LIB_ALL[i];
        if (!p) return;
        /* 索引空间是三段拼的：预设 [0,GAL_BASE) / 图库 [GAL_BASE,CUSTOM_BASE) / 自定义往后 */
        const sel = i < GAL_BASE
          ? `[data-r="presetRow"] .pcard[data-pk="p${i}"] canvas`
          : i >= CUSTOM_BASE
            ? `[data-r="presetRow"] .pcard[data-pk="p${GAL_BASE + (i - CUSTOM_BASE)}"] canvas`
            : `[data-r="presetRow"] .pcard[data-pk="g${i - GAL_BASE}"] canvas`;
        const el = ROOT.querySelector(sel);
        if (el) thumbPreset(el, p.p, i);
      },
    });
  } catch (e) {
    console.warn("[BUCHI 图片导演台] 三维缩略图建不起来，退二维骨架：", e);
    baker = null;
    return;
  }
  baker.bakeAll().then((n) => {
    console.log(
      "[BUCHI 图片导演台] 缩略图已烘", n, "张 /", baker.total,
      baker.ok ? "（三维人偶）" : "（" + baker.why + "）"
    );
  });
}

/** 镜头库预览的三维烘焙器：**站姿皮偶人**，按每个机位真渲一张（见 cam_thumbs.mjs）。
 *  和动作卡同一个套路 —— 异步分片烘、烘好一张重画一张卡，不阻塞界面。 */
function startCamBaker() {
  try {
    camBaker = createCamBaker({
      doll,
      presets: CAM_PRESETS,
      /* 烘焙图的宽高比必须等于出图画幅，卡片上才不用拉伸 */
      aspect: S.frame.w / S.frame.h,
      onReady(i) {
        /* 没开镜头库时不画（卡片不在 DOM 里），等下次 renderBottom 一次性画 */
        if (S.lib !== "镜头") return;
        const el = ROOT.querySelector(`[data-r="presetRow"] .shot[data-shot="${i}"] canvas`);
        if (el) drawCamPreview(el, i);
      },
    });
  } catch (e) {
    console.warn("[BUCHI 图片导演台] 镜头预览烘不起来：", e);
    camBaker = null;
    return;
  }
  camBaker.bakeAll().then((n) => {
    console.log(
      "[BUCHI 图片导演台] 镜头预览已烘", n, "张 /", camBaker.total,
      camBaker.ok ? "（三维皮偶人）" : "（" + camBaker.why + "）"
    );
  });
}

/** 人物卡片缩略图：画该人物当前姿态 */
function thumbChar(can, c) {
  const ctx = can.getContext("2d");
  const W = can.width, H = can.height;
  ctx.fillStyle = "#15161f"; ctx.fillRect(0, 0, W, H);
  const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
  let mx = 0.35;
  for (const b of f) mx = Math.max(mx, Math.abs(b.o.x), Math.abs(b.e.x));
  const ctr = v(0, 0.95, 0);
  const cm = { pos: v(mx * 2.6, ctr.y + 0.1, mx * 2.4), tgt: ctr, fov: 36, roll: 0 };
  ctx.strokeStyle = "rgba(96,190,178,.85)";
  ctx.lineCap = "round";
  for (const b of f) {
    const a = project(b.o, cm, W, H), q = project(b.e, cm, W, H);
    if (!a || !q) continue;
    ctx.lineWidth = Math.max(1, clamp(20 / a.z, 1, 6) * b.w * 3.2);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(q.x, q.y); ctx.stroke();
  }
}

/* ═══════════════════ 9. UI 渲染 ═══════════════════ */

function toast(msg, kind, ms) {
  const w = $('[data-r="toastWrap"]');
  const el = document.createElement("div");
  el.className = "toast" + (kind ? " " + kind : "");
  el.textContent = msg;
  w.appendChild(el);
  /* ms 可选：默认 1.9 秒，短提示够用；**要读原因的那种**（"识别不可靠：……"）
     必须给长一点，不然字还没看完就没了，等于没提示。 */
  const life = ms > 0 ? ms : 1900;
  setTimeout(() => { el.style.opacity = "0"; el.style.transition = "opacity .3s"; setTimeout(() => el.remove(), 320); }, life);
}

/* ── 左栏：场景列表 ──
 * 每一项是**一行两列**：左「原图」、右「原图对应的姿态骨骼图」（需求记录 1.2）。
 * 数据源是节点上的卡片区，这里只显示；点右边那张姿态图就载入到中间编辑。
 * 没接上游、也没存过场景时列表是空的 —— 就是需求里的「情况 B」。 */

/* 卡片来源的文字（和 web/js/image_director.js 的 ORIGIN_META 一致 —— 那边是宿主，
   这边是浮层，两边靠同一套 key 对齐）。 */
const ORIGIN_T = {
  photo: "原图", detect: "识别", edit: "手改",
  preset: "预设", scratch: "自建", import: "导入",
};

/* 左栏里删掉一张卡。
 *
 * 2026-10-17 用户问「这里的怎么删除啊」—— 之前左栏只是节点卡片区的只读镜像，
 * 想删得先关掉浮层、去节点上找那张卡右上角的 ✕。既然左栏已经是「场景列表」，
 * 就得能在那儿删。
 *
 * 真删走宿主（`h.removeScene`），和卡片 ✕ 同一条实现：清子卡 parent、改当前卡。
 * 这里只负责把本地选择与界面刷干净。 */
function deleteSceneCard(row) {
  const h = HOST();
  if (!h || typeof h.removeScene !== "function") {
    toast("（独立运行时）删不了节点上的卡片", "warn");
    return;
  }
  const gone = h.removeScene(row.id);
  if (!gone) return;
  if (String(S.selScene) === String(row.id)) S.selScene = null;
  renderCharList();
  refreshAssets();
  toast("已删除「" + (gone.name || "") + "」（" + KIND_T[kindT(gone)] + "）");
}

/* 导演台左栏素材卡右上角「重新识别」：只重跑这一张。
 * 走宿主（节点）的 reDetect —— 它清掉这张的 det/pose 再交给 detectAll，
 * 浮层左栏会因 setScenes 回调 refreshScenes 自动刷出新的姿态图。 */
function reDetectOne(id) {
  // 2026-11-20 WP1：节点不再提供图片识别。重识别按钮已停用。
  toast("导演台已不再识别图片；姿势识别请在节点外完成，从 pose_in 传入", "warn", 2600);
}

function renderCharList() {
  const box = $('[data-r="charList"]');
  if (!box) return;
  /* 2026-10-31 用户：「场景列表改成原图，然后我保存到素材管理的素材**不要**出现在这里，
     这是两回事」。
     → 左栏从此只管「原图」（kind = material，即上游批量加载 / 导入进来的那张照片）。
       自己在导演台里存的姿势 / 镜头 / 组合属于**素材管理**（右栏那一页），
       两边数据同源（都读宿主 scenes），但**展示上彻底分开** ——
       原来这里 sceneCards() 全量列，用户存一张组合就在左栏多一行，看着像重复了。 */
  const list = sceneCards().filter((s) => kindT(s) === "material");

  const rows = list.length
    ? list.map((s) => {
      const k = kindT(s);
      /* 「原料」= 不参与出图的三类（原图 / 姿势 / 镜头）；只有组合是成品。
         2026-10-30 S7：这里原来只认 material，姿势卡一存出来就会显示成「方案」，
         用户会以为它能出图。 */
      const isMat = k !== "shot";
      /* 来源徽章（第 2 批）：素材叫「素材」，方案按 origin 显示识别 / 手改 / 预设 / 自建；
         `↳` = 这张是从另一张卡（父卡）改出来的，原始版还在。老卡没 origin → 只写「方案」。 */
      const o = s.origin && ORIGIN_T[s.origin];
      const tag = isMat ? KIND_T[k] : (o || "方案");
      return `
      <div class="sc-row${s.selected ? " on" : ""}${isMat ? " is-mat" : ""}" data-si="${esc(s.id)}">
        <span class="sc-origin ${isMat ? "mt" : (s.origin || "plain")}"
              title="${isMat ? KIND_T[k] + "：只当原料，不参与出图"
                : "组合（方案）" + (o ? " · 来源：" + o : "") + (s.parent ? " · 从另一张卡改来" : "")}">${s.parent ? "↳" : ""}${tag}</span>
        <span class="sc-del" data-del="${esc(s.id)}" title="从场景列表里删掉这张（${KIND_T[k]}）">✕</span>
        <span class="sc-redetect" data-redet="${esc(s.id)}" title="用原图重新跑一遍姿态识别（覆盖当前姿态图）">重识别</span>
        <div class="sc-col">
          ${s.photo ? `<img src="${esc(s.photo)}" alt="">` : `<i class="sc-none">无原图</i>`}
        </div>
        <div class="sc-col sc-pose" title="点这里把这张姿态载入到中间继续编辑">
          <span class="sc-tag">姿态</span>
          ${s.pose ? `<img src="${esc(s.pose)}" alt="">` : `<i class="sc-none">待识别</i>`}
        </div>
      </div>`;
    }).join("")
    : `<div class="sc-empty">
         <b>这里只放外部识别进来的姿势</b><br><br>
         2026-11-20 起导演台不再读取/识别上传图片。<br>
         姿势识别请在节点外完成，识别结果从 pose_in 传入，<br>
         就会列在这里（可接着手改）。<br><br>
         日常摆姿势直接用下方「动作库」的 233 张自有卡；<br>
         在中间摆好后「库管理 → ＋ 把当前动作加为新卡」存进动作库，<br>
         要出图再去「素材管理」的「输出清单」勾它。
       </div>`;

  box.innerHTML = `
    <div class="sc-head"><span>原图</span><span class="pill">${list.length}</span></div>
    <div class="sc-list">${rows}</div>
    <div class="sc-head2"><span>当前人物</span><span class="pill">${chars.length}</span></div>
    <div class="person-row">
      ${chars.map((c, i) =>
        `<button class="pchip${i === S.curChar ? " on" : ""}" data-ci="${i}"><i class="pdot" style="background:${palCss(i)}"></i>${esc(c.name)}</button>`).join("")}
    </div>`;

  box.querySelectorAll(".sc-row").forEach((el) => {
    const row = list.find((x) => String(x.id) === el.dataset.si);
    if (!row) return;
    const poseCol = el.querySelector(".sc-pose");
    if (poseCol) poseCol.onclick = (ev) => { ev.stopPropagation(); loadScene(row); };
    el.onclick = () => { S.selScene = row.id; renderCharList(); };
    /* 双击 = 在最左侧放大看这张素材的**原图 + 姿态图**（用户 2026-10-14）。
       只放大看，不改任何数据；单击姿态图仍然是「载入到中间编辑」。 */
    el.ondblclick = () => openAssetZoom(row);
    /* ✕ 删除：和节点卡片上的 ✕ 是同一条实现（宿主 dropScene），
       所以清子卡 parent / 改当前卡的行为两处完全一致。 */
    const del = el.querySelector("[data-del]");
    if (del) {
      del.onclick = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        deleteSceneCard(row);
      };
    }
    /* 每张素材卡右上角「重新识别」：只重跑这一张（走宿主 reDetect）。 */
    const rd = el.querySelector("[data-redet]");
    if (rd) {
      rd.onclick = (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        reDetectOne(row.id);
      };
    }
  });
  box.querySelectorAll(".pchip").forEach((el) => {
    el.onclick = () => selectChar(+el.dataset.ci);
  });

  /* 2026-10-29：顶栏「更新这张」按钮删掉了，它那段 title 同步逻辑一并不留 ——
     现在覆盖 / 新建由画布右上角那个「加入输出」勾选框决定（见 togglePick）。 */

  const cnt = $('[data-r="charCount"]');
  if (cnt) cnt.textContent = list.length || chars.length;
  const head = $('[data-r="leftTitle"]');
  if (head) head.textContent = "原图";
}

/** 放大查看（2026-11-01 改版：三种定位 + 点外面任意处关闭）
 *
 * 用户原话：「左侧原图双击在左侧直接放大图片让用户查看…用户点击其他任意位置，
 * 取消放大（点马叉太麻烦）」「右侧的素材管理也要允许用户双击放大，展示在右侧，
 * 而不是左侧」「底部的动作库，也要允许用户双击放大，展示在底部（尽量高清）」。
 *
 * anchor：
 *   · `left`   —— 贴左上（左栏原图双击）
 *   · `right`  —— 贴右上（右栏素材管理双击）
 *   · `bottom` —— 浮在底部动作库上沿（动作库双击）
 *
 * 关闭：点弹层外面**任意位置**、✕、Esc 都行。点弹层内部不关（那是要看的图）。
 * ⚠ 外面那一下要 `stopPropagation` —— 否则同一次点击还会落到画布上，
 *   顺手把人偶转半圈，用户会以为「点了没关掉了」（实测过）。
 */
function openZoom({ anchor = "left", title = "", figs = [], tip = "" } = {}) {
  const el = $('[data-r="assetZoom"]');
  if (!el) return;
  el.className = "asset-zoom show az-" + anchor;
  /* 底部那档的高度是按动作库所在位置现算的（底部库高随窗口变，写死会盖住卡片）。 */
  const pr = $('[data-r="presetRow"]');
  el.style.bottom = anchor === "bottom" && pr
    ? Math.max(120, Math.round(window.innerHeight - pr.getBoundingClientRect().top + 10)) + "px"
    : "";
  el.innerHTML = `
    <div class="az-head">
      <b>${esc(title)}</b>
      <div class="sp"></div>
      <button class="az-x" data-a="closeZoom" title="关闭（也可以点画面任意其他地方）">✕</button>
    </div>
    <div class="az-body">${figs.map((f) => `
      <figure>
        ${f.cap ? `<figcaption>${esc(f.cap)}</figcaption>` : ""}
        ${f.src ? `<img src="${esc(f.src)}" alt=""${f.alt ? ` data-alt="${esc(f.alt)}"` : ""}>`
    : `<i class="az-none">${esc(f.none || "无图")}</i>`}
      </figure>`).join("")}</div>
    ${tip ? `<div class="az-tip">${esc(tip)}</div>` : ""}`;
  /* 高清地址挂了就退回卡片上那张缩略图 —— 上游节点被删、旧工作流换机器都会 404，
     退回糊一点总比一片空白强。 */
  el.querySelectorAll("img[data-alt]").forEach((im) => {
    im.onerror = () => {
      const alt = im.dataset.alt;
      if (alt && im.src !== alt) im.src = alt; else im.style.display = "none";
    };
  });
  const x = el.querySelector('[data-a="closeZoom"]');
  if (x) x.onclick = (e) => { e.stopPropagation(); closeAssetZoom(); };
  /* ⚠ setTimeout(0)：这个函数是 dblclick 里调的，同步挂监听会立刻收到
     同一次双击的后续事件（pointerup 抬不起来），等于刚开就关。 */
  setTimeout(() => {
    if (!el.classList.contains("show")) return;
    document.addEventListener("pointerdown", onZoomOutside, true);
    document.addEventListener("keydown", onZoomEsc, true);
  }, 0);
}

function onZoomOutside(e) {
  const el = $('[data-r="assetZoom"]');
  if (!el || !el.classList.contains("show")) return detachZoomHooks();
  if (el.contains(e.target)) return;      // 弹层内部：照常看图
  closeAssetZoom();
  /* 这一下只用来关弹层，不许再落到画布 / 卡片上 */
  e.stopPropagation();
  e.preventDefault();
}

function onZoomEsc(e) {
  if (e.key === "Escape") { closeAssetZoom(); e.stopPropagation(); }
}

function detachZoomHooks() {
  document.removeEventListener("pointerdown", onZoomOutside, true);
  document.removeEventListener("keydown", onZoomEsc, true);
}

/** 双击左栏那一行 → 在**左侧**放大看这张的原图 + 姿态图。纯查看，不改数据。 */
function openAssetZoom(row) {
  if (!row) return;
  openZoom({
    anchor: "left",
    title: row.name || "场景素材",
    figs: [
      { cap: "原图", src: hiSrc(row), alt: row.photo, none: "无原图" },
      { cap: "姿态图", src: row.pose, none: "待识别" },
    ],
    tip: "点画面任意其他地方关闭 · 单击左栏那张姿态图即可载入编辑",
  });
}

/** 放大看用的「高清地址」。
 *
 *  左栏那格原图存的是 **260px 缩略图 dataURL**（存原图会把 scenes_json 撑爆，
 *  见 image_director.js 的 thumbFrom），放大必然糊。`src` 才是原图地址：
 *   · 上游 /view?filename=… → 本来就是全分辨率，直接用；
 *   · 本机「图片批量加载」→ /txt_buchi/thumb?p=…&s=320，把 s 提到 1600 就是
 *     它的高清档（那个接口按 s 现缩，不额外存盘）。
 *  拿不到 src（老卡 / 自建方案）就退回 photo 本身。 */
function hiSrc(row) {
  const s = String((row && row.src) || "");
  const fallback = (row && row.photo) || "";
  if (!s) return fallback;
  if (/\/txt_buchi\/thumb/.test(s)) {
    return /[?&]s=\d+/.test(s) ? s.replace(/([?&]s=)\d+/, "$11600") : s + "&s=1600";
  }
  return s;
}

/** 双击右栏素材卡 → 在**右侧**放大。 */
function openAssetZoomRight(row) {
  if (!row) return;
  openZoom({
    anchor: "right",
    title: row.name || KIND_T[kindT(row)] || "素材",
    figs: [
      { cap: "原图", src: hiSrc(row), alt: row.photo, none: "无原图" },
      { cap: "姿态图", src: row.pose, none: "无姿态图" },
    ],
    tip: "点画面任意其他地方关闭",
  });
}

function closeAssetZoom() {
  const el = $('[data-r="assetZoom"]');
  detachZoomHooks();
  if (!el) return;
  el.classList.remove("show");
  el.className = "asset-zoom";
  el.innerHTML = "";
}

function selectChar(i) {
  if (i === S.curChar) return;
  S.curChar = i;
  S.selJoint = null;
  S.selFinger = null;
  S.selPreset = -1;
  S.selGallery = -1;
  renderCharList();
  renderPane();
  renderBottom();
  requestDraw();
  toast("已切换到 " + chars[i].name);
}

/** 舞台底部那行状态条 + 画布右上角的关节 HUD。
 *
 *  2026-10-31：底部那三格（人物 / 关节 / 动作）已整块删掉，用户要求
 *  「红框里不用的字都去掉」—— 三格全是别处已有的重复信息：
 *    人物是谁 → 左栏列表；选中哪个关节 → 画布上橙色高亮；
 *    动作叫什么 → 画布右上角方案标签（`.pt-name` / `camActive`）。
 *  所以这里只剩右上角 HUD 的关节名。
 *
 *  HUD 只在**真选中了关节**时才显示。原来常驻显示「选中关节 未选中」，
 *  既没信息量又占视线；`.gizmo-hud` 自己写了 display:flex，所以要靠
 *  `.off` 这个 class 才能真的藏掉（`hidden` 属性压不住 flex）。
 *
 *  ⚠️ 这个函数原来有个坑：`[data-r="footChar"]` 那几格在 index.html 里
 *  是写死的，**没有任何代码去更新** —— 点了「单膝跪」，人物身上
 *  presetName 已经变了，状态条还写着「自然站立」，看着像动作没套上。
 *  现在三格删掉，坑自然没了；`put()` 仍保留 null 保护，删元素不会炸。 */
function renderFoot() {
  const c = cur();
  const put = (k, val) => { const el = $('[data-r="' + k + '"]'); if (el) el.textContent = val; };
  const j = S.selJoint ? JOINT_BY_ID[S.selJoint] : null;
  put("hudJoint", j ? j.n : "");
  const hud = $('[data-r="hud"]');
  if (hud) hud.classList.toggle("off", !j);
  /* c 没用了，但留着这行说明：预设名只在方案标签里显示，这里不再重复。 */
  void c;
}

function renderAll() {
  renderCharList();
  renderPane();
  renderBottom();
  syncCamUI();
  updHistBtns();
  renderFoot();
  requestDraw();
}

function syncCamUI() {
  const set = (k, val) => {
    const v1 = $(`[data-r="v_${k}"]`), i1 = $(`[data-cam="${k}"]`);
    if (v1) v1.textContent = val;
    if (i1) i1.value = parseFloat(val);
  };
  set("az", Math.round(S.cam.az) + "°");
  set("el", Math.round(S.cam.el) + "°");
  set("dist", S.cam.dist.toFixed(2) + " m");
  set("fov", Math.round(S.cam.fov) + "°");
  set("roll", Math.round(S.cam.roll) + "°");
}

/* ── 右栏 ──
 * ⚠️ 2026-10-14：分区标题（grpHead）已删除 —— 用户要求「不要那一串分类」，
 *  7 个可折叠分组标题整批去掉，改成顶上一排 5 个分区按钮（见 OP_META）。 */
/** 姿态/变换用的滑块（写进 pose 或 xf） */
function slider(key, label, val, min, max, step, unit, attr) {
  const u = unit == null ? "°" : unit;
  return `<div class="ctl">
    <div class="ctl-h"><span class="n">${label}</span><span class="v" data-r="${attr || "v_" + key}">${val}${u}</span></div>
    <input type="range" data-k="${key}" ${attr ? `data-attr="${attr}"` : ""} min="${min}" max="${max}" step="${step == null ? 1 : step}" value="${val}">
  </div>`;
}
/** 镜头滑块。必须是 data-cam —— bindSliders 按这个属性认「这是相机参数」。
 * 之前镜头面板误用了 slider()，生成 data-k，于是被当成 pose 字段写掉了，相机纹丝不动。 */
function camSlider(key, label, val, min, max, step, unit) {
  const u = unit == null ? "°" : unit;
  return `<div class="ctl">
    <div class="ctl-h"><span class="n">${label}</span><span class="v" data-r="v_${key}">${val}${u}</span></div>
    <input type="range" data-cam="${key}" min="${min}" max="${max}" step="${step == null ? 1 : step}" value="${val}">
  </div>`;
}
function sw(key, label, on) {
  return `<div class="row"><span class="lbl">${label}</span><div class="sp"></div><div class="sw${on ? " on" : ""}" data-sw="${key}"></div></div>`;
}

/* ══════════ 右面板：一行分区按钮 + 只画当前分区 ══════════ */
/* 2026-11-01：stance 分区并入 cam（用户「镜头和站位合并到一起」），这里不再有它。
   老状态里 S.op === "stance" 的，进 renderPane 时会被迁到 "cam"。 */
const SEC_FN = { bone: secBone, hand: secHand, cam: secCam, frame: secFrame };

function renderPane() {
  renderFoot();          // 底部状态条（人物 / 关节 / 动作）跟着一起刷
  renderPoseTag();       // 画布右上角的姿势名 + 勾选态
  const pane = $('[data-r="pane"]');
  if (!pane) return;
  $$('[data-rtab]').forEach((el) => el.classList.toggle("on", el.dataset.rtab === S.rtab));
  /* 第二页「素材管理」：当前素材 + 输出清单。数据直接读宿主节点 ——
     和节点外面的卡片区是同一份，不存在两边不一致的可能。 */
  /* 第三页「库管理」（2026-11-03 用户要求）：改动作库 / 镜头库本身 ——
     替换、还原原厂、删除（软删进回收站）、改名、改分类、新建分类。
     它自己会整块重绘 pane，所以这里直接把渲染权交出去。 */
  if (S.rtab === "lib") {
    /* 只在"还没画过"时重建。renderPane 会被拖关节等操作高频调用，
       每次都重建 247 张卡的网格会明显卡顿；真正的刷新由 LIB_ADMIN 自己叫 refresh()。 */
    if (!pane.querySelector(".lm-wrap")) LIB_ADMIN.render();
    return;
  }
  if (S.rtab === "asset") {
    pane.innerHTML = assetPaneHTML();
    bindAssetPane(pane);
    return;
  }
  const c = cur();
  if (!c) return;
  /* 老状态迁移（2026-11-01 合并分区）：stance 已经并进 cam，别让它掉到 bone 去。 */
  if (S.op === "stance") S.op = "cam";
  if (!OP_META[S.op]) S.op = "bone";
  const h = `<div class="opbar op-${S.op}" data-r="opbar">
    <div class="op-tabs">${OP_ORDER.map((k) =>
      `<button class="op-tab${S.op === k ? " on" : ""}" data-op="${k}" title="切到「${OP_META[k].n}」">${OP_META[k].short}</button>`
    ).join("")}</div>
  </div>
  <div class="grp open" data-sec="${S.op}"><div class="sec-b">${SEC_FN[S.op](c)}</div></div>`;
  pane.innerHTML = h;
  bindPane(pane);
}

/* 分区 ① 骨骼：关节卡 + 骨骼自由度 + 关节约束 + 对称化 / 整体复位 */
function secBone(c) {
  /* ① 关节精细控制（分区改版后不再有这行标题，内容直接铺开） */
  const j = S.selJoint ? JOINT_BY_ID[S.selJoint] : null;
  let h = "";
  if (j) {
    h += `<div class="jnt-card">
      <div class="jh"><span class="t">正在编辑：${j.n}</span><span class="x" data-a="deselect" title="取消选中">✕</span></div>
      <div class="chain">${j.dofs.map((k) => DK[k].l).join(" › ")}</div>
      ${j.dofs.map((k) => slider(k, DK[k].l, Math.round(c.pose[k] || 0), DK[k].min, DK[k].max, 1)).join("")}
      <div style="display:flex;gap:5px;margin-top:2px">
        <button class="btn sm" style="flex:1" data-a="resetJoint">这个关节复位</button>
        <button class="btn sm${S.sym ? " pri" : ""}" style="flex:1" data-a="toggleSym">对称编辑${S.sym ? "：开" : "：关"}</button>
      </div>
    </div>`;
    h += `<div class="note">拖动画面里的手柄也能改这里。<br>红色的是当前正在编辑的部位。</div>`;
  } else {
    h += `<div class="note">在中间点一个关节，这里只显示它相关的部位；也可以直接拖动手柄摆姿势。</div>`;
  }
  for (const g of DOF_GROUPS) {
    /* 手腕两个 DOF（lWrB/lWrT/rWrB/rWrT）归手部域，骨骼分区不列 ——
       用户 2026-10-13：「骨骼操作台点开下边不要包含手的」。
       手腕方向靠在画布上拖手（IK）调。 */
    const ds = DOF.filter((d) => d.g === g && !/^[lr]Wr[BT]$/.test(d.k));
    if (!ds.length) continue;
    const op = !!S.openDofGrp[g];
    h += `<div class="grp${op ? "" : " cl"}" style="margin:7px 0 3px"><div class="grp-h" data-grp="dof:${g}"><span class="ar">▼</span>${g}<span class="cnt">${ds.length}</span></div>
      <div class="grp-b">${ds.map((d) => slider(d.k, d.l, Math.round(c.pose[d.k] || 0), d.min, d.max, 1)).join("")}</div></div>`;
  }
  /* 原来「编辑工具」分组里的这三项归到骨骼：都是管姿势的。
     （「显示骨骼」「地面网格」两个开关按用户要求删了 —— 默认就显示。） */
  h += sw("limit", "关节约束（限制反向弯曲）", S.limit);
  h += `<div style="display:flex;gap:5px;margin-top:7px">
    <button class="btn" style="flex:1" data-a="sym" title="左右两侧同样的关节取平均，做成一模一样的对称姿势">对称化</button>
  </div>
  <button class="btn full" style="margin-top:5px" data-a="reset">整体复位</button>
  <div class="note" style="margin-top:7px">2026-11-20 起节点不再识别图片：识别在节点外完成、从 pose_in 传入。
  左栏点姿态缩略图即按识别结果拟合到人偶。拟合只解得出看得见的那几个关节，
  前后倾斜 / 转身这些单目看不出的量留在 0，用上面的滑块自己微调。</div>
  <div class="note warn" style="margin-top:7px">尚未接入：人偶渲染图输出。</div>`;
  return h;
}

/* 分区 ② 手部：只管手指 / 手掌 */
function secHand(c) {
  const applyBoth = S.qhandSide === "both";
  let h = "";
  h += `<div class="hand-head" style="gap:4px;margin-bottom:8px">
    <button class="btn${S.selHand === "l" && !applyBoth ? " pri" : ""}" style="flex:1" data-a="handL">左手</button>
    <button class="btn${S.selHand === "r" && !applyBoth ? " pri" : ""}" style="flex:1" data-a="handR">右手</button>
    <button class="btn${applyBoth ? " pri" : ""}" style="flex:1" data-a="handBoth" title="手势预设同时应用到双手">双手</button>
  </div>`;
  const hs0 = c.handSrc && c.handSrc[S.selHand];
  if (hs0 === "neutral_fallback") {
    h += `<div class="note warn" style="padding:3px 8px;margin:2px 0 6px">当前手型为默认值，请在下方选手势</div>`;
  }
  const hst = c.handState && c.handState[S.selHand];
  if (hst === "UNOBSERVED") {
    h += `<div class="note warn" style="padding:3px 8px;margin:2px 0 6px">未识别（默认手型）</div>`;
  } else if (hst === "PARTIAL") {
    h += `<div class="note warn" style="padding:3px 8px;margin:2px 0 6px">部分识别（模板补齐）</div>`;
  }
  h += `<div class="note" style="padding:3px 2px 4px;margin:0">手掌方向</div>`;
  h += `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-bottom:8px">`;
  h += PALM_PRESETS.map((p, i) => `<button class="btn sm" style="padding:5px 4px;font-size:11px;white-space:nowrap" data-palm="${i}">${p.n.replace("掌心朝", "").replace("手背朝", "背朝")}</button>`).join("");
  h += `</div>`;

  h += `<div class="note" style="padding:3px 2px 4px;margin:0">常用手势（${applyBoth ? "双手" : (S.selHand === "l" ? "左手" : "右手")}）</div>`;
  h += `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-bottom:10px">`;
  h += HAND_PRESETS.map((p, i) => `<button class="btn sm" style="padding:5px 4px;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" data-hp="${i}" title="${p.n}">${p.n}</button>`).join("");
  h += `</div>`;

  h += `<div class="note" style="padding:3px 2px 4px;margin:0">单指微调（${S.selHand === "l" ? "左手" : "右手"}）</div>`;
  const hs = c.hand[S.selHand];
  for (const fg of FINGERS) {
    const st = hs[fg.id];
    const op = !!S.openFinger[fg.id];
    h += `<div class="fing${op ? " op" : ""}">
      <div class="fing-h" data-fing="${fg.id}">
        <span class="ar">▼</span><span class="fn">${fg.n}</span>
        <span class="mini">${Math.round(st.curl * 100)}%</span>
      </div>
      <div class="fing-b">
        ${slider("curl", "弯曲", Math.round(st.curl * 100), 0, 100, 1, "%", "f_" + fg.id + "_c")}
        ${slider("spread", "张合", Math.round(st.spread * 100), 0, 100, 1, "%", "f_" + fg.id + "_s")}
        <div style="display:flex;gap:4px">
          <button class="btn sm" style="flex:1" data-fgr="${fg.id}">复位此指</button>
        </div>
      </div></div>`;
  }
  return h;
}

/* 分区 ④ 体型（2026-10-18 整块移除，用户：「把体型去掉吧，人偶就要默认的」）。
 * 底层机器保留：c.height / c.limbs / clampLimbs / LIMB_RANGE / retargeter 头缩放
 * —— applySceneData / snapshot 还在读写它们（照片拟合那条写入口已于 2026-11-30 下线）。
 * 删掉的只是界面：BODY_PRESETS / BODY_SLIDERS / secBody / applyBodyPreset /
 * limb 滑块绑定。 */

/* 分区 ④ 镜头 = **站位 + 机位**（2026-11-01 用户要求「镜头和站位合并到一起」）。
 *
 * 两件事本来就是连着做的：先把人偶挪到该站的地方，再调机位把人框进画面。
 * 原来拆成两个页签，改一次站位就要来回跳一次，用户受不了。
 * 现在一个分区两段，上面「人偶站位」、下面「出图机位」。
 *
 * ⚠️ 站位滑块的坑（2026-10-13 修过，重建时别踩回去）：xfX / xfZ / xfSc 原来多传了
 *   第 8 个参数（"v_xfX"…），slider() 把它当成 data-attr 印到 input 上，而
 *   bindSliders 的**手指分支**排在 data-k 分支前面 —— attr.split("_") 解出 id="xfX"，
 *   c.hand[selHand]["xfX"] 是 undefined，写 st.spread 直接抛 TypeError，
 *   整个 input 处理中断 → 滑块看着拖得动、人偶纹丝不动。
 *   data-r 默认就是 "v_"+key，那个参数本来就多余，别再传。
 *
 * ⚠️ 机位滑块（2026-10-14 修过）：原来这五个调用 slider() 生成 data-k，
 *    bindSliders 找的是 data-cam，于是值被写进 pose、相机根本不动。必须用 camSlider()。 */
function secCam(c) {
  let h = "";
  h += `<div class="sec-sub">人偶站位</div>`;
  h += slider("xfX", "左右位置", c.xf.x.toFixed(2), -3, 3, 0.02, " m");
  h += slider("xfZ", "前后位置", c.xf.z.toFixed(2), -3, 3, 0.02, " m");
  /* 2026-10-17 新增：离地高度。
   * 起因（用户）：「站位的滑块要不要再增加一个上下」—— 抬升原来只有 Shift+拖
   * 一条路，**没有任何数值**，所以「离地 1.2 m」这种要求在两次之间根本复现不了。
   * ⚠️ 改它必须同时关掉「贴地」：syncChar 里 `if (S.ground) c.xf.y = groundRefY - footLowest`
   *    会每帧把高度抹回地面。和 Shift+拖（bodyLift）是同一套规矩
   *    —— 但**不能调 renderPane()**，那会把正拖着的这个 input 换掉、当场失焦
   *    （同「人偶站位」那组滑块共有的坑），所以只改开关的 class。 */
  h += slider("xfY", "离地高度", c.xf.y.toFixed(2), -1.5, 3, 0.02, " m");
  h += slider("xfRy", "人物朝向", Math.round(c.xf.ry), -180, 180, 1);
  h += sw("ground", "贴地（脚踩在地面网格上）", S.ground);
  /* ── 第 5 批（U-4）：贴地开着却没落地，必须说清为什么 ──
   * 以前只有「开了/没开」两个状态，用户看到人偶没动会以为是 bug。
   * 现在四种结果都直说（09 号规格 §5 的文案表），且 SUPPORT_UNKNOWN
   * **绝不**写成绿色正常。 */
  if (S.ground) {
    const st = c._placeState;
    const sp = c.support;
    const siteTxt = sp && Array.isArray(sp.sites) && sp.sites.length ? sp.sites.join(" + ") : "支撑点";
    const txt = st === "GROUNDED" ? `已落地（${siteTxt}）`
      : st === "AIRBORNE" ? "腾空 —— 这张照片里人本来就没接触地面，不强行贴地"
        : st === "GROUND_CONTACT_UNRESOLVED" ? `无法确定落地点${sp && sp.why ? "：" + sp.why : ""} —— 保持原构图`
          : "手动摆的人偶：脚踩网格";
    h += `<div class="note${st === "GROUNDED" ? "" : " warn"}" style="padding:3px 8px;margin:2px 0 4px">${esc(txt)}</div>`;
  }
  h += slider("xfSc", "整体缩放", c.xf.scale.toFixed(2), 0.5, 1.6, 0.01, " ×");
  h += `<div class="note">「整体缩放」只把人偶在画面里放大缩小，<b>不改身材</b>。<br>站位与骨骼姿态分开保存：转视角不会动姿态，改姿态也不会动站位。<br>画布上：点人偶拖 = 挪站位 &middot; Shift + 拖 = 抬升 &middot; Ctrl + 拖 = 原地转身。<br>「贴地」开着时高度由脚自动定，改「离地高度」会自动关掉它。</div>`;

  h += `<div class="sec-sub">出图机位</div>`;
  h += camSlider("az", "水平旋转", Math.round(S.cam.az), -180, 180, 1);
  h += camSlider("el", "上下俯仰", Math.round(S.cam.el), -60, 85, 1);
  h += camSlider("dist", "远近", S.cam.dist.toFixed(2), 0.4, 12, 0.05, " m");
  h += camSlider("fov", "视野", Math.round(S.cam.fov), 15, 90, 1);
  h += camSlider("roll", "画面倾斜", Math.round(S.cam.roll), -30, 30, 1);
  h += `<div class="note">这组滑块设的是<b>出图机位</b>：改这里，编辑视角会跟着过来（所见即所得）。想临时凑近看细节，滚轮 / 拖画布就行，不会动出图机位。</div>
    <button class="btn full" data-a="camReset">恢复默认视角</button>`;

  /* 原图内参（2026-11-03）：**和上面「视野」完全是两回事**，所以单独一个分组，
     不和出图机位混在一起。这里只读 —— 要改得回节点上的 fov_y 控件。 */
  h += `<div class="sec-sub">原图内参（识别用）</div>` + photoCamInfo();
  return h;
}

/* 分区 ⑥ 画布：出图尺寸 + 画幅框开关（画幅 2026-10-13 从镜头里拆出来，现在并进这里） */
function secFrame() {
  let h = "";
  h += `<div class="ctl"><div class="ctl-h">
      <span class="n">分辨率</span><span class="v" data-r="frameVal">${S.frame.w}×${S.frame.h}</span>
      <span class="v ratio" data-r="frameRatio">${ratioText(S.frame)}</span></div>
    <div style="display:flex;gap:4px;flex-wrap:wrap">
      ${FRAMES.map((f, i) => `<button class="btn sm${frameMatch(i) ? " on" : ""}" data-fr="${i}">${f.n}</button>`).join("")}
    </div>
    <div class="whrow">
      <span class="whl">宽</span>
      <input class="whin" type="number" data-wh="w" value="${S.frame.w}" min="${FRAME_MIN}" max="${FRAME_MAX}" step="${FRAME_STEP}" inputmode="numeric" aria-label="出图宽度">
      <span class="whx">×</span>
      <span class="whl">高</span>
      <input class="whin" type="number" data-wh="h" value="${S.frame.h}" min="${FRAME_MIN}" max="${FRAME_MAX}" step="${FRAME_STEP}" inputmode="numeric" aria-label="出图高度">
      <button class="btn sm lock${S.frameLock ? " on" : ""}" data-fl="1" title="打开后改一边、另一边按当前比例跟着变">${S.frameLock ? "比例已锁" : "锁定比例"}</button>
    </div>
    <div class="note" style="margin-top:6px">画布上那个亮框就是最终出图范围，框外的不进图。画幅只改横向看多少，上下不变。尺寸可直接填，自动取 8 的整数倍；锁上比例后改一边另一边跟着走。</div>
  </div>`;
  h += sw("showFrame", "显示出图画幅框", S.showFrame);
  return h;
}

/** 只刷新数值显示（拖动时不重建 DOM，避免滑块被抢走焦点） */
function renderPaneVals() {
  const c = cur(); if (!c) return;
  /* 站位 / 体型：在画布上拖人偶时这几个数字也要跟着动 —— 否则面板看着像没生效
     （用户 2026-10-14）。不抢正在拖的那个滑块：只写值、不动焦点。 */
  const act = ROOT.activeElement || document.activeElement;
  const put = (k, txt, num) => {
    const lab = $(`[data-r="v_${k}"]`);
    if (lab) lab.textContent = txt;
    const inp = $(`[data-k="${k}"]`);
    if (inp && inp !== act) inp.value = num;
  };
  put("xfX", c.xf.x.toFixed(2) + " m", c.xf.x);
  put("xfY", c.xf.y.toFixed(2) + " m", c.xf.y);
  put("xfZ", c.xf.z.toFixed(2) + " m", c.xf.z);
  put("xfRy", Math.round(c.xf.ry), c.xf.ry);
  put("xfSc", c.xf.scale.toFixed(2) + " ×", c.xf.scale);
  for (const d of DOF) {
    const el = $(`[data-r="v_${d.k}"]`);
    if (el) el.textContent = Math.round(c.pose[d.k] || 0) + "°";
  }
  for (const fg of FINGERS) {
    const e1 = $(`[data-r="f_${fg.id}_c"]`);
    const e2 = $(`[data-r="f_${fg.id}_s"]`);
    const st = c.hand[S.selHand][fg.id];
    if (e1) e1.textContent = Math.round(st.curl * 100) + "%";
    if (e2) e2.textContent = Math.round(st.spread * 100) + "%";
    const mini = $(`[data-fing="${fg.id}"] .mini`);
    if (mini) mini.textContent = Math.round(st.curl * 100) + "%";
  }
}

/** ⚠️ 这里原本是「画布左下角的操作提示条」（updStageTip + [data-r="stageTip"]）。
 *  2026-10-14 用户要求去掉：它常驻人偶脚边、字又多，操作时反而挡视线。
 *  用法说明改由底部库标签的 title 与右面板各组里的 .note 承担。 */

/** 底部动作库的卡片清单：**手写预设在前、外部图库在后**，合成一个列表。
 *  两边的字段对不上（图库多 q / t / limbs），这里统一成一套：
 *    key  卡片 DOM 上的标识（"p3" = PRESETS[3]，"g12" = GALLERY_POSES[12]）
 *    n/g  名称、分类（分类已归一化，见 lib_cats.mjs）
 *    src  "preset" | "gallery" —— 决定点下去走 applyPreset 还是 applyGallery
 *    ti   三维缩略图烘焙器的索引（-1 = 烘不了，画二维骨架） */
function libCards() {
  const out = [];
  /* 2026-11-03 库管理：删掉的卡（软删）不再出现在动作库。
     id 的算法和 lib_admin.mjs 必须一致：预设 p<i>、图库 <gp.id> 或 i<下标>。 */
  PRESETS.forEach((p, i) => {
    if (isLibDeleted(p.id || "p" + i)) return;
    out.push({
      key: "p" + i, n: p.n, g: p.g, p, i, src: "preset",
      ti: i < GAL_BASE ? i : CUSTOM_BASE + (i - GAL_BASE),
    });
  });
  GALLERY_POSES.forEach((p, i) => {
    if (isLibDeleted(galIdOf(p, i))) return;
    out.push({ key: "g" + i, n: p.n, g: p.g, q: p.q, p, i, src: "gallery", ti: GAL_BASE + i });
  });
  return out;
}

/* ── 图库可用性（2026-10-31）────────────────────────────────────────
 * 手写预设(PRESETS)和用户自己存的动作一律算可用 —— 它们不是拟合出来的，
 * 没有"识别错了"这回事。只有外部图库那 151 条需要过一遍 GALLERY_QUALITY。 */
function badWhy(x) {
  if (!x || x.src !== "gallery") return "";
  const r = GALLERY_QUALITY[x.i];
  return r && r.lv === "bad" ? (r.why || "机器人偶对不上") : "";
}
const isUsable = (x) => !badWhy(x);
const usableCount = (cards) => cards.filter(isUsable).length;

/* ── 底部动作库 ── */
function renderBottom() {
  /* ⚠️ 画布左下角那条「镜头库：调出图机位…」常驻提示条已删（用户 2026-10-14：
     「提醒去掉」）—— 它压在人偶脚边、又多又长，操作时反而挡视线。
     用法提示改走：底部库标签的 title、右面板各组的说明行。 */
  /* 底部三个标签：动作库 / 镜头库 / 表情库（需求记录 5）。
     镜头库、表情库本版只占位，等这套跑顺了照着补。 */
  $$("[data-r='libTabs'] .lib-tab").forEach((el) => {
    el.classList.toggle("on", el.dataset.lib === S.lib);
    el.onclick = () => {
      const prev = S.lib;
      S.lib = el.dataset.lib;
      /* 切库时清掉搜索词：动作库和图库共用一个搜索框，不清的话切过去会是一片空白，
         用户还以为图库坏了（两个库的命名体系完全不一样，搜索词本来也不通用）。 */
      if (S.lib !== prev && S.search) {
        S.search = "";
        const si = $('[data-r="search"]');
        if (si) si.value = "";
      }
      /* ⚠️ 2026-10-14 修用户报的 bug：
       *  「在动作库调整观察角度，再点进镜头库，左右拖动画布没有任何反应」。
       *  根因是**状态残留**：在动作库拖画布/滚轮只改「编辑视角」(S.view)，出图机位
       *  (S.cam) 不动，于是 S.view ≠ S.cam（freeLook=true）。切进镜头库时视角不会
       *  自动跟上，画面上看的是一套角度、拖动改的却是另一套机位 —— 手一拖画面先
       *  「跳」一下才算对，落在人偶身上时干脆只挪人偶（左右拖确实就「没反应」）。
       *  镜头库的字面意思就是「我现在看的就是出图画面」，所以进来先 syncView()：
       *  编辑视角拽回出图机位、自由观察胶囊一起收掉，从此拖画布 = 转机位，所见即所得。 */
      /* ⚠️ 2026-10-18 修用户报的 bug：「一点击对称化和复原，控制面板就跳转到镜头」。
       *  根因：跳「镜头」分区的逻辑原来写在 renderBottom() 里 —— 只要底部开着镜头库，
       *  **任何一次**重渲染（对称化 / 整体复位 / 撤销重做 / 套预设……全走 renderAll）
       *  都会把右面板拽回镜头分区。现在挪到上面「切进镜头库的那一次」（prev !== "镜头"
       *  的分支里），进库引导一次，之后你在右面板切到哪个分区就停在哪个分区。 */
      if (S.lib === "镜头" && prev !== "镜头") { syncView(); if (S.op !== "cam") { S.op = "cam"; renderPane(); } }
      updFreeBadge();   // 每次切库都刷一次：镜头库里那个胶囊必须消失
      renderBottom();
    };
  });
  const isAct = S.lib === "动作";
  const srch = $('[data-r="search"]');
  if (srch) {
    srch.style.display = isAct ? "" : "none";
    srch.placeholder = "搜索姿势，例如：站立 / 坐 / 跪 / 扭身";
  }
  /* 「存为动作」按钮 2026-10-29 从底部挪到顶栏（改名「添加到自定义」），
     一个功能只留一个入口 —— 底栏那段显隐逻辑随之删除。 */

  /* ── 素材库（2026-10-31 新增）────────────────────────────────────────
   * 用户原话：「这个下边的图没改好啊，下边的图不是真人图片」。
   * 底部原来只有 165 个灰色人偶预设，自己导入 / 识别进来的素材只能去左栏
   * 两格小图（原图 ｜ 骨架）里眯着眼找。
   *
   * 这一页把场景卡直接铺成「真人 + 骨骼线 + 关节点」的 3:4 大卡 ——
   * 卡面就是 `ov` 那张叠加图（生图时同一个姿势的直观样子），
   * 没有 ov 的老卡退回原图；点一下 = 载入画布（和左栏点「姿态」同一条实现）。 */
  if (S.lib === "素材") {
    const cr = $('[data-r="catRow"]');
    if (cr) cr.style.display = "none";
    renderMatLib();
    return;
  }

  if (!isAct) {
    const cr = $('[data-r="catRow"]');
    if (cr) cr.style.display = "none";
    /* 镜头库 = 常用导演机位（2026-10-11 补，见 data.mjs 的 CAM_PRESETS）。
       点一下 = 把**出图机位**整体切过去（角度 / 高度 / 远近 / 视野 / 画面倾斜 / 视线高度）。 */
    if (S.lib === "镜头") {
      /* （2026-10-18）跳「镜头」分区的引导已挪到上面的切库瞬间 ——
         这里只管画机位预设行，不许再动 S.op（否则对称化/复位一刷新面板就跳走）。 */
      const row = $('[data-r="presetRow"]');
      /* 2026-10-30：卡片加一张**构图预览图**（左图右文）。图不是外挂素材，
         是按该机位参数现场投影出来的 —— 见 drawCamPreview 的注释。
         参数行精简成「视野 + 距离」两三个字段：角度已经在图上看得出，
         完整数值保留在 title 里，hover 就能看。 */
      row.innerHTML = CAM_PRESETS.map((p, i) => ({ p, i }))
        /* 2026-11-03 库管理：软删的镜头不再出现在镜头库（索引留着，[data-shot] 仍是真下标） */
        .filter(({ p, i }) => !isLibDeleted(p.id || "c" + i))
        .map(({ p, i }) => {
        const azTxt = p.face ? "跟人物朝向" : Math.round(p.az) + "°";
        const tip = `${p.g}｜${p.n}：${p.d}｜视角 ${azTxt} · 仰角 ${Math.round(p.el)}° · 距离 ${p.dist}m · 视野 ${p.fov}°`;
        return `<button class="shot${camActive(i) ? " on" : ""}" data-shot="${i}" title="${tip}">
           <canvas class="shot-cv" width="128" height="228"></canvas>
           <span class="shot-tx">
             <b>${p.n}</b>
             <i>${p.d}</i>
             <em>${p.fov}° · ${p.dist}m</em>
           </span>
         </button>`;
      }).join("");
      row.querySelectorAll("[data-shot]").forEach((el) => {
        const i = +el.dataset.shot;
        const cv = el.querySelector(".shot-cv");
        if (cv) drawCamPreview(cv, i);
        el.onclick = () => applyCamPreset(i);
      });
      return;
    }
    $('[data-r="presetRow"]').innerHTML = `<div class="lib-empty">
      <b>${S.lib}库 · 本版留空</b>
      <span>先把位置占上。以后这里放常用的表情（微笑 / 惊讶 / 咬牙 / 闭眼……），点一下直接套到当前人物身上。</span>
    </div>`;
    return;
  }
  /* ── 动作库（手写预设 + 外部图库，2026-10-29 合并成一个库）──
   * 以前是两个标签页：动作库（14 条手写）+ 图库（90 条拟合的）。
   * 用户的原话是「把图库合并到动作库里，这个分类不行太乱了」——
   * 两个库的卡片长得一模一样、用法也一模一样，分开只会让人反复横跳；
   * 分类又各说各话（图库那套「跪立・四肢着地 / 侧坐・女孩坐 / 后仰・挺背」
   * 粒度不齐，还有只装两条的分类）。现在：一个库、一套分类（历经 5 族→9 类→11 类）。
   *
   * ⚠️ 2026-11-01：9 类又被桌面《姿势图分类总表》取代 —— 用户拍板「参考姿势图分类总表，
   * 把动作库的分类搞一搞」。现在 11 类（站姿/坐姿/蹲姿/跪姿/趴卧/卧姿/四肢着地/
   * 前倾/后仰/倚靠/手势·表情·互动），逐条对照见 lib_cats.mjs 的 ID_CAT。
   *
   * 卡片缩略图仍走同一个三维烘焙器：预设用索引 i，图库用 GAL_BASE + i（跟 LIB_ALL 对齐）。 */
  const cards = libCards();
  const catRow = $('[data-r="catRow"]');
  catRow.style.display = "";
  /* 只列**库里有货**的分类：图库里没有跪着的手写预设时，「跪姿 0」这种空标签不要出现。
     「自定义」在没人存过之前也不显示，省得占位置。 */
  const cats = ["全部"].concat(CATS.filter((c) => cards.some((x) => x.g === c)));
  catRow.innerHTML = cats.map((c) => {
    const n = c === "全部" ? cards.length : cards.filter((x) => x.g === c).length;
    const tip = c === "全部" ? "库里的全部姿势" : (CAT_HINT[c] || "");
    return `<div class="cat${S.cat === c ? " on" : ""}" data-cat="${c}" title="${tip}">${c}<span class="n">${n}</span></div>`;
  }).join("")
    /* 「可用」过滤（2026-10-31）：把实测姿势错的那些藏起来。
       默认不选 —— 用户可能是想找某个特定姿势，不能替他决定。 */
    + `<div class="cat${S.cat === "可用" ? " on" : ""}" data-cat="可用"
        title="只显示没查出问题的姿势（手写预设全部在内）">可用<span class="n">${usableCount(cards)}</span></div>`;
  catRow.querySelectorAll(".cat").forEach((el) => {
    el.onclick = () => { S.cat = el.dataset.cat; renderBottom(); };
  });

  const row = $('[data-r="presetRow"]');
  const kw = S.search.trim();
  const list = cards.filter((x) => (S.cat === "全部" || (S.cat === "可用" ? isUsable(x) : x.g === S.cat))
    && (!kw || x.n.includes(kw)));
  if (!list.length) {
    row.innerHTML = `<div class="empty-tip">没有匹配的姿势。${S.cat === "自定义" ? "点右上角「存为动作」把当前姿态存下来。" : ""}</div>`;
    return;
  }
  row.innerHTML = list.map((x) => {
    const on = x.src === "preset" ? S.selPreset === x.i : S.selGallery === x.i;
    /* 半身卡：原图只拍到头和胸，人偶的腿是默认站姿（脑补的）。
       2026-11-01 起「上半身特写」分类取消（总表里都有正经分类），
       半身判定只看卡片自身的 half 字段。卡片上给个「半」角标 ——
       不然用户选了个比心，出图发现腿是站着的，会以为是 bug。 */
    const isHalf = !!(x.p && x.p.half);
    const bad = badWhy(x);
    const tips = [x.g + "｜" + x.n];
    if (x.q === "L2") tips.push("拟合未完全收敛，载入后可能需要手动调整");
    if (isHalf) tips.push("原图只拍到头和胸，腿是默认站姿（想改腿请打开导演台自己摆）");
    if (bad) tips.push("⚠ 这条不可用：" + bad + "\n（载入后可以在导演台里手动改，改完点「添加到自定义」存成自己的）");
    /* 卡面：优先贴**真人图**（2026-10-31 用户要求「用真人图片」）。
       2026-11-01 起手写预设也走这条（用户：「原来的这些人偶我不想要了，
       你把他们全部也显示成真人」）—— `real_thumbs/pNN.jpg` 是给 14 条预设
       生成的真人图，没生成的（或生成失败）才退回离屏三维人偶。 */
    /* 2026-11-03 用户：「用画布替换的时候，是替换人偶动作，下边动作库里的真人缩略图不要替换。」
       —— 所以卡面**一律贴真人原图**，替换只改动作数据，卡面不动。
       改没改过靠「已改」角标 + 悬浮提示告知，不用把照片换成三维人偶。
       ovd 只决定角标，不再决定贴不贴图。 */
    const ovd = (x.src === "gallery" && !!GALLERY_POSES[x.i].__ov) || !!(x.p && x.p.__repl);
    /* 卡被改过名后，真人图仍按**原名**取（__origN），否则改个名字缩略图就丢了。 */
    const tn = (x.p && x.p.__origN) || x.n;
    const real = x.src === "gallery" ? REAL_THUMB[tn] : PRESET_THUMB[tn];
    if (ovd) tips.push("★ 这张卡的动作已被替换过（点角标「已改」可还原原厂）");
    return `<div class="pcard${on ? " on" : ""}" data-pk="${x.key}" title="${tips.join("\n")}">
       ${real
        ? `<img class="pk-img" src="${REAL_BASE}${esc(real)}" alt="" loading="lazy" decoding="async">`
        : `<canvas width="${THUMB_W}" height="${THUMB_H}"></canvas>`}
       ${x.q === "L2" ? '<i class="qbad">L2</i>' : ""}
       ${ovd ? '<i class="qbad qbad-ov" data-ov="1" title="这张卡的动作被你替换过 · 点这里还原原厂">已改</i>' : ""}
       ${isHalf ? '<i class="qbad qbad-half">半</i>' : ""}
       ${bad ? '<i class="qbad qbad-bad">不可用</i>' : ""}
       <div class="nm">${x.n}</div>
     </div>`;
  }).join("");
  const byKey = new Map(list.map((x) => [x.key, x]));
  row.querySelectorAll("[data-pk]").forEach((el) => {
    const x = byKey.get(el.dataset.pk);
    if (!x) return;
    const can = el.querySelector("canvas");
    /* 贴了真人图的卡片没有 canvas，跳过三维烘焙（省一次离屏渲染）。 */
    if (can) {
      /* ti 由 libCards 算好（预设 i / 图库 GAL_BASE+i / 自定义 CUSTOM_BASE+n），
         -1 表示烘焙器那头还没有这个索引，退回二维骨架。 */
      if (x.ti >= 0) thumbPreset(can, x.p.p, x.ti); else thumbPose(can, x.p.p);
    }
    /* 单击 = 载入姿势；双击 = 放大看这张卡的真人图（2026-11-01 用户要求）。
       这里**不用** 220ms 延时那套（素材卡在用）：动作库是高频操作，
       每次点都卡 0.2 秒才上书会很明显。改成「第二下在 320ms 内就当成双击」——
       第一下已经载入姿势了，第二下只是开图，正好是这张卡自己的姿势，不冲突。 */
    let last = 0;
    el.onclick = () => {
      const now = Date.now();
      if (now - last < 320) { last = 0; openLibZoom(x); return; }
      last = now;
      if (x.src === "gallery") applyGallery(x.i); else applyPreset(x.i);
      if (S.libExp) setLibExpand(false);
    };
    /* 「已改」角标：点它 = 还原原厂（2026-11-03）。必须吃掉冒泡，
       否则会同时触发上面那条"载入这张卡"。 */
    const ovEl = el.querySelector("[data-ov]");
    if (ovEl && x.src === "gallery") {
      ovEl.onclick = (e) => {
        e.stopPropagation();
        e.preventDefault();
        revertGalleryCard({ i: x.i, gp: GALLERY_POSES[x.i], id: galIdOf(GALLERY_POSES[x.i], x.i) });
      };
    }
  });
}

/** 双击动作库卡片 → 在**底部**浮出这张卡的真人图（尽量高清）。
 *
 *  高清用 `real_big/`（760×1045 左右），卡片上那张只有 240×330 ——
 *  放大到 700px 宽会糊成一片，用户原话「尽量高清」。
 *  某条还没生成高清图时退回卡片缩略图，实在没有就提示。 */
function openLibZoom(x) {
  const isGal = x.src === "gallery";
  const tn = (x.p && x.p.__origN) || x.n;
  const big = isGal ? REAL_BIG[tn] : PRESET_BIG[tn];
  const small = isGal ? REAL_THUMB[tn] : PRESET_THUMB[tn];
  const src = big ? REAL_BIG_BASE + big : (small ? REAL_BASE + small : "");
  openZoom({
    anchor: "bottom",
    title: x.n + "｜" + (x.g || "姿势"),
    figs: [{ src, none: "这条还没有真人图" }],
    tip: "点画面任意其他地方关闭 · 单击卡片是载入这个姿势",
  });
}

/* ── 底部「素材库」页 ────────────────────────────────────────────────────
 *
 * 卡面用什么图：`ov`（真人 + 半透明骨骼线 + 关节点）优先 —— 这就是用户要的
 * 「真人并且带有骨骼线和节点的图，更直观」。老卡 / 刚识别完还没生成 ov 的，
 * 退回 `photo`（纯原图），至少不会空着。
 *
 * 点一下 = `loadScene(row)`，和左栏点「姿态」完全同一条实现：
 * 画布里摆出来的是三维人偶（自带遮挡和明暗，前后关系天然正确）。
 *
 * ⚠️ 不要在这里重新画骨架：233 张卡的 ov 是离线用 PIL 合成的，
 *    比浏览器里再算一遍 18 点投影快得多，而且线条粗细与出图一致。 */
function renderMatLib() {
  const row = $('[data-r="presetRow"]');
  if (!row) return;
  const list = sceneCards();
  if (!list.length) {
    row.innerHTML = `<div class="lib-empty">
      <b>素材库还是空的</b>
      <span>2026-11-20 起节点不再读取/识别上传图片。用下方「动作库」的 233 张自有卡，或在节点外用识别工具把结果从 pose_in 传入。</span>
    </div>`;
    return;
  }
  row.innerHTML = list.map((s) => {
    const k = kindT(s);
    const src = s.ov || s.photo || "";
    const on = String(S.selScene) === String(s.id);
    const tip = [s.name || "素材", KIND_T[k] + "（" + (k === "shot" ? "勾上才出图" : "只当原料") + "）"]
      .concat(s.data && s.data.dollPng ? ["有皮人图"] : ["皮人图待补渲"])
      .join("\n");
    return `<button class="mcard${on ? " on" : ""}${s.selected ? " picked" : ""}" data-si="${esc(s.id)}" title="${esc(tip)}">
      ${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">` : `<i class="m-none">无图</i>`}
      ${k === "shot" ? '<i class="m-kind s">方案</i>' : ""}
      <b class="m-nm">${esc(s.name || "素材")}</b>
    </button>`;
  }).join("");
  const byId = new Map(list.map((s) => [String(s.id), s]));
  row.querySelectorAll("[data-si]").forEach((el) => {
    const s = byId.get(el.dataset.si);
    if (!s) return;
    el.onclick = () => {
      if (!s.data) { toast("「" + (s.name || "素材") + "」只有图，还没有可编辑数据", "warn"); return; }
      loadScene(s);   // 内部会 renderAll()，选中态跟着刷新
    };
  });
}

function bindPane(pane) {  /* 顶部状态条上的台：手动切操作台 */
  pane.querySelectorAll("[data-op]").forEach((el) => {
    el.onclick = () => setOp(el.dataset.op, "手动切换");
  });
  /* 细分项开合。改版后右面板的 6 个分区是互斥的（一次只画一个），不再需要 S.open；
     还有开合语义的只剩骨骼分区里那些「骨骼自由度」子分组（dof:<组名>）。 */
  pane.querySelectorAll("[data-grp]").forEach((el) => {
    el.onclick = () => {
      const k = el.dataset.grp;
      if (k.startsWith("dof:")) S.openDofGrp[k.slice(4)] = !S.openDofGrp[k.slice(4)];
      renderPane();
    };
  });
  pane.querySelectorAll("[data-fing]").forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.fing;
      S.openFinger[id] = !S.openFinger[id];
      S.selFinger = id;              // 点手指名顺带把它设为「当前手指」，画布上同步高亮
      renderPane(); requestDraw();
    };
  });
  pane.querySelectorAll("[data-fr]").forEach((el) => {
    el.onclick = () => {
      const f = FRAMES[+el.dataset.fr];
      if (!f) return;
      applyFrame(f.w, f.h);
      renderPane(); requestDraw();
    };
  });
  /* 输出画幅：锁定比例开关。点一下翻转，再重建面板把按钮文案/高亮换过来。 */
  pane.querySelectorAll("[data-fl]").forEach((el) => {
    el.onclick = () => { S.frameLock = !S.frameLock; renderPane(); };
  });
  pane.querySelectorAll("[data-sw]").forEach((el) => {
    el.onclick = () => {
      const k = el.dataset.sw;
      if (k in S) S[k] = !S[k];
      if (k === "ground") { syncChar(cur()); requestDraw(); renderPane(); return; }
      renderPane(); requestDraw();
    };
  });
  pane.querySelectorAll('[data-hp]').forEach((el) => {
    el.onclick = () => applyHandPreset(HAND_PRESETS[+el.dataset.hp]);
  });
  pane.querySelectorAll('[data-palm]').forEach((el) => {
    el.onclick = () => applyPalm(PALM_PRESETS[+el.dataset.palm]);
  });
  /* 手指复位。⚠️ 属性名必须是 data-fgr，不能再用 data-fr ——
     data-fr 已经被上面「输出画幅」按钮占用（值是数字下标），
     两个处理器绑在同一个属性上会打架：点画幅按钮会顺手往手部数据里
     塞一个垃圾键（hand.l["0"]），还多记一次历史。 */
  pane.querySelectorAll('[data-fgr]').forEach((el) => {
    el.onclick = () => {
      const c1 = cur(); if (!c1) return;
      pushHist();
      c1.hand[S.selHand][el.dataset.fgr] = { curl: 0.2, spread: 0.5 };
      /* 手动改手指 → 来源标记 manual（与 applyHandPreset 同步，2026-11-03） */
      if (!c1.handSrc) c1.handSrc = { l: null, r: null };
      c1.handSrc[S.selHand] = "manual";
      syncChar(c1); renderPane();
    };
  });
}

/* ── 滑块：统一绑定 ── */
function bindSliders() {
  /* 下面三处都必须挂 ROOT（浮层里就是 shadowRoot），**不能挂 document**：
     Shadow DOM 会把跨边界事件的目标重定向成宿主元素，
     挂在 document 上时 e.target 永远是那个宿主 div，
     closest("[data-a]") / tagName==="INPUT" 全部落空 —— 按钮和滑块会集体失灵。 */
  ROOT.addEventListener("input", (e) => {
    const el = e.target;
    /* 输出画幅的宽/高输入框（type=number）。必须放在下面的 range 判断之前 ——
       否则会被 `type !== "range"` 那一句直接挡掉。 */
    if (el.tagName === "INPUT" && el.type === "number" && el.dataset.wh) {
      setFrameSide(el.dataset.wh, parseFloat(el.value), false);
      return;
    }
    if (el.tagName !== "INPUT" || el.type !== "range") return;
    const c = cur(); if (!c) return;

    const camKey = el.dataset.cam;
    if (camKey) {
      S.cam[camKey] = parseFloat(el.value);
      /* 改出图机位 = 「我要按这个机位出图」→ 编辑视角**永远**跟过来（所见即所得）。
         ⚠️ 2026-10-14：原来写成「自由观察时只悄悄改 S.cam、不动视角」，
         结果就是滑块看着能拖、画面纹丝不动（用户：「机位调节不起作用」）——
         因为只要之前滚过滚轮 / 拖过一次空白，freeLook 就一直是 true。
         现在一律 syncView()：顺手把 freeLook 收回来，提示条也跟着消失。 */
      syncView();
      syncCamUI(); requestDraw();
      renderPoseTag();      // 拖过滑块就不再等于任何预设 → 浮层的「镜头 · xx」要清掉
      return;
    }

    const attr = el.dataset.attr;
    if (attr) {   // 手指（f_<id>_c / f_<id>_s）
      const id = attr.split("_")[1];
      const kk = attr.split("_")[2];
      const st = c.hand[S.selHand][id];
      /* 防御：只有手指滑块该带 data-attr。2026-10-13 之前站位滑块误带了这个属性，
         走到这里 st 是 undefined，写 st.spread 抛 TypeError，整个滑块就「没反应」了。 */
      if (!st || (kk !== "c" && kk !== "s")) return;
      /* 用户一动手，逐关节（E4 的 `jt`）就作废 —— 不清掉的话 applyFingers 优先读 jt，
         滑块拖了没反应（2026-11-04）。清掉即退回「curl × FINGERS.max[i]」，
         这是用户能预期的：拖滑块 = 接管这根手指。
         `jtSrc` 同时标 manual：写卡时这根指只留 curl，不再把公式值固化成 joints
         （GPT 第 10 轮 Q3：只有用户真正修改过的指才由用户数据决定）。 */
      st.jt = null;
      st.jtSrc = "manual";
      if (kk === "c") st.curl = parseInt(el.value, 10) / 100;
      else st.spread = parseInt(el.value, 10) / 100;
      const lab = $(`[data-r="${attr}"]`);
      if (lab) lab.textContent = el.value + "%";
      const mini = $(`[data-fing="${id}"] .mini`);
      if (mini) mini.textContent = Math.round(st.curl * 100) + "%";
      syncChar(c); requestDraw();
      return;
    }

    const k = el.dataset.k;
    if (!k) return;
    const num = parseFloat(el.value);

    if (k === "xfX") { c.xf.x = num; }
    else if (k === "xfY") {
      c.xf.y = num;
      /* 贴地会每帧接管 xf.y（syncChar），必须关掉 —— 跟 Shift+拖一个规矩。
         只摘开关的 class、不 renderPane：重画面板会把手里这个 input 换掉。 */
      if (S.ground) {
        S.ground = false;
        const swEl = $('[data-sw="ground"]');
        if (swEl) swEl.classList.remove("on");
        toast("已关闭「贴地」：高度改由这个滑块定");
      }
    }
    else if (k === "xfZ") { c.xf.z = num; }
    else if (k === "xfRy") { c.xf.ry = num; }
    else if (k === "xfSc") { c.xf.scale = num; }
    else c.pose[k] = num;

    const lab = $(`[data-r="v_${k}"]`);
    if (lab) lab.textContent = (k === "xfX" || k === "xfY" || k === "xfZ") ? num.toFixed(2) + " m"
      : k === "xfSc" ? num.toFixed(2) + " ×"
      : Math.round(num) + "°";

    syncChar(c); requestDraw();
  });
  /* 宽/高输入框失焦或回车时做一次规范化：把 719 纠正成 720、越界的夹回范围。
     打字过程中（input 事件）不做，否则敲「7」会被立刻改成 64，根本没法输入。 */
  ROOT.addEventListener("change", (e) => {
    const el = e.target;
    if (el.tagName === "INPUT" && el.type === "number" && el.dataset.wh) {
      setFrameSide(el.dataset.wh, parseFloat(el.value), true);
    }
  });
  // 滑块按下时记一次历史（每个动作一条）
  ROOT.addEventListener("pointerdown", (e) => {
    if (e.target.tagName === "INPUT" && e.target.type === "range") pushHist();
  }, true);
}

/* ═══════════════════ 10. 顶栏 / 工具按钮 ═══════════════════ */

function bindTop() {
  ROOT.addEventListener("click", (e) => {
    /* 右栏两个切页（精细控制 ｜ 已选姿态）。它不是 data-a 动作按钮，得先拦下来，
       否则会被下面那句 `if (!el) return` 直接丢掉。 */
    const rt = e.target.closest("[data-rtab]");
    if (rt) {
      if (S.rtab !== rt.dataset.rtab) {
        S.rtab = rt.dataset.rtab;
        renderPane();
        requestDraw();
      }
      return;
    }
    const el = e.target.closest("[data-a]");
    if (!el) return;
    const a = el.dataset.a;
    const c = cur();
    /* 2026-11-01：素材页的「姿势 / 镜头 / 组合」三颗「存为…」已随二级页一起删除。
       存素材的唯一入口是画布右上角「＋ 添加」（见 addToLibrary）。 */
    if (a === "undo") return undo();
    /* 2026-11-03：顶栏「重做」不再是前进，而是回到刚载入时的样子（用户定义） */
    if (a === "redo") return resetToLoaded();
    /* 左侧栏收起 / 展开：收起后 #app 的列宽从 212px 变成 34px，
       中间三维区一下子多出将近 180px —— 需求记录 1.3。 */
    if (a === "toggleLeft") {
      const root = $("#app");
      if (!root) return;
      const on = root.classList.toggle("left-cl");
      const b = $('[data-a="toggleLeft"]');
      if (b) {
        b.innerHTML = on ? "&#187;" : "&#171;";
        b.title = on ? "展开左侧栏" : "收起左侧栏，中间操作空间更大";
      }
      resize();
      requestDraw();
      return;
    }
    if (a === "backToCam") return backToCam();
    /* 原「恢复」键已删（2026-11-03），语义并进「重做」；留着这条以防旧页面缓存还发这个动作 */
    if (a === "restorePose") return resetToLoaded();
    /* 「保存人物」按钮 2026-10-18 删除（用户同意）：它原来只弹 toast、什么都没存
       （假按钮），单人物时与「更新这张」重复，多人物时「更新这张」本来就存全员。 */
    /* 2026-10-29：这四个按钮已从顶栏删除（见 index.html 那段注释）。
       saveSceneCard / exportPose 两个函数本身留着 —— 勾选流程和小工具还在用。 */
    if (a === "exportPose") return exportPose();
    if (a === "renameScene") {
      const n = prompt("场景名称", S.sceneName);
      if (n) { S.sceneName = n; $('[data-r="sceneName"]').textContent = n; }
      return;
    }
    if (a === "addChar" || a === "addCharBatch") return addChar(a === "addCharBatch");
    if (a === "renameChar") {
      const n = prompt("人物名称", c.name);
      if (n) { pushHist(); c.name = n; renderAll(); }
      return;
    }
    if (a === "charUp" || a === "charDown") {
      const d = a === "charUp" ? -1 : 1;
      const t = S.curChar + d;
      if (t < 0 || t >= chars.length) return;
      pushHist();
      [chars[S.curChar], chars[t]] = [chars[t], chars[S.curChar]];
      S.curChar = t;
      renderAll();
      return;
    }
    if (a === "delChar") {
      if (chars.length <= 1) return toast("至少要留一个人物", "warn");
      pushHist();
      const [rm] = chars.splice(S.curChar, 1);
      scene3.remove(rm.mesh);
      S.curChar = Math.max(0, S.curChar - 1);
      renderAll();
      return toast("已删除 " + rm.name);
    }
    /* ⚠️ 2026-10-14 用户要求删掉的六个按钮，对应的处理分支一并不留：
     *   viewFront / viewSide / viewBack —— 视角预设（镜头库有机位卡片，重复入口）
     *   toggleBone / toggleGrid —— 「显示骨骼」「地面网格」（默认显示，不需要开关）
     *   focusChar —— 「聚焦人物」（没有实际作用）
     *   还有画布上方的 data-t="joint" / data-t="hand" 两个芯片（见文件末尾的绑定块）。 */
    if (a === "deselect") { S.selJoint = null; renderPane(); requestDraw(); return; }
    if (a === "resetJoint") {
      const j = JOINT_BY_ID[S.selJoint];
      pushHist();
      for (const k of j.dofs) c.pose[k] = 0;
      syncChar(c); renderAll();
      return;
    }
    if (a === "toggleLibExpand") { setLibExpand(!S.libExp); return; }
    if (a === "toggleSym") { S.sym = !S.sym; renderPane(); return; }
    if (a === "handL" || a === "handR") { S.selHand = a === "handL" ? "l" : "r"; S.qhandSide = S.selHand; S.selFinger = null; renderPane(); requestDraw(); return; }
    if (a === "handBoth") { S.qhandSide = "both"; S.selFinger = null; renderPane(); requestDraw(); return; }
    if (a === "focusHand") { focusHand(); return; }
    if (a === "camReset") {
      S.cam = { az: -16, el: 8, dist: 3.7, look: { x: cur().xf.x, y: 0.95, z: cur().xf.z }, fov: 38, roll: 0 };
      syncView();
      syncCamUI(); renderPane(); requestDraw();
      return;
    }
    if (a === "sym") return doSym();
    if (a === "reset") return doReset();
    /* 「全部收起」：改版后右面板只剩一个分区，收的是**分区里的细分项** ——
       骨骼自由度子分组 + 手部五指。 */
    if (a === "collapseAll") {
      S.openDofGrp = {};
      S.openFinger = {};
      renderPane();
      return;
    }
    /* 2026-10-29 用户要求顶栏只留四个键：
       撤销 / 重做（在上面统一绑）/ 恢复姿态 / 添加到自定义。
       「更新这张」「存为新版本」「导出姿态数据」「发送到 ComfyUI」四个按钮整批删除：
       前三者的功能现在由画布右上角的「加入输出」勾选框承担（勾上就自动收进方案区并参与输出），
       「发送」更是多余 —— 勾选那一刻 writeActivePose 已经把数据写进节点了。
       想导出姿态数据的老入口保留在 window.__BUCHI.buildPoseData（控制台可用）。 */
    if (a === "addCustom") {
      pushHist();
      const nm = prompt("给这个动作起个名字", c.presetName || "我的动作");
      if (!nm) return;
      const item = { n: nm, g: "自定义", p: { ...c.pose } };
      PRESETS.push(item);
      /* ⚠️ 同步塞进烘焙器的索引空间（LIB_ALL 的第三段），否则这张卡的缩略图会
         去取一个**别人的**索引 —— 以前就是这样：存完新动作，那张卡的缩略图
         烘的是图库第一张的姿势。 */
      LIB_ALL.push(item);
      S.cat = "自定义";
      renderBottom();
      /* 让烘焙器把新增的这一张补上（bakeAll 会跳过已缓存的，只烘缺的） */
      if (baker) baker.bakeAll();
      return toast("已添加到自定义：" + nm, "ok");
    }
  });

  /* ⚠️ 2026-10-14：画布上方那两个芯片（data-t="joint" 拖动关节 / data-t="hand" 手部编辑）
     已随整行工具栏一起删除，这个绑定块随之去掉。S.tool 从此恒为 "pose"，
     手部编辑改走右面板「手部」分区里的逐指滑块与手势预设。 */

  /* 底部模板条：滚轮一次滚一张（用户 2026-10-13：「就像拉动滑杆一样，顺序不要变」）。
   *  ⚠️ 为什么不靠 preventDefault 拦原生滚动：实测（CDP 真实事件 + 合成事件都试了）
   *  preventDefault 置了位、浏览器照样横滚，平滑 scrollBy 还会被原生滚动一把打断，
   *  最终位置 = 原生滚了多少，完全不受控。所以改成「对齐」：
   *  攒够一格滚轮量 → 算出目标格（当前格 ± 一张卡）→ 连纠几帧 scrollTo，
   *  不管原生拦不拦、滚了多少，最后都停在整数格上。一次一张，像滑杆。
   *  只改 scrollLeft，不碰 DOM —— 卡片顺序永远和 data.mjs 里的数组一致。 */
  const prow = $('[data-r="presetRow"]');
  if (prow) {
    let acc = 0;
    prow.addEventListener("wheel", (e) => {
      if (S.libExp) return;                     // 多行展开态保留正常纵向滚动
      e.preventDefault();                       // 拦得到更好；拦不到也不影响最终位置
      acc += e.deltaY;
      if (Math.abs(acc) < 60) return;           // 没攒够一格，不动（挡掉触控板微抖）
      const dir = acc > 0 ? 1 : -1;
      acc = 0;
      const step = (prow.firstElementChild ? prow.firstElementChild.getBoundingClientRect().width : 128) + 10;
      const max = Math.max(0, prow.scrollWidth - prow.clientWidth);
      /* 注意：监听器跑在默认动作之前，此刻的 scrollLeft 还是「滚动前」的位置 */
      const target = clamp(Math.round(prow.scrollLeft / step) * step + dir * step, 0, max);
      let frames = 0;
      const fix = () => {
        if (Math.abs(prow.scrollLeft - target) > 2 && frames++ < 15) {
          prow.scrollTo({ left: target, behavior: "auto" });
          requestAnimationFrame(fix);           // 原生滚动晚一两帧落地，接着纠
        }
      };
      requestAnimationFrame(fix);
    }, { passive: false });
  }
}

/* ⚠️ 2026-10-14：setView()（正面 / 侧面 / 背面 三个标准观察视角）已整体删除 ——
 *  用户：「左上方正面、侧面、背面删掉，这些都在镜头库可以设置，属于重复」。
 *  想换角度看人偶：拖画布 / 滚轮（编辑视角，不动出图机位）；
 *  想真的换出图角度：镜头库的机位卡片，或右面板「镜头」分区的滑块。
 *  它的副产品 viewName（front|side|back|free）也一并没用了 ——
 *  「自由观察」胶囊现在只看 S.freeLook 一个条件。 */

/** 把镜头推到手上 —— **只动编辑视角，不动出图机位**。
 * 旧版直接改 S.cam，编完手出图机位就变成手部特写，身体关键点全跑出画幅。 */
function focusHand() {
  const c = cur(); if (!c) return;
  const side = S.selHand;
  const w = jointWorld(c, side === "l" ? "hand_l" : "hand_r");
  if (!w) return;

  // 掌心 ≈ 五根指根的重心（比「腕 + 硬编码偏移」稳，手臂抬起放下都跟得住）
  let sx = 0, sy = 0, sz = 0, n = 0;
  for (const fg of FINGERS) {
    const p = fingerWorld(c, `${fg.id}_01_${side}`);
    if (p) { sx += p.x; sy += p.y; sz += p.z; n++; }
  }
  const palm = n ? { x: sx / n, y: sy / n, z: sz / n } : w;

  // 手长 = 腕 → 中指尖；镜头距离按手长自适应，大手小手都能填满画面
  const tip = fingerWorld(c, `middle_03_${side}`);
  const span = tip ? Math.hypot(tip.x - w.x, tip.y - w.y, tip.z - w.z) : 0.19;

  /* ⚠️ 2026-11-03 视角合并后，这是**全项目唯一**允许"看到的不是出图"的地方（用户拍板：
     手部特写当放大镜，不进出图机位）。所以只写 S.view、绝不 syncView()，
     顶栏会亮「手部特写中」并给「退出特写」按钮，Esc 也能退（见 keydown）。 */
  S.view.look = palm;
  // 4.3 倍手长：手占画面约六成，周围留一点小臂当参照（3.2 倍会顶满整个画面，
  // 看起来像一只悬空的怪手，反而判断不出在动哪根指头）
  S.view.dist = clamp(span * 4.3, 0.22, 2.0);
  S.view.fov = 34;
  updFreeBadge();
  renderPane(); requestDraw();
}

function addChar(batch) {
  pushHist();
  const n = chars.length;
  const name = "人物 " + (n + 1);
  const c = makeChar(name, n * 0.95);
  const idx = chars.length;
  chars.push(c);
  attachDoll(c, PAL[idx % PAL.length]);
  S.curChar = idx;
  renderAll();
  toast(batch ? "批量导入：已添加 1 个（原型限每个占位）" : "已导入人物参考图 → " + name, "ok");
}

/* ═══════════════════ 11. 导出给 ComfyUI ═══════════════════ */

/**
 * 组装发给节点的完整数据。存进工作流的就是这个对象。
 *
 * 里面最关键的是 people[i].body / hands —— **已经投影好的 2D 像素坐标**。
 * 后端只负责按坐标画线和点，不重新投影，所以「界面里看到的」和「出图的」
 * 不可能不一致。改这里的字段名，后端 nodes.py 要一起改。
 */
function buildPoseData(opts = {}) {
  const cam = camObj(S.cam);
  const { w: W, h: H } = S.frame;
  const data = {
    version: 1,
    generator: "Image Director-Buchi",
    scene: S.sceneName,
    frame: { w: W, h: H },
    camera: {
      az: S.cam.az, el: S.cam.el, dist: S.cam.dist, fov: S.cam.fov, roll: S.cam.roll,
      look: { ...S.cam.look },
    },
    /* 原图内参（S1）：只记「识别这张照片时用的是多少度」，出图不用它。
       null 是合法值 —— 表示这张不是照片识别来的、或者原图没带内参。 */
    photoCam: S.photoCam || null,
    /* 腕轴接触修正的审计记录（2026-11-08 · R33）：只记「哪根轴、转了多少、改前改后
       各多少点、画面位移多少」，`basePose` 是修正前的**完整原始姿态**，可整段回退。
       出图完全不读这个字段（节点只认 18 点/手型/机位），加它不改一个像素。 */
    people: chars.map((c, i) => {
      const p = exportPerson(c, doll, cam, W, H, i);
      const fx = c.wristYawFix;
      if (fx) {
        p.wristYawFix = {
          version: fx.version || null,
          at: fx.at || null,
          applied: !!(fx.sides && fx.sides.length),
          /* GPT 第 35 轮 Q2：触发 ≠ 写入。没写的时候必须留下「为什么没写」，
             否则事后无法区分「这张卡干净」和「这张卡有缺陷但没解」。 */
          reason: fx.reason || null,
          statuses: fx.statuses || null,
          sides: (fx.sides || []).map((s) => ({
            side: s.side, deg: s.deg, inside: s.inside, pressMax: s.pressMax,
            pressMed: s.pressMed, driftMax: s.driftMax, driftCtr: s.driftCtr,
            wristPx: s.wristPx, elbowPx: s.elbowPx, hideInfo: s.hideInfo || null,
          })),
          basePose: fx.basePose || null,
        };
      }
      return p;
    }),
  };

  /* ── S8/WP3（2026-11-07）：镜头与构图总账 ──
     三段相机分开写，谁都不能冒名顶替：
       out  = 真正投影这 18 点的机位（全已知，唯一决定出图）
       edit = 你正在转的视角（只影响看，不影响出图；未自由观察时为 null = 同源）
       fit  = 识别照片时假设的机位（原图机位不可得的部分一律 null + degrade）
     主体块给的是**画幅事实**：位置/占比/四边余量/裁切/景别，供后续出图直接读。
     这个块是纯描述，不参与任何拟合或校验，加它不会改出图一个像素。 */
  try {
    const _rep = refSkel && refSkel.report ? refSkel.report : null;
    data.lens = lensOf({
      W, H,
      cam: { az: S.cam.az, el: S.cam.el, dist: S.cam.dist, fov: S.cam.fov, roll: S.cam.roll, look: S.cam.look },
      editCam: S.freeLook
        ? { az: S.view.az, el: S.view.el, dist: S.view.dist, fov: S.view.fov, roll: S.view.roll }
        : null,
      photoCam: S.photoCam || null,
      kPx: _rep ? (_rep.metersPerPx != null ? _rep.metersPerPx : (_rep.kPx != null ? _rep.kPx : null)) : null,
      depth: _rep ? (_rep.depth != null ? _rep.depth : null) : null,
      half: !!(refSkel && refSkel.half),
      people: data.people,
    });
  } catch (e) { console.warn("[Buchi] 镜头块组装失败（不影响出图）", e); }

  /* ── E7：统一校验（2026-11-04）──
   * 所有模块的结论在这里汇一次，**出图前**就落成一份体检表，而不是等用户
   * 看到画错再回头找原因。结果挂到 `data.audit`：后端 nodes.py 只读
   * people[].body / hands，多出来这个键不影响出图，但存进工作流后能追溯。
   *
   * 拟合报告只在「照片刚载入、姿势还没被改过」时才对应得上 —— refSkel 就是
   * 那个时刻的快照，refKey 是当时的姿态指纹。姿势一改，refSkel 会被 syncChar
   * 清掉（见 535 行），这里自然也拿不到，相关项标 na 而不是拿旧报告硬套。 */
  let audit = null;
  try {
    const rep = refSkel && refKey !== null && chars.length && poseKeyOf(chars[0]) === refKey
      ? refSkel.report : null;
    audit = auditExport(data, { fit: rep });
    data.audit = {
      ok: audit.ok,
      fails: audit.fails,
      warns: audit.warns,
      conflicts: audit.conflicts,
      items: audit.items,
    };
    if (!audit.ok) toast(audit.summary, "warn");
    else console.info("[Buchi] " + audit.summary
      + (audit.conflicts.length ? "；覆盖/回滚 " + audit.conflicts.length + " 处" : ""));
    /* 有异常项但能出图 → 只进控制台，不打扰（用户 2026-10-13：「这些提醒都不要」） */
    if (audit.ok && audit.warns.length) console.info("[Buchi] 提示：" + audit.warns.join("、"));
  } catch (e) { console.warn("[Buchi] 出图校验异常（不影响出图）", e); }
  /* opts.auditOnly 给调试口用：只体检不导出文件 */
  return opts.auditOnly ? { data, audit } : data;
}

function exportPose() {
  const data = buildPoseData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "姿态数据-" + S.sceneName + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  const n = data.people.reduce((s, p) => s + p.body.filter((k) => k[2] > 0).length, 0);
  toast(`姿态数据已导出（${n} 个身体关键点在画面内）`, "ok");
}

/* ═══════════════════ 11. 启动 ═══════════════════ */

async function boot() {
  initGL();
  bindCanvas();
  bindSliders();
  bindTop();
  $('[data-r="search"]').addEventListener("input", (e) => { S.search = e.target.value; renderBottom(); });
  /* 画布右上角「＋ 添加」（2026-10-31 从「加入输出」勾选框改过来）。
     原来是 change 事件（checkbox），现在是普通按钮 —— click 就够了。 */
  /* ⚠️ 2026-11-03：画布右上角那块「⇄ 替换 / ＋ 添加 / 姿势名」整块删除（用户要求）。
     替换和添加都搬进右栏「库管理」，这里不再有按钮可绑。
     下面两件按顺序来：先合并动作覆盖，再合并库元数据（改名 / 分类 / 删除 / 自建卡）——
     后者会把自建卡 push 进数组，所以必须在烘焙器和 renderAll 之前完成。 */
  await loadGalleryOverrides();
  const gotLib = await loadLibraryMeta();
  applyLibraryMeta((it) => {
    /* 自建动作要进烘焙器的索引空间（LIB_ALL 第三段），否则它的缩略图会去烘别人的姿势 */
    if (!LIB_ALL.includes(it)) LIB_ALL.push(it);
  });
  if (!gotLib) console.warn("[图像导演台] 库管理元数据没读到（后端未就绪？），按原厂库显示");

  new ResizeObserver(() => { resize(); requestDraw(); }).observe($('[data-r="stage"]'));
  // 键盘快捷键只在浮层开着时生效 —— 否则会把 ComfyUI 自己的 Ctrl+Z 撤销吃掉
  window.addEventListener("keydown", (e) => {
    if (!isActive()) return;
    /* Ctrl+Z 撤销；Ctrl+Shift+Z / Ctrl+Y 都是「回到刚载入时」—— 前进已取消 */
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? resetToLoaded() : undo(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); resetToLoaded(); }
    /* 空格 = 转编辑视角的修饰键（空格 + 左键拖，§8.5）。按住期间要吃掉默认的翻页滚动。 */
    if (e.code === "Space") { S.space = true; e.preventDefault(); }
    /* P = 掌向染色开关（掌心红 / 手背蓝）。输入框里打字不触发。
       这是第64轮加的「用眼睛验收」入口 —— 之前靠探针判掌向，判据错了三次。 */
    if (e.key && e.key.toLowerCase() === "p" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      S.palmDebug = !S.palmDebug;
      const rep = palmPaint(S.palmDebug, S.palmDebugSide || null);
      requestDraw();
      console.log("[PALM-DEBUG]", S.palmDebug ? rep : "off");
    }
    if (e.key === "Escape") {
      /* 2026-11-03：手部特写优先退出（放大镜态 → 回出图机位），再管关节选中。 */
      if (inZoom()) { e.preventDefault(); backToCam(); return; }
      /* 抽屉开着就先关抽屉 —— 它盖在画布上，用户按 Esc 一定是想关它。 */
      S.selJoint = null; S.selFinger = null; renderPane(); requestDraw();
    }
  });
  window.addEventListener("keyup", (e) => { if (e.code === "Space") S.space = false; });
  // 切走窗口时松开空格（否则回来还以为是按住的）
  window.addEventListener("blur", () => { S.space = false; });

  $('[data-r="loadMask"]').classList.add("show");
  try {
    doll = await loadDoll(DOLL_URL);
  } catch (err) {
    $('[data-r="loadMask"]').innerHTML = `<i style="color:#e8615a">人偶资源加载失败：${err.message}</i>`;
    return;
  }

  /* 2026-10-18 用户：「一打开导演台里边是两个人偶，我只要一个」。
     第二具原本是演示多人物功能用的（还摆了个叉腰），改成只开一具，
     要第二个随时点「添加人物」。 */
  chars.push(makeChar("人物 1", 0));
  attachDoll(chars[0], PAL[0]);

  $('[data-r="loadMask"]').classList.remove("show");

  /* 底部动作库的缩略图改成「中间那具人偶」的缩小版。人偶资源现在才拿到，
     所以只能建在这里；烘是后台分片的，不挡启动，卡片会一张张长出来。
     放在 renderAll() 之前，第一屏的卡片就直接走新路径。
     ⚠️ `window.__BUCHI_NOBAKER__`：自动化脚本（bake_dolls.mjs 批量补渲人偶图）要
     独占同一个 WebGL 上下文逐张出图，这 250 张缩略图的后台烘焙会跟它抢渲染器、
     把主线程占死（2026-11-01 实测 CDP 的 evaluate 一起挂住 8 分钟）。
     正常使用没人会设这个开关，行为不变。 */
  if (!window.__BUCHI_NOBAKER__) {
    startThumbBaker();
    /* 镜头库预览同理：人偶站姿真渲 19 张。提前烘（不等用户点进镜头库），
       等真进库时多半已经烘好了，卡片一开就是皮偶人。 */
    startCamBaker();
  }

  const qbar = $('[data-r="qhandBar"]');
  if (qbar) {
    qbar.querySelectorAll("[data-qhside]").forEach((btn) => {
      btn.onclick = () => {
        S.qhandSide = btn.dataset.qhside;
        qbar.querySelectorAll("[data-qhside]").forEach((b) => b.classList.toggle("on", b === btn));
        if (S.qhandSide === "l" || S.qhandSide === "r") S.selHand = S.qhandSide;
        requestDraw();
      };
    });
    qbar.querySelectorAll("[data-qh]").forEach((btn) => {
      btn.onclick = () => applyQuickHand(btn.dataset.qh);
    });
  }

  resize();
  hist.push(snapshot());
  renderAll();
  requestDraw();
  markBase();          // 一上来的这具人偶 = 「重做」能回到的最初状态
  fetch("/buchi_director/status").then((r) => (r.ok ? r.json() : null)).then((st) => {
    const el = $('[data-r="modelWarn"]');
    if (!el || !st) return;
    const miss = (st.helpers && st.helpers.missing_required) || [];
    if (miss.includes("yolox_l.onnx")) {
      el.textContent = "缺 yolox_l.onnx · 多人检测已退回单人";
      el.title = "未找到 yolox_l.onnx，识别图片时自动降级为单人全图模式；不影响手摆人偶与动作库";
      el.hidden = false;
    } else if (!st.ok && st.reason) {
      el.textContent = "识别模型未就绪";
      el.title = st.reason;
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  }).catch(() => {});
  console.log("[BUCHI 图片导演台] UI 原型已就绪 —", doll.bones.length, "根骨骼");
}

/* ── 就绪信号 ──
 * boot() 是异步的：它要先把三维人偶（GLTF）下载完，才建得出人物。
 * 而宿主那边 `await import("app.mjs")` 在**模块体执行完**就返回了 ——
 * 那时 boot() 还在等下载。
 * 于是「浮层刚打开就点一张场景图」会撞上：chars 还是空的、doll 还是 null，
 * applySceneData 会走到 attachDoll(null) 上直接抛。
 * 所以这里给宿主机一个可以 await 的承诺，宿主要等它亮。
 * 加载失败也 resolve（否则宿主要一直干等）——返回 false 表示没起来。
 */
let resolveReady;
window.__BUCHI_READY__ = new Promise((r) => { resolveReady = r; });

boot().then(
  /* boot 里资源加载失败是「提前 return」而不是抛 —— 所以用 doll 到底有没有
     来判定成没成，别信 then 就一定成功。 */
  () => { try { resolveReady(!!doll); } catch (e) { /* 只 resolve 一次 */ } },
  (e) => {
    console.error(e);
    const m = $('[data-r="loadMask"]');
    if (m) { m.classList.add("show"); m.innerHTML = `<i style="color:#e8615a">启动失败：${e.message}</i>`; }
    try { resolveReady(false); } catch (e2) { /* 只 resolve 一次 */ }
  }
);

/* ═══════════════════ 12. 调试入口 ═══════════════════
 * 控制台里可以 __BUCHI.dump() 看当前状态。
 * 下面几个坐标函数是给自动化测试用的：手柄画在哪里、点的就是哪里，
 * 这样才能证明「点得中、拖得动」，而不是看截图猜。
 */
/* ═══════════════ 9. 场景卡片 ↔ 宿主（ComfyUI 节点） ═══════════════
 *
 * 分工：
 *   节点上的卡片区（宿主 web/js/image_director.js）是**数据的家** ——
 *   场景卡片、全选、✕ 删除、↑↓ 排序都在那边，数据跟着工作流保存。
 *   浮层这边只负责「显示素材 + 载入编辑 + 把编辑结果存回去」。
 *
 * 两边靠 window.__BUCHI_API__ 通话，独立跑原型页时它是 undefined，
 * 这时左栏为空、保存场景只弹提示 —— 不会报错。
 */

/** 宿主注入的接口。 */
const HOST = () => window.__BUCHI_API__ || null;

/** 节点卡片区里的场景素材（左栏显示的就是它）。 */
function sceneCards() {
  try { const h = HOST(); return (h && h.scenes && h.scenes()) || []; } catch (e) { return []; }
}

/* 卡片类型（S7，2026-10-30）：材质 / 姿势 / 镜头 / 组合。
 * 浮层这里要自己认一遍 —— 宿主那边的 `kindOf` 在 web/js 里，跨文件拿不到。
 * 缺省一律当 "shot"：没有 kind 字段的老卡是"方案"，这个 fallback 和宿主保持一致。 */
const KIND_T = { material: "素材", pose: "姿势", camera: "镜头", shot: "组合" };
function kindT(s) {
  const k = s && s.kind;
  return KIND_T[k] ? k : "shot";
}

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/* ── 姿态骨骼图缩略图 ──
 * 用和出图**完全同一套**关键点（keypointsOf）和同一套配色来画，
 * 所以缩略图上手在哪、出图的手就必然在哪 —— 不是另画一张示意图。 */
/** 把一份 18 点 + 双手关键点画到给定 ctx。
 *  出图缩略图（poseThumb）和镜头库的构图预览共用这一份 —— 配色 / 连线顺序只写一遍，
 *  两个地方看到的骨架就不可能长得不一样。 */
function drawKp18(ctx, kp, lw) {
  const on = (p) => !!(p && p[2] > 0);
  ctx.lineCap = "round";
  for (let i = 0; i < LIMB_18.length; i++) {
    const a = kp.body[LIMB_18[i][0]], b = kp.body[LIMB_18[i][1]];
    if (!on(a) || !on(b)) continue;
    ctx.strokeStyle = "rgb(" + COLOR_18[i].join(",") + ")";
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  }
  for (let i = 0; i < kp.body.length; i++) {
    const p = kp.body[i];
    if (!on(p)) continue;
    ctx.fillStyle = "rgb(" + COLOR_18[i].join(",") + ")";
    ctx.beginPath(); ctx.arc(p[0], p[1], lw, 0, 7); ctx.fill();
  }
  for (const side of ["l", "r"]) {
    const pts = kp.hands[side];
    if (!pts) continue;
    for (let i = 0; i < HAND_EDGE_21.length; i++) {
      const a = pts[HAND_EDGE_21[i][0]], b = pts[HAND_EDGE_21[i][1]];
      if (!on(a) || !on(b)) continue;
      ctx.strokeStyle = "rgb(" + HAND_COLORS[i >> 2].join(",") + ")";
      ctx.lineWidth = lw * 0.75;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    }
  }
}

/** 指定相机下的骨骼图（poseThumb 的内核；镜头库预览也走这里）。 */
function poseThumbWith(cam, W, H) {
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  for (const c of chars) {
    if (!c.ready) continue;
    drawKp18(ctx, keypointsOf(c, doll, cam, W, H), 2);
  }
  return cv.toDataURL("image/jpeg", 0.82);
}

function poseThumb(W, H) {
  return poseThumbWith(camObj(S.cam), W, H);
}

/** 镜头库卡片的构图预览：**这个机位拍到的皮偶人**。
 *
 *  2026-10-30 第一版是 OpenPose 骨架（现场投影 keypointsOf）—— 用户当场否掉：
 *  「在镜头库里的我要的是皮偶人 不是姿势图」。骨架读不出胖瘦、朝向、遮挡，
 *  挑机位时要看的是「这具人偶在这个机位下长什么样」。
 *
 *  现在图来自 `cam_thumbs.mjs` 的离屏三维烘焙（和动作卡缩略图同一套做法）：
 *  人偶网格 + 蒙皮、站姿钉死、按预设的 az/el/dist/fov/roll 真渲一遍。
 *  所以镜头卡 / 动作卡 / 画布中间是同一套网格、同一套灯光、同一套机位语言。
 *
 *  ⌛ 烘好之前只有底光 + 取景框（**不拿骨架顶上** —— 用户明确不要姿势图）；
 *  烘完一张回调一张，卡片就一张张浮出来。
 *
 *  @param can 卡片上的 canvas（128×228）
 *  @param i   CAM_PRESETS 的下标 */
function drawCamPreview(can, i, pIn) {
  /* pIn：库管理里给自建镜头卡画预览用（它不在 CAM_PRESETS 的固定段里）；
     不传就是原来的下标取法，行为完全不变。 */
  const p = pIn || CAM_PRESETS[i];
  if (!can || !p) return;
  const ctx = can.getContext("2d");
  const W = can.width, H = can.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#08090e";
  ctx.fillRect(0, 0, W, H);

  /* 画幅（S.frame）在小图里等比内接 —— 横版画幅时能看出「是一条横带」。
     烘焙图的宽高比就是画幅的宽高比（见 cam_thumbs 的 setAspect），所以直接铺满框。 */
  const kf = Math.min(W / S.frame.w, H / S.frame.h);
  const bw = S.frame.w * kf, bh = S.frame.h * kf;
  const x0 = (W - bw) / 2, y0 = (H - bh) / 2;

  const img = camBaker ? camBaker.image(i) : null;
  if (img) {
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y0, bw, bh); ctx.clip();
    /* 框按**画幅**算（它代表出图范围），图按**自己的真实比例**贴。
       两者理论上一相等（改画幅会 setAspect 重烘），但重烘有几十毫秒的窗口，
       旧图还在的时候如果硬拉成框的尺寸，人偶会被纵向放大、脚推出框外。
       所以不等时按 contain 摆（上下或左右留一点），宁可留空也不变形。 */
    let dx = x0, dy = y0, dw = bw, dh = bh;
    const ia = (img.naturalWidth && img.naturalHeight) ? img.naturalWidth / img.naturalHeight : 0;
    const fa = S.frame.w / S.frame.h;
    if (ia && Math.abs(ia - fa) > 0.002) {
      const k = Math.min(bw / img.naturalWidth, bh / img.naturalHeight);
      dw = img.naturalWidth * k; dh = img.naturalHeight * k;
      dx = x0 + (bw - dw) / 2; dy = y0 + (bh - dh) / 2;
    }
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();
  } else {
    /* 还没烘好：留一块带底光的空框。★ 不画骨架兜底 —— 那是「姿势图」。 */
    const glow = ctx.createRadialGradient(x0 + bw * 0.5, y0 + bh * 0.7, 2, x0 + bw * 0.5, y0 + bh * 0.7, bh * 0.6);
    glow.addColorStop(0, "rgba(96, 190, 178, .10)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(x0, y0, bw, bh);
  }

  /* 框外压暗：人偶只在框里才算数 */
  ctx.fillStyle = "rgba(4, 5, 8, .72)";
  ctx.fillRect(0, 0, W, y0); ctx.fillRect(0, y0 + bh, W, H - y0 - bh);
  ctx.fillRect(0, y0, x0, bh); ctx.fillRect(x0 + bw, y0, W - x0 - bw, bh);

  /* 画幅标记：框里才是出图范围。整框描边在 128px 宽的小图上又淡又乱，
     改成四角 L 形取景标记 —— 一眼看出边界，又不压画面。 */
  const arm = Math.max(7, bw * 0.14);
  ctx.strokeStyle = "rgba(255, 168, 64, .58)";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "square";
  for (const [cx, cy, sx, sy] of [
    [x0 + 1, y0 + 1, 1, 1], [x0 + bw - 1, y0 + 1, -1, 1],
    [x0 + 1, y0 + bh - 1, 1, -1], [x0 + bw - 1, y0 + bh - 1, -1, -1],
  ]) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * arm, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * arm);
    ctx.stroke();
  }

  can.dataset.camSrc = img ? "3d" : "none";     // 测试要能分辨「烘好了」和「还没烘」
}

/* ── 此时此刻的屏幕截图（只裁出图框那一块）──
 * 「保存场景」在没接上游图片时就用它当原图列，见需求记录 2-B。 */
function stageShot(W) {
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = Math.max(8, Math.round(W * S.frame.h / S.frame.w));
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#0b0c12";
  ctx.fillRect(0, 0, cv.width, cv.height);
  try {
    camera();
    rev.render(scene3, cam3);                  // 先渲染一次，再读像素
    const src = rev.domElement;
    const sw = src.width, sh = src.height;     // 设备像素
    const k = sh / S.frame.h;
    let bw = S.frame.w * k, x0 = (sw - bw) / 2;
    let sx = x0, sy = 0, scw = bw, sch = sh;
    if (bw > sw || bw < 1) { sx = 0; sy = 0; scw = sw; sch = sh; }   // 框比视野还宽：整屏缩略
    ctx.drawImage(src, sx, sy, scw, sch, 0, 0, cv.width, cv.height);
  } catch (e) { /* 取不到就留底色 */ }
  return cv.toDataURL("image/jpeg", 0.72);
}

/** 组装「收进方案」要交给宿主的那一份数据。
 *
 *  `materialId` 是**从哪张素材改来的**（左栏选中的那张）。
 *  宿主拿到它做两件事：
 *    ① 给那张素材卡打上「已收」的蓝点
 *    ② 保证素材本身不被覆盖 —— 成品另存一张方案
 *  没从素材来（自己从零摆的）就留空。 */
/* ═══════════════════ 人偶图（第 4 个输出） ═══════════════════
 *
 *  2026-10-30 用户：「输出改下，改成人偶图和骨骼图两个输出，
 *  骨骼图用于 OpenPose ControlNet，人偶图给图像内容的模型」。
 *
 *  骨骼图是**给 ControlNet 的**（后端按 2D 关键点画线，前端已经投好）；
 *  人偶图是**给看得懂画面的模型**的 —— 千问那类图像编辑模型读不出彩色骨架，
 *  但看得懂一具有体积、有朝向、有遮挡的皮偶人。
 *
 *  为什么这图只能前端渲：人偶的网格 / 蒙皮 / 材质全在 three.js 这侧，
 *  后端手上只有 2D 像素坐标，把渲染器搬到 Python 等于重写一遍，且必然和界面不一致。
 *
 *  所以走「前端渲 → 落盘 → 后端读」：
 *    ① 保存方案卡时，用**出图机位**（card.data.camera）把当前场景渲成 PNG
 *    ② POST /buchi_director/save_doll，落到 input/_buchi_doll/<hash>.png
 *    ③ 卡片里只记文件名（data.dollPng），run() 按名字读回来
 *
 *  文件名取内容哈希 ⇒ 同一个姿势永远同名，不会越存越多，**也不用加 widget**
 *  （所以老工作流的序列化一点不动）。文件丢了（换机器、清了 input 目录）
 *  run() 就退化成骨骼图，不报错 —— 宁可出个次一点的图，也不要让整个队列挂掉。
 */
const DOLL_BG = 0x2b2e36;      // 中性深灰：人偶是浅灰的，压得住，又不像纯黑那样抢眼
const DOLL_MAX = 1536;         // 人偶图长边上限（832×1216 原样，超过就缩，免得 PNG 过大）
const DOLL_SENT = new Set();   // 本次会话已经传过的文件名，重存同一姿势不再传第二遍

/** 32 位 FNV-1a，拼两轮凑 16 位十六进制 —— 够散，又不依赖 crypto。 */
function dollHash(s) {
  let a = 2166136261 >>> 0, b = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    a = Math.imul(a ^ k, 16777619) >>> 0;
    b = Math.imul(b ^ (k + i), 16777619) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** 按出图机位把当前场景渲成 PNG dataURL。失败返回 ""（调用方当成"没有"处理）。
 *
 *  ⚠️ 借的是主画布的渲染器，所以**每一处改动都要还回去**：
 *  背景色、地面、网格、每个人偶的可见性、渲染尺寸、像素比。
 *  少还一样，用户关掉导演台就会看到画布歪掉（尺寸没还的话最明显）。
 */
function bakeDollPng(data, wantBoth) {
  const miss = () => (wantBoth ? { png: "", thumb: "" } : "");
  if (!rev || !gl || !chars.length || !data || !data.frame) return miss();
  const fw = Math.max(64, Math.round(data.frame.w || S.frame.w));
  const fh = Math.max(64, Math.round(data.frame.h || S.frame.h));
  const k = Math.min(1, DOLL_MAX / Math.max(fw, fh));
  const W = Math.max(64, Math.round(fw * k));
  const H = Math.max(64, Math.round(fh * k));
  const cam = data.camera || S.cam;
  const co = camObj(cam);

  const bgOld = scene3.background;
  const gv = ground3.visible, kv = grid3.visible;
  const vis = chars.map((c) => !!(c.mesh && c.mesh.visible));
  const oldW = gl.width, oldH = gl.height, oldPr = rev.getPixelRatio();
  let url = "", thumb = "";
  try {
    /* 地面和网格是**编辑辅助**，不是画面内容。给图像模型看的时候它们只会添乱
       （模型会把网格当成地砖，把地平线当成构图线）。 */
    ground3.visible = false;
    grid3.visible = false;
    if (groundShadow) groundShadow.visible = false;
    chars.forEach((c) => { if (c.mesh) c.mesh.visible = true; });
    scene3.background = new THREE.Color(DOLL_BG);

    rev.setPixelRatio(1);
    rev.setSize(W, H, false);          // 第三个参数 false = 只改绘制缓冲，不动 CSS 尺寸
    const tc = new THREE.PerspectiveCamera(cam.fov, W / H, 0.05, 200);
    tc.position.set(co.pos.x, co.pos.y, co.pos.z);
    tc.lookAt(co.tgt.x, co.tgt.y, co.tgt.z);
    /* roll 正号 —— 和 camera()、cam_thumbs.mjs 三处必须一致（见 camera() 那段注释） */
    if (cam.roll) tc.rotateZ(cam.roll * D2R);
    tc.updateProjectionMatrix();

    /* 蒙皮矩阵要新鲜：用户可能刚拖完关节、这一帧的 draw() 还没跑 */
    chars.forEach((c) => { if (c.rig && c.rig.bones[0]) c.rig.bones[0].updateMatrixWorld(true); });
    rev.render(scene3, tc);
    url = gl.toDataURL("image/png");
    /* 卡片缩略图必须在**还原之前**从画布上抄下来：
       finally 里的 setSize(oldW, oldH) 会重置绘制缓冲，之后就只剩空白了。 */
    thumb = dollThumbFrom(gl, W, H, cam, fw, fh);
  } catch (e) {
    console.warn("[导演台] 人偶图渲染失败，这次不存人偶图：", e);
    url = "";
  } finally {
    scene3.background = bgOld;
    ground3.visible = gv;
    grid3.visible = kv;
    if (groundShadow) groundShadow.visible = gv;
    chars.forEach((c, i) => { if (c.mesh) c.mesh.visible = vis[i]; });
    rev.setPixelRatio(oldPr);
    rev.setSize(oldW, oldH, false);
    requestDraw();
  }
  return wantBoth ? { png: url, thumb } : url;
}

/* ── 卡片缩略图：人偶 + 骨骼节点 ─────────────────────────────────────
 *
 *  2026-10-30 用户：「这里显示要显示人偶图（人偶里带骨骼节点的）」。
 *
 *  为什么不是直接贴 dollPng：卡片只有 100 来像素宽，纯皮偶人是一团浅灰，
 *  分不清是抬左手还是抬右手；叠上 18 点骨架才看得出姿势，而且和节点真正
 *  出图的那张（OpenPose）是**同一套点**，不会一张一个样。
 *
 *  ⚠️ 骨架只叠在**缩略图**上。第 4 个输出（dollPng 落盘那张）必须保持干净：
 *  它是给千问那类模型看的，画上彩色线会被当成画面内容画进结果。
 *
 *  `src` 是刚渲完的 WebGL 画布（尺寸 W×H），调用点必须在还原尺寸之前。 */
const DOLL_THUMB_W = 176;
function dollThumbFrom(src, W, H, cam, fw, fh) {
  if (!src || !W || !H || !fw || !fh) return "";
  const TW = DOLL_THUMB_W;
  const TH = Math.max(48, Math.round(TW * (fh / fw)));
  const cv = document.createElement("canvas");
  cv.width = TW; cv.height = TH;
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#14161c";
  ctx.fillRect(0, 0, TW, TH);
  try {
    ctx.drawImage(src, 0, 0, W, H, 0, 0, TW, TH);
  } catch (e) {
    return "";
  }
  /* 叠骨架：投影用的是**同一个 camObj**，和上面那台 three 相机同参数
     （fov 垂直、aspect 见 W/H、roll 同向），所以点会正好落在人偶关节上。 */
  try {
    const cm = camObj(cam);
    const lw = Math.max(1.1, TW / 110);
    for (const c of chars) {
      if (!c || !c.ready) continue;
      drawKp18(ctx, keypointsOf(c, doll, cm, TW, TH), lw);
    }
  } catch (e) { /* 骨架叠不上就只显示人偶，不影响保存 */ }
  return cv.toDataURL("image/jpeg", 0.84);
}

/** 给一张要保存的方案卡挂上人偶图：渲一张、算出名字、异步落盘。
 *  文件名写进 `data.dollPng` —— 这是**卡片数据里的一个字段**，不是新 widget，
 *  所以 scenes_json / pose_json 的结构没变，老工作流照样能读。
 *
 *  ⚠️ 调用点只有宿主 `saveScene()` 一处（image_director.js），不是这里。
 *  因为它才是所有方案卡的唯一入口：「更新/存为新版本」走它，
 *  画布右上角「加入输出」勾一下也走它。挂两处会渲两遍。 */
function attachDollImage(data) {
  if (!data || !data.frame || !data.people || !data.people.length) return "";
  const r = bakeDollPng(data, true);
  if (!r || !r.png) return "";
  const url = r.png;
  /* dollPng: undefined 会被 JSON.stringify 丢掉 —— 重复调用时哈希不会变。 */
  const name = "d" + dollHash(JSON.stringify({ ...data, dollPng: undefined })) + ".png";
  data.dollPng = name;
  if (!DOLL_SENT.has(name)) {
    DOLL_SENT.add(name);
    fetch("/buchi_director/save_doll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, png: url }),
    }).then((r2) => r2.json()).then((j) => {
      if (!j || !j.ok) { DOLL_SENT.delete(name); console.warn("[导演台] 人偶图没能落盘：", j); }
    }).catch((e) => { DOLL_SENT.delete(name); console.warn("[导演台] 人偶图上传失败：", e); });
  }
  /* 返回值 = 卡片缩略图（人偶 + 骨骼节点），宿主拿它覆盖 card.pose。
     落盘去重不影响它：同一个姿势重存一次，图还是这张。 */
  return r.thumb;
}

/** 用**卡片自己的数据**渲封面：先临时摆姿，渲完立刻还原。
 *
 *  为什么还要这一个（`bakeDoll` 不够）：`bakeDoll` 假定「编辑器里显示的就是
 *  这张卡」，只对「用户正看着它、按保存」成立。素材卡右上角「↑ 收进方案」
 *  不满足这个前提 —— 用户可能压根没载入过那张素材，那时候直接渲会渲出
 *  上一张卡的姿势，封面比骨架还错。
 *
 *  ⚠️ 摆姿 + 渲染 + 还原都在同一个同步块里完成，浏览器没有机会绘制中间态，
 *     所以用户看不出画面跳；渲不出来的情况退回空串（宿主保留原骨架图）。 */
function bakeDollFor(data) {
  if (!data || !data.frame || !data.people || !data.people.length) return "";
  /* 人数不一致就别折腾：补人偶要 attachDoll、删人偶要出 scene3，为一张封面
     不值当，直接退回骨架图。 */
  if (chars.length !== data.people.length) return "";
  const back = snapshot();
  let thumb = "";
  try {
    applyPeopleToChars(data.people);
    thumb = attachDollImage(data);
  } catch (e) {
    console.warn("[导演台] 按卡片数据渲封面失败，这张保留骨架图：", e);
  } finally {
    applySnap(back);
  }
  return thumb;
}

function buildSceneCard() {
  const h = HOST();
  let from = "";
  if (S.selScene && h && typeof h.scenes === "function") {
    const it = (h.scenes() || []).find((x) => x.id === S.selScene);
    if (it && it.kind === "material") from = it.id;
  }
  return {
    name: S.sceneName,
    pose: poseThumb(140, Math.max(90, Math.round(140 * S.frame.h / S.frame.w))),
    photo: stageShot(220),
    data: buildPoseData(),
    materialId: from,
    /* 来源（第 2 批）：从素材改来的记「手改」，套过动作库的记「预设」，
       其余从零摆的记「自建」。真正的判定权还在宿主那侧 ——
       覆盖一张「识别」卡时它会把 origin 改判成「手改」（见 saveScene）。 */
    origin: from ? "edit" : (S.poseSrc === "preset" ? "preset" : "scratch"),
  };
}

/** 把一份 `people[]` 摆到**当前已有的人偶**身上。
 *
 *  只动人物本身（姿势 / 站位 / 比例 / 体型），不碰机位、画幅、`S.selScene`。
 *  两条路共用它：`applySceneData` 载入卡片时，以及 `bakeDollFor` 临时摆姿渲封面时
 *  （后者渲完会 `applySnap` 还原，用户看不到画面跳）。
 *
 *  ⚠️ 调用前 `chars.length` 必须已经和 `people.length` 对齐 —— 这里不建人偶
 *     ／不删人偶（建要 attachDoll、删要出 scene3，那不是"摆姿"该干的事）。 */
function applyPeopleToChars(people) {
  people.forEach((p, i) => {
    const c = chars[i];
    if (!c || !c.ready) return;
    c.name = p.name || c.name;
    c.height = p.height || 175;
    c.girth = typeof p.girth === "number" ? p.girth : 0.5;
    /* 肢体比例：老档没有这个字段 → 空对象 = 人偶原比例（向后兼容）。
       ⚠️ 必须在算 restFrame 之前赋值 —— restFrame 是重定向的静止基准，
          比例对不上会让蒙皮用错骨长。 */
    c.limbs = p.limbs ? clampLimbs(p.limbs) : {};
    c.bulk = Number.isFinite(p.bulk) ? clamp(p.bulk, 0.6, 1.8) : 1;   // 老档没有这个字段 → 原始体型
    /* 胸型（2026-10-17）。老场景卡没有这个字段 → 0 = 原样，不会把已经存好的
       女性体型莫名压平（所以默认值不能写成 1）。 */
    c.chest = Number.isFinite(p.chest) ? clamp(p.chest, 0, 1) : 0;
    c.waist = Number.isFinite(p.waist) ? clamp(p.waist, -1, 1) : 0;
    /* 构图映射（2026-11-04）：卡片里带着就恢复，没带就清空 ——
       绝不能让上一张照片的 photoFrame 挂在这一张身上。 */
    c.photoFrame = p.photoFrame || null;
    /* 第 5 批（U-4）：支撑状态随卡片带过来，渲染层据此决定要不要落地 */
    c.support = p.support || null;
    c.pose = clampPose({ ...restPose(), ...(p.pose || {}) });
    if (p.hand) c.hand = JSON.parse(JSON.stringify(p.hand));
    /* 手型来源：照片识别路径 p.handSrc 已带（mp_3d / s3d_coarse）；
       场景/预设档没有 → 清成 null，不留旧标记（2026-11-03，GPT T4） */
    c.handSrc = p.handSrc ? { ...p.handSrc } : { l: null, r: null };
    const t = p.transform || {};
    c.xf = { x: t.x || 0, y: t.y || 0, z: t.z || 0, ry: t.ry || 0, scale: t.scale || 1 };
    c.presetName = p.preset || "载入的场景";
    /* 身高一变，骨骼基准帧就得重算 —— 不重算的话蒙皮会用旧比例，
       人会看起来"缩在"原地不动。 */
    c.restFrame = fk({ pose: { ...ZERO }, height: c.height, girth: c.girth, limbs: c.limbs });
    syncChar(c);
  });
}

/* ══════════════════ PHOTO-FRAME：照片构图映射与人物中心校正（2026-11-04） ══════════════════
 *
 * 背景（第 13 轮实测，别再重测）：
 *   · 照片 3:4 按 contain 装进 9:16 画布，人物高度上限只有约 0.708，
 *     实测人偶 0.670 = 已达上限 94.8% —— 「人偶偏小」是画幅几何，不是拟合失败。
 *   · 但逐例有中心偏移，最大约 130px（画幅宽的 1/5），这个是真偏差。
 *
 * 所以这里只做两件事，都不越界：
 *   ① 把「原图人物应该在画布的哪块地方」记成一份可审计的参数（photoFrame）；
 *   ② 用它与「人偶实际投影中心」的像素差，**只平移根节点**把人偶挪到位。
 *
 * 铁律：
 *   · 不旋转骨骼、不改比例、不改相机、不改画幅（执行令 §四）；
 *   · 像素差按「人偶髋深平面」换成世界平移，不动深度轴 → 人偶大小不变；
 *   · 校正后重新投影复核，**比校正前更差就整个回退**（不留半修状态）。
 */

/** 最近一次照片中心校正的审计结果（诊断面板 / 控制台用，不参与求解）。 */
let lastPhotoFix = null;


const medOf = (a) => {
  const s = [...a].sort((p, q) => p - q), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 目标（原图人物）与人偶投影的中心差，单位 px。
 *  只用**两边都有效**的关键点 —— 半身照腿在画面外，SAM 侧 conf=0，
 *  人偶侧也可能出画，取交集才比的是同一批点。
 *  用中位数不用均值：个别关键点飞出去（手腕判错）不至于拖偏中心。 */
function photoCenterResidual(c, pf, cam, W, H) {
  const kp = keypointsOf(c, doll, cam, W, H);
  if (!kp || !kp.body) return null;
  const tx = [], ty = [], cx = [], cy = [];
  for (let i = 0; i < pf.kpCanvas.length && i < kp.body.length; i++) {
    const t = pf.kpCanvas[i], q = kp.body[i];
    if (!t || !q || !(q[2] > 0)) continue;
    tx.push(t.x); ty.push(t.y); cx.push(q[0]); cy.push(q[1]);
  }
  if (tx.length < 3) return null;
  const mx = medOf(tx), my = medOf(ty), nx = medOf(cx), ny = medOf(cy);
  return { n: tx.length, tx: mx, ty: my, cx: nx, cy: ny, dx: mx - nx, dy: my - ny };
}


/* ═══════════════ 腕轴接触修正（2026-11-08 · 第 33 轮 GPT 授权）═══════════════
 *
 * 解决的问题：手贴脸/手压颈这类姿势，掌心会把手指**压进体内**（221 右手 109 个
 * 顶点、最深 2.71cm）。已经证明这不是几何无解——腕、肘一个像素不动，只绕腕部
 * 竖直轴转 10~30°，穿透就能清掉大半甚至清零。
 *
 * 三条硬约束（GPT 裁定，不许放宽）：
 *   ① 只在**载入/保存这种定稿时刻**跑一次，绝不进拖动、预览、拟合迭代；
 *   ② 只放开腕部那一根旋转轴：肩、肘、腕点位置、前臂姿态、手指一律冻结；
 *   ③ 目标函数是**真实蒙皮网格**（射线 2/3 多数票 + 到体表三角形距离），
 *     不是椭球、不是掌轴余弦——那三个代理已经三次证明会反向。
 *
 * 门不过就**一点都不写**：保留原始姿态，只在控制台记一条残余缺陷。
 * 紧急回滚：`window.__WRIST_YAW_OFF = true`。
 */
let wristFixTimer = 0, wristFixBusy = false;
function scheduleWristYawFix() {
  clearTimeout(wristFixTimer);
  /* 防抖 350ms：一次载入会连着触发多轮（画幅变更、自动取景），
     不防抖就会对同一张卡跑两遍搜索（第二遍还会在已修正的姿势上再搜一次）。 */
  wristFixTimer = setTimeout(runWristYawFix, 350);
}
async function runWristYawFix() {
  if (wristFixBusy) return;
  if (window.__WRIST_YAW_OFF) return;
  const list = chars.filter((c) => c && c.ready && c.mesh && c.rig && !c.halfCut);
  if (!list.length) return;
  wristFixBusy = true;
  try {
    const { fitWristYaw } = await import("./wrist_yaw_fit.mjs");
    for (const c of list) {
      const key0 = poseKeyOf(c);
      if (c._wristFixKey === key0) continue;
      const pose0 = { ...c.pose };
      let rep = null;
      try {
        rep = await fitWristYaw(null, E, c, S.cam, { w: S.frame.w, h: S.frame.h }, {
          sides: ["l", "r"],
          /* ⚠️ 必须走产品自己的 syncChar：只调 ret.update 摆出来的手不是用户看到的那只手
             （实测同一张卡会从 521 个采样点变成 507 个、穿透 109 变 276，全是假数据）。 */
          drive: (pose) => {
            c.pose = pose;
            syncChar(c);
            return E.fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
          },
        });
      } catch (err) {
        /* 中途抛异常 → 姿态可能停在某一档候选上，必须还原 */
        c.pose = pose0;
        syncChar(c);
        console.warn("[Buchi] 腕轴接触修正失败，已还原原始姿态", err);
        continue;
      }
      c._wristFixKey = poseKeyOf(c);
      const hit = Object.entries((rep && rep.sides) || {}).filter(([, v]) => v && v.chosen);
      if (rep) c.wristYawFix = rep.ok ? c.wristYawFix : (c.wristYawFix || { applied: false });
      if (hit.length) {
        /* 这是我们自己改的姿势，不是用户改的 —— 参考骨架、撤销基线、「已修改」角标
           全部跟着归位，否则用户一载入卡就看到「已修改」会以为是识别出了问题。 */
        refKey = poseKeyOf(c);
        markClean();
        hist = [snapshot()];
        console.info("[Buchi] 腕轴接触修正：" + hit.map(([s, v]) =>
          `${s === "l" ? "左" : "右"}手 ${v.base.inside}→${v.chosen.inside} 点`
          + `（${v.chosen.deg > 0 ? "+" : ""}${v.chosen.deg}°，压入 ${v.base.pressMax}→${v.chosen.pressMax}cm，`
          + `画面位移 ${v.chosen.driftMax}px）`).join("；"));
      } else if (rep && rep.sides) {
        /* 触发了、但没有候选过全部门 —— 姿态一字未改，只在控制台留一条可查的痕迹。
           221 现在就是这样：右手 109 点，18 档全部被「手—手不得恶化」否掉。 */
        const why = Object.entries(rep.sides).filter(([, v]) => v && v.status)
          .map(([s, v]) => `${s === "l" ? "左" : "右"}手 ${v.base.inside} 点 → ${v.status}`);
        if (why.length) console.info("[Buchi] 腕轴接触修正：已尝试未写入（" + why.join("；") + "）");
      }
    }
  } catch (e) {
    console.warn("[Buchi] 腕轴模块加载失败（不影响出图）", e);
  } finally {
    wristFixBusy = false;
    renderAll();
    requestDraw();
  }
}

/** 把一个场景的可编辑数据载入到中间编辑区。
 *
 * 两种输入，**互不相干**（2026-11-30 双模式分工定稿）：
 *   · `kind === "photo"` —— 真人照片识别出来的 2D 骨架。**只用于直接出图**：
 *     这里把人偶原样留着，只记下「当前场景 = 这张照片卡」，骨架图由后端
 *     `render_openpose` 按 `scenes_json` + `active_index` 画。不反解人偶。
 *   · 其它（缺省 / `"doll"`）—— 三维人偶数据，直接灌进 chars。
 *
 * 原来的「照片 → 拟合 → 可编辑人偶」那条桥已随 pose_fit3d / pose_fit 整链删除，
 * 回退见 Backups/图片导演台-删拟合链前-20261130_0048。
 */
function applySceneData(d) {
  if (!d || !d.people || !d.people.length) {
    toast("这个场景还没有可编辑数据", "warn");
    return false;
  }

  /* 人偶还没下载完就别动 chars。
     正常路径上宿主会等 __BUCHI_READY__，走不到这里；但万一有别的入口
     （快捷键、宿主改动、二次打开）抢在前面，这里必须挡住 ——
     否则会建出一个 rig/mesh 全空的人物，后面的渲染循环读 null 直接炸。 */
  if (!doll) {
    toast("三维人偶还在加载，过两秒再点一次", "warn");
    return false;
  }

  /* 载入的要是三维数据（不是照片），就把上一张照片的参考骨架撤掉 ——
     否则画布上会挂着一副和当前人偶无关的虚线，看久了会以为是自己的姿势。
     构图映射同理：动作卡路线没有「原图人物区域」这回事，留着上一张照片的
     photoFrame 只会让后续判断拿错基准。 */
  if (d.kind !== "photo") { refSkel = null; refKey = null; S.photoFrame = null; lastPhotoFix = null; }

  /* ═══ 双模式分工（2026-11-30 定稿）═══
   *
   * 这个浮层里有两个**互不相干**的功能：
   *   ① 图片姿态识别 —— 输入真人照片 → 出 2D 骨架图（直接接 ControlNet）。
   *      识别在节点后端跑（sam3d_backend），骨架图由后端 render_openpose 画，
   *      全程不碰三维人偶。它的产物就是一张 `kind:"photo"` 的场景卡。
   *   ② 人偶姿势编辑 —— 233 张姿势卡 + 手动拖关节 + 手指编辑 → 出人偶图和骨骼图。
   *
   * 以前这里有一条把 ① 接到 ② 的桥：拿识别出的关键点**反解**成人偶姿势
   * （pose_fit3d 三维直驱 / pose_fit 二维兜底，外加 contact / palm_postfit /
   * neck_head_fix / support_gate / visibility / parts_residual / compose 一整套
   * 接触与质量修复）。2026-11-30 按最终产品方向**整条删除** ——
   * 删掉的是「照片 → 3D 人偶」这个转换能力，不是人偶编辑能力。
   *
   * 所以点一张照片卡现在的语义只有一句：**把这场景设为当前出图，人偶原样不动。**
   * 不做任何 chars 改动 —— 用户手上摆的姿势不该被一张照片顶掉。
   * 出图那边是后端按 `scenes_json` + `active_index` 取的，照片形状它本来就认。 */
  if (d.kind === "photo") {
    refSkel = null; refKey = null; S.photoFrame = null; lastPhotoFix = null;
    const nP = (d.people || []).length;
    console.info("[Buchi] 场景「" + (S.sceneName || "") + "」是图片识别结果：直接出 2D 骨架图，"
      + "人偶保持当前姿势不变（" + nP + " 人）。要在人偶上摆姿势请点姿势卡。");
    /* 顶栏把这条语义写出来，否则用户会以为「点了卡人偶没动」是坏了。
       只改显示文本，S.sceneName 本身不动（保存/同步都读 S.sceneName）。 */
    const nmEl = $('[data-r="sceneName"]');
    if (nmEl) nmEl.textContent = (S.sceneName || "") + " · 图片识别（直接出图）";
    return true;
  }

  // 人物数量先对齐（多了删、少了补）
  while (chars.length < d.people.length) {
    const p = d.people[chars.length];
    const c = makeChar(p.name || ("人物 " + (chars.length + 1)), 0);
    c.height = p.height || 175;
    c.girth = typeof p.girth === "number" ? p.girth : 0.5;
    /* 先把三维实例建好，再让它进 chars。
       反过来的话，attachDoll 中途抛异常就会在 chars 里留一个
       rig / mesh 全空的人物 —— 列表里看得见，渲染时读 null 崩掉。 */
    attachDoll(c, PAL[(chars.length + 1) % PAL.length]);
    chars.push(c);
  }
  while (chars.length > d.people.length) {
    const c = chars.pop();
    if (c && c.mesh) scene3.remove(c.mesh);
  }

  applyPeopleToChars(d.people);

  /* 每次载入 = 一次新的定稿 → 允许腕轴修正重新算一遍（并把上一张卡的修正记录清掉）。
     GPT 第 34 轮补的执行约束：触发只在**原始姿态**上判断一次，搜索完成后不允许因为
     候选姿态变了又反复触发 —— 所以同一次载入内靠 `_wristFixKey` 挡住重复，
     重新载入才解锁。 */
  for (const c of chars) { c._wristFixKey = null; c.wristYawFix = null; }

  if (d.camera) {
    S.cam = {
      az: d.camera.az, el: d.camera.el, dist: d.camera.dist,
      fov: d.camera.fov, roll: d.camera.roll || 0,
      look: { ...(d.camera.look || S.cam.look) },
    };
  } else if (AUTOFRAME_ON_LOAD) {
    /* 卡里没有机位（识别产出的素材卡历来如此）→ 别拿界面残留机位出图，
       按刚摆好的人偶自己框一次。失败就沿用当前机位，不中断载入。
       ⚠️ 必须在 `applyFrame` **之后** —— 取景距离是按画幅算的，用上一张卡的
          画幅去框这一张，出图会差一截（实测有卡片因此被判出框）。 */
    _autoFramePending = true;
  }
  S.photoCam = d.photoCam || null;
  if (d.frame && d.frame.w) applyFrame(d.frame.w, d.frame.h);
  if (_autoFramePending) {
    _autoFramePending = false;
    try {
      const af = autoFrameCam(chars);
      if (af) S.cam = af;
    } catch (e) { console.warn("[Buchi] 自动取景失败，沿用当前机位（不影响姿势）", e); }
  }

  /* ⚠️ 2026-10-18 修用户报的「载入姿态卡后一拖画布，画面快速跳一下」：
   *  原来这里无脑 syncView() —— 把**编辑视角**拽到卡片的出图机位上。
   *  在动作库里用户看到的画面突然变成「卡片保存那一刻的机位」，而且
   *  freeLook 标志 / 视角 look 都和画面脱节，紧接着一拖画布（重定心）
   *  整个画面就跳一下。现在：
   *   · 出图机位（S.cam）照常更新 —— 它才是导出给 ComfyUI 的东西；
   *   · **编辑视角（S.view）不动** —— 用户正在看的画面保持原样；
   *   · 动作/表情库里视角≠机位 → 置自由观察（胶囊亮起，说的就是实话：
   *     「出图机位已换成卡片的，你还在自由看」）；镜头库语义不变（所见即所得）。
   *  想看卡片机位：点顶栏「回到出图机位」。 */
  /* 2026-11-03 视角合并：**一律 syncView()**。
   * 以前动作库里只改 S.cam、故意不动 S.view（怕"载入卡片画面跳一下"），
   * 再亮「自由观察」胶囊解释"出图已换成卡片的、你还在自由看"。
   * 合并后没有两套视角了 —— 载入卡片就是切到它的机位。
   * 当年那次"跳"，根因正是视角与机位脱节；现在不存在脱节，也就没有跳。
   * （2026-10-18 的原始诉求「载入后一拖画布不要猛跳」仍由 viewOrbit 的
   *   recenter 阈值保护，见那边注释。） */
  syncView();
  updFreeBadge();
  S.curChar = 0; S.selJoint = null; S.selFinger = null; S.selPreset = -1; S.selGallery = -1;
  hist = [snapshot()];
  resize();
  renderAll();
  requestDraw();
  /* 姿态已定稿 → 排一次腕轴接触修正（异步，不挡载入；没有缺陷的卡几百毫秒就返回）。
     ⚠️ 必须放在 syncView / applyFrame 之后：2D 漂移门要用**这张卡的出图机位**算。 */
  scheduleWristYawFix();
  return true;
}

/** 点左栏第二列那张姿态图 → 载入到中间编辑（需求记录 1.4）。 */
function loadScene(row) {
  if (!row) return;
  if (!row.data) {
    toast("「" + row.name + "」只有图，还没有可编辑数据", "warn");
    return;
  }
  /* 镜头素材**没有人物**，走不了 applySceneData —— 单独一条路。 */
  if (kindT(row) === "camera") return applyCameraAsset(row);
  S.sceneName = row.name || S.sceneName;
  const nm = $('[data-r="sceneName"]');
  if (nm) nm.textContent = S.sceneName;
  S.selScene = row.id;
  /* 载入的卡有自己的来源，别让"上次点过动作库"这条残留信息盖住它 */
  S.poseSrc = "";
  /* ⚠️ 载入成功不弹浮层（用户 2026-10-13：「这些提醒都不要」）——
     场景名就写在顶栏上，人偶姿势也直接看得见，再弹一条纯属遮挡画面。 */
  if (applySceneData(row.data)) {
    /* 载入完成 = 当前状态与这张素材一致 → 打基准点，角标不显示「已修改」 */
    markClean();
    markBase();            // 场景卡也是一次「载入」，重做回到这里（2026-11-03）
    renderCharList();
    upgradeThumbLater(row);
  }
}

/** 老方案卡（还没有 data.dollPng 的）载入时，顺手把缩略图补成「人偶 + 骨骼节点」。
 *
 *  2026-10-30 用户：「这里显示要显示人偶图（人偶里带骨骼节点的）」。
 *  新存的卡在保存时就有图了（见 attachDollImage），麻烦的是**已经存好的老卡**：
 *  它们的 pose 是黑底骨架，总不能让人为了换封面把每张重存一遍。
 *
 *  ⚠️ 必须延后到载入稳定之后：applySceneData 刚把人偶摆好，帧还没刷，
 *  立刻渲会渲到上一副姿势上。900ms 是「人偶矩阵已更新 + 用户看不出延迟」的折中。
 *  ⚠️ 只补缩略图和一个 dollPng 字段，姿势/机位/谱系一概不动（换封面不改内容）。 */
let thumbTimer = 0;
function upgradeThumbLater(row) {
  clearTimeout(thumbTimer);
  if (!row || kindT(row) !== "shot" || !row.data || row.data.dollPng) return;
  const id = row.id;
  thumbTimer = setTimeout(() => {
    const h = HOST();
    if (!h || typeof h.setSceneThumb !== "function") return;
    if (S.selScene !== id) return;              // 用户已经换到别的卡了
    let t = "";
    try { t = attachDollImage(row.data); } catch (e) { return; }
    if (t) h.setSceneThumb(id, t, row.data.dollPng || "");
  }, 900);
}

/* ═══════════════ S7 · 素材管理（2026-10-30；当晚改为右栏第二页） ═══════════════
 *
 * 三件事必须在这里说清楚，否则改代码的人一定会踩：
 *
 * ① **数据只有一份**：素材页列的就是节点上 `scenes_json` 里那些卡，走
 *    `HOST().scenes()`。浮层**不维护任何副本**（没有 localAssets 之类）。
 *    所以"页里删了，节点卡片区也少一张"是天然成立的，不需要同步逻辑。
 *
 * ② **姿势 / 镜头 / 组合的字段是互斥的**（项目书 S7 验收）：
 *      姿势素材 = { people, frame }            —— 没有 camera
 *      镜头素材 = { camera, frame, photoCam? } —— 没有 people
 *      组合素材 = { people, camera, frame }    —— 两者快照
 *    组合是**自包含快照**：改原素材不会影响已存的组合，反过来也一样。
 *    这不是"懒得做引用"，而是项目书 7.4 明确要的快照语义 ——
 *    引用模式会让组合在别人改原素材时**悄悄**变化，用户先看到的是"图变了"。
 *
 * ③ **选中 ≠ 保存**（项目书 7.6）：
 *      保存 = 进 scenes_json（关掉浮层、重开工作流还在）
 *      选中 = 组合卡上的 selected（决定出不出图），对姿势 / 镜头没有意义
 *    所以素材页里「取消勾选」只对组合出现，姿势 / 镜头卡上没有勾选框。
 */

const fmtTime = (ts) => {
  try {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return (d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  } catch (e) { return ""; }
};

/* 参数摘要：**只读已有的值，缺就是缺**（项目书 4.1：未知一律 null，不许补 0）。 */
const numTxt = (v, u) => (v == null || v === "" || !Number.isFinite(+v)
  ? null : Math.round(+v * 10) / 10 + u);

function poseCountText(s) {
  const n = ((s.data && s.data.people) || []).length;
  return n ? n + " 人" : null;
}
function cameraSummary(s) {
  const c = (s.data && s.data.camera) || null;
  if (!c) return null;
  const bits = [["az", "°"], ["el", "°"], ["fov", "°"], ["dist", "m"]]
    .map(([k, u]) => { const t = numTxt(c[k], u); return t ? k + " " + t : null; })
    .filter(Boolean);
  return bits.length ? "机位 " + bits.join(" · ") : null;
}
/* 原图内参的来源标签（2026-11-03 EXIF 上线后有了四种）。
 * ⚠️ 这组标签说的是「识别照片时喂给模型的 fov」，**不是**「出图机位」的视野。
 *    两者都在面板上出现，但互不影响 —— 文案必须写清，否则用户会以为改滑块能改识别。 */
const PHOTO_CAM_SRC = {
  exif35: ["EXIF", "高"],
  exifplane: ["EXIF", "中"],
  input: ["手动填写", "—（你说了算）"],
  default: ["兜底默认值", "低（原图没有 EXIF）"],
};
function photoCamText(s) {
  const c = (s.data && s.data.photoCam) || null;
  if (!c || c.fov_y == null) return null;
  const k = PHOTO_CAM_SRC[c.source] || [c.source || "未知", "?"];
  return "原图 fov " + numTxt(c.fov_y, "°") + "（" + k[0] + "）";
}
/** 面板「原图内参」那块。只读，不给滑块 —— 改它要回节点上的 fov_y 控件改，
 *  或者换一张带 EXIF 的原图。 */
function photoCamInfo() {
  const c = S.photoCam;
  if (!c || c.fov_y == null) {
    return '<div class="note">还没识别过照片。识别之后这里会写明<b>那张原图</b>'
      + '按多少 fov 解的、依据是什么。</div>';
  }
  const k = PHOTO_CAM_SRC[c.source] || [c.source || "未知", "?"];
  const note = c.note ? " · " + String(c.note) : "";
  return '<div class="note">这张原图识别时用：fov <b>' + numTxt(c.fov_y, "°")
    + "</b> · 焦距 " + numTxt(c.focal_px, "px")
    + "<br>依据：<b>" + k[0] + "</b>（可信度 " + k[1] + "）" + note
    + '<br><span style="opacity:.7">这是解照片时的内参，动上面的「视野」滑块不会改它。'
    + '照片没有 EXIF 就是兜底值，填准了人偶比例才准。</span></div>';
}

/* ── 三类素材的数据裁切 ──
 * 这三个函数是 S7「保存姿势不带镜头 / 保存镜头不带姿势」的**唯一实现点**。
 * 谁要加字段，先想清楚它属于哪一类；不确定就别加。 */
function poseOnlyData(d) {
  return {
    version: 1,
    generator: "Image Director-Buchi · pose",
    scene: (d && d.scene) || S.sceneName,
    frame: { ...((d && d.frame) || S.frame) },
    people: (d && d.people) || [],
    /* ⚠️ 故意不写 camera / photoCam */
  };
}

function cameraOnlyData() {
  return {
    version: 1,
    generator: "Image Director-Buchi · camera",
    scene: S.sceneName,
    frame: { ...S.frame },
    camera: {
      az: S.cam.az, el: S.cam.el, dist: S.cam.dist,
      fov: S.cam.fov, roll: S.cam.roll, look: { ...S.cam.look },
    },
    /* 原图内参是「这张机位是从哪张照片推出来的」的证据，跟着镜头走；
       它没有就不写 null 之外的东西 —— 不猜。 */
    photoCam: S.photoCam || null,
    /* ⚠️ 故意不写 people */
  };
}

/** 按类型组装一张要交给宿主的卡。`base` 复用 buildSceneCard 的缩略图/来源逻辑。 */
function buildAssetCard(kind) {
  const card = buildSceneCard();          // name / pose / photo / data / origin
  if (kind === "pose") {
    card.kind = "pose";
    card.data = poseOnlyData(card.data);
    /* 名字用**姿势名**（动作库那条的名字 / 当前人物名），不要用场景名 ——
       "未命名场景" 在一列素材里出现三次，等于没有名字。 */
    const c = cur();
    card.name = (c && c.presetName) || card.name || "姿势";
  } else if (kind === "camera") {
    card.kind = "camera";
    card.data = cameraOnlyData();
    /* 镜头卡没有骨骼图。用当前舞台截图当缩略图 —— 就是"这个机位看到的样子"，
       比画一个摄像机图标有用得多（缩略图本来也是给人认的）。 */
    card.pose = card.photo || "";
    /* 名字直接写机位数字：一排镜头素材里，az/el 比"未命名场景"有用一百倍。 */
    const r = (v) => Math.round(v);
    card.name = "镜头 az" + r(S.cam.az) + " el" + r(S.cam.el) + " fov" + r(S.cam.fov);
  } else {
    card.kind = "shot";
    /* 组合卡 = 姿势 + 机位。名字沿用场景名；但只要它还是出厂默认的
       「未命名场景」，就退回「姿势名 · az/el」—— 一排组合卡全叫未命名场景
       等于没有名字（和姿势卡同一个理由，见上面那段注释）。 */
    if (!card.name || card.name === S_DEF_SCENE_NAME) {
      const c = cur();
      const pn = (c && c.presetName) || "";
      const r = (v) => Math.round(v);
      card.name = (pn ? pn + " · " : "") + "az" + r(S.cam.az) + " el" + r(S.cam.el);
    }
  }
  return card;
}

/** 存一张素材。mode: "update"（覆盖指定卡）| "version"（另存为新素材）。 */
function saveAsset(kind, mode, replaceId) {
  const h = HOST();
  if (!h || typeof h.saveScene !== "function") {
    toast("（独立运行时）这里不会真的存 —— 接进 ComfyUI 后才会落到节点卡片上", "warn");
    return null;
  }
  const card = buildAssetCard(kind);
  /* 空人物时不许"存成功"：姿势 / 组合里一个人都没有，存下来只是一张空壳，
     后面出图会得到一张全黑图，用户还以为是自己哪步做错了（项目书 7.6
     「保存失败时不能显示保存成功」）。 */
  if (kind !== "camera" && !(card.data && card.data.people && card.data.people.length)) {
    toast("画布上还没有人物 —— 先在导演台里摆一个姿势，再存" + (kind === "pose" ? "姿势" : "组合"),
      "warn");
    return null;
  }
  /* 基于某张已有素材「更新 / 另存」时，**沿用它的名字**。
     不这么做的话：用户把姿势改名成「我的姿势 A」，点一次「更新」就被打回
     自动名（"自然站立"）—— 命名白做，还看不出是谁改的。 */
  if (replaceId) {
    const src = sceneCards().find((s) => String(s.id) === String(replaceId));
    if (src && src.name) card.name = src.name;
  }
  const id = h.saveScene(card, {
    replaceId: replaceId || "",
    mode: mode === "version" ? "version" : "update",
    kind,
    /* explicit = 用户明确按的键。只有它能让姿势 / 镜头素材被覆盖；
       勾「加入输出」那种自动保存永远不带这个标志。 */
    explicit: true,
  });
  S.selScene = id || S.selScene;
  /* ⚠️ 基准点必须在**重画之前**打：refreshAssets 会重建素材页 DOM，
     先画后打点的话，「已修改」角标要等下一次操作才消失 —— 用户会以为没存上。 */
  markClean();
  renderCharList();
  refreshAssets();
  /* 没拿到 id = 宿主那边没存成（比如它判定类型不符走了别的分支）。
     这时候**不能报成功** —— 界面说存好了、卡片区却没有，是最难查的一类"假成功"。 */
  if (!id) {
    toast("没存上 —— 节点那边没返回新卡片的 id，看看控制台", "warn");
    return null;
  }
  const KN = { pose: "姿势", camera: "镜头", shot: "组合" }[kind];
  toast((mode === "version" ? "已另存为新" : "已存为") + KN + "素材"
    + (kind === "shot" ? "" : " —— 它自己不出图，拼成组合才出"), "ok");
  return id;
}

/** 抽屉里点一下按钮。所有改动都**直接走宿主**（saveScene / removeScene / renameScene /
 *  setShotSelected）—— 这是「两处一共用一份数据」的落实点：
 *  浮层这边永远不先改内存再"稍后同步"，那正是两边各说各话的开始。 */
function onAssetAction(act, id) {
  const row = assetCards().find((s) => String(s.id) === String(id));
  if (!row) return;
  const k = kindT(row);
  if (act === "load") return loadScene(row);
  if (act === "pick") {
    const h = HOST();
    if (h && typeof h.setShotSelected === "function") {
      h.setShotSelected(row.id, !row.selected);
      renderCharList();
      refreshAssets();
      toast(row.selected ? "已取消勾选 —— 这张不出图了（素材还在）" : "已勾选 —— 这张会出图", "ok");
    }
    return;
  }
  if (act === "upd") return saveAsset(k, "update", row.id);
  if (act === "copy") return saveAsset(k, "version", row.id);
  if (act === "ren") {
    const nm = prompt("给这张" + KIND_T[k] + "素材起个名字", row.name || "");
    if (!nm) return;
    const h = HOST();
    if (!h || typeof h.renameScene !== "function") {
      toast("（独立运行时）改不了名字", "warn");
      return;
    }
    if (h.renameScene(row.id, nm)) {
      renderCharList();
      refreshAssets();
      toast("已改名：" + nm, "ok");
    }
    return;
  }
  if (act === "del") {
    /* 删除是唯一不可撤销的操作（项目书 7.6 要求二次确认）。
       组合卡还要说清楚：**它的快照是自带的**，删了不会影响原姿势 / 原镜头素材。 */
    const tail = k === "shot"
      ? "\n\n这张组合存的是当时的快照，删它不会动到任何姿势 / 镜头素材。"
      : "\n\n删掉就再也不会回来（没有回收站）。";
    if (!confirm("删除「" + (row.name || "") + "」（" + KIND_T[k] + "）？" + tail)) return;
    deleteSceneCard(row);
    refreshAssets();
  }
}

/** 把一张镜头素材的机位回填到导演台。 */
function applyCameraAsset(row) {
  const c = (row && row.data && row.data.camera) || null;
  if (!c) { toast("这张镜头素材里没有机位数据", "warn"); return false; }
  S.cam = {
    az: c.az, el: c.el, dist: c.dist, fov: c.fov, roll: c.roll || 0,
    look: { ...(c.look || S.cam.look) },
  };
  if (row.data.frame && row.data.frame.w) {
    applyFrame(row.data.frame.w, row.data.frame.h);
  }
  S.photoCam = row.data.photoCam || null;
  S.selScene = row.id;
  /* 镜头素材的语义就是「用这个机位拍」→ 编辑视角也跟着过去（所见即所得）。
     这和动作库不一样：那里用户是在试姿势，视角不该跳。 */
  syncView();
  syncCamUI();
  renderAll();
  markClean();
  renderCharList();
  toast("机位已载入：" + (row.name || ""), "ok");
  return true;
}

/** 保存到方案区（第 2 批：两个键）。
 *
 *   mode = "update"  「更新这张」：左栏选中的是**方案卡**就原地覆盖它；
 *                    选中的是素材 / 什么都没选 → 自动新建一张（素材永远不被覆盖）。
 *   mode = "version" 「存为新版本」：**永远新建**，并把起点卡记成 parent，
 *                    原来那张原样留着 —— "识别版"和"我改过的"从此并列。
 *
 *  ⚠ 没选中方案卡时「更新这张」不拦人，直接按新建走：
 *     空列表 / 刚打开浮层就保存，是最常见的第一次保存路径，
 *     在那里弹个"请先选一张卡"只会让人以为坏了。 */
/* ══════════════ 勾选：把当前姿势送进「方案 · 参与输出」（2026-10-29 用户要求） ══════════════
 *
 * 用户原话：「在画布右上角增加个框，打上对勾就是选中，选中的会显示在导演台节点外面的
 * 素材卡的方案-参与输出里」「已选姿态包含用户打对勾的所有素材，且和在导演台展示的一样」。
 *
 * 于是这里的铁律：**勾选状态不另存一份**。宿主节点上的 scenes[].selected 就是唯一真源，
 * 节点外面的方案卡单点一下改的也是它。浮层这边只读它、只写它，绝不自己维护一个并行列表 ——
 * 一旦并行，两边就会各说各话（这正是这类界面最容易出的错）。
 *
 *   勾上 = 这张姿势立刻成为方案区里一张**勾选的方案**（没有就新建一张，有就原地更新）
 *   取消 = 只把 selected 置 false，卡本身留着（能再勾回来，也能在节点外面删）
 *
 * 没有宿主（独立跑原型页）时退化成内存表 localShots，行为一致，只是不落盘。
 */
let localShots = [];
let localShotSeq = 1;

/** 方案区的全部「方案」卡（**只有组合 shot 参与输出**）。
 *
 *  ⚠️ 2026-10-30 S7：这里原来是 `kind !== "material"`，新增 pose / camera 之后
 *  那句话会把姿势卡、镜头卡也当成"能出图的方案"——它们根本没有完整的一半
 *  （姿势缺机位 / 镜头缺人），勾上只会出一张空图。所以必须正着写 `=== "shot"`。 */
function hostShots() {
  const h = HOST();
  if (h && typeof h.scenes === "function") {
    try { return (h.scenes() || []).filter((s) => kindT(s) === "shot"); } catch (e) { return []; }
  }
  return localShots;
}

/** 当前这具人偶对应方案区里的哪张卡（不管勾没勾）。没有就返回 ""。 */
function livePickId() {
  if (!S.selScene) return "";
  const it = hostShots().find((s) => String(s.id) === String(S.selScene));
  return it ? it.id : "";
}

/** 当前这张是否正被勾选（画布右上角那个方块的状态）。 */
function isPicked() {
  const id = livePickId();
  if (!id) return false;
  const it = hostShots().find((s) => String(s.id) === String(id));
  return !!(it && it.selected);
}

/** 勾 / 取消勾。`on` 缺省 = 取反。 */
function togglePick(on) {
  const c = cur();
  if (!c) return;
  const want = on === undefined ? !isPicked() : !!on;
  const h = HOST();
  const id0 = livePickId();
  const base = id0 ? hostShots().find((s) => String(s.id) === String(id0)) : null;

  /* 新建时用姿势名当卡名（「单膝跪・手放大腿」比「方案 3」有用得多）；
     更新时**保留原卡名** —— 用户在节点外面改过的名字不能被一次勾选抹掉。 */
  const nm = (base && base.name) || c.presetName || "姿势";

  if (!h || typeof h.saveScene !== "function") {
    /* 独立运行：本地模拟同一套语义 */
    if (want) {
      const card = { ...buildSceneCard(), name: nm };
      if (base) { Object.assign(base, card, { selected: true }); }
      else {
        const it = { id: "local" + localShotSeq++, name: nm, kind: "shot", ...card, selected: true };
        localShots.push(it);
        S.selScene = it.id;
      }
    } else if (base) {
      base.selected = false;
    }
    markClean();
    renderAll();
    return toast(want ? "（原型）已加入输出：" + nm : "（原型）已从输出里撤下", "ok");
  }

  if (want) {
    /* 有卡就原地更新，没卡就新建 —— mode 用 "update"：
       saveScene 命中方案卡就覆盖它，没命中会自动新建，正是我们要的两义性。 */
    const id = h.saveScene({ ...buildSceneCard(), name: nm },
      { replaceId: id0 || "", mode: "update" });
    if (id) S.selScene = id;
    if (typeof h.setShotSelected === "function") h.setShotSelected(id || id0, true);
    markClean();
    renderAll();
    return toast("已加入输出：" + nm + " —— 关掉导演台，节点上就能出图", "ok");
  }

  if (id0 && typeof h.setShotSelected === "function") h.setShotSelected(id0, false);
  renderAll();
  toast("已从输出里撤下（卡还留在方案区，随时能勾回来）", "ok");
}

/** 动作库模式下的「导出机位」临时切换（2026-11-01）。
 *
 * 用户：「如果是在动作库这个位置点击的添加，就是当前动作库里的镜头、角度、人物站位、
 * 动作来进行导出（如果修改人物动作，则仍然保持原动作库的镜头、角度、人物站位，
 * 但是动作按照修改后的添加）」。
 *
 * 机位取**这张动作卡自带的 `cam`**（2026-11-01 用户纠正：「不是固定全身机位，
 * 而是这个动作的图卡是什么机位就用什么机位 —— 我的动作图卡也有半身的」）：
 *   · 2026-11-01 重新识别 233 张之后，每条都有 cam（距离按该姿势的包围盒算）；
 *   · 老数据 / 手写预设没有 cam → 退回「半身 / 全身」两档（半身看 `half` 标记）。
 * 不这么分的话，选中「身前双手比心」点添加，导出的是全身图 —— 脑补的腿全进画面。
 *
 * 要点是：机位 / 角度 / 站位归位到动作库那套，**动作保留你改后的**。
 * 做法是只在导出这一瞬间改写状态，拿完 data 和缩略图立刻还原 ——
 * 用户点一下「添加」，画布不能自己跳一下。
 *
 * ⚠ 朝向（xf.ry）**不动**：那是动作库条目自带的（背身 / 侧身只能靠它表达）。
 * ⚠ y 也不动：贴地算出来的高度，归零会让人悬空或陷地。
 * ⚠ 站位 x/z 归零：动作库条目根本没有 x/z（载入时也不写），
 *   用户之前若在镜头库把人物挪到画面边上，这里要回到居中。
 */
function poseFrameForGallery() {
  const c = cur();
  if (!c) return null;
  const gp = (S.poseSrc === "gallery" && S.selGallery >= 0) ? GALLERY_POSES[S.selGallery] : null;
  const cam = gp && gp.cam;
  const gi = CAM_PRESETS.findIndex((x) => x.n === (gp && gp.half ? "半身" : "全身"));
  if (!cam && gi < 0) return null;
  const p = gi >= 0 ? CAM_PRESETS[gi] : null;
  const cam0 = JSON.parse(JSON.stringify(S.cam));
  const view0 = JSON.parse(JSON.stringify(S.view));
  const free0 = S.freeLook;
  const xf0 = chars.map((ch) => ({ ...ch.xf }));
  /* 整体挪回原点，**不是每个人各自归零** —— 多人物时各自归零会让两三个人
     叠在一起。减第一个人的偏移 = 保持彼此相对站位，只是整组回到画面中间。 */
  const dx = chars.length ? chars[0].xf.x : 0;
  const dz = chars.length ? chars[0].xf.z : 0;
  for (const ch of chars) { ch.xf.x -= dx; ch.xf.z -= dz; if (ch.ready) syncChar(ch); }
  if (cam) {
    S.cam = {
      az: Number.isFinite(cam.az) ? cam.az : -16,
      el: Number.isFinite(cam.el) ? cam.el : 10,
      dist: camDistOf(cam, S.frame),
      fov: Number.isFinite(cam.fov) ? cam.fov : 38,
      roll: Number.isFinite(cam.roll) ? cam.roll : 0,
      look: camLookOf(cam, c),
    };
  } else {
    const want = camWant(p, c);
    S.cam = { az: want.az, el: p.el, dist: p.dist, fov: p.fov, roll: p.roll || 0, look: { ...want.look } };
  }
  syncView();
  requestDraw();
  return () => {
    S.cam = cam0;
    S.view = view0;
    S.freeLook = free0;
    chars.forEach((ch, i) => { if (xf0[i]) ch.xf = xf0[i]; if (ch.ready) syncChar(ch); });
    updFreeBadge();
    requestDraw();
  };
}

/* ══════════ 动作库「替换」：把改好的动作覆盖回图库原卡（2026-11-03）══════════
 *
 * 用户原话：「在添加的左边加一个替换，可以直接替换动作库里原有的人偶动作」。
 * 为什么需要它：`添加` 走 forceNew（2026-10-31 用户要求"点一下加一个"），
 * 点 N 次素材管理里就多 N 张；可"我就是想把这张卡改一下"的人不想越存越多。
 *
 * 覆盖范围（用户 2026-11-03 拍板）：**动作 + 镜头整套换**。
 *   p / hand / limbs / height / girth（人偶本身）+ cam / ry（机位与朝向）。
 *   以后点这张卡，出来的就是你改完的样子 —— 和原图卡不再对得上，这是"替换"的本意。
 *
 * 存哪：**绝不写 gallery_poses.mjs**（那个文件由 build_gallery_233.mjs 自动生成，
 * 下次重新识别 233 张会整段重写，改动会被无声冲掉）。覆盖值走
 * POST /buchi_director/gallery_override → 插件目录 data/gallery_overrides.json。
 *
 * 还原原厂：原卡数据一直还在 .mjs 里，删掉覆盖就是原厂。
 * 但内存里是**就地改写**的，所以第一次覆盖前必须留一份原值快照（GAL_ORIG）。
 */
const GAL_OV = new Map();      // 卡id → 覆盖项（内存镜像，与后端文件一致）
const GAL_ORIG = new Map();    // 卡id → 原值快照（只存一次，还原用）

const galIdOf = (gp, i) => ((gp && gp.id) ? String(gp.id) : "i" + i);

function snapGalleryCard(gp) {
  const cp = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  return {
    p: cp(gp.p || {}), cam: cp(gp.cam), hand: cp(gp.hand), limbs: cp(gp.limbs),
    ry: Number.isFinite(gp.ry) ? gp.ry : 0,
    /* 人偶摆放也是可替换内容的一部分（2026-11-04）；原卡没有 → null，还原时清掉 */
    xf: cp(gp.xf),
    half: !!gp.half,
  };
}

/** 把一条覆盖写进内存里的图库卡。首次覆盖前先记原值。 */
function applyGalleryOverride(i, ov) {
  const gp = GALLERY_POSES[i];
  if (!gp || !ov) return;
  const id = galIdOf(gp, i);
  if (!GAL_ORIG.has(id)) GAL_ORIG.set(id, snapGalleryCard(gp));
  if (ov.p) gp.p = ov.p;
  if (ov.cam) gp.cam = ov.cam;
  if (Number.isFinite(ov.ry)) gp.ry = ov.ry;
  if (ov.hand) gp.hand = ov.hand;
  if (ov.limbs) gp.limbs = ov.limbs;
  if (ov.xf) gp.xf = ov.xf;          // 人偶摆放（2026-11-04，动作库替换会带）
  gp.__ov = true;
  gp.__ovAt = ov.at || "";
}

/** 内存里还原成原厂（后端那条覆盖另外删） */
function restoreGalleryCard(i) {
  const gp = GALLERY_POSES[i];
  if (!gp) return false;
  const o = GAL_ORIG.get(galIdOf(gp, i));
  if (!o) return false;
  gp.p = o.p; gp.cam = o.cam; gp.ry = o.ry;
  gp.hand = o.hand; gp.limbs = o.limbs;
  if (o.xf) gp.xf = o.xf; else delete gp.xf;   // 原卡没有人偶摆放 → 一起清掉
  gp.half = o.half;
  delete gp.__ov; delete gp.__ovAt;
  return true;
}

/** 当前出图机位 → 图库卡那套**相对**表示（lx/ly/lz 相对人物，跟着人物走）。
 *  不存 h/w：camDistOf() 见到没有 h 会直接返回 dist，画幅变了再说。 */
function camRelOf(c) {
  const s = c.xf.scale || 1;
  const a = (c.xf.ry || 0) * D2R, ca = Math.cos(a), sa = Math.sin(a);
  const dx = (S.cam.look.x - c.xf.x) / s, dz = (S.cam.look.z - c.xf.z) / s;
  return {
    az: S.cam.az, el: S.cam.el, fov: S.cam.fov, roll: S.cam.roll || 0,
    dist: S.cam.dist,
    lx: dx * ca - dz * sa,        // world → local 的逆变换
    ly: (S.cam.look.y - c.xf.y) / s,
    lz: dx * sa + dz * ca,
  };
}

/** 启动时拉覆盖表并合并。没有后端（原型直开）就静默跳过。 */
async function loadGalleryOverrides() {
  try {
    const r = await fetch("/buchi_director/gallery_override", { cache: "no-store" });
    if (!r.ok) return 0;
    const j = await r.json();
    const items = (j && j.items) || {};
    let n = 0;
    for (const [id, ov] of Object.entries(items)) {
      const i = GALLERY_POSES.findIndex((g, k) => galIdOf(g, k) === id);
      if (i < 0) continue;                 // 图库换版后老 id 对不上 → 忽略，不报错
      GAL_OV.set(id, ov);
      applyGalleryOverride(i, ov);
      n++;
    }
    return n;
  } catch (e) {
    return 0;
  }
}

/** 当前能不能替换：必须是从动作库载入的某张卡。 */
function replaceTarget() {
  if (S.poseSrc !== "gallery" || S.selGallery < 0) return null;
  const gp = GALLERY_POSES[S.selGallery];
  if (!gp) return null;
  return { i: S.selGallery, gp, id: galIdOf(gp, S.selGallery) };
}

/** 刷新替换按钮的可用态（没有目标卡就置灰，别让人点了才发现不行）。 */
function refreshReplBtn() {
  const b = $('[data-r="pickRepl"]');
  if (!b) return;
  const t = replaceTarget();
  b.disabled = !t;
  /* 文案保持「替换」不变 —— 变「更新」会让人以为功能换了。
     这张卡改没改过由卡片上的「已改」角标表达，不靠按钮文字。 */
}

/** 运行时手型 → 图库卡的持久化格式。
 *
 *  ⚠️ 这里有**第三种**结构，别想当然：`c.hand` 是扁平的逐指
 *  `{l:{thumb:{curl,spread}, index:{...}}}`（见 newHand），
 *  而 charHandOf() 认的是 `{fingers:{thumb:{curl,spread}}}`（图库卡）和
 *  `{curl:{...}, spread:{...}}`（hand_fit 原始输出）—— 三者互不通用。
 *  直接把 c.hand 存进卡里，载入时逐指会全部落到 0.2 的兜底值（2026-11-03 实测踩到）。
 *
 *  grade 给 HIGH / src 给 manual：这是用户亲手摆的，和"识别出来的"必须分开标。
 *  open 只是展示用的近似（1 − 五指平均 curl），applyGallery 不靠它驱动。 */
function handForCard(h) {
  const one = (x) => {
    if (!x) return null;
    const fingers = {};
    let sum = 0, n = 0, tier = null;
    for (const f of FINGERS) {
      const v = (x[f.id] && typeof x[f.id] === "object")
        ? x[f.id]
        : ((x.fingers && x.fingers[f.id]) || {});
      if (!tier && TIER_KEYS.includes(v.tier)) tier = v.tier;
      const curl = Number.isFinite(v.curl) ? v.curl : 0.2;
      const spread = Number.isFinite(v.spread) ? v.spread : 0.5;
      const rec = { curl, spread };
      /* 逐关节快照（2026-11-05 · D-02 收尾）：画布上这根指已有 `jt` 三节时
         一并写进卡里，否则这张卡再被载入只能走 `curl × FINGERS.max`（三节同值），
         D-02 的三节分配白做一遍。
         · 非拇指：{mcp,pip,dip} ← jt[0..2]
         · **拇指不写**：tier 给的是三节同值 [c,c,c]，而读回时 jointTripleOf
           按 [mcp, ip, 0.85×ip] 重算末节 —— 存了反而把末节从 c 变成 0.85c，
           往返漂移。不写就落回 curl 路径，正是三节同值，等价且稳定。 */
      const jt = Array.isArray(v.jt) ? v.jt : null;
      /* 只写**用户自己动过**的手指（GPT 第 10 轮 Q3 裁定）。
         `jtSrc === "tier"` = 点卡时公式现算出来的，用户没改 —— 写盘会让这张卡
         以后永远冻在当前公式上，将来 relax/soft 分配一升级，同一档位就出现
         「有的卡走新公式、有的卡走旧快照」。所以公式值不写，让它继续跟随。 */
      if (f.id !== "thumb" && v.jtSrc !== "tier"
        && jt && jt.length === 3 && jt.every((q) => Number.isFinite(q))) {
        rec.joints = { mcp: jt[0], pip: jt[1], dip: jt[2] };
      }
      fingers[f.id] = rec;
      sum += curl; n++;
    }
    return {
      grade: "HIGH",
      open: n ? Math.round((1 - sum / n) * 1000) / 1000 : 0.8,
      gesture: "unknown",
      src: "manual",
      /* 档位必须跟着卡走（GPT 第 10 轮 Q3）：公式算出来的三节值不写盘，
         但如果连档位也丢了，这张卡下次载入就只能走 `curl × max`（三节同值），
         等于用户「点卡→不改→存回」一次就把 D-02 收益丢干净。
         只存一个字符串，全部三节由 tierTriple 现算，公式升级能自动跟。 */
      ...(tier ? { tier } : {}),
      fingers,
    };
  };
  return { l: one(h && h.l), r: one(h && h.r) };
}

/** 画布右上「⇄ 替换」：把当前这份**覆盖**回这张动作卡。
 *  和 addToLibrary 的区别只有一处：不新建，原地改 + 落盘。 */
async function replaceGalleryCard() {
  const c = cur();
  const t = replaceTarget();
  if (!c) return;
  if (!t) {
    return toast("先点动作库里的一张卡载入，改完动作再点「替换」（替换的对象就是那张卡）", "warn", 4200);
  }
  const item = {
    p: poseForSave(c),
    hand: handForSave(c),
    limbs: JSON.parse(JSON.stringify(c.limbs || {})),
    height: c.height,
    girth: c.girth,
    ry: Number.isFinite(c.xf.ry) ? c.xf.ry : 0,
    cam: camRelOf(c),
    src: "replace",
  };
  const had = GAL_OV.has(t.id);
  let ok = false, err = "";
  try {
    const r = await fetch("/buchi_director/gallery_override", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: t.id, item }),
    });
    const j = await r.json().catch(() => ({}));
    ok = !!(r.ok && j && j.ok);
    if (!ok) err = (j && j.error) || ("HTTP " + r.status);
  } catch (e) {
    err = e.message || "网络错误";
  }
  if (!ok) {
    /* 没存上就**不要**改内存 —— 否则界面显示改了、文件里没有，重开就"变回去"，
       这种假成功比直接失败更难查。 */
    return toast("替换没存上：" + err, "err", 5000);
  }
  GAL_OV.set(t.id, item);
  applyGalleryOverride(t.i, item);
  refreshReplBtn();
  renderBottom();
  renderPoseTag();
  toast((had ? "已更新" : "已替换") + "：「" + (t.gp.n || "这张卡") + "」以后点这张卡就是你改后的动作",
    "ok", 3200);
}

/** 还原这张卡的原厂动作（右键替换按钮 / 点卡片上的「已改」角标）。 */
async function revertGalleryCard(force) {
  const t = replaceTarget();
  if (!t && !force) return toast("先载入要还原的那张卡", "warn", 3000);
  const target = force || t;
  if (!target || !target.gp.__ov) return toast("这张卡没有替换过，本来就是原厂", "warn", 3000);
  const nm = target.gp.n || "这张卡";
  if (!window.confirm("还原「" + nm + "」的原厂动作？\n\n你替换上去的动作会被删掉（原图卡自带的动作会回来）。")) return;
  try {
    const r = await fetch("/buchi_director/gallery_override", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: target.id, delete: true }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || ("HTTP " + r.status));
  } catch (e) {
    return toast("还原失败：" + (e.message || e), "err", 5000);
  }
  GAL_OV.delete(target.id);
  restoreGalleryCard(target.i);
  /* 还原后如果正站在那张卡上，画布要跟着回原厂，否则画面和卡对不上 */
  if (S.poseSrc === "gallery" && S.selGallery === target.i) applyGallery(target.i);
  refreshReplBtn();
  renderBottom();
  toast("已还原原厂：「" + nm + "」", "ok", 3000);
}

/** 画布右上「＋ 添加」：把当前这一份状态**存进素材管理**，不自动进输出清单。
 *
 * 2026-10-31 用户：「把这个加入输出改成添加，点击一下就把当前图添加入素材管理」。
 *
 * 和 togglePick(true) 只差最后一件事：**不再 setShotSelected**。
 * 原来那个勾选框把「存下来」和「排队出图」揉进一个动作里 —— 只想留个姿势参考，
 * 也会被塞进节点外的出图区。现在分开了：
 *   · 这里 = 入素材管理（右栏那一页能看到、能再载入、能改名删除）；
 *   · 出图 = 去右栏「素材管理 → 输出清单」勾那一行。
 * 其余语义和勾选完全一致（有当前卡就原地更新、没有就新建，名字沿用姿势名）。
 *
 * ── 2026-11-01 按所处库分叉（用户拍板）──
 *   · **动作库**：机位 / 角度 / 站位用**这张动作卡自己的景别**（半身卡配半身机位、
 *     其余配全身机位）+ 站位归零，动作取**你改后的** —— 见 poseFrameForGallery()；
 *   · **镜头库 / 其它**：当前画面所见即所得（S.cam + 当前站位 + 当前动作）。
 * 之前两种完全同一个行为，是个说不清的地方。
 */
function addToLibrary() {
  const c = cur();
  if (!c) return;
  const restore = S.lib === "动作" ? poseFrameForGallery() : null;
  try {
    const h = HOST();
    const id0 = livePickId();
    const base = id0 ? hostShots().find((s) => String(s.id) === String(id0)) : null;
    const nm = (base && base.name) || c.presetName || "姿势";
    const data = { ...buildSceneCard(), name: nm };

    if (!h || typeof h.saveScene !== "function") {
      /* 独立运行（没有宿主节点）：本地模拟同一套语义 */
      const it = { id: "local" + localShotSeq++, kind: "shot", ...data, selected: false };
      localShots.push(it);
      S.selScene = it.id;
      markClean();
      return toast("（原型）已添加到素材管理：" + nm, "ok", 2400);
    }

    /* 2026-10-31 用户：「我希望是点一下，添加一个，而不是替换原来的」。
       以前这里带着 replaceId（= 当前那张卡的 id），所以从素材载入后点「添加」，
       点一次就把那张原素材改掉了。现在**一律新建**：forceNew 连「当前激活卡」
       那条兜底也关掉，点 N 次 = 素材管理里多 N 张。名字仍沿用当前的姿势名。 */
    const id = h.saveScene(data, { mode: "update", forceNew: true });
    if (id) S.selScene = id;
    markClean();
    toast("已添加到素材管理：" + nm + " · 要出图去右栏「输出清单」勾它", "ok", 2800);
  } finally {
    if (restore) restore();
    renderAll();
  }
}

/** 画布右上角那小块：当前姿势名 + 来源 + 勾选状态。 */
function renderPoseTag() {
  /* 2026-11-03 用户：「把下边的动作或镜头名字这全部挪到右上角红框位置」。
     原来这个块浮在画布右上角（还带「⇄ 替换」「＋ 添加」两个按钮），
     现在整块搬到**顶栏**，画布上一点遮挡都不留；按钮全删，替换/添加都归「库管理」。
     这里只更新顶栏那两处文字，找不到元素就静默 —— 原型页/老缓存都不会炸。 */
  const c = cur();
  const nmEl = $('[data-r="tbPoseName"]');
  const subEl = $('[data-r="tbCamName"]');
  const nm = c ? (c.presetName || "自定义") : "—";
  /* 副行只放机位名（用户 2026-10-30：「点镜头库里的镜头，右上角也能显示镜头名字」）。
     手动拖过 az/el/dist 之后就不等于任何预设了（camActive 全假），这一行自动留空。 */
  const ci = CAM_PRESETS.findIndex((p) => camActive(p));
  const sub = ci >= 0 ? CAM_PRESETS[ci].n : "";
  if (nmEl) { nmEl.textContent = nm; nmEl.title = sub ? nm + " ｜ 镜头 · " + sub : nm; }
  if (subEl) {
    subEl.textContent = sub ? "镜头 · " + sub : "";
    subEl.classList.toggle("hide", !sub);
  }
  const cnt = $('[data-r="pickCount"]');
  if (cnt) cnt.textContent = hostShots().filter((s) => s.selected).length;
}

/* ══════════ 右栏第二页：素材管理（2026-10-30 用户拍板重构） ══════════
 *
 * 用户原话：「精细控制」和「素材管理」是两个**完全并列**的一级模块，不存在谁包含谁。
 * 于是这一页只管两件事：
 *   ① 当前素材 —— 画布上这份状态在素材库里是谁（名字 / 类型 / 来源 / 改没改），
 *      以及 更新 · 存为新版本 · 改名 · 删除；
 *   ② 输出清单 —— 明确要出图的那几张（宿主 scenes[].selected），点行载入、点 × 撤下。
 *
 * 两条铁律：
 *   · 勾选态**不另存一份**，永远读写宿主同一份数据（和节点外面的卡片区同源）；
 *   · 这一页**不放任何关节滑块** —— 改状态归第一页。
 */

/** 素材页能出现的卡：姿势 / 镜头 / 组合。原图（material）归节点卡片区。 */
function assetCards() {
  return sceneCards().filter((s) => kindT(s) !== "material");
}

/** 当前编辑状态在素材库里的身份。
 *  有卡 = S.selScene 指向的姿势 / 镜头 / 组合卡；
 *  没卡（或指向原图）= 草稿：还没存过库，但照样能直接加入输出。 */
function curAsset() {
  const id = S.selScene;
  const row = id ? sceneCards().find((s) => String(s.id) === String(id)) : null;
  const k = row ? kindT(row) : "";
  if (row && k !== "material") return { row, kind: k, draft: false };
  return { row: null, kind: "shot", draft: true };
}

/** 当前状态的指纹：只取「人一眼能看出变了」的量（关节角 / 机位 / 画幅）。 */
function stateSig() {
  const q = (v) => Math.round((+v || 0) * 10);
  const ps = chars.map((c) => Object.keys(c.pose || {}).sort()
    .map((k) => k + ":" + q(c.pose[k])).join(",")).join("|");
  const cam = [S.cam.az, S.cam.el, S.cam.dist, S.cam.fov, S.cam.roll].map(q).join(",");
  const lk = [S.cam.look.x, S.cam.look.y, S.cam.look.z]
    .map((v) => Math.round((+v || 0) * 100)).join(",");
  return ps + "#" + cam + "#" + lk + "#" + S.frame.w + "x" + S.frame.h;
}
/** 刚载入 / 刚保存时打基准点；之后指纹一变就显示「已修改」。 */
function markClean() { S.sig = stateSig(); }
function isDirty() { return !!S.sig && S.sig !== stateSig(); }

/** 草稿时的实时摘要（还没有 data 可读，只能读当前状态）。 */
function liveSummary() {
  const n = chars.length;
  const cam = [["az", "°"], ["el", "°"], ["fov", "°"], ["dist", "m"]]
    .map(([k, u]) => { const t = numTxt(S.cam[k], u); return t ? k + " " + t : null; })
    .filter(Boolean).join(" · ");
  return [n ? n + " 人" : "空场", cam || null].filter(Boolean).join(" · ");
}

function assetPaneHTML() {
  /* 2026-11-01 用户拍板：「右侧素材管理的姿势、镜头、组合取消不要了」。
   *
   * 原来这里是「姿势 / 镜头 / 组合」三个二级页 + 一个跟着页走的「＋ 把当前状态存为…」。
   * 三页的毛病是**要人先想归类再存**，而实际用起来根本不想：想要的就是「把眼前这份存下来」。
   * 现在整块取消：
   *   · 二级页 + 三颗 tab 全删；
   *   · 「＋ 存为…」也删 —— 2026-11-03 起存卡的入口挪到右栏「库管理」，
   *     素材管理这一页只显示节点那边的素材卡；
   *   · 所有素材平铺一格一格陈列，超出两排就滚动（用户：「下边两排陈列素材」）。
   * 老数据里的姿势卡 / 镜头卡照样显示（只是不再新建），卡片左上角给个「姿 / 镜」小标区分；
   * 点法沿用各自原来的语义：组合卡单击 = 勾/取消出图，姿势/镜头卡单击 = 载入导演台。
   */
  const all = assetCards();

  /* 卡片：缩略图 + 名字，双击放大，右上角 ✕ 删除。组合多一个左上角 ✓（勾上的才出图）。 */
  const cards = all.length
    ? all.map((s) => {
      const k = kindT(s);
      const on = String(S.selScene) === String(s.id);
      const th = s.pose || s.photo || "";
      const chk = k === "shot"
        ? `<span class="am-ck${s.selected ? " on" : ""}" data-ack="${esc(String(s.id))}"
             title="${s.selected ? "已参与出图 —— 点一下撤下" : "点一下：参与出图"}">✓</span>`
        : "";
      /* 老数据的「纯姿势 / 纯镜头」卡不是组合、出不了图 —— 给个小角标，
         免得用户点了半天发现它进不了输出清单。新流程不会再产生这两类。 */
      const tag = k === "pose" ? `<i class="am-kind">姿</i>`
        : k === "camera" ? `<i class="am-kind">镜</i>` : "";
      return `<div class="am-card${on ? " on" : ""}${k === "shot" && !s.selected ? " off" : ""}"
          data-acid="${esc(String(s.id))}" title="${esc(s.name || "")}
双击：放大查看${k === "shot" ? "\n单击左上角 ✓：参与出图 / 撤下" : "\n单击：载入导演台接着改"}">
        ${th ? `<img src="${esc(th)}" alt="">` : `<i class="am-nonepic">无缩略图</i>`}
        ${tag}
        ${chk}
        <span class="am-del" data-adel="${esc(String(s.id))}" title="删除这张">✕</span>
        <span class="am-cn">${esc(s.name || "未命名")}</span>
      </div>`;
    }).join("")
    : `<div class="am-blank">还没有素材。摆好姿势 / 机位后，去右栏「库管理」点「＋ 把当前动作加为新卡」。</div>`;

  return `<div class="am-wrap am-simple">
    <div class="am-grid">${cards}</div>
    <div class="am-tip">双击放大 · 右上角 ✕ 删除 · 组合卡左上角 ✓ 勾上的才出图 · 和节点外面的卡片区是同一份数据</div>
  </div>`;
}

function bindAssetPane(pane) {
  /* 二级页切换已删（2026-11-01）—— 没有分类了，也就没有切页。 */
  /* 卡片：单击载入；双击放大；✕ 删除；✓ 勾/取消出图 */
  pane.querySelectorAll("[data-acid]").forEach((el) => {
    const id = el.dataset.acid;
    /* ⚠️ 每次现查，不要在绑定时把 row 存成快照 ——
       单击后 renderAll() 会整块重建，快照里的 selected 就过期了。 */
    const row = () => sceneCards().find((s) => String(s.id) === String(id));
    /* ⚠️ 单击必须**延后**执行（2026-10-31 实测踩到）：
       单击处理里调 renderAll()，整块 innerHTML 被换掉，双击的第二下落到全新元素上，
       浏览器认为目标不同 → dblclick 永远不触发，「双击放大」等于没做。
       所以单击压 220ms 定时器，dblclick 一到先 clearTimeout 取消它。
       220ms 是双击判定窗口内的保守值，单点手感上分辨不出来。 */
    let t = 0;
    el.onclick = (e) => {
      if (e.target.closest("[data-adel]") || e.target.closest("[data-ack]")) return;
      clearTimeout(t);
      t = setTimeout(() => {
        const r = row();
        if (!r) return;
        if (kindT(r) === "shot") {
          /* 组合卡单击 = 勾选/取消（和节点卡片、画布右上角是同一个 selected） */
          const h = HOST();
          if (h && typeof h.setShotSelected === "function") h.setShotSelected(id, !r.selected);
        } else {
          loadScene(r);
        }
        S.selScene = id;
        renderAll();
      }, 220);
    };
    el.ondblclick = (e) => {
      clearTimeout(t);
      if (e.target.closest("[data-adel]")) return;
      const r = row();
      /* 右栏的卡就在右边，放大也贴右边（用户 2026-11-01：「展示在右侧，而不是左侧」）。 */
      if (r) openAssetZoomRight(r);
    };
  });
  pane.querySelectorAll("[data-ack]").forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      const id = el.dataset.ack;
      const row = sceneCards().find((s) => String(s.id) === String(id));
      const want = !(row && row.selected);
      const h = HOST();
      if (h && typeof h.setShotSelected === "function") h.setShotSelected(id, want);
      else {
        const it = localShots.find((s) => String(s.id) === String(id));
        if (it) it.selected = want;
      }
      renderAll();
    };
  });
  pane.querySelectorAll("[data-adel]").forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      const id = el.dataset.adel;
      const row = sceneCards().find((s) => String(s.id) === String(id));
      if (row) deleteSceneCard(row);
    };
  });
}


/** 加入输出：把**当前编辑状态**变成一张参与出图的组合。
 *  当前是姿势 / 镜头素材时，宿主那边「命中素材 = 新建」的规则会自动用当前
 *  另一半现合成一张组合（用户 2026-10-30 拍板），所以这里只管调用。 */
function addToOutput() {
  const a = curAsset();
  if (a.row && isPicked()) {
    toast("已经在输出清单里了 —— 要撤下就点清单里那一行的 ×", "warn");
    return;
  }
  if (!chars.length) {
    toast("画布上还没有人物 —— 先摆个姿势再加入输出", "warn");
    return;
  }
  togglePick(true);
}

/** 素材页 / 左栏数据变了之后重画。
 *  只在素材页正在显示时重画 —— 免得改一张卡把「精细控制」页的滚动位置重置掉。 */
function refreshAssets() {
  const cnt = $('[data-r="pickCount"]');
  /* 2026-10-31：角标 = 会出图的张数。以前只数组合（hostShots），
     现在原图卡勾上也算 —— 只数组合会让用户勾了三张原图、角标还写着 0。 */
  if (cnt) cnt.textContent = sceneCards().filter((s) => s.selected && s.data && kindT(s) !== "camera").length;
  if (S.rtab !== "asset") return;
  const pane = $('[data-r="pane"]');
  if (!pane) return;
  pane.innerHTML = assetPaneHTML();
  bindAssetPane(pane);
}

function canUpdateScene() {
  const h = HOST();
  if (!h || typeof h.scenes !== "function" || !S.selScene) return false;
  const it = (h.scenes() || []).find((x) => x.id === S.selScene);
  return !!(it && kindT(it) === "shot");
}

function saveSceneCard(mode) {
  const h = HOST();
  if (!h || typeof h.saveScene !== "function") {
    toast("（独立运行时）这里只会把场景存到本地，接进 ComfyUI 后会存成节点上的卡片", "warn");
    return;
  }
  const isVer = mode === "version";
  const willUpdate = !isVer && canUpdateScene();
  const card = buildSceneCard();
  /* replaceId 只对**方案**卡生效；选中的是素材时宿主会另存一张方案。
     （素材是原料，改它等于毁掉"原图识别"那一份 —— 见 image_director 的 saveScene） */
  h.saveScene(card, { replaceId: S.selScene, mode: isVer ? "version" : "update" });
  S.selScene = h.activeId ? h.activeId() : null;
  renderCharList();
  toast((willUpdate ? "已更新这张方案"
    : isVer ? "已另存为新版本" : "已存成一张新方案")
    + (card.data.people.length > 1
      ? "（含 " + card.data.people.length + " 个人物）" : "")
    + " —— 关掉浮层，节点上勾它才出图", "ok");
}

window.__BUCHI = {
  /* PALM-DEBUG（第64轮）：`palmDebug(true)` 开染色，`palmDebug(true,"l")` 只染左手，
     `palmDebug(false)` 还原。返回 `{l:{palmRed,backBlue,dotThumb}, r:{…}}`。
     红 = 掌心侧、蓝 = 手背侧 —— 这是**唯一**能直接回答「手是不是反了」的东西，
     其它几何判据（射线奇偶 / z-buffer / 顶点穿体）在人偶半身不闭合网格上都已作废。 */
  palmDebug: (on, side) => {
    S.palmDebug = !!on;
    S.palmDebugSide = side || null;
    const c = cur();
    if (c) { c._ppVerts = null; c._ppDirty = true; }
    const r = palmPaint(!!on, side || null);
    requestDraw();
    return r;
  },
  /** 掌心侧法向与可信度。`dotThumb` 绝对值 < 0.15 说明拇指根判据不稳，别拿它定案。 */
  palmN: (side) => {
    const c = cur();
    const pf = c && c.ready ? palmFaceN(c, side || "r") : null;
    return pf ? { n: pf.n.map((x) => +x.toFixed(3)), dotThumb: +pf.dotThumb.toFixed(3) } : null;
  },
  dump: () => ({ scene: S, chars: chars.map((c) => ({ name: c.name, pose: c.pose, xf: c.xf, hand: c.hand, limbs: c.limbs, bulk: c.bulk, chest: c.chest || 0, waist: c.waist || 0, height: c.height, girth: c.girth, suit: c.suit || "none", crotch: c.crotch || 0 })) }),
  /* 2026-11-08 · R33：给「保存期腕轴搜索」用的**同一条**驱动路径。
     腕轴搜索必须在真实蒙皮网格上评估，而网格只认 syncChar 摆出来的骨骼
     （它里面还有手指落位、落地高度、体型签名）。回归脚本里自己拼 ret.update
     的版本量出来的手不是用户看到的那只手（521→507 点、109→276 点），
     所以这里把产品自己的这条路径显式暴露出来，绝不允许再另造一套。 */
  syncChar: (c) => { syncChar(c || cur()); return 1; },
  /** 自动化用：走**界面同一条**点卡路径（applyGallery）。
   *  验证「卡片级蒙皮修正（SKIN-FIX-01）」时必须从这里切卡 ——
   *  曲线救国地自己调 setSkinCorrection 测不到「切卡时是否真的换了方案」。 */
  pickCard: (i) => { applyGallery(i); return S.poseSrc; },
  /** 当前生效的蒙皮修正签名（"off" = 基础蒙皮；k..w..s..h.. = 辅助骨已分配） */
  skinSig: () => {
    const ch = cur();
    const u = ch && ch.mesh && ch.mesh.userData && ch.mesh.userData.skinFix;
    return u ? u.sig : null;
  },
  /** 自动化用：临时改写某张卡的修正参数并立即重放（H0~H4 梯度实验）。
   *  只改配置表 + 走 applyCardSkinFix，不另造载入路径。 */
  skinFixCfg: (id, cfg) => {
    if (!id) return null;
    if (cfg) SKIN_FIX[id] = { ...(SKIN_FIX[id] || {}), ...cfg };
    else delete SKIN_FIX[id];
    applyCardSkinFix(cur(), id);
    return SKIN_FIX[id] || null;
  },
  S, E,
  chars, cur,
  buildPoseData,
  /** 自动化用：走**产品同一条**载入路径（`applySceneData`）。
   *  `__BUCHI.applyScene({kind:"photo", w, h, people:[…]})` = 点照片卡（只切当前出图，人偶姿势不变）；
   *  `__BUCHI.applyScene(poseData)` = 载入三维卡片。
   *  ⚠️ 只给回归脚本用（第 12/13 轮那套 page.json 口径就是它产的）——
   *     它不是「第二个载入入口」，界面上的载入永远不会走这里。 */
  applyScene: (d) => applySceneData(d),
  /** A/B 开关：无卡机位的自动取景（`autoFrameCam`）。只给回归脚本切对照用。 */
  setAutoFrame: (v) => { AUTOFRAME_ON_LOAD = !!v; return AUTOFRAME_ON_LOAD; },
  /** 最近一次照片中心校正的报告（PHOTO-FRAME）：{before, after, moved, iters, n, rolledBack?} */
  photoFix: () => lastPhotoFix,
  photoFrame: () => S.photoFrame,
  /** 最近一次照片拟合的完整 report（含 contact / handFix）。
   *  只读，给 T1~T4 验收脚本查「接触部位/区域/证据档」用，不参与出图。 */
  fitRep: () => (refSkel && refSkel.report) || null,
  /** E7 出图前统一校验：`__BUCHI.exportAudit()` → {data, audit}。
   *  与节点真正拿到的数据是**同一次调用**的结果（buildPoseData 内部就跑了它），
   *  所以这里的结论就是用户出图那一刻的结论，不是另算一套。 */
  exportAudit: () => buildPoseData({ auditOnly: true }),
  /** 当前人偶的 18 个身体点在画布上的坐标（与导出/出图同一套 keypointsOf） */
  kp18: () => keypointsOf(cur(), doll, E.camObj(S.cam), S.frame.w, S.frame.h).body,
  /** P1 全库验收用：给定 hand 数据算人偶手部 21 点世界坐标（见 handFKPoints）。
   *  `handFK("l", null)` = 读当前手型。 */
  handFK: (side, handData) => handFKPoints(cur(), side, handData),
  /** 自动化用：直接改某人的手型并**同步到三维**（E4 A/B 对照）。
   *  `handFK` 只在函数内部临时替换再还原，拿不到"换了以后长什么样"；
   *  这个口子写完就 syncChar，画布与 dollShot 立刻生效。
   *  `data === null` = 恢复默认手型；传对象 = 与现有手型浅合并。 */
  setHand: (side, data, c) => {
    const ch = c || cur();
    if (!ch || !ch.ready) return false;
    if (data === null) ch.hand[side] = newHand();
    else ch.hand[side] = { ...(ch.hand[side] || newHand()), ...data };
    syncChar(ch);
    requestDraw();
    return true;
  },
  /** 当前手型的**三节展开值**（applyFingers 实际会用的），给 E4 对照脚本读。 */
  handJt: (side) => {
    const ch = cur();
    const hs = ch && ch.hand[side];
    if (!hs) return null;
    return Object.fromEntries(FINGERS.map((f) => [f.id, hs[f.id] ? { curl: hs[f.id].curl, jt: hs[f.id].jt || null } : null]));
  },
  /** 图库数据本体（233 条真人图姿势）。回测脚本要核对「点的是哪张、载入的是哪张」。 */
  GAL: GALLERY_POSES,

  /** D-02 往返验收用（2026-11-05，只读，不改画布）：
   *  `handOfCard(hand)` = 卡里的 hand → 画布结构（载入时真正跑的那条）
   *  `handToCard(hand)` = 画布结构 → 卡格式（保存时真正跑的那条）
   *  两条一起用才能验「点卡 → 不改 → 存回」是否逐位不变。 */
  handOfCard: (hand) => charHandOf(hand),
  handToCard: (hand) => handForCard(hand),
  /** 落盘前快照（含卡片级覆盖还原）—— 只读调试口，用来验证「渲染有修正、JSON 无修正」 */
  handForSave: () => { const c = cur(); return c ? handForSave(c) : null; },
  handFix: () => { const c = cur(); return c ? (c.handFix || null) : null; },
  /** POSE-FIX-01 只读验收口：与上面 hand* 同款，验证「渲染有修正、JSON 无修正」 */
  poseForSave: () => { const c = cur(); return c ? poseForSave(c) : null; },
  poseFix: () => { const c = cur(); return c ? (c.poseFix || null) : null; },

  /** 换装（2026-10-31）。`__BUCHI.setSuit("sport")` / `("none")`。
   *  不传第二个参数就是**所有人物一起换**（多人物场景里挨个换太麻烦）。 */
  setSuit: (name, c) => { if (c) applySuit(name, c); else chars.forEach((x) => applySuit(name, x)); return chars.map((x) => x.suit); },
  suits: () => Object.keys(SUIT_VARIANTS),

  /** 调试：按给定 pose 现算骨架，**不碰画布上的人偶**。
   *  挑动作预设参数时用（`_probe_pose.mjs` 靠它做数值搜索）：
   *  返回 [{ n, o, e, L }]，o/e 是骨头的起点/终点（世界系，人物在原点时）。
   *  `pose` 只需给要改的那几个自由度，其余按 ZERO。 */
  fkOf: (pose, opt) => E.fk({
    pose: E.clampPose({ ...E.ZERO, ...(pose || {}) }),
    height: (opt && opt.height) || 175,
    girth: (opt && opt.girth) || 0.5,
    limbs: (opt && opt.limbs) || {},
  }),

  /** 出图预览 dataURL：把当前场景按**出图机位**画成 OpenPose 骨骼图 ——
   *  就是节点真正拿到的那张图（人偶渲染图不进节点）。
   *  验证「体型/比例改了以后出图到底变没变」要看这个，别只看编辑器里的人偶：
   *  骨骼线、缩略图、出图三条路的缩放规则不一样（头是缩放、四肢是移动子骨）。 */
  outShot: (W, H) => poseThumb(W || S.frame.w, H || S.frame.h),

  /** 人偶图预览 dataURL：按**出图机位**把当前场景渲成皮偶人（第 4 个输出那张）。
   *  和 outShot 成对：一个骨架、一个人偶，验「两张图是不是真的同一姿势」时
   *  叠起来看最直观。`data` 不给就用当前编辑状态。 */
  dollShot: (data) => bakeDollPng(data || buildPoseData()),

  /** 宿主保存方案卡时调这里（`image_director.js` 的 saveScene）：
   *  渲人偶图 + 算文件名 + 写进 data.dollPng + 异步落到 input/_buchi_doll/。
   *  只在 kind === "shot" 时该调用 —— 素材不出图，渲了也是白渲。 */
  bakeDoll: (data) => attachDollImage(data),

  /** 收进方案时用这个：数据可能和当前编辑器里的不是同一张，
   *  内部会临时摆姿 → 渲 → 还原（见 bakeDollFor）。 */
  bakeDollFor: (data) => bakeDollFor(data),

  /** 底部动作库缩略图的状态：走三维人偶还是退回了二维骨架，烘到第几张 */
  presetThumbs() {
    return baker
      ? { mode: baker.ok ? "3d" : "2d", why: baker.why, baked: baker.baked, total: baker.total, ms: baker.ms, count: PRESETS.length }
      : { mode: "2d", why: "烘焙器还没建起来", baked: 0, total: 0, ms: 0, count: PRESETS.length };
  },

  /** 某张预设卡片的缩略图来源。
   *  `declared` 是画的时候自己标的（'3d' | '2d'）；
   *  `opaqueRatio` 是**独立量出来的**旁证：三维图整块画布都被底色 / 网格铺满，
   *  二维兜底除了光晕和几根线以外全是透明的。两个对得上才算数。 */
  thumbSource(key) {
    /* 整块界面在 Shadow DOM 里，document.querySelector 穿不进去 —— 要走 ROOT（影子根）。
       参数可以是卡片标识（"p14" / "g3"），也可以直接给预设下标（老调用的写法）。 */
    const pk = typeof key === "string" ? key : "p" + key;
    const el = ROOT.querySelector(`[data-r="presetRow"] .pcard[data-pk="${pk}"] canvas`);
    if (!el) return null;
    const W = el.width, H = el.height;
    const d = el.getContext("2d").getImageData(0, 0, W, H).data;
    let opaque = 0, total = 0, ink = 0;
    for (let p = 0; p < d.length; p += 4) {
      total++;
      if (d[p + 3] < 16) continue;
      opaque++;
      const r = d[p], g = d[p + 1], b = d[p + 2];
      if (g > 120 && g > r + 35) ink++;            // 青绿骨线
    }
    return {
      declared: el.dataset.thumbSrc || "",
      opaqueRatio: total ? opaque / total : 0,
      inkRatio: total ? ink / total : 0,
      size: [W, H],
      hasImage: el.dataset.thumbSrc === "3d",
    };
  },

  /** 改输出画幅（自动化测试用）。走界面上同一个入口，取整 / 夹范围 / 锁比例全都一致。 */
  frame(w, h) {
    if (Number.isFinite(w)) setFrameSide("w", w, true);
    if (Number.isFinite(h)) setFrameSide("h", h, true);
    return S.frame;
  },
  /** 由左侧节点控件直接同步出图画幅（不受锁比例干扰，实时刷新橙色画幅框）。 */
  setFrame(w, h) {
    const ok = applyFrame(w, h);
    if (ok) requestDraw();
    return ok ? { ...S.frame } : null;
  },

  /** 画幅状态（自动化测试用）：数值、比例文字、输入框里的值、预设高亮、是否锁比例 */
  frameState() {
    const inputs = {};
    for (const el of $$("[data-wh]")) inputs[el.dataset.wh] = el.value;
    const v = $('[data-r="frameVal"]'), r = $('[data-r="frameRatio"]');
    return {
      frame: { ...S.frame }, lock: S.frameLock,
      label: (v && v.textContent) || "", ratio: (r && r.textContent) || "",
      inputs, presetOn: FRAMES.map((f, i) => frameMatch(i)),
    };
  },

  /** 重同步人偶（改完 xf / pose 之后让渲染与骨骼跟上）。
   *  自动化测试复位站位时要用：光改 `ch.xf` 不调它，网格还停在旧位置，
   *  后续用 handle() 取到的坐标就和画面对不上了。 */
  sync: () => { chars.forEach((c) => syncChar(c)); requestDraw(); },

  /** 拾取自检（自动化测试 / 排查用）：给画布**相对**坐标，返回它到底命中了什么。
   *  2026-10-17 加：查「镜头库点人偶拖不动」时，需要分清是「射线没打中」
   *  还是「打中了但被关节吸附抢走」—— 只看行为（cam.az 变没变）分不出来。 */
  probePick(x, y) {
    const b = pickBody(x, y);
    const l = b ? null : pickBodyLoose(x, y);
    const j = pickJoint(x, y);
    return { body: b ? "mesh" : "", loose: l ? l.dist.toFixed(1) : "", joint: j ? j.id : "" };
  },

  /** 关节手柄在页面里的绝对坐标（手柄画在**编辑视角**上，所以用 S.view） */  handle(name) {
    const c = cur();
    if (!c || !c.ready) return null;
    const q = project(jointWorld(c, name), camObj(S.view), ov.clientWidth, ov.clientHeight);
    if (!q) return null;
    const r = ov.getBoundingClientRect();
    return { x: r.left + q.x, y: r.top + q.y, z: q.z };
  },

  /** 指节在页面里的绝对坐标 */
  fingerPt(name) {
    const c = cur();
    if (!c || !c.ready) return null;
    const p = fingerWorld(c, name);
    if (!p) return null;
    const q = project(p, camObj(S.view), ov.clientWidth, ov.clientHeight);
    if (!q) return null;
    const r = ov.getBoundingClientRect();
    return { x: r.left + q.x, y: r.top + q.y, z: q.z };
  },

  /** 相机状态：出图机位 vs 编辑视角，以及是否在自由观察 */
  cams() {
    return {
      cam: { az: S.cam.az, el: S.cam.el, dist: S.cam.dist, fov: S.cam.fov, roll: S.cam.roll, look: { ...S.cam.look } },
      view: { az: S.cam.az, el: S.cam.el, dist: S.view.dist, fov: S.view.fov, look: { ...S.cam.look } },
      freeLook: S.freeLook,          /* 2026-11-03 起恒 false，保留字段给老调试脚本 */
      zoom: inZoom(),
      badgeShown: !!$('[data-r="freeBadge"]') && $('[data-r="freeBadge"]').classList.contains("show"),
      /* 2026-10-17 起画幅框在自由观察时也画（淡虚线），只在 showFrame 关掉时才没有。
         style: "solid" = 所见即所得，"ghost" = 自由观察里的参考虚线。 */
      frameBoxDrawn: !!S.showFrame,
      frameBoxStyle: !S.showFrame ? "none" : "solid",
    };
  },
  focusHand, backToCam,
  /** 手动触发一次重绘（自动化测试用：直接改 S.showBone / S.showGrid 之后画面要跟上）。
   *  画布只在 requestDraw() 时重绘，没有常驻 rAF 循环 —— 不调它画面不会更新。 */
  redraw: () => requestDraw(),

  /** 「镜头对准脸」自检（自动化测试用，2026-10-14）。
   *  返回：
   *   · fwd  相机 → 视线目标 的方向 与「人物面朝方向」的点积（1 = 相机正站在脸正前方）
   *   · off  脸关键点投到画布上后，离画布中心的像素偏移（≈0 = 脸在画面正中）
   *   · az / look 当前出图机位 */
  aimCheck(which) {
    const c = cur();
    if (!c) return null;
    const p = facePointWorld(c, which || "nose");
    if (!p) return null;
    const a = S.cam.az * D2R, e = S.cam.el * D2R;
    const cp = {
      x: S.cam.look.x + Math.sin(a) * Math.cos(e) * S.cam.dist,
      y: S.cam.look.y + Math.sin(e) * S.cam.dist,
      z: S.cam.look.z + Math.cos(a) * Math.cos(e) * S.cam.dist,
    };
    const L = Math.hypot(S.cam.look.x - cp.x, S.cam.look.y - cp.y, S.cam.look.z - cp.z) || 1;
    const r = c.xf.ry * D2R;
    const face = { x: Math.sin(r), y: 0, z: Math.cos(r) };   // 人偶面朝 +Z，绕 Y 转 ry
    /* ⚠️ 判据是「相机在脸的哪一侧」：相机位置相对视线目标的位移，和脸朝方向同向 = 在脸正前方。
       反过来写（look − camPos）会永远得到负数，别踩。0.96 ≈ 偏 16°，就是预设自带的 3/4 机位。 */
    const fwd = ((cp.x - S.cam.look.x) * face.x + (cp.y - S.cam.look.y) * face.y + (cp.z - S.cam.look.z) * face.z) / L;
    const W = ov.clientWidth, H = ov.clientHeight;
    const q = project(p, camObj(S.cam), W, H);
    return {
      which: which || "nose", az: +S.cam.az.toFixed(2), fwd: +fwd.toFixed(4),
      off: q ? { x: Math.round(q.x - W / 2), y: Math.round(q.y - H / 2) } : null,
      point: { x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3) },
      look: { x: +S.cam.look.x.toFixed(3), y: +S.cam.look.y.toFixed(3), z: +S.cam.look.z.toFixed(3) },
    };
  },

  /** 右面板分区状态（自动化测试与排查用）。
   *  ⚠️ 2026-10-14：autoPane / open 两个字段随「面板自动切换」和分组标题一起删除，
   *  tool 恒为 "pose"（手部编辑芯片已删）。 */
  ops() {
    const bar = $('[data-r="opbar"]');
    return {
      op: S.op, tool: S.tool, ground: S.ground,
      secShown: (() => { const el = $("[data-sec]"); return el ? el.dataset.sec : ""; })(),
      barShown: !!bar,
      barText: ((bar && bar.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 48),
      footHint: (($('[data-r="footHint"]') || {}).textContent || "").trim(),
    };
  },
  setOp: (k) => { setOp(k, "测试"); return S.op; },

  /** 直接套一组自由度覆盖值（调姿态 / 自动化测试用）。
   *  和 applyPreset 走同一条路（restPose 打底 + 夹限位 + syncChar 同步人偶），
   *  只是不写历史、不碰 presetName。opt.y 可以顺带定根高度（米），
   *  用来做「蹲下」这类必须整体降重心的姿态 —— 光靠自由度是蹲不下去的。 */
  pose(patch, opt) {
    const c = cur();
    if (!c || !c.ready) return null;
    c.pose = clampPose({ ...restPose(), ...(patch || {}) });
    if (opt && Number.isFinite(opt.y)) c.xf.y = opt.y;
    syncChar(c);
    renderPane(); requestDraw();
    return { ...c.pose, _xfY: c.xf.y };
  },

  /** 模型骨的三根局部轴在世界空间里的方向（单位向量）。
   *  判定「拖一下到底往哪边转」用它 —— 骨头的**点位置**看不出偏航，朝向才看得出。
   *  返回 {ax, ay, az}；调用方自己挑哪根是「脸朝前」（静止时最贴 +z 的那根）。 */
  axes(name) {
    const c = cur();
    const mn = RIG_TO_MODEL[name] || name;
    const b = c && c.rig && c.rig.byName[mn];
    if (!b) return null;
    const e = b.matrixWorld.elements;
    const col = (i) => ({ x: e[i], y: e[i + 1], z: e[i + 2] });
    return { ax: col(0), ay: col(4), az: col(8) };
  },

  /** 历史栈长度（自动化测试验证「单击不记历史」用） */
  histLen: () => hist.length,
  fwdLen: () => 0,          // 前进栈已取消（2026-11-03），留着只为兼容旧脚本

  /** 当前拖拽状态（排查「拖了没反应」用）：这次拖动落到了哪个分支。
   *  mode 为 null 说明按下时没进任何分支（就是「没反应」的现场）。 */
  /** 拖腕/拖踝时每一帧的 IK 账：想要它去哪（want）、实际走了多少（got）、差多少（err）。
   *  首帧 got ≫ want 就是「两骨链 pole 分支翻了」—— 用户报的「轻轻一动就乱七八糟」。 */
  ikDbg: () => ikDbg,

  dragInfo: () => (drag
    ? { mode: drag.mode, x: drag.x, y: drag.y, moved: !!drag.moved, mutated: !!drag.mutated,
        joint: drag.joint || null, char: drag.char ? drag.char.name : null, chain: drag.chain || null }
    : null),

  /** 某根编辑骨架骨的「中点」在页面里的绝对坐标。
   *  这个点落在人偶身体上、且离关节手柄足够远 —— 用来验证「点身体 → 站位台」。 */
  midPt(name) {
    const c = cur();
    if (!c || !c.ready) return null;
    const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
    const b = bone(f, name);
    if (!b) return null;
    const o = jointWorld(c, name);
    const a = c.xf.ry * D2R, s = c.xf.scale;
    const e2 = v(
      c.xf.x + (b.e.x * Math.cos(a) + b.e.z * Math.sin(a)) * s,
      c.xf.y + b.e.y * s,
      c.xf.z + (-b.e.x * Math.sin(a) + b.e.z * Math.cos(a)) * s
    );
    const m = v((o.x + e2.x) / 2, (o.y + e2.y) / 2, (o.z + e2.z) / 2);
    const q = project(m, camObj(S.view), ov.clientWidth, ov.clientHeight);
    if (!q) return null;
    const r = ov.getBoundingClientRect();
    return { x: r.left + q.x, y: r.top + q.y, z: q.z };
  },

  /** 骨骼线上 t∈[0,1] 处的屏幕坐标（0=起点关节，1=终点）。
   *  midPt 的推广 —— 自动化测试要沿「肩→肘」采样像素（查上臂肉缺失）用。 */
  jointPt(name, t = 0.5) {
    const c = cur();
    if (!c || !c.ready) return null;
    const f = fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs });
    const b = bone(f, name);
    if (!b) return null;
    const o = jointWorld(c, name);
    const a = c.xf.ry * D2R, s = c.xf.scale;
    const e2 = v(
      c.xf.x + (b.e.x * Math.cos(a) + b.e.z * Math.sin(a)) * s,
      c.xf.y + b.e.y * s,
      c.xf.z + (-b.e.x * Math.sin(a) + b.e.z * Math.cos(a)) * s
    );
    const m = v(o.x + (e2.x - o.x) * t, o.y + (e2.y - o.y) * t, o.z + (e2.z - o.z) * t);
    const q = project(m, camObj(S.view), ov.clientWidth, ov.clientHeight);
    if (!q) return null;
    const r = ov.getBoundingClientRect();
    return { x: r.left + q.x, y: r.top + q.y, z: q.z };
  },

  /* ── 宿主（ComfyUI 节点前端）用的两个入口 ── */

  /** 按 id 载入某个场景卡片到中间编辑（节点上点「姿态」缩略图走这里）。 */
  loadSceneById(id) {
    const row = sceneCards().find((s) => String(s.id) === String(id));
    if (!row) return false;
    loadScene(row);
    return true;
  },

  /** 场景卡片变了（节点上增删改排序）→ 左栏跟着刷新。
   *  2026-10-30 S7：抽屉也列同一份数据，所以这里必须一起刷 ——
   *  否则在节点上删掉一张卡、浮层抽屉里那一行还杵着，点它会「操作一张不存在的卡」。 */
  refreshScenes() {
    try { renderCharList(); } catch (e) { /* 忽略 */ }
    try { refreshAssets(); } catch (e) { /* 忽略 */ }
  },

  /** 宿主里挂的调试口：看看场景到底读进来了没有 */
  sceneDebug() {
    return {
      host: !!HOST(),
      count: sceneCards().length,
      cards: sceneCards().map((s) => ({
        id: s.id, name: s.name, hasPhoto: !!s.photo, hasPose: !!s.pose,
        hasData: !!s.data, selected: !!s.selected,
      })),
      chars: chars.map((c) => c.name),
      selScene: S.selScene,
    };
  },

  /** 实时改光照与基色 —— **只给调色探针用**（tools/tone_probe.mjs）。
   *  正常使用不会碰到它：光照是设计参数，不该暴露成用户到处调的旋钮。 */
  retune(o = {}) {
    if (L) {
      if (o.amb != null) L.amb.intensity = o.amb;
      if (o.key != null) L.key.intensity = o.key;
      if (o.fill != null) L.fill.intensity = o.fill;
      if (o.rim != null) L.rim.intensity = o.rim;
    }
    if (o.base != null) PAL[0] = PAL[1] = PAL[2] = PAL[3] = o.base;
    requestDraw();
    return {
      amb: L ? L.amb.intensity : null, key: L ? L.key.intensity : null,
      fill: L ? L.fill.intensity : null, rim: L ? L.rim.intensity : null,
      base: "#" + PAL[0].toString(16).padStart(6, "0"),
    };
  },

  /** 三维人偶上某根骨的世界位置（用它验证人偶真的跟着手柄动）。
   *  传编辑骨架的名字即可，内部会走 RIG_TO_MODEL 映射 —— 模型里叫 spine_03、
   *  lowerarm_r 这些，不映射是取不到的。 */
  dollBone(name) {
    const c = cur();
    const mn = RIG_TO_MODEL[name] || name;
    const b = c && c.rig && c.rig.byName[mn];
    if (!b) return null;
    const p = new THREE.Vector3();
    b.getWorldPosition(p);
    return { x: p.x, y: p.y, z: p.z };
  },

  /** 编辑骨架某根骨的世界原点（含人物的位置/朝向/缩放，可与 dollBone 直接比对） */
  rigBone(name) {
    const c = cur();
    if (!c || !c.ready) return null;
    const b = bone(fk({ pose: c.pose, height: c.height, girth: c.girth, limbs: c.limbs }), name);
    const a = c.xf.ry * D2R, s = c.xf.scale;
    return {
      x: c.xf.x + (b.o.x * Math.cos(a) + b.o.z * Math.sin(a)) * s,
      y: c.xf.y + b.o.y * s,
      z: c.xf.z + (-b.o.x * Math.sin(a) + b.o.z * Math.cos(a)) * s,
    };
  },

  /** 影子根。自动化测试要按 data-r / data-a 找元素，跨不了影子边界，
   *  必须从这里进去。正常使用不会碰它。 */
  shadow: () => ROOT,

  /** 收起浮层。宿主（节点前端）才是浮层的主人，所以转交给它。 */
  closeDirector() {
    const h = HOST();
    if (h && typeof h.close === "function") { h.close(); return true; }
    return false;
  },

  /** 照片拟合的诊断报告（残差、机位深度、哪几条肢体链解出来了…）。
   *  没有载入过照片场景时是 null —— 不假装有数据。 */
  get refReport() { return refSkel ? refSkel.report : null; },

  /** 当前画布上参考骨架（照片里那张）的关键点，没有就是 null。 */
  get refPoints() { return refSkel ? refSkel.kp : null; },
};
