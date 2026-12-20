// h3_smart_router.js —— 不吃谢谢😊-智能路由节点 V32 前端(10 功能槽 × 5 LoRA)
//
// 【V32 变化】(用户 2026-11-13 要求:3 个 LoRA 太少,改 5 个)
//   每槽 LoRA 上限 3 → 5,控件 216 → 316(10 槽 × 31 + 6)。
//   后端 route_nodes.py 的 MAX_LORA_PER_FUNC 必须同步为 5。
//   LEGACY_LEN 新增 316(当前版式);216/426/246/626 等老档仍按控件名迁移,
//   老档只有 3 个 LoRA 时新多出的第 4/5 个位置统一复位成默认值,配置不丢。
//
// 【V28 变化】(2026-10-18)功能槽 20 → 10、每槽 LoRA 5 → 3,控件 626 → 216;
//   模型/LoRA 下拉候选从"全量文件清单"精简成只有 "None"(约 1.5 万个 option → 96 个)。
//   目的只一个:切换工作流不再卡几秒。面板功能与操作方式完全不变。
//
// 【V26 变化】(用户 2026-10-11 要求)
//   ① **面板顶部彻底不再显示任何提示条**。
//     原来 flash() 会往面板最上方插一行字(成功绿 / 出错红,3.2 秒后自消),
//     这行字一出现面板就变高 → 节点跟着变大、画布上还会被顶得挪位。
//     用户要求「这个位置不要出现任何提醒」,所以:
//       · 面板里渲染提示条的那段已从 renderPanel() 删除;
//       · 成功 / 一般提示 → **只进浏览器控制台**(F12 → Console),界面上什么都看不到;
//       · 真出错(接口不通、槽位已满、LoRA 文件不存在……) → 屏幕底部飘一条红色浮层,
//         和「模型加载 / LoRA 加载」两个节点同一个做法:position:fixed,不占节点空间。
//     结果:任何操作(增加/删除槽、存模板、载入模板、报错……)都不会再改变
//     节点的高度与位置。
//
// 【V25 变化】(用户 2026-10-11 要求)
//   ① 每个功能槽的 LoRA 上限从 3 个提到 **5 个**(MAX_LORA = 5,后端 MAX_LORA_PER_FUNC = 5)。
//     每槽控件 21 → 31,节点控件总数 426 → 626。
//   ② **老档迁移重写**:LoRA 上限一变,每槽的控件位置就被撑开,老工作流按位置恢复
//     会整体错位(20 槽 × 21 那版 426 个值首当其冲)。所以 onConfigure 里对老档
//     按**长度认版式**、再**按控件名重新映射**(LEGACY_LEN:426 / 246 / 216 / 219),
//     并把 4/5 号 LoRA 和老档没有的槽复位成默认值 —— 用户手里的工作流不会丢数据。
//
// 【V24 变化】(用户 2026-10-11 要求)
//   ① 从下拉里选功能模板后,**不再弹绿色提示条**「已载入工作流模板「xxx」」。
//     选完就填好了,反复弹提示很烦,还会挡住面板顶部。载入失败(模板不存在)仍会红字提示。
//
// 【V23 变化】(用户 2026-10-11 要求)
//   ① 同一个功能槽里的多个 LoRA 现在可以调换顺序:
//     每个 LoRA 卡片右上角有 ↑ / ↓ 按钮(≥2 个 LoRA 时出现),
//     点击即与相邻的 LoRA **整条互换**(名称/权重/启用/触发词/说明一起搬),并自动保存模板。
//   LoRA 顺序有语义(下游按 1→2→3 依次叠加):**加速/蒸馏 LoRA 放 LoRA 1(最上面,紧贴底模)**,
//   风格·功能 LoRA 依次往后,采样步数按加速 LoRA 设、cfg 1.0。
//
// 【V22 变化】(用户 2026-10-11 要求)
//   ① 功能槽上限从 10 个扩展到 20 个(MAX_FUNCS = 20)。
//     前端循环、后端 INPUT_TYPES / VALIDATE_INPUTS / _pick_active_slot 全部同步。
//     旧档(10 槽)打开时,前 10 槽数据保留,11~20 号槽取默认值,可继续添加。
//
// 【V20 变化】(2026-10-11)
//   ① 功能槽配置变化后**自动保存**到工作流模板库,同名则覆盖(不新建),不同名则新增。
//     触发时机:模型 / 模型备注 / 功能提示词 / LoRA 数量 / 每个 LoRA 明细 / 功能名
//     的 change/blur 事件,用 800ms 防抖避免输入过程中频繁落盘。
//     只有功能名不是占位符(未命名/新建功能/功能N)且槽有实质配置(模型/LoRA/提示词)
//     时才会自动保存,防止空槽/占位槽污染模板库。
//     自动保存失败会静默提示(不弹成功提示),手动「存入工作流模板库」按钮仍保留,
//     作为"立即保存"的显式入口。
//   ② 加载模板(applyTemplate)期间不会触发自动保存,避免"选一个模板立刻又存一遍"的循环。
//
// 【V21 变化】(2026-10-11)
//   ① 底部按钮恢复为五个:导入功能列表 / 导出功能列表 / 功能列表 / 模型列表 / Lora列表。
//   ② "功能列表"改为打开完整配置包(含功能模板、模型备注、LoRA说明)。
//   ③ "导出功能列表"保存到本机 function_templates.json(合并,可编辑)。
//   ④ "导入功能列表"通过文件选择框读取本地 JSON 并合并到工作流。
//
// 【V19 变化】(用户 2026-10-07 要求:减少槽位必须"真删除")
//   「删除末槽」原来只把超出的槽**取消启用**,槽里的模型名/LoRA 名照旧留着。
//   一旦那些文件被你从磁盘删掉,提交时 ComfyUI 校验候选列表会报 "value not in list",
//   节点一直排队失败。现在删除末槽 = **整槽清空**(功能名/模型/备注/提示词 + 3 个子 LoRA
//   的 lora/权重/开关/触发词/说明),子 LoRA 数量调小时被减掉的明细也一并清空;
//   打开老工作流会自动清理超出槽数的脏数据(syncSlots + tick 巡检双保险)。
//
// 【V18 变化】(用户 2026-10-05 00:41 给截图要求)
//   要求两条:① 「功能槽 · 选一个启用」那行标题**删掉**;
//             ② 「增加功能槽 / 删除末槽 / 删除模板 / 模板下拉 / 删除」**挤到一行**。
//   改法:原来第一行(两个槽按钮)、第二行(删模板那组)现在是**同一个 div**。
//         宽度分配:两个槽按钮各 flex 1 1 0、下拉 flex 2 1 0(名字长,最需要地方)、
//         「删除模板」标签和「删除」按钮固定窄条。整行 flex-wrap:nowrap,
//         节点拉窄时各自压缩(按钮加 ellipsis),不换行不重排。
//         标题行 title那个 div 整个删掉 —— 槽列表直接接在这一行下面。
//   功能零变化:还是那五个控件、同一套逻辑,只是排版更紧。
//
// 【V17 变化】(用户 2026-10-04 23:52 指出「不要每个功能槽里边加一个删除模板」)
//   现象:V16 把「要删的模板 ▾ + 删除模板」放进了**每个功能槽**的模板区,
//         10 个槽就有 10 行一模一样的下拉,又重复又吵。
//   判断:删除是**整份工作流**级别的动作 —— 删一条模板,哪个功能槽都不受影响,
//         它本来就不属于"某一个槽",放在槽里在语义上也是错的。
//   修法:整段从槽里搬走,在面板**顶部**「＋增加功能槽 / 删除末槽」正下方
//         放**唯一一个**全局入口:「删除模板 ▾ + 删除」。
//         - 槽里现在只剩两个按钮(复制并创建模板 / 存入工作流模板库),回到 V13 的样子;
//         - 全局下拉列的仍是全部模板(只在老档的标「(老档)」),能力一点没缩水;
//         - 不再需要"当前功能名"预选,因为它已经和具体某个槽无关了。
//   功能逻辑与 V16 完全一致(deleteTemplate 三个参数、查找顺序、提示语),
//   只是一句话的位置变了 —— V16 修的根因(孤模板够不着)不受影响,老模板照样删得掉。
//
// 【V16 变化】(用户 2026-10-04 23:38 又报「换脸还在,删不掉」后修)

//   现象:V14 的两级回落已经写好了,但「换脸」还是下拉里看得见、面板上删不掉。
//   根因(照真实工作流文件实测出来的):V14 只解决了「**两处都去找**」,
//         但**删除的目标名**仍然取自「当前展开那一格的功能名」。
//         而只存在于老档 func_tpl_store 的模板是**孤模板** —— 它不等于任何一格的
//         功能名(实测:10 个槽里 8 个叫「Qwen\qwen_image_2.1_int8_convrot.safetensors」,
//         2 个叫「None」,一个都不叫「换脸」)。于是:
//           存入  → 要先把功能名改成「换脸」,反而把它升格进工作流库,不是删;
//           删除  → 只在「功能名」== 换脸 的那格生效,而没有这样的格 → 够不着;
//           复制  → 只管当前槽,和模板无关。
//         三个按钮全都够不着这条,所以用户看到的就是「看得见、删不掉」。
//   修法:模板区多一行「要删的模板 ▾ + 删除模板」(V17 起已挪到面板顶部全局一份,V18 起并入顶部那一行)。
//         下拉列出**全部**模板(只在老档的会标「(老档)」提示来源),
//         点删除时把选中的名字直接传给 deleteTemplate —— 不再经过功能名这一层。
//         deleteTemplate(node, i, nameArg) 的 nameArg 现在可选,兼容老调用方式。
//   一处修好的连带好处:以后任何孤模板(不止老档,以后若再有别的来源)都能删。
//
// 【V14 变化】(用户 2026-10-04 实测报 bug 后修)
//   现象:功能名下拉里看得见「换脸」,点删除却报「工作流模板库里没有「换脸」」。
//   根因:下拉的数据源 allTplNames 是**两处合并**
//           ① 工作流模板库 app.graph.extra.h3_bundle.docs.templates(V13 起的正式落点)
//           ② 老档 func_tpl_store 控件里自带的模板(V11 及以前整库塞进一个控件的格式)
//         而删除只查 ①。于是**只存在于 ② 的老模板**就"看得见、删不掉"。
//   修法:deleteTemplate 里 ① 删失败就**回落到 ② 再删一次**;
//         两处都没有才如实报"没有这个模板"。工作流库优先,不会误走老档。
//   ⚠️ V14 只解决了"两处都去找",**没解决"删哪一条"** —— 那是 V16 修的。
//   已知的设计如此(不是没删掉):功能名下拉 opts 会把**当前槽自己的功能名**额外加一条,
//     所以删完之后,如果这个槽自己就叫「换脸」,它仍会出现在**这一个槽**的下拉里
//     —— 那是"槽的名字"不是"模板"。别的槽已经看不到了。
//     提示语里已写明这一点,免得以为没删成功。
//
// 【V13 变化】(用户 2026-10-04 要求,三件事)
//   1) 功能模板库的落点从「本机 function_templates.json」改成「**这份工作流**」。
//      模板区的两个按钮改名并改行为:
//        「存入工作流模板库」  → 写进 workflow.extra.h3_bundle.docs.templates
//        「删除模板」(V16 起改名;V17 起这个按钮挪到面板顶部,全局一份)
//          → 从那里删掉(只删模板,各功能槽配置都不动)
//      面板底部(V21 起恢复五个按钮):导入功能列表 / 导出功能列表 /
//      功能列表 / 模型列表 / Lora列表。小节标题、说明行、提示条全部去掉。
//   2) 功能名下拉**自动实时更新**,不用再手工点「刷新模板列表」(那个按钮已删)。
//      做法:下拉不再读本机接口、不再缓存名字数组,改成**同步**读工作流数据袋
//      (app.graph.extra.h3_bundle.docs.templates)。存完/删完/导入导出完立刻重绘,
//      所以「删了还残留」「新增了选不到」两个老毛病一起消失。
//      载入模板也变成同步的(以前要点一下等一次网络往返)。
//   3) 智能大模型节点和智能 LoRA 节点**不再有工作流库**这一块(用户明确要求):
//      它们的内容(模型备注 / LoRA 触发词)本来就存在本机,不需要跟着工作流走。
//      那两个节点面板底部只保留自己的本机文档按钮(打开总文档 / 重新读取)。
//
// 【V12 变化】模型 / LoRA 选择弹层从「两级」升级成「**按文件夹任意层级逐层下钻**」
//   (用户 2026-10-04 要求:所有下拉遇到 2 级 3 级目录也要分类)。
//   起因:后端原来只按**第一层**目录分桶,于是 Minimax_H3\ref2va- R2V  V2V  RV2V\减油模型\
//   里那二十多个文件全平铺在一个列表里,越深层越乱。现在后端给一棵真正的目录树,这边:
//   · 顶部面包屑「全部 › Krea2_LoRA › Krea2-功能」,点哪一段回到哪一层;
//   · 每一层先列子文件夹(带 📁 和递归文件数),再列本层直属文件;
//   · 打开时直接落到当前值所在的那一层,不用自己再点进去;
//   · 「刷新清单」保留,并且会留在你原来待的那一层(那层被删了才往上退)。
//   openPicker 被模型和 LoRA 两个选择器共用,所以改这一处两个都有。
//   兜底:万一 ComfyUI 没重启、后端返回的还是老结构,前端会现搭一棵一层树,不至于空掉。
//
// 【V11 变化】(用户 2026-10-04 要求,三件事)
//   1) 功能槽底部新增第一个按钮「复制并创建模板」(排在模板存入/删除 左边):
//      把当前展开的功能槽整个复制一份,追加成新槽,功能名固定改成「新建功能」。
//      模型/备注/功能提示词/每个 LoRA 的名字·权重·启用·触发词·说明 全部照抄,
//      新槽默认不启用(后端 _pick_active_slot 只取 func_on 为开的那一个槽)。
//      新槽追加在**末尾** —— 中间插入会把已有槽序号全打乱。
//   2) 面板底部改成「工作流库 / 本地库」两块(用户指定排版):
//      上块=写进工作流/还原到本机/覆盖本机/从工作流移除;
//      下块=打开功能通用表单/刷新模板列表/打开模型表单/打开LoRA表单。
//   3) 「强制覆盖」改叫「覆盖本机」(更符合实际语义)。
//
// 【V10 的变化】(用户 2026-10-04 定)
//
// 核心思路:后端 INPUT_TYPES 有 216 个控件(10 槽 × 21 + 模板区 6),
// 全部用 w.hidden 藏起来,界面上用一块 DOM 面板自绘「功能槽列表 + 配置框」。
// 这样既复用了 ComfyUI 原生控件的值/保存/恢复,又能做自定义的紧凑中文 UI。
//
// V10 的变化(用户 2026-10-04 定):
//  · 模型 / LoRA 选择弹层标题栏右侧加「刷新清单」按钮:清单是**打开那一刻**从磁盘
//    抓的快照,你在文件夹里挪动/改名/加删文件后它不会自己变 —— 新的搜不到、删的还在。
//    点它强制重读磁盘并原地重绘当前层级(刷新后不关闭弹层)。
//    openPicker 被模型和 LoRA 两个选择器共用,所以改这一处两个都有。
//  · ensurePickData 补 force 参数(此前只有 LoRA 节点有,路由节点一直走缓存)。
//
// V9 的变化(用户 2026-10-04 定):
//  · 功能槽行新增「序号」下拉排序(和智能Lora 加载节点一模一样):
//    下拉选目标位次 → 整行内容(开/关/功能名/模型/备注/提示词/LoRA明细共 26 个控件)
//    一起搬到该位,其余行顺移,展开状态也跟着走。
//  · 注意:后端 `_pick_active_slot` 只取 func_on_x 为开的**那一个**槽,
//    所以排序**不影响出图结果**,纯粹是整理列表顺序。
//
// V8 的变化(用户 2026-10-04 定):
//  · 模型 / LoRA 选择器点击弹层以外**任意位置**即关闭(改成全屏透明遮罩),
//    Esc 也能关。原来用 document 捕获监听不可靠 —— 点「选择」按钮时 mousedown
//    会先关弹层、click 又重新打开,导致「点按钮收不掉、看着像没反应」。
//  · 新增 onRemoved 钩子:节点被删时收掉弹层/遮罩,否则残留遮罩会挡住整个界面。
//  · 两级选择器(先选分类 → 再选文件)保持不变。
//
// V7 的变化(用户 2026-10-04 定):
//  · **删掉 CLIP 权重**:每个 LoRA 只剩一个「权重」(作用于 MODEL)。
//    CLIP 由工作流里单独的 CLIPLoader 提供,不归本节点管。
//    控件总数 246 → 216(删掉的那 30 个本来就在最末尾,旧档不受影响)。
//  · 面板最下方加「插件更新关注抖音66953312173」水印(和两个加载节点一致)。
//  · 接口拿不到时(405/404)给一句人能看懂的中文提示,不再抛 JSON 天书。
//
// V6 的变化(系统对外统一叫「智能模板节点」):
//  · 路由节点不再有任何输入接口,只出三条 STRING 控制线:
//    模型控制 → 智能模型加载、LoRA控制 → 智能Lora加载、提示词 → 文本编码
//  · 面板里「提示词」挪到「功能名」正下方(功能提示词和 LoRA 触发词同源,
//    触发词由后端保证一定拼在最前边)
//  · 模板库改为**全局通用模板库**(和智能Lora / 智能模型一样是全局 JSON:
//    function_templates.json),不再塞在节点自身控件里 —— 所有工作流共用
//  · 「模板存入 / 模板删除」不再弹浏览器 alert / confirm,结果只在面板顶部
//    显示一行提示(3 秒后自动消失)+ 控制台记录
//  · 「打开功能模板表单」改名「打开功能通用表单」,打开的是全局通用模板文档
//
// 关键设计(沿用 V4/V5):
//  1. 面板在节点最顶部(把 DOM 控件挪到 widgets[0]);列表之上是「增加/删除末槽」
//  2. 槽列表每行: 开/关 启用开关 + 功能名下拉 + 已配/未配置 + ▾ 展开
//  3. 点 ▾ 就地展开该槽的**配置框**:功能名 / 提示词 / 模型 / 模型备注 / LoRA
//  4. 单选启用:点「开」自动把其它行切「关」;已开的行不会取消(永不为空)
//  5. 展开可多个、互不影响;关着的槽也能配置(只是不参与出图)
//  6. 减少槽数时,被隐藏的槽**整槽清空**(模型/LoRA 名/备注等一并置空),不只是取消启用 ——
//     否则槽里残留的、已被删掉的文件名会让 ComfyUI 校验报 "value not in list",节点一直失败。
//  7. 功能槽数量存在 node.properties.h3_func_count(跟着工作流走)
(function () {
    "use strict";

    const app = window.comfyAPI?.app?.app;
    const api = window.comfyAPI?.api?.api;
    if (!app) {
        console.error("[H3 路由] 找不到 window.comfyAPI,扩展未启用。");
        return;
    }

    const NODE_TYPE = "H3SmartRouter";
    // 【2026-10-18 瘦身】20 → 10。实测所有工作流里实际有内容的最深槽号就是 10。
    // 后端 MAX_FUNCS 必须同步改成 10,否则两边控件数对不上、老档认不出来。
    const MAX_FUNCS = 10;
    // 【2026-11-13 按用户要求】3 → 5(用户:3 个不够用)。
    // 后端 route_nodes.py 的 MAX_LORA_PER_FUNC 必须同步改成 5。
    // 两边必须一致:控件总数按 MAX_FUNCS × (5 + MAX_LORA*5 + 1) + 6 算,
    // 现在是 10 × 31 + 6 = 316(上一版 216)。
    const MAX_LORA = 5;
    // 当前版式的控件总数,用于 onConfigure 认自己这一版
    const TOTAL_WIDGETS = MAX_FUNCS * (5 + MAX_LORA * 5 + 1) + 6;   // = 316
    const TPL_FIELDS = ["func_tpl_name", "func_tpl_model", "func_tpl_notes", "func_tpl_prompt", "func_tpl_loras"];
    const TPL_STORE = "func_tpl_store";   // 整个模板库打包存这一个控件(跟随工作流)

    // ---------- 小工具 ----------
    function findWidget(node, name) {
        return node.widgets?.find((w) => w.name === name);
    }
    function chain(o, p, cb) {
        if (!o) return;
        const orig = o[p];
        o[p] = function () {
            let r;
            if (typeof orig === "function") r = orig.apply(this, arguments);
            try { cb.apply(this, arguments); } catch (e) { console.warn("[H3 路由]", e); }
            return r;
        };
    }
    function domWidth(node) {
        return Math.max(200, (node.size?.[0] || 320) - 30);
    }
    // 把响应体读成 JSON。拿不到 JSON 时给一句人能看懂的中文提示。
    // 典型场景:插件新加的 /h3_templates/* 路由还没生效(服务端没重启),
    // ComfyUI 会回 "405: Method Not Allowed" —— 以前直接丢给 JSON.parse,
    // 报的是一句天书("Unexpected non-whitespace character after JSON at position 3"),
    // 用户根本不知道要重启服务端。
    function readJsonResp(r) {
        return r.text().then((t) => {
            const body = String(t || "").trim();
            try {
                return JSON.parse(body);
            } catch (e) {
                const head = body.slice(0, 120);
                if (r.status === 404 || r.status === 405 || /^[45]\d\d:/.test(head)) {
                    throw new Error(
                        `接口不存在(HTTP ${r.status})。本插件新增了模板库接口 —— `
                        + `请【完全关闭并重启 ComfyUI 服务端】后再试(只刷新浏览器不够)。`
                    );
                }
                throw new Error(`服务端返回的不是 JSON(HTTP ${r.status}):${head}`);
            }
        });
    }
    function apiJson(url, body) {
        return api.fetchApi(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {}),
        }).then(readJsonResp);
    }
    function markDirty(node) {
        try {
            const g = node?.graph || app?.graph;
            if (g && typeof g.change === "function") g.change();
        } catch (e) { /* 忽略 */ }
    }

    // ---------- 提示:V26 起**不再占用面板任何空间** ----------
    // 【V26 变化(用户 2026-10-11 要求)】
    //   面板顶部原来会插一行动态提示条(成功绿 / 出错红,3.2 秒后自消)。
    //   问题是:它一出现面板就多一行、高度变了 → 节点跟着**变大**,画布上的
    //   节点还会被顶得挪位置。用户明确要求「那个位置不要出现任何提醒」。
    //   现在:
    //     · **成功 / 一般提示** → 只写浏览器控制台(F12 → Console),面板里什么都不显示;
    //     · **真出错**(接口不通、槽位已满、文件不存在……) → 屏幕底部飘一条浮层,
    //       和「模型加载 / LoRA 加载」两个节点的做法一致(它是 position:fixed,
    //       完全脱离节点,既不改面板高度、也不改节点大小与位置)。
    //   结论:面板顶部那个位置永远干净,节点尺寸与位置在任何操作下恒定不变。
    //   注:参数 node 保留只是为了不改动所有调用点。
    function flash(node, msg, bad) {
        const text = String(msg || "");
        if (!text) return;
        (bad ? console.warn : console.log)("[H3 智能模板节点] " + text);
        if (!bad) return;          // 成功提示到此为止 —— 面板与控制台之外不出现任何东西
        if (!node) return;
        let t = node.__h3Toast;
        if (!t || !t.isConnected) {
            t = document.createElement("div");
            t.style.cssText = [
                "position:fixed", "left:50%", "transform:translateX(-50%)", "bottom:18px", "z-index:99998",
                "max-width:60vw", "padding:6px 12px", "border-radius:6px", "font-size:12px",
                "box-shadow:0 6px 18px rgba(0,0,0,0.4)", "pointer-events:none",
            ].join(";");
            document.body.appendChild(t);
            node.__h3Toast = t;
        }
        t.textContent = text;
        t.style.background = "rgba(160,40,40,0.92)";
        t.style.color = "#fff";
        t.style.display = "block";
        clearTimeout(node.__h3ToastTimer);
        node.__h3ToastTimer = setTimeout(() => { if (t) t.style.display = "none"; }, 3200);
    }

    // ---------- 水印:和两个加载节点共用同一份后端文案 + 同一套校验 ----------
    // 文案由后端 /h3_watermark 下发,前端拿 expect_hash 独立复算一次;
    // 对不上就显示「校验失败」,并在控制台红字报警 —— 谁改过插件文件一眼就能看出。
    function djb2(str) {
        const bytes = new TextEncoder().encode(str);
        let h = 5381;
        for (let i = 0; i < bytes.length; i++) {
            h = ((((h << 5) + h) >>> 0) + bytes[i]) >>> 0;
        }
        return h;
    }
    function applyWatermark(node, p) {
        if (!p || !p.text) {
            node.__h3WmBad = true;
            node.__h3WmText = "⚠ 水印未下发(接口无响应)";
            return;
        }
        const expect = parseInt(String(p.expect_hash || "").replace(/^0x/i, ""), 16);
        const actual = djb2(p.text);
        const ok = Number.isFinite(expect) ? (actual === expect) : !!p.ok;
        if (ok) {
            node.__h3WmBad = false;
            node.__h3WmText = "🔒 " + p.text;
            return;
        }
        node.__h3WmBad = true;
        node.__h3WmText = "⚠ 水印校验失败——此文件被修改过,请勿使用";
        if (!node.__h3WmLogged) {
            node.__h3WmLogged = true;
            console.error("%c[H3 智能模板节点] ⚠⚠⚠ 水印校验失败 ⚠⚠⚠",
                "color:#fff;background:#c00;font-weight:bold;font-size:14px;padding:2px 6px");
            console.error("[H3 智能模板节点] 后端下发文案:", JSON.stringify(p.text),
                "期望哈希", p.expect_hash, "实际哈希", "0x" + actual.toString(16));
        }
    }
    function fetchWatermark(node) {
        if (!api || node.__h3WmAsked) return;
        node.__h3WmAsked = true;
        apiJson("/h3_watermark", {}).then((d) => {
            applyWatermark(node, d && d.watermark);
        }).catch(() => {
            applyWatermark(node, null);
        }).finally(() => {
            try { renderPanel(node); updateHeight(node); } catch (e) { /* 忽略 */ }
        });
    }
    // ---------- 水印可见性:「只有点这个节点才显示」----------
    // 用户 2026-10-08 定的规矩(以后所有插件统一按这个来):
    //   点这个节点 -> 面板最下方显示水印;点节点以外任何地方 -> 水印消失。
    // 用 visibility 而不是 display:display:none 会让元素不占位,节点高度就会
    // 因为"点了别处"缩一下、点回来再长一下,那看着很晃,也不好用。
    // visibility:hidden 仍然占着那块地方,节点高度一动不动。
    // 判据是"节点有没有被选中"。核心库选中/取消选中时分别会调节点自己的
    // onSelected / onDeselected(已在本机前端源码里核实),挂这两个钩子就够了。
    function nodeSelected(node) {
        try {
            const canvas = app?.canvas;
            if (!canvas) return false;
            if (canvas.selected_nodes && canvas.selected_nodes[node.id]) return true;
            if (canvas.selectedItems && typeof canvas.selectedItems.has === "function"
                && canvas.selectedItems.has(node)) return true;
        } catch (e) { /* 忽略 */ }
        return false;
    }
    function showWatermark(node, on) {
        node.__h3WmOn = !!on;
        const el = node.__h3WmEl;
        if (el && el.style) el.style.visibility = on ? "" : "hidden";
    }
    function syncWatermark(node) { showWatermark(node, nodeSelected(node)); }

    /** 「点这个节点」也包括点它面板上的地方:先补一次选中,水印才会跟着出来。
     *  用捕获阶段 —— 面板里的控件自己 stopPropagation 了,冒泡阶段收不到。
     *  这里绝不能 stopPropagation,否则控件就点不动了。 */
    function bindPanelSelect(node, root) {
        if (!root || root.__h3SelBound) return;
        root.__h3SelBound = true;
        root.addEventListener("pointerdown", () => {
            try {
                const canvas = app?.canvas;
                if (canvas?.selectNode && !nodeSelected(node)) canvas.selectNode(node);
            } catch (e) { /* 忽略 */ }
        }, { capture: true });
    }

    // 面板最底部的署名水印(文字由 node.__h3WmText 提供,取不到时给个短占位)
    function mkWatermark(node) {
        const el = document.createElement("div");
        el.className = "h3-watermark";
        el.textContent = node.__h3WmText || "水印加载中…";
        el.style.cssText = [
            "margin-top:6px", "padding-top:5px",
            "border-top:1px dashed rgba(240,180,41,0.35)",
            "text-align:center", "font-size:11px", "font-weight:700",
            "letter-spacing:0.3px", "user-select:none",
            "word-break:break-all", "overflow-wrap:anywhere",
            "color:" + (node.__h3WmBad ? "#ff5b5b" : "#f0b429"),
        ].join(";");
        // 记到节点上,供 onSelected / onDeselected 改显隐;
        // 面板每次重绘都会重建这个元素,所以这里必须按当前选中状态定一次。
        node.__h3WmEl = el;
        syncWatermark(node);
        return el;
    }

    // ---------- 功能模板库(唯一来源 = 这份工作流里的 h3_bundle.docs.templates) ----------
    // 【V13 起改成读工作流】用户 2026-10-04 要求「自动实时更新」,原来读本机
    // function_templates.json 有两个毛病:① 你把工作流里的模板删了,下拉还残留;
    // ② 新增模板后得手工点「刷新模板列表」才看得到。
    // 现在数据就在 app.graph.extra 里,**同步**读 —— 存/删/导入/导出之后立刻重绘,
    // 不存在"读到旧数据"这回事,也不需要任何节流和网络请求。
    function tplNames(node) {
        const H = window.H3Bundle;
        // H3Bundle 没加载(扩展顺序问题)时退回本机列表,保证功能名框还能用
        if (!H || typeof H.templateNames !== "function") {
            return (node && Array.isArray(node.__h3TplNames)) ? node.__h3TplNames : [];
        }
        const a = H.templateNames();
        return Array.isArray(a) ? a : [];
    }
    // 下拉里显示的模板名 = 工作流模板库 + 本节点控件里自带的旧模板(老档兼容)
    function allTplNames(node) {
        const a = tplNames(node).slice();
        for (const k of Object.keys(parseTemplates(node))) {
            if (a.indexOf(k) === -1) a.push(k);
        }
        return a;
    }
    // 载入工作流后如果还没配置包,自动把本机模板库导一份进去(只写 graph.extra,
    // 不碰本机文件)。否则老工作流打开时功能名下拉会是空的。
    function autoFillBundle(node) {
        try {
            if (!window.H3Bundle?.autoFill) return;
            window.H3Bundle.autoFill().then((did) => {
                if (did) { try { renderPanel(node); updateHeight(node); } catch (e) { /* 忽略 */ } }
            });
        } catch (e) { /* 忽略 */ }
    }

    // ---------- 功能槽数量(V4 不再有 func_count 控件,存在 properties 里) ----------
    function getCount(node) {
        if (!node.properties) node.properties = {};
        let c = parseInt(node.properties.h3_func_count, 10);
        if (!Number.isFinite(c)) c = 1;
        return Math.max(1, Math.min(MAX_FUNCS, c));
    }
    function setCount(node, v) {
        if (!node.properties) node.properties = {};
        node.properties.h3_func_count = Math.max(1, Math.min(MAX_FUNCS, v));
        markDirty(node);
    }
    // 新建节点/没记过槽数时一律 1 个槽;旧工作流的槽数在迁移函数里显式写入
    function syncCount(node) {
        const v = node.properties ? parseInt(node.properties.h3_func_count, 10) : NaN;
        if (!Number.isFinite(v)) setCount(node, 1);
        // 【2026-10-18】老档可能是 20 槽(上限已降到 10)。getCount 读的时候会夹到 10,
        // 但 properties 里还留着 20 —— 这里顺手写回,存过之后数据就干净了。
        else if (v > MAX_FUNCS) setCount(node, MAX_FUNCS);
        return getCount(node);
    }

    // ---------- 槽状态 ----------
    function slotLoraCount(node, i) {
        let c = parseInt(findWidget(node, `func_lora_count_${i}`)?.value, 10);
        if (!Number.isFinite(c)) c = 0;
        return Math.max(0, Math.min(MAX_LORA, c));
    }
    function isOn(node, i) {
        return !!findWidget(node, `func_on_${i}`)?.value;
    }
    function setOn(node, i, v) {
        const w = findWidget(node, `func_on_${i}`);
        if (w) w.value = !!v;
    }
    function setLoraCount(node, i, v) {
        const c = Math.max(0, Math.min(MAX_LORA, v));
        const w = findWidget(node, `func_lora_count_${i}`);
        if (w) w.value = c;
    }
    function setVal(node, name, v) {
        const w = findWidget(node, name);
        if (w) w.value = v;
    }
    function fillWidget(node, i, base, value) {
        const w = findWidget(node, `${base}_${i}`);
        if (!w) return;
        if (String(w.value ?? "") === String(value ?? "")) return;
        w.value = value;
    }

    // ==================================================================
    // 序号排序(参照智能Lora 加载节点):下拉选目标位次 → 整行内容搬到该位,
    // 其余行依次顺移。只搬运控件值,界面顺序 = 槽位顺序 1..N。
    //
    // 注意:后端 `_pick_active_slot` 只取「 func_on_x 为开」的那一个槽,
    // 所以排序**不影响出图结果**,纯粹是整理列表顺序,用户想按什么顺序摆都行。
    // ==================================================================
    // 每个功能槽需要一起搬运的控件:6 个基础 + 每 LoRA 4 个(最多 MAX_LORA 个)
    const SLOT_BASES = ["func_on", "func_name", "model_name", "model_notes", "func_lora_count", "func_prompt"];
    const LORA_BASES = ["lora_name", "strength_model", "enable_lora", "manual_trigger", "manual_notes"];
    // 把第 i 槽的所有控件值读成一个数组
    function readSlot(node, i) {
        const row = SLOT_BASES.map((b) => findWidget(node, `${b}_${i}`)?.value);
        const loras = [];
        const lc = slotLoraCount(node, i);
        for (let j = 1; j <= MAX_LORA; j++) {
            loras.push(LORA_BASES.map((b) => findWidget(node, `${b}_${i}_${j}`)?.value));
        }
        return { row, loras, lc };
    }
    // 把一个槽的数据写回第 i 槽
    function writeSlot(node, i, data) {
        SLOT_BASES.forEach((b, k) => fillWidget(node, i, b, data.row[k]));
        for (let j = 1; j <= MAX_LORA; j++) {
            LORA_BASES.forEach((b, k) => {
                const v = data.loras[j - 1] ? data.loras[j - 1][k] : undefined;
                if (v !== undefined) fillWidget(node, i, `${b}_${j}`, v);
            });
        }
    }
    // 把第 src 槽整体移动到 target 位,其余顺移
    function reorderSlots(node, src, target) {
        const count = getCount(node);
        if (src == null || target == null) { renderPanel(node, true); return; }
        src = Math.max(1, Math.min(count, src));
        target = Math.max(1, Math.min(count, target));
        if (src === target) { renderPanel(node, true); return; }
        const rows = [];
        for (let i = 1; i <= count; i++) rows.push(readSlot(node, i));
        const moved = rows.splice(src - 1, 1)[0];
        rows.splice(target - 1, 0, moved);
        rows.forEach((d, idx) => writeSlot(node, idx + 1, d));
        // 展开状态跟着槽内容走(否则排完序,展开框会留在错误的行上)
        const openSet = node.__h3Open || (node.__h3Open = new Set());
        const wasOpen = [];
        for (let i = 1; i <= count; i++) wasOpen.push(openSet.has(i));
        const movedOpen = wasOpen.splice(src - 1, 1)[0];
        wasOpen.splice(target - 1, 0, movedOpen);
        // 【V33】模板绑定跟着槽内容一起搬,否则排序后收起会替换到错误的模板
        const km = slotKeyMap(node);
        const keyRows = [];
        for (let i = 1; i <= count; i++) keyRows.push(km[i] || "");
        const movedKey = keyRows.splice(src - 1, 1)[0];
        keyRows.splice(target - 1, 0, movedKey);
        for (let i = 1; i <= count; i++) km[i] = keyRows[i - 1] || "";
        openSet.clear();
        wasOpen.forEach((v, idx) => { if (v) openSet.add(idx + 1); });
        renderPanel(node, true);   // 用户主动排序 → 强制重建(绕开焦点保护,保证即时生效)
        updateHeight(node);
    }

    // 交换第 i 槽里第 src 和第 target 个 LoRA 的全部字段
    function reorderLoras(node, i, src, target) {
        const lc = slotLoraCount(node, i);
        if (!lc || src < 1 || target < 1 || src > lc || target > lc || src === target) return;
        const fields = ["lora_name", "strength_model", "enable_lora", "manual_trigger", "manual_notes"];
        const tmp = {};
        for (const f of fields) {
            tmp[f] = findWidget(node, `${f}_${i}_${src}`)?.value;
        }
        for (const f of fields) {
            setVal(node, `${f}_${i}_${src}`, findWidget(node, `${f}_${i}_${target}`)?.value);
            setVal(node, `${f}_${i}_${target}`, tmp[f]);
        }
        renderPanel(node, true);
        updateHeight(node);
        autoSaveSlot(node, i);
    }

    // 唯一启用:target 启用,其余全关
    function enableOnly(node, target) {
        const n = getCount(node);
        for (let i = 1; i <= n; i++) setOn(node, i, i === target);
        let any = false;
        for (let i = 1; i <= n; i++) if (isOn(node, i)) { any = true; break; }
        if (!any) setOn(node, 1, true);
        renderPanel(node);
        updateHeight(node);
    }

    // 槽是否配了东西(用于"已配/未配置"提示)
    function slotConfigured(node, i) {
        const m = String(findWidget(node, `model_name_${i}`)?.value || "");
        if (m && m !== "None" && m !== "none") return true;
        const lc = slotLoraCount(node, i);
        for (let j = 1; j <= lc; j++) {
            const n = String(findWidget(node, `lora_name_${i}_${j}`)?.value || "");
            if (n && n !== "None" && n !== "none") return true;
        }
        if (String(findWidget(node, `func_prompt_${i}`)?.value || "").trim()) return true;
        return false;
    }

    // ------------------------------------------------------------------
    // 【V33】功能槽 ↔ 模板的绑定关系(用户 2026-11-13 要求)
    // 以前的毛病:自动保存拿「当前功能名」当 key 写模板库。在已有槽里一改名字,
    // 就按新名字**另存一条**,旧名字那条还留着 —— 功能列表越改越多。
    // 现在每个槽记住「展开时它对应哪条模板」,收起时把改动写回那一条:
    //   · 名字没变 → 同名覆盖(原有行为)
    //   · 名字改了 → 后端原子「删旧 + 写新」,列表里始终只有一条
    // ------------------------------------------------------------------
    function slotKeyMap(node) {
        return node.__h3SlotKey || (node.__h3SlotKey = {});
    }
    function getSlotKey(node, i) {
        const km = slotKeyMap(node);
        if (!km[i]) km[i] = String(findWidget(node, `func_name_${i}`)?.value || "").trim();
        return km[i];
    }
    function setSlotKey(node, i, name) {
        slotKeyMap(node)[i] = String(name || "").trim();
    }

    // ---------- 功能模板(存节点自身 widgets) ----------
    // 格式: 每行一个模板  名\t模型\t备注\t提示词\tLoRA(名|模型权重|CLIP权重|启用|触发词|说明;...)
    // V5 起 LoRA 段多了一个 CLIP 权重;旧的 5 段格式(没有 CLIP 权重)照样能读,
    // 读进来时 CLIP 权重默认取模型权重的值。
    function parseTemplates(node) {
        const raw = String(findWidget(node, TPL_STORE)?.value || "");
        const out = {};
        for (const line of raw.split("\n")) {
            if (!line.trim()) continue;
            const [name, ...rest] = line.split("\t");
            if (!name) continue;
            out[name] = { model: rest[0] || "None", notes: rest[1] || "", prompt: rest[2] || "", loras: rest[3] || "" };
        }
        return out;
    }
    function writeTemplates(node, obj) {
        const w = findWidget(node, TPL_STORE);
        if (!w) return;
        const lines = [];
        for (const [name, t] of Object.entries(obj)) {
            const tStr = String(t.notes || "").replace(/[\t\n]/g, " ");
            const pStr = String(t.prompt || "").replace(/[\t\n]/g, " ");
            const lStr = String(t.loras || "").replace(/[\t\n]/g, " ");
            lines.push([name, t.model || "None", tStr, pStr, lStr].join("\t"));
        }
        w.value = lines.join("\n");
        markDirty(node);
    }
    // 旧档自带的模板字符串格式(V7 起 5 段:名字|模型权重|启用|触发词|说明)
    function lorasToStr(node, i) {
        const lc = slotLoraCount(node, i);
        const parts = [];
        for (let j = 1; j <= lc; j++) {
            const n = String(findWidget(node, `lora_name_${i}_${j}`)?.value || "None");
            if (n === "None" || n === "none" || !n) continue;
            const wt = findWidget(node, `strength_model_${i}_${j}`)?.value ?? 1;
            const en = findWidget(node, `enable_lora_${i}_${j}`)?.value ? 1 : 0;
            const tg = String(findWidget(node, `manual_trigger_${i}_${j}`)?.value || "").replace(/[;|]/g, " ");
            const nt = String(findWidget(node, `manual_notes_${i}_${j}`)?.value || "").replace(/[;|]/g, " ");
            parts.push([n, wt, en, tg, nt].join("|"));
        }
        return parts.join(";");
    }
    function strToLoras(node, i, s) {
        const list = String(s || "").split(";").filter((x) => x.trim());
        const lc = Math.min(MAX_LORA, list.length);
        setLoraCount(node, i, lc);
        for (let j = 1; j <= MAX_LORA; j++) {
            if (j <= lc) {
                const parts = list[j - 1].split("|");
                // 新格式 5 段:name|模型权重|启用|触发词|说明
                // 更老的格式带过 CLIP 权重(6 段),那个字段已废弃,读的时候直接跳过
                const hasClip = parts.length >= 6;
                const wm = Number.isFinite(parseFloat(parts[1])) ? parseFloat(parts[1]) : 1;
                const enIdx = hasClip ? 3 : 2;
                const tgIdx = hasClip ? 4 : 3;
                const ntIdx = hasClip ? 5 : 4;
                setVal(node, `lora_name_${i}_${j}`, parts[0] || "None");
                setVal(node, `strength_model_${i}_${j}`, wm);
                setVal(node, `enable_lora_${i}_${j}`, parts[enIdx] !== "0");
                setVal(node, `manual_trigger_${i}_${j}`, parts[tgIdx] || "");
                setVal(node, `manual_notes_${i}_${j}`, parts[ntIdx] || "");
            } else {
                setVal(node, `lora_name_${i}_${j}`, "None");
                setVal(node, `manual_trigger_${i}_${j}`, "");
                setVal(node, `manual_notes_${i}_${j}`, "");
            }
        }
    }
    // 通用模板库用的是结构化数组(后端 function_templates.json 的格式),
    // 比原来那串用 ; | 拼的文本更好读、也不怕名字里带分隔符。
    function lorasToArray(node, i) {
        const lc = slotLoraCount(node, i);
        const out = [];
        for (let j = 1; j <= lc; j++) {
            const n = String(findWidget(node, `lora_name_${i}_${j}`)?.value || "None");
            if (n === "None" || n === "none" || !n) continue;
            out.push({
                name: n,
                wm: Number(findWidget(node, `strength_model_${i}_${j}`)?.value ?? 1),
                on: !!findWidget(node, `enable_lora_${i}_${j}`)?.value,
                trigger: String(findWidget(node, `manual_trigger_${i}_${j}`)?.value || ""),
                notes: String(findWidget(node, `manual_notes_${i}_${j}`)?.value || ""),
            });
        }
        return out;
    }
    function arrayToLoras(node, i, arr) {
        const list = Array.isArray(arr) ? arr : [];
        const lc = Math.min(MAX_LORA, list.length);
        setLoraCount(node, i, lc);
        for (let j = 1; j <= MAX_LORA; j++) {
            if (j <= lc) {
                const it = list[j - 1] || {};
                setVal(node, `lora_name_${i}_${j}`, it.name || "None");
                setVal(node, `strength_model_${i}_${j}`, Number.isFinite(Number(it.wm)) ? Number(it.wm) : 1);
                setVal(node, `enable_lora_${i}_${j}`, it.on !== false);
                setVal(node, `manual_trigger_${i}_${j}`, it.trigger || "");
                setVal(node, `manual_notes_${i}_${j}`, it.notes || "");
            } else {
                setVal(node, `lora_name_${i}_${j}`, "None");
                setVal(node, `manual_trigger_${i}_${j}`, "");
                setVal(node, `manual_notes_${i}_${j}`, "");
            }
        }
    }
    // 把一份模板数据灌进第 i 槽(全局库是数组格式,老档自带的还是字符串,两种都认)
    function applyTplObj(node, i, name, t) {
        setSlotKey(node, i, name);          // 【V33】从下拉载入模板时,绑定这条模板名
        setVal(node, `func_name_${i}`, name);
        if (t.model) setVal(node, `model_name_${i}`, t.model);
        setVal(node, `model_notes_${i}`, t.notes || "");
        setVal(node, `func_prompt_${i}`, t.prompt || "");
        if (Array.isArray(t.loras)) arrayToLoras(node, i, t.loras);
        else if (typeof t.loras === "string") strToLoras(node, i, t.loras);
        renderPanel(node);
        updateHeight(node);
    }
    // 载入模板:先看工作流模板库,库里没有再回头找本节点控件里自带的旧模板
    // 【V13 起同步读】以前要发 /h3_templates/get 请求等回包,现在数据就在
    // graph.extra 里,点下拉立刻就填进去 —— 顺带避免了"点了没反应"的错觉。
    function applyTemplate(node, i, tplName) {
        node.__h3ApplyingTemplate = true;
        try {
            const H = window.H3Bundle;
            if (H && typeof H.templates === "function") {
                const map = H.templates() || {};
                const t = map[tplName];
                if (t) {
                    applyTplObj(node, i, tplName, t);
                    // V24:选模板后不再弹绿色提示条(用户 2026-10-11 要求)。
                    // 下拉里选完就填好了,反复弹「已载入…」很烦,而且会挡住面板顶部。
                    return;
                }
            }
            const old = parseTemplates(node)[tplName];
            if (old) {
                applyTplObj(node, i, tplName, old);
                // V24:同上,载入旧模板也不再弹提示条
                return;
            }
            flash(node, `工作流模板库里没有叫「${tplName}」的模板`, true);
        } finally {
            // 延时清除标志,避免 applyTemplate 后续的 renderPanel 中重建的输入框
            // 立即触发 change 而被误保存。
            setTimeout(() => { node.__h3ApplyingTemplate = false; }, 100);
        }
    }
    // ---------- 复制并创建模板(用户 2026-10-04 要求)----------
    // 作用:把**当前展开的这个功能槽**整个复制一份,作为**新增的功能槽**追加到列表末尾,
    //       新槽的功能名固定改成「新建功能」(方便你接着改,不会和原槽重名混淆)。
    //
    // 为什么要这个:以前想"照着一个现成功能再做一个变体",只能手动一格格抄
    // (模型/备注/功能提示词/每个 LoRA 的名字权重触发词说明…抄漏一个就出图不对)。
    //
    // 注意几点:
    //   · 新槽**追加在末尾**,不插在中间 —— 中间插入会让已有槽的序号全乱。
    //   · 新槽默认**关闭**(不启用),免得两个槽同时开导致后端不知道该用哪个
    //     (后端 _pick_active_slot 只取 func_on 为开的那一个槽)。
    //   · 功能名改成「新建功能」,原来的名字不丢(还在原槽里)。
    function duplicateSlotAsTemplate(node, i) {
        const cur = getCount(node);
        if (cur >= MAX_FUNCS) {
            flash(node, `最多 ${MAX_FUNCS} 个功能槽,不能再生成了。删掉一个末槽再试。`, true);
            return;
        }
        const n = cur + 1;
        setCount(node, n);                     // 先把槽数加出来(控件值此时是空的)

        // 基础字段:模型 / 备注 / 功能提示词 / LoRA 数量与每个 LoRA 的全部字段
        setVal(node, `model_name_${n}`, String(findWidget(node, `model_name_${i}`)?.value || "None"));
        setVal(node, `model_notes_${n}`, String(findWidget(node, `model_notes_${i}`)?.value || ""));
        setVal(node, `func_prompt_${n}`, String(findWidget(node, `func_prompt_${i}`)?.value || ""));
        arrayToLoras(node, n, lorasToArray(node, i));

        // 功能名固定改成「新建功能」,原槽的名字保持不动
        setVal(node, `func_name_${n}`, "新建功能");
        // 新槽默认不启用(见上面的说明)
        setOn(node, n, false);

        // 新槽直接展开,省得再点一次「配置」
        const openSet = node.__h3Open || (node.__h3Open = new Set());
        openSet.add(n);
        openSet.add(i);                          // 原槽也保持展开,方便左右对照

        syncSlots(node);
        renderPanel(node);
        updateHeight(node);
        flash(node, `已复制成第 ${n} 个功能槽(功能名:新建功能)。把功能名改成想要的名字,配置会自动保存到工作流模板库。`);
    }

    // 存入工作流模板库:把这个槽的配置存进 **workflow.extra.h3_bundle.docs.templates**
    // 【V13 改落点】以前存的是本机 function_templates.json(全局共享),现在存工作流里。
    // 用户 2026-10-04 拍板「以工作流为唯一来源」—— 这样下拉能实时更新,
    // 而且存盘后工作流自带模板,发给别人不会丢。
    //
    // 【V34】用户 2026-11-14 定调:改了名字 = 以前那份功能配置作废,要**完全覆盖**
    //       —— 旧名字从三处存储里全部清掉,只留新名字这一条最新配置。
    //       三处:工作流模板库 / 本机 function_templates.json(面板「功能列表」打开的那份)
    //             / 节点自带老档 func_tpl_store。
    //       不新增功能槽:槽还是原来那一格,只是内容整个换成新的。
    function saveSlotAsTemplate(node, i, silent) {
        const name = String(findWidget(node, `func_name_${i}`)?.value || "").trim();
        if (!name) {
            if (!silent) flash(node, "请先在「功能名」里填个名字(比如 换头 / 去水印),再存入工作流模板库。", true);
            return;
        }
        const payload = {
            model: String(findWidget(node, `model_name_${i}`)?.value || "None"),
            notes: String(findWidget(node, `model_notes_${i}`)?.value || ""),
            prompt: String(findWidget(node, `func_prompt_${i}`)?.value || ""),
            loras: lorasToArray(node, i),
        };
        const oldName = getSlotKey(node, i);
        const isRename = !!oldName && oldName !== name;

        // ① 节点自带老档(func_tpl_store)里的旧名,一并删掉
        if (isRename) {
            const legacy = parseTemplates(node);
            if (Object.prototype.hasOwnProperty.call(legacy, oldName)) {
                delete legacy[oldName];
                writeTemplates(node, legacy);
            }
        }

        // ② 工作流模板库:原子删旧 + 写新
        window.H3Bundle.saveTemplate(name, payload, silent, oldName).then((r) => {
            if (r && r.ok) {
                setSlotKey(node, i, name);   // 绑定跟着改成新名字
                // ③ 本机「功能列表」文档:先删旧名,再写新名。
                //    必须串行 —— 两个请求并发写同一个文件会互相覆盖
                //    (旧名复活 / 新名丢失)。没改名时就是同名覆盖。
                const H = window.H3Bundle;
                const removed = (isRename && H && typeof H.deleteLocalTemplate === "function")
                    ? H.deleteLocalTemplate(oldName).catch(() => ({ ok: false }))
                    : Promise.resolve({ ok: true });
                removed.then(() => {
                    if (H && typeof H.saveLocalTemplate === "function") {
                        H.saveLocalTemplate(name, payload);
                    }
                });
                const collapsed = !(node.__h3Open && node.__h3Open.has(i));
                // 仍展开且是静默自动保存时不重绘,免得打字打到一半丢焦点;
                // 只有「改名且已收起」才重绘一次,让下拉显示替换后的新名字。
                if (!silent || (collapsed && r.renamed)) {
                    try { renderPanel(node); updateHeight(node); } catch (e) { /* 忽略 */ }
                }
            }
            if (!silent) {
                flash(node, (r && r.message) || "存入工作流模板库失败", !r || !r.ok);
            } else if (!r || !r.ok) {
                // 自动保存失败时也要让用户知道
                flash(node, "自动保存失败:" + ((r && r.message) || "未知错误"), true);
            }
        });
    }

    // ------------------------------------------------------------------
    // V20 自动保存:槽配置变化时自动把工作流模板库同步更新(同名覆盖,不新建)
    // ------------------------------------------------------------------
    // 每个槽独立一个防抖定时器;页面刷新/节点销毁后定时器自然失效。
    const autoSaveTimers = new WeakMap(); // node -> Map(slotIndex -> timeoutId)

    // 哪些名字不适合作为模板 key(占位符/默认名)
    function isPlaceholderName(name) {
        const n = String(name || "").trim();
        if (!n) return true;
        if (n === "(未命名)" || n === "新建功能") return true;
        if (/^功能\d+$/.test(n)) return true;
        return false;
    }

    // 当前槽是否满足自动保存条件
    function canAutoSaveSlot(node, i) {
        if (node.__h3ApplyingTemplate) return false;       // 正在加载模板,跳过
        if (!slotConfigured(node, i)) return false;        // 空槽不存
        const name = String(findWidget(node, `func_name_${i}`)?.value || "").trim();
        if (isPlaceholderName(name)) return false;        // 占位名不存
        return true;
    }

    // 触发自动保存(防抖 800ms)。silent 永远为 true,避免刷屏。
    function autoSaveSlot(node, i) {
        if (!canAutoSaveSlot(node, i)) return;
        let bySlot = autoSaveTimers.get(node);
        if (!bySlot) { bySlot = new Map(); autoSaveTimers.set(node, bySlot); }
        const old = bySlot.get(i);
        if (old) clearTimeout(old);
        bySlot.set(i, setTimeout(() => {
            bySlot.delete(i);
            if (!canAutoSaveSlot(node, i)) return;          // 定时器到期时再检查一次
            saveSlotAsTemplate(node, i, true);
        }, 800));
    }

    // 取消某个槽的待保存(例如删除槽时,避免残留的定时器落地)
    function cancelAutoSaveSlot(node, i) {
        const bySlot = autoSaveTimers.get(node);
        if (!bySlot) return;
        const old = bySlot.get(i);
        if (old) { clearTimeout(old); bySlot.delete(i); }
    }

    // 【V33】收起配置框 = 提交:不等 800ms 防抖,立刻把这一槽的改动
    // 原地覆盖回它原来那条模板。不新增功能槽,也不会按新名字另存一份。
    function flushAutoSaveSlot(node, i) {
        const bySlot = autoSaveTimers.get(node);
        if (bySlot && bySlot.get(i)) {
            clearTimeout(bySlot.get(i));
            bySlot.delete(i);
        }
        if (!canAutoSaveSlot(node, i)) return;
        saveSlotAsTemplate(node, i, true);
    }

    // 从工作流模板库删除:按「功能名」删掉 workflow.extra 里那一条。
    // 只删模板,当前槽里的配置一点不动(用户可能还要继续用)。
    //
    // 【V14 改动·用户 2026-10-04】工作流模板库删不掉时,**回落到老档**再删一次。
    // 起因(实测出来的真 bug):下拉列表 tpls = allTplNames(node) 是**两处合并** ——
    //   ① 工作流模板库 app.graph.extra.h3_bundle.docs.templates(V13 起的正式落点)
    //   ② 老档 func_tpl_store 控件里自带的模板(V11 及以前把整库塞进一个控件的格式)
    // 但删除只查 ①。于是**只存在于 ② 的老模板**(实测例子:「换脸」)在下拉里看得见、
    // 点删除却报「工作流模板库里没有「换脸」」—— 看得见删不掉。
    // 现在:① 删成功就完事;① 没有但 ② 有 → 从 ② 删掉,一样提示成功。
    // 两处都没有 → 才报"没有这个模板"。
    //
    // 【V16 改动·用户 2026-10-04】name 可以由调用方直接传进来(不再强制取功能名)。
    // 起因(实测到的真缺陷):老模板只存在于「老档 func_tpl_store」时,它是**一条孤模板** ——
    // 不等于任何一格的功能名。而按钮原来是按「当前展开那格的功能名」去删的,
    // 于是「换脸」这种条目在下拉里看得见、界面上的三个按钮却全都够不着它:
    //   存入:要先改功能名,反而把它升格进工作流库;
    //   删除:只在「功能名」== 换脸 的那格生效,而没有这样的格;
    //   复制:只管当前槽,和模板无关。
    // 现在传 name 就能删任意一条,和当前格无关。
    function deleteTemplate(node, i, nameArg) {
        const name = String(nameArg != null ? nameArg
            : (findWidget(node, `func_name_${i}`)?.value || "")).trim();
        if (!name) {
            flash(node, "先在面板顶部「删除模板」的下拉里选一个名字,再点右边的「删除」。", true);
            return;
        }
        window.H3Bundle.deleteTemplate(name).then((r) => {
            if (r && r.ok) {
                renderPanel(node);          // 立刻重绘 → 下拉里那个名字马上消失
                updateHeight(node);
                flash(node, r.message);
                return;
            }
            // ① 没有 → 试 ② 老档
            const old = parseTemplates(node);
            if (Object.prototype.hasOwnProperty.call(old, name)) {
                delete old[name];
                writeTemplates(node, old);
                renderPanel(node);
                updateHeight(node);
                // ⚠️ 下拉里有一条例外(仅剩的老坑):各槽的「功能名」下拉会把**这个槽自己的
                // 功能名**额外加一条(cur 不在 tpls 里时也显示)。所以如果某个槽自己就叫
                // 「换脸」,删完模板它仍会出现在**那一个槽**的下拉里 —— 那是槽的名字,不是模板。
                // 别的槽已经看不到了。想让它那儿也消失,把那个槽的「功能名」改成别的即可。
                flash(node, `已删除模板「${name}」(从老档里删的)。所有功能槽的配置都没动;`
                    + `要是某个槽的「功能名」本身就叫「${name}」,它还会留在那一个槽的下拉里。`);
                return;
            }
            flash(node, (r && r.message) || "删除失败", true);
        });
    }

    // ---------- 备注自动回填 ----------
    function autofillModelNote(node, i, rerender) {
        const mw = findWidget(node, `model_name_${i}`);
        const nw = findWidget(node, `model_notes_${i}`);
        if (!mw || !nw) return;
        const name = String(mw.value || "");
        if (!name || name === "None" || name === "none") return;
        apiJson("/h3_model_notes/query", { name }).then((d) => {
            if (d && d.found && d.notes) {
                nw.value = d.notes;
                if (rerender !== false) { renderPanel(node); updateHeight(node); }
            }
        }).catch(() => {});
    }
    function autofillLoraNote(node, i, j, rerender) {
        const lw = findWidget(node, `lora_name_${i}_${j}`);
        const tw = findWidget(node, `manual_trigger_${i}_${j}`);
        const nw = findWidget(node, `manual_notes_${i}_${j}`);
        if (!lw || !nw) return;
        const name = String(lw.value || "");
        if (!name || name === "None" || name === "none") return;
        apiJson("/h3_lora_notes/query", { name }).then((d) => {
            if (!d || !d.found) return;
            if (d.trigger && tw) tw.value = d.trigger;
            if (d.notes) nw.value = d.notes;
            if (rerender !== false) { renderPanel(node); updateHeight(node); }
        }).catch(() => {});
    }

    // ---------- 面板骨架 ----------
    function buildPanel(node) {
        if (node.__h3PanelRoot) return;
        const root = document.createElement("div");
        root.className = "h3-router-root";
        root.style.cssText = [
            "box-sizing:border-box", "padding:6px 8px",
            "background:rgba(127,119,221,0.06)",
            "border:1px solid rgba(127,119,221,0.28)", "border-radius:8px",
            "font-size:11px", "line-height:1.5", "color:var(--input-text,#333)",
            "user-select:text", "height:auto",
            "word-break:break-all", "overflow-wrap:anywhere",
        ].join(";");
        node.__h3PanelRoot = root;
        bindPanelSelect(node, root);      // 点面板任何地方也算"点了这个节点"(水印才会出来)
        try {
            node.addDOMWidget("h3router", "div", root, { serialize: false });
        } catch (e) {
            console.warn("[H3 路由] addDOMWidget 不可用", e);
        }
        const w = findWidget(node, "h3router");
        if (w) {
            w.serialize = false;
            if (w.options) w.options.serialize = false;
            // 把面板挪到 widgets 最前面 → 面板显示在节点最顶部
            try {
                const ws = node.widgets || [];
                const idx = ws.indexOf(w);
                if (idx > 0) { ws.splice(idx, 1); ws.unshift(w); }
            } catch (e) { /* 忽略 */ }
        }
        node.__h3PanelWidget = w;
        renderPanel(node);
    }

    function syncPanel(node) {
        const root = node.__h3PanelRoot;
        const w = findWidget(node, "h3router");
        if (!root || !w) return false;
        try {
            const nw = domWidth(node);
            root.style.setProperty("width", nw + "px", "important");
            root.style.setProperty("max-width", nw + "px", "important");
            root.style.overflow = "visible";
            root.style.height = "auto";
            node.__h3PanelH = root.scrollHeight;
            w.computeLayoutSize = () => ({ minHeight: node.__h3PanelH || 0, minWidth: 0 });
            w.computeSize = () => [domWidth(node), node.__h3PanelH || 0];
        } catch (e) { /* 忽略 */ }
        return true;
    }

    function updateHeight(node) {
        try {
            syncPanel(node);
            if (typeof node.computeSize !== "function") return;
            const h = node.computeSize()[1];
            if (!Number.isFinite(h)) return;
            const w = node.size?.[0] ?? 0;
            if (Math.abs((node.size?.[1] ?? 0) - h) <= 0.5) return;
            node.setSize([w, h]);
            node.setDirtyCanvas?.(true, true);
            app.canvas?.setDirty(true, true);
        } catch (e) { /* 忽略 */ }
    }

    // 隐藏原生控件(V4:全部隐藏,界面完全由 DOM 面板自绘)
    function setWidgetVisible(node, name, vis) {
        const w = findWidget(node, name);
        if (!w) return;
        w.hidden = !vis;
        const el = w.element;
        if (el && el.style) el.style.display = vis ? "" : "none";
    }
    function hideAllDataWidgets(node) {
        for (let i = 1; i <= MAX_FUNCS; i++) {
            setWidgetVisible(node, `func_on_${i}`, false);
            setWidgetVisible(node, `func_name_${i}`, false);
            setWidgetVisible(node, `model_name_${i}`, false);
            setWidgetVisible(node, `model_notes_${i}`, false);
            setWidgetVisible(node, `func_lora_count_${i}`, false);
            setWidgetVisible(node, `func_prompt_${i}`, false);
            for (let j = 1; j <= MAX_LORA; j++) {
                for (const f of ["lora_name", "strength_model", "enable_lora", "manual_trigger", "manual_notes"]) {
                    setWidgetVisible(node, `${f}_${i}_${j}`, false);
                }
            }
        }
        for (const t of TPL_FIELDS) setWidgetVisible(node, t, false);
        setWidgetVisible(node, TPL_STORE, false);
        setWidgetVisible(node, "h3router", true);
    }

    // 【V19】清空"功能槽 i 的第 j 个子 LoRA"
    function clearLoraSlot(node, i, j) {
        const set = (base, dv) => {
            const w = findWidget(node, `${base}_${i}_${j}`);
            if (!w) return;
            if (String(w.value ?? "") !== String(dv)) {
                w.value = dv;
                try { w.callback?.(dv); } catch (e) { /* 忽略 */ }
            }
            const el = w.element;
            if (el && "value" in el) el.value = String(dv);
        };
        set("lora_name", "None");
        set("strength_model", 1);
        set("enable_lora", false);
        set("manual_trigger", "");
        set("manual_notes", "");
    }
    // 【V19】把第 i 个功能槽的数据整槽清空(置成后端认可的默认值)。
    // 为什么非清不可:减少功能槽后,被收起来的槽若还留着**你已删掉的模型/LoRA 名**,
    // ComfyUI 提交时会拿它校验候选列表,不在里面就直接报 "value not in list",
    // 节点一直排队失败 —— 而这个槽你还看不见。光"取消启用"治不了这个。
    function clearSlotData(node, i) {
        const set = (name, dv) => {
            const w = findWidget(node, name);
            if (!w) return;
            if (String(w.value ?? "") !== String(dv)) {
                w.value = dv;
                try { w.callback?.(dv); } catch (e) { /* 忽略 */ }
            }
            const el = w.element;
            if (el && "value" in el) el.value = String(dv);
        };
        set(`func_on_${i}`, false);
        set(`func_name_${i}`, `功能${i}`);
        set(`model_name_${i}`, "None");
        set(`model_notes_${i}`, "");
        set(`func_lora_count_${i}`, 0);
        set(`func_prompt_${i}`, "");
        for (let j = 1; j <= MAX_LORA; j++) clearLoraSlot(node, i, j);
        try { node.__h3Open?.delete(i); } catch (e) { /* 忽略 */ }
    }

    function syncSlots(node) {
        syncCount(node);
        const n = getCount(node);
        // 超出的槽**整槽清空**(不只是取消启用):
        // 光关掉启用还不够 —— 槽里的模型/LoRA 名如果指向已被你删掉的文件,
        // ComfyUI 提交时照样会报 "value not in list",节点一直排队失败。
        for (let i = n + 1; i <= MAX_FUNCS; i++) clearSlotData(node, i);
        hideAllDataWidgets(node);
        renderPanel(node);
        updateHeight(node);
    }

    // ---------- DOM 小控件 ----------
    const INP_CSS = [
        "box-sizing:border-box", "width:100%", "font-size:11px", "font-family:inherit",
        "color:#e2e8f0", "background:#15171e",
        "border:1px solid transparent", "border-radius:6px", "padding:4px 8px", "outline:none",
    ].join(";");
    function stopKeys(el) {
        el.addEventListener("keydown", (e) => e.stopPropagation());
        el.addEventListener("keyup", (e) => e.stopPropagation());
    }
    function mkInput(node, value, onInput, onChange) {
        const el = document.createElement("input");
        el.type = "text";
        el.value = value == null ? "" : value;
        el.style.cssText = INP_CSS;
        el.addEventListener("input", () => onInput && onInput(el.value));
        if (onChange) el.addEventListener("change", () => onChange(el.value));
        stopKeys(el);
        return el;
    }
    function mkTextarea(node, value, rows, onInput, onChange) {
        const el = document.createElement("textarea");
        el.value = value == null ? "" : value;
        el.rows = rows || 2;
        el.style.cssText = INP_CSS + ";resize:vertical;min-height:34px";
        el.addEventListener("input", () => onInput && onInput(el.value));
        if (onChange) el.addEventListener("change", () => onChange(el.value));
        stopKeys(el);
        return el;
    }
    function mkNumber(node, value, step, onInput, onChange) {
        const el = document.createElement("input");
        el.type = "number";
        el.step = step || "0.01";
        el.value = value == null ? "" : value;
        el.style.cssText = INP_CSS;
        el.addEventListener("input", () => onInput && onInput(el.value));
        if (onChange) el.addEventListener("change", () => onChange(el.value));
        stopKeys(el);
        return el;
    }
    // ---------- 模型 / LoRA 选择器(先分类,再选文件) ----------
    // 体验要求(用户 2026-10-04 定):不要"一拉开就是一百多个文件"的长列表,
    // 要像官方 LTX 节点那样——第一级只列「分类」,点进某一类才展开该类文件清单。
    // 分类 = 模型/LoRA 目录下的一级子文件夹;每类后面的架构名由后端探测给出。
    const PICK_URL = { model: "/h3_picks/models", lora: "/h3_picks/loras" };
    // force=true 时丢掉本地缓存强制重问服务端(反映文件夹里的挪动/改名/加删)
    // V12:整份响应存上去(不只是 groups),因为多级下钻要靠 root 这棵树。
    // 兼容旧后端:万一 ComfyUI 没重启、返回的还是没有 root 的老结构,
    // 这里用 groups 现搭一棵只有一层的树,不至于整个选择器空掉。
    function ensurePickData(node, kind, force) {
        const key = `__h3Pick_${kind}`;
        if (!force && node[key]) return Promise.resolve(node[key]);
        if (node[key + "_promise"]) return node[key + "_promise"];
        const p = apiJson(PICK_URL[kind], { force: force ? 1 : 0 }).then((d) => {
            node[key] = normPickResp(d);
            delete node[key + "_promise"];
            return node[key];
        }).catch(() => {
            node[key] = normPickResp(null);
            delete node[key + "_promise"];
            return node[key];
        });
        node[key + "_promise"] = p;
        return p;
    }
    // 把后端响应规整成 {root, groups, total}。root 是虚拟根(id 为空串)。
    function normPickResp(d) {
        const groups = (d && Array.isArray(d.groups)) ? d.groups : [];
        let root = (d && d.root) ? d.root : null;
        if (!root || !Array.isArray(root.dirs)) {
            // 老后端:只有一层 groups,现搭一棵一层树兜底
            root = {
                id: "", label: "全部", dirs: [], files: [], all: [], count: 0,
                family: "", family_display: "",
            };
            for (const g of groups) {
                if (g.id === "（根目录）") { root.files = root.files.concat(g.files || []); continue; }
                root.dirs.push(g);
            }
            root.all = groups.reduce((a, g) => a.concat(g.files || []), []);
            root.count = root.all.length;
        }
        return { root: root, groups: groups, total: (d && d.total) || root.count || 0 };
    }
    // 按 id 在树里找节点(找不到返回 null)。id 是完整相对路径,反斜杠拼。
    function pickFindNode(tree, id) {
        if (!tree || !tree.root) return null;
        if (!id) return tree.root;
        let node = tree.root;
        for (const seg of String(id).split("\\")) {
            if (!seg) continue;
            let nxt = null;
            for (const d of node.dirs || []) if (d.label === seg) { nxt = d; break; }
            if (!nxt) return null;
            node = nxt;
        }
        return node;
    }
    // 某个文件在哪个目录节点里(用于打开时自动定位 + 显示完整层级)
    function pickDirOfFile(tree, fileName) {
        const n = String(fileName || "").replace(/\//g, "\\");
        if (!n) return "";
        const stack = [tree?.root].filter(Boolean);
        while (stack.length) {
            const nd = stack.pop();
            for (const f of nd.files || []) {
                if (f.name === n) return nd.id || "";
            }
            for (const d of nd.dirs || []) stack.push(d);
        }
        return "";
    }
    // 彻底关掉某节点的选择器(移除弹层 + 遮罩 + 键盘监听)
    // 遮罩是挂在 document.body 上的:节点被删时必须一并收掉,否则会挡住整个界面。
    function closePicker(node) {
        try { if (node.__h3Picker) node.__h3Picker.remove(); } catch (e) { /* 忽略 */ }
        try { if (node.__h3PickerMask) node.__h3PickerMask.remove(); } catch (e) { /* 忽略 */ }
        if (node.__h3PickerKey) {
            try { document.removeEventListener("keydown", node.__h3PickerKey, true); } catch (e) { /* 忽略 */ }
            node.__h3PickerKey = null;
        }
        node.__h3Picker = null;
        node.__h3PickerMask = null;
        node.__h3PickerOwner = null;
    }
    // 打开新版可视化选择器(带多级目录树 / 目录管理 / 拖拽移动 / C站健康图一键拉取)
    function openPicker(node, kind, onPick) {
        const wName = kind === "model" ? PICK_CTX.modelWidget(node) : PICK_CTX.loraWidget(node);
        const w = findWidget(node, wName);
        const curVal = String(w?.value || "");
        const rawItems = Array.isArray(w?.options?.values) ? w.options.values : [];
        const notesUrl = kind === "lora" ? "/h3_lora_notes/reload" : "/h3_model_notes/reload";
        const fetchNotes = async () => {
            try {
                const r = await fetch(notesUrl, { method: "POST" });
                const j = await r.json();
                const map = {};
                const trig = {};
                for (const [k, v] of Object.entries(j.entries || {})) {
                    map[k] = typeof v === "string" ? v : (v?.notes || "");
                    const t = (v && typeof v === "object") ? String(v.trigger || "") : "";
                    const words = t.replace(/，/g, ",").split(",").map((x) => x.trim()).filter(Boolean);
                    if (words.length) trig[k] = words;
                }
                return { notesMap: map, triggersMap: trig };
            } catch { return { notesMap: {}, triggersMap: {} }; }
        };
        import("./h3_visual_picker.js").then(async ({ openVisualPicker }) => {
            const fetched = await fetchNotes();
            openVisualPicker({
                kind: kind === "lora" ? "lora" : "model",
                title: kind === "lora" ? "选择 LoRA（智能路由）" : "选择大模型（智能路由）",
                node,
                items: rawItems,
                notesMap: fetched.notesMap,
                triggersMap: fetched.triggersMap,
                currentValue: curVal,
                onSelect: (nv) => { if (typeof onPick === "function") onPick(nv || "None"); },
                onRefresh: async () => {
                    const nm = await fetchNotes();
                    const fresh = Array.isArray(w?.options?.values) ? w.options.values : rawItems;
                    return { items: fresh, notesMap: nm.notesMap, triggersMap: nm.triggersMap };
                },
            });
        });
        return;
        // 已有弹层 → 关掉(K 按钮切换)
        if (node.__h3Picker) {
            closePicker(node);
            return;
        }
        // let 而不是 const:点「刷新清单」要能就地换掉整份清单再重绘
        let tree = node[`__h3Pick_${kind}`] || normPickResp(null);
        // 当前停在哪个目录节点的 id(空串 = 根);刷新后要能回到同一层
        let curId = "";
        const cur = kind === "model"
            ? String(findWidget(node, PICK_CTX.modelWidget(node))?.value || "")
            : String(findWidget(node, PICK_CTX.loraWidget(node))?.value || "");
        // 打开时直接落到当前值所在的目录(比停在根更省一次点击)
        if (cur && cur !== "None") {
            const d = pickDirOfFile(tree, cur);
            if (d !== null) curId = d;
        }

        // === 全屏透明遮罩:点它(=点弹层以外的任何地方)立即关闭 ===
        // 为什么不用「document 捕获监听」:点「选择」按钮时 mousedown 会先把弹层关掉,
        // 紧接着 click 又重新打开,导致「点按钮收不掉、看着像没反应」。遮罩没有这个问题。
        const mask = document.createElement("div");
        mask.style.cssText = "position:fixed;inset:0;z-index:99998;background:transparent";
        mask.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            closePicker(node);
        });
        document.body.appendChild(mask);
        node.__h3PickerMask = mask;

        const box = document.createElement("div");
        box.style.cssText = [
            "position:fixed", "z-index:99999", "max-width:340px", "min-width:220px",
            "max-height:400px", "display:flex", "flex-direction:column", "overflow:hidden",
            "background:var(--comfy-menu-bg,#2b2b35)", "color:var(--input-text,#e6e6ee)",
            "border:1px solid rgba(127,119,221,0.75)", "border-radius:8px",
            "box-shadow:0 8px 24px rgba(0,0,0,0.45)", "padding:6px",
            "font-size:11px", "line-height:1.5",
        ].join(";");
        // 标题行:左边标题 + 右边「刷新清单」按钮(用户 2026-10-04 要求)
        // 为什么要手动刷:清单是**打开那一刻**从磁盘抓的快照。你在文件夹里挪动/改名/
        // 加删文件后快照不会自己变 —— 新的搜不到、删掉的还在。模型和 LoRA 共用本函数,
        // 所以改这一处,两个选择器同时都有。
        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:5px;user-select:none;flex:0 0 auto";
        const headTitle = document.createElement("div");
        headTitle.textContent = (kind === "model" ? "选择模型" : "选择 LoRA") + "（按文件夹逐层选）";
        headTitle.style.cssText = "font-weight:700;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
        head.appendChild(headTitle);
        const btnReload = document.createElement("button");
        btnReload.textContent = "刷新清单";
        btnReload.title = `重新读取硬盘上的${kind === "model" ? "模型" : " LoRA"}文件清单(你在文件夹里挪动/改名/加删文件后点这个)`;
        btnReload.style.cssText = [
            "cursor:pointer", "flex:0 0 auto", "padding:1px 7px", "font-size:10px", "font-family:inherit",
            "border-radius:5px", "white-space:nowrap", "color:inherit",
            "border:1px solid rgba(127,119,221,0.55)", "background:transparent",
        ].join(";");
        head.appendChild(btnReload);
        box.appendChild(head);

        // 面包屑行:「全部 › Krea2_LoRA › Krea2-功能」,点哪一段回到哪一层
        const crumb = document.createElement("div");
        crumb.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:2px;margin-bottom:4px;font-size:10px;flex:0 0 auto";
        box.appendChild(crumb);

        // 列表区:某一层的子目录 + 本层直属文件
        const listWrap = document.createElement("div");
        listWrap.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto";
        box.appendChild(listWrap);

        const renderCrumb = () => {
            crumb.innerHTML = "";
            const segs = curId ? String(curId).split("\\") : [];
            const mkCrumb = (label, targetId, isLast) => {
                const b = mkButton(label, false, (ev) => {
                    ev.stopPropagation();
                    curId = targetId;
                    renderCrumb();
                    renderNode();
                });
                b.style.cssText += ";padding:1px 5px;font-size:10px;" + (isLast ? "font-weight:700;opacity:1" : "opacity:.72");
                crumb.appendChild(b);
            };
            mkCrumb("全部", "", segs.length === 0);
            segs.forEach((s, i) => {
                const sep = document.createElement("span");
                sep.textContent = "›";
                sep.style.cssText = "opacity:.45";
                crumb.appendChild(sep);
                mkCrumb(s, segs.slice(0, i + 1).join("\\"), i === segs.length - 1);
            });
        };
        const renderNode = () => {
            renderCrumb();
            listWrap.innerHTML = "";
            const nd = pickFindNode(tree, curId);
            if (!nd) { curId = ""; return renderNode(); }
            const dirs = nd.dirs || [];
            const files = nd.files || [];
            if (!tree.total) {
                const e = document.createElement("div");
                e.textContent = "没读到文件清单(检查 ComfyUI 服务端是否重启过)。";
                e.style.cssText = "opacity:.75";
                listWrap.appendChild(e);
                return;
            }
            if (!dirs.length && !files.length && !nd.count) {
                const e = document.createElement("div");
                e.textContent = "这一层是空的。";
                e.style.cssText = "opacity:.75;padding:4px 2px";
                listWrap.appendChild(e);
                return;
            }
            if (!curId) {
                const tip = document.createElement("div");
                tip.textContent = "先点文件夹一层层进去,再选文件。";
                tip.style.cssText = "opacity:.7;margin:1px 0 4px;user-select:none";
                listWrap.appendChild(tip);
            }
            // 子目录:文件夹图标 + 名称 + 里面一共几个文件(递归数)
            for (const d of dirs) {
                const btn = mkButton("", false, (ev) => {
                    ev.stopPropagation();
                    curId = d.id;
                    renderCrumb();
                    renderNode();
                });
                btn.style.cssText += [
                    ";display:flex", "width:100%", "align-items:center", "justify-content:space-between",
                    "gap:8px", "text-align:left", "margin-bottom:3px", "padding:4px 7px",
                ].join(";");
                const left = document.createElement("span");
                left.textContent = "📁 " + d.label;
                left.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                const right = document.createElement("span");
                right.textContent = (d.family_display ? d.family_display + " ·" : "") + d.count;
                right.style.cssText = "opacity:.55;font-size:10px;flex:0 0 auto";
                btn.innerHTML = "";
                btn.appendChild(left);
                btn.appendChild(right);
                btn.title = d.label + "\\(" + d.count + " 个文件)";
                listWrap.appendChild(btn);
            }
            // 本层直属文件:选中态按完整路径比
            for (const f of files) {
                const b = mkButton("", f.name === cur, () => {
                    onPick(f.name);
                    closePicker(node);
                });
                b.title = f.name;
                b.style.cssText += ";display:flex;width:100%;text-align:left;margin-bottom:2px;padding:3px 7px;align-items:baseline";
                const nm = document.createElement("span");
                nm.textContent = f.label;
                nm.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
                b.appendChild(nm);
                listWrap.appendChild(b);
            }
            if (!files.length && dirs.length) {
                const e = document.createElement("div");
                e.textContent = "这一层没有直接放文件,请继续点上面的文件夹。";
                e.style.cssText = "opacity:.7;padding:4px 2px;margin-top:2px";
                listWrap.appendChild(e);
            }
            // 「(未选 / 不用)」入口
            const noneBtn = mkButton("（不选 / 清空）", false, () => {
                onPick("None");
                closePicker(node);
            });
            noneBtn.style.cssText += ";display:block;width:100%;margin-top:5px";
            listWrap.appendChild(noneBtn);
        };

        // 关闭逻辑统一走模块级的 closePicker(弹层 + 遮罩 + 键盘监听一起收)
        document.body.appendChild(box);
        // 定位:贴在刚才点的那个按钮下面
        try {
            const owner = node.__h3PickerOwner;
            const r = owner && owner.getBoundingClientRect ? owner.getBoundingClientRect() : null;
            if (r && r.width) {
                box.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 350)) + "px";
                box.style.top = Math.min(r.bottom + 2, window.innerHeight - 420) + "px";
            } else {
                box.style.left = "60px"; box.style.top = "120px";
            }
        } catch (e) { box.style.left = "60px"; box.style.top = "120px"; }

        node.__h3Picker = box;

        // Esc 也能关
        const onKey = (ev) => { if (ev.key === "Escape") closePicker(node); };
        document.addEventListener("keydown", onKey, true);
        node.__h3PickerKey = onKey;

        // 「刷新清单」:强制重读磁盘,原地重绘当前层(你原来待在哪一层就还在哪一层,
        // 那一层被删了才往上退)。刷新后**不关闭弹层**。
        btnReload.addEventListener("mousedown", (e) => { e.stopPropagation(); });
        btnReload.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (btnReload.disabled) return;
            btnReload.disabled = true;
            btnReload.textContent = "刷新中…";
            // 先把本地那份丢掉,ensurePickData(force) 才会真的重新问服务端要
            delete node[`__h3Pick_${kind}`];
            delete node[`__h3Pick_${kind}_promise`];
            ensurePickData(node, kind, true).then(() => {
                tree = node[`__h3Pick_${kind}`] || normPickResp(null);
                // 原来那一层还在就留在那层,不在了退回上一层(实在不行回根)
                let id = curId;
                while (id && !pickFindNode(tree, id)) id = id.split("\\").slice(0, -1).join("\\");
                curId = id;
                renderCrumb(); renderNode();
                btnReload.textContent = "刷新清单";
                btnReload.title = `已刷新:${(tree.groups || []).length} 个顶层分类 / ${tree.total || 0} 个文件`;
                // 面板上那行「分类 / 文件名」是按旧清单显示的,一起刷新
                try { renderPanel(node); } catch (e) { /* 忽略 */ }
            }).catch(() => {
                btnReload.textContent = "刷新失败,点重试";
                setTimeout(() => { btnReload.textContent = "刷新清单"; }, 2200);
            }).then(() => {
                btnReload.disabled = false;
            });
        });

        renderCrumb();
        renderNode();
    }
    // 传参用的上下文(node + 要写的控件名)
    const PICK_CTX = {
        modelWidget: (node) => node.__h3PickModel,
        loraWidget: (node) => node.__h3PickLora,
    };
    // 只读的「当前值」框 + 右边的「选择」按钮
    function mkPicker(node, kind, widgetName, onPick) {
        const w = findWidget(node, widgetName);
        const wrap = document.createElement("div");
        wrap.style.cssText = "display:flex;gap:5px;align-items:center;flex:1 1 auto;min-width:0";
        // 名字框:点它直接弹出选择器(「选择」按钮已删)。
        // 【V31】路由里名字/说明分两行、不塞滑块(用户定的):说明在下面单独一行,可直接输入。
        const txt = document.createElement("div");
        const raw = String(w?.value ?? "None");
        const disp = pickerLabel(node, kind, raw);
        txt.textContent = disp;
        txt.title = raw + "\n（点击选择文件）";   // 悬停看完整路径
        txt.style.cssText = INP_CSS + ";cursor:pointer;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:" + (raw && raw !== "None" && raw !== "none" ? "1" : ".6");
        txt.addEventListener("click", () => {
            node.__h3PickerOwner = txt;          // 弹层贴着名字框弹
            if (kind === "model") node.__h3PickModel = widgetName; else node.__h3PickLora = widgetName;
            // 回调必须原样传下去,否则"点了文件不生效"
            ensurePickData(node, kind).then(() => openPicker(node, kind, onPick));
        });
        wrap.appendChild(txt);
        return wrap;
    }
    // 只显示「分类 / 文件名」:绝不把完整路径甩给用户
    // (清单还没加载完时走本地推导,结果与后端一致)
    function pickerLabel(node, kind, rawVal) {
        const raw = String(rawVal == null ? "" : rawVal);
        if (!raw || raw === "None" || raw === "none") return "（未选）";
        const n = raw.replace(/\//g, "\\");
        // 1) 优先用后端树(带清洗后的显示名);V12 起文件可能藏在任意深度的目录里,
        //    所以从根节点的全量清单里找,不能只看顶层分类的 files。
        const tree = node[`__h3Pick_${kind}`];
        if (tree && tree.root) {
            for (const f of tree.root.all || []) {
                if (f.name === raw || f.name === n) {
                    return f.label;   // 【V21】只显示文件名(目录/完整路径悬停名字框可见)
                }
            }
        }
        // 2) 兜底:本地拆路径,只留末段文件名(去 .safetensors)
        const i = n.lastIndexOf("\\");
        let base = n.slice(i + 1);
        if (/\.safetensors$/i.test(base)) base = base.slice(0, -".safetensors".length);
        return base;
    }
    // 下拉选位次用(序号)。点一下即 change → 立即生效,不用打字、不会被面板重绘打断。
    function mkSelect(value, options, onChange) {
        const el = document.createElement("select");
        el.style.cssText = INP_CSS + ";cursor:pointer;color-scheme:light dark;padding:2px 1px";
        for (const o of options) {
            const op = document.createElement("option");
            op.value = String(o.val);
            op.textContent = String(o.label);
            // 下拉"弹出的选项文字"要纯黑底白,否则深色主题下会白字白底、看不清
            op.style.cssText = "color:#000;background:#fff";
            if (String(o.val) === String(value)) op.selected = true;
            el.appendChild(op);
        }
        el.addEventListener("change", () => onChange && onChange(el.value));
        stopKeys(el);
        return el;
    }
    function mkButton(label, primary, onClick) {
        const b = document.createElement("button");
        b.textContent = label;
        b.style.cssText = [
            "cursor:pointer", "padding:3px 6px", "font-size:11px", "font-family:inherit",
            "border-radius:5px", "white-space:nowrap", "color:inherit",
            "border:1px solid " + (primary ? "#534AB7" : "rgba(127,119,221,0.55)"),
            "background:" + (primary ? "#534AB7" : "transparent"),
            primary ? "color:#fff" : "",
        ].join(";");
        b.addEventListener("click", onClick);
        return b;
    }
    function mkLabelRow(text, el) {
        const row = document.createElement("div");
        row.style.cssText = "display:flex;align-items:flex-start;gap:6px;margin-bottom:4px";
        const lb = document.createElement("div");
        lb.textContent = text;
        lb.style.cssText = "flex:0 0 52px;font-size:10px;opacity:.75;padding-top:3px;user-select:none";
        const box = document.createElement("div");
        box.style.cssText = "flex:1 1 auto;min-width:0";
        box.appendChild(el);
        row.appendChild(lb); row.appendChild(box);
        return row;
    }

    // ---------- 渲染 ----------
    // 【2026-10-18】候选列表现在只留 "None"(瘦身),options.values 里没有文件清单了。
    // 拿它当"合法集合"会把每个填了模型的槽都误判成"文件已删"→ 满屏标红。
    // 所以只在候选确实像一份真实文件清单(>2 项)时才建集合;否则不判。
    // 文件真丢了也不影响运行:下游「智能模型加载 / 智能Lora加载」运行时会明确报错。
    function looksLikeFileList(v) {
        return Array.isArray(v) && v.length > 2;
    }
    function collectValidOpts(node) {
        node.__h3ValidOpts = node.__h3ValidOpts || {};
        for (let i = 1; i <= MAX_FUNCS; i++) {
            const mw = findWidget(node, `model_name_${i}`);
            if (mw && looksLikeFileList(mw.options?.values)) node.__h3ValidOpts[`model_name_${i}`] = new Set(mw.options.values);
            for (let j = 1; j <= MAX_LORA; j++) {
                const lw = findWidget(node, `lora_name_${i}_${j}`);
                if (lw && looksLikeFileList(lw.options?.values)) node.__h3ValidOpts[`lora_name_${i}_${j}`] = new Set(lw.options.values);
            }
        }
    }
    function healComboOpts(node) {
        for (let i = 1; i <= MAX_FUNCS; i++) {
            const mw = findWidget(node, `model_name_${i}`);
            if (mw && Array.isArray(mw.options?.values)) {
                const v = mw.value;
                if (v && v !== "None" && v !== "none" && !mw.options.values.includes(v)) {
                    mw.options.values = mw.options.values.slice(); mw.options.values.push(v);
                }
            }
            for (let j = 1; j <= MAX_LORA; j++) {
                const lw = findWidget(node, `lora_name_${i}_${j}`);
                if (lw && Array.isArray(lw.options?.values)) {
                    const v = lw.value;
                    if (v && v !== "None" && v !== "none" && !lw.options.values.includes(v)) {
                        lw.options.values = lw.options.values.slice(); lw.options.values.push(v);
                    }
                }
            }
        }
    }
    // 某槽的模型/LoRA 文件是否已不存在(j 省略=功能槽模型,传 j=子 LoRA)
    function isSlotMissing(node, base, i, j) {
        const name = j ? `${base}_${i}_${j}` : `${base}_${i}`;
        const w = findWidget(node, name);
        if (!w) return false;
        const v = w.value;
        if (!v || v === "None" || v === "none") return false;
        const valid = node.__h3ValidOpts ? node.__h3ValidOpts[name] : null;
        if (valid) return !valid.has(v);
        return false;
    }

    function renderPanel(node) {
        const root = node.__h3PanelRoot;
        if (!root) return;
        const n = getCount(node);
        const tpls = allTplNames(node);          // 通用模板库 + 老档自带的
        const openSet = node.__h3Open || (node.__h3Open = new Set());
        root.innerHTML = "";
        collectValidOpts(node); healComboOpts(node);   // 记合法候选 + 把已删文件的当前值补进候选防预标红

        // ===== ⓪ 提示条:**V26 起已取消**(不再往面板里插任何 DOM) =====
        // 原实现在这里渲染 node.__h3Msg(绿/红一行字),会让面板高度随提示出现/消失
        // 而抖动,进而改变节点大小与位置。用户要求这个位置不要出现任何提醒 ——
        // 现在成功提示只进浏览器控制台,真出错才在屏幕底部飘一条浮层(不影响节点)。

        // ===== 共用：自定义深色浮层下拉（固定 13.5px 大字、带搜索、每项自带 × 删除）=====
        const closeDarkMenu = () => {
            const old = document.getElementById("h3sr-dark-menu");
            if (old) old.remove();
            if (window.__h3srMenuCleanup) {
                try { window.__h3srMenuCleanup(); } catch (_) {}
                window.__h3srMenuCleanup = null;
            }
        };
        const openDarkMenu = (anchor, items, curVal, { onSelect, onDelete, allowEmptyLabel } = {}) => {
            closeDarkMenu();
            const rect = anchor.getBoundingClientRect();
            // 跟随按钮在屏幕上的实际渲染尺寸动态放大（解决画布放大或高分屏下 fixed 浮层字体显小的问题）
            const fs = Math.max(18, Math.min(32, Math.round(rect.height * 0.56)));
            const sFs = Math.max(16, Math.round(fs * 0.9));
            const padV = Math.max(8, Math.round(fs * 0.42));
            const padH = Math.max(10, Math.round(fs * 0.6));
            const delSz = Math.max(26, Math.round(fs * 1.45));
            const pop = document.createElement("div");
            pop.id = "h3sr-dark-menu";
            const maxW = Math.max(Math.round(rect.width) + 40, Math.min(640, Math.round(fs * 20)));
            const left = Math.max(8, Math.min(window.innerWidth - maxW - 8, Math.round(rect.left)));
            const spaceBelow = window.innerHeight - rect.bottom - 12;
            const wantH = Math.min(window.innerHeight - 24, Math.max(320, Math.round(fs * 20)));
            const maxH = Math.max(220, Math.min(wantH, spaceBelow > 220 ? spaceBelow : Math.round(rect.top) - 16));
            const topPos = spaceBelow > 220 ? Math.round(rect.bottom + 4) : Math.max(8, Math.round(rect.top - maxH - 4));
            pop.style.cssText = [
                "position:fixed", `left:${left}px`, `top:${topPos}px`, `width:${maxW}px`,
                "z-index:99999", "background:#161925", "border:1px solid rgba(129,140,248,0.45)",
                "border-radius:10px", "box-shadow:0 12px 32px rgba(0,0,0,0.68)",
                "display:flex", "flex-direction:column", "overflow:hidden",
                "font-family:system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif",
                "color:#e2e8f0", `font-size:${fs}px !important`,
            ].join(";");

            // 搜索框
            const sWrap = document.createElement("div");
            sWrap.style.cssText = `padding:${padV}px ${padH}px;border-bottom:1px solid rgba(148,163,184,0.16);background:#11131d`;
            const sInp = document.createElement("input");
            sInp.type = "text";
            sInp.placeholder = "搜索模板名称...";
            sInp.style.cssText = `width:100%;box-sizing:border-box;padding:${Math.max(6, Math.round(padV * 0.85))}px ${padH}px;border-radius:6px;border:1px solid rgba(148,163,184,0.28);background:#1b1f2e;color:#f8fafc;font-size:${sFs}px !important;line-height:1.35;outline:none`;
            sWrap.appendChild(sInp);
            pop.appendChild(sWrap);

            const listEl = document.createElement("div");
            listEl.style.cssText = `overflow-y:auto;max-height:${maxH - (sFs + padV * 4 + 12)}px;padding:6px`;
            pop.appendChild(listEl);

            let liveItems = items.slice();
            const renderList = () => {
                const kw = sInp.value.trim().toLowerCase();
                listEl.innerHTML = "";
                const filtered = liveItems.filter((it) => !kw || it.label.toLowerCase().includes(kw));
                if (!filtered.length) {
                    const emp = document.createElement("div");
                    emp.textContent = "无匹配模板";
                    emp.style.cssText = `padding:16px;text-align:center;color:#64748b;font-size:${sFs}px !important`;
                    listEl.appendChild(emp);
                    return;
                }
                for (const it of filtered) {
                    const rowEl = document.createElement("div");
                    const isCur = it.value === curVal;
                    rowEl.style.cssText = [
                        "display:flex", "align-items:center", "gap:8px", `padding:${padV}px ${padH}px`,
                        "border-radius:6px", "cursor:pointer", "transition:background .1s",
                        isCur ? "background:rgba(99,102,241,0.26);color:#fff;font-weight:700" : "background:transparent;color:#e2e8f0",
                    ].join(";");
                    rowEl.onmouseenter = () => { if (!isCur) rowEl.style.background = "rgba(148,163,184,0.14)"; };
                    rowEl.onmouseleave = () => { if (!isCur) rowEl.style.background = "transparent"; };

                    const lbl = document.createElement("span");
                    lbl.textContent = it.label;
                    lbl.style.cssText = `flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:${fs}px !important;line-height:1.4`;
                    rowEl.appendChild(lbl);

                    if (onDelete && it.deletable !== false) {
                        const delB = document.createElement("button");
                        delB.type = "button";
                        delB.textContent = "×";
                        delB.title = `删除模板「${it.value}」`;
                        delB.style.cssText = `flex:0 0 auto;min-width:${delSz}px;height:${delSz}px;padding:0 6px;border-radius:5px;border:1px solid transparent;background:transparent;color:#94a3b8;font-size:${fs}px !important;line-height:1;cursor:pointer;transition:all .12s`;
                        let armed = false;
                        let armTimer = null;
                        delB.onmouseenter = () => { if (!armed) { delB.style.background = "rgba(239,68,68,0.18)"; delB.style.color = "#fca5a5"; } };
                        delB.onmouseleave = () => { if (!armed) { delB.style.background = "transparent"; delB.style.color = "#94a3b8"; } };
                        delB.addEventListener("click", async (e) => {
                            e.stopPropagation();
                            if (!armed) {
                                armed = true;
                                delB.textContent = "确认删";
                                delB.style.fontSize = "11px";
                                delB.style.background = "#dc2626";
                                delB.style.color = "#fff";
                                delB.style.borderColor = "#f87171";
                                armTimer = setTimeout(() => {
                                    armed = false;
                                    delB.textContent = "×";
                                    delB.style.fontSize = "14px";
                                    delB.style.background = "transparent";
                                    delB.style.color = "#94a3b8";
                                    delB.style.borderColor = "transparent";
                                }, 2600);
                                return;
                            }
                            if (armTimer) clearTimeout(armTimer);
                            await onDelete(it.value);
                            liveItems = liveItems.filter((x) => x.value !== it.value);
                            renderList();
                        });
                        rowEl.appendChild(delB);
                    }

                    rowEl.addEventListener("click", () => {
                        closeDarkMenu();
                        if (onSelect) onSelect(it.value);
                    });
                    listEl.appendChild(rowEl);
                }
            };
            sInp.addEventListener("input", renderList);
            renderList();
            document.body.appendChild(pop);
            setTimeout(() => sInp.focus(), 0);

            const onDocDown = (e) => {
                if (!pop.contains(e.target) && !anchor.contains(e.target)) closeDarkMenu();
            };
            const onKey = (e) => { if (e.key === "Escape") closeDarkMenu(); };
            document.addEventListener("pointerdown", onDocDown, true);
            document.addEventListener("keydown", onKey, true);
            window.__h3srMenuCleanup = () => {
                document.removeEventListener("pointerdown", onDocDown, true);
                document.removeEventListener("keydown", onKey, true);
            };
        };

        // ===== ① 最顶部一整行（仅保留「粘贴」配方与「+ 添加」，模板选择与删除已收拢到各槽下拉内）=====
        const top = document.createElement("div");
        top.style.cssText = "display:flex;gap:5px;margin-bottom:6px;align-items:center;justify-content:flex-end;flex-wrap:nowrap";

        // 「粘贴」按钮：位于「删除」左边，直接把图片管理点「全」复制的配方新建/填入功能槽
        const pasteB = mkButton("粘贴", false, async () => {
            let recipe = null;
            try {
                recipe = window.__BUCHI_COPIED_RECIPE__ || JSON.parse(localStorage.getItem("buchi_copied_recipe") || "null");
            } catch (_) {}
            if (!recipe || (!recipe.model && !(Array.isArray(recipe.loras) && recipe.loras.length) && !recipe.prompt)) {
                flash(node, "未检测到已复制的完整配方，请先在图片管理点击图片左下角「全」复制。", true);
                return;
            }
            const curCnt = getCount(node);
            let slot = curCnt;
            if (slotConfigured(node, curCnt)) {
                if (curCnt >= MAX_FUNCS) {
                    flash(node, `最多 ${MAX_FUNCS} 个功能槽，请先删除不需要的槽。`, true);
                    return;
                }
                slot = curCnt + 1;
                setCount(node, slot);
            }
            const matchOpt = (widgetName, raw) => {
                const target = String(raw || "").trim();
                if (!target) return "None";
                const w = findWidget(node, widgetName);
                const opts = Array.isArray(w?.options?.values) ? w.options.values : [];
                if (opts.includes(target)) return target;
                const norm = (s) => String(s).replace(/\\/g, "/").toLowerCase();
                const base = (s) => norm(s).split("/").pop().replace(/\.(safetensors|pt|ckpt|gguf)$/i, "");
                const tNorm = norm(target), tBase = base(target);
                return opts.find((o) => norm(o) === tNorm)
                    || opts.find((o) => base(o) === tBase)
                    || opts.find((o) => base(o).includes(tBase) || tBase.includes(base(o)))
                    || target;
            };
            const funcTitle = String(recipe.name || "图片配方").trim().slice(0, 32) || `功能${slot}`;
            setVal(node, `func_name_${slot}`, funcTitle);
            if (recipe.model) {
                const matchedModel = matchOpt(`model_name_${slot}`, recipe.model);
                setVal(node, `model_name_${slot}`, matchedModel);
            }
            setVal(node, `func_prompt_${slot}`, String(recipe.prompt || ""));
            const loras = Array.isArray(recipe.loras) ? recipe.loras.slice(0, MAX_LORA) : [];
            setVal(node, `func_lora_count_${slot}`, Math.max(0, loras.length));
            const queries = [];
            for (let j = 1; j <= MAX_LORA; j++) {
                const it = loras[j - 1];
                if (it && it.name) {
                    const matchedLora = matchOpt(`lora_name_${slot}_${j}`, it.name);
                    setVal(node, `lora_name_${slot}_${j}`, matchedLora);
                    setVal(node, `strength_model_${slot}_${j}`, Number.isFinite(Number(it.strength)) ? Number(it.strength) : 1.0);
                    setVal(node, `enable_lora_${slot}_${j}`, true);
                    setVal(node, `manual_trigger_${slot}_${j}`, String(it.trigger || "").trim());
                    setVal(node, `manual_notes_${slot}_${j}`, String(it.note || "").trim());
                    if (api && matchedLora && matchedLora !== "None" && matchedLora !== "none") {
                        queries.push(
                            apiJson("/h3_lora_notes/query", { name: matchedLora }).then((r) => {
                                if (!r?.found) return;
                                const dt = String(r.trigger || "").trim();
                                const dn = String(r.notes || "").trim();
                                if (dt) setVal(node, `manual_trigger_${slot}_${j}`, dt);
                                if (dn) setVal(node, `manual_notes_${slot}_${j}`, dn);
                            }).catch(() => {})
                        );
                    }
                } else {
                    setVal(node, `lora_name_${slot}_${j}`, "None");
                    setVal(node, `strength_model_${slot}_${j}`, 1.0);
                    setVal(node, `enable_lora_${slot}_${j}`, false);
                    setVal(node, `manual_trigger_${slot}_${j}`, "");
                    setVal(node, `manual_notes_${slot}_${j}`, "");
                }
            }
            openSet.add(slot);
            enableOnly(node, slot);
            syncSlots(node);
            if (queries.length) {
                Promise.all(queries).then(() => { renderPanel(node); updateHeight(node); });
            }
            flash(node, `已将图片配方粘贴到功能槽 #${slot}`, false);
        });
        pasteB.style.cssText += ";flex:0 0 auto;padding:3px 9px;border-color:rgba(52,211,153,0.55);background:rgba(16,185,129,0.16);color:#6ee7b7;font-weight:600";
        pasteB.title = "把图片管理点「全」复制的模型、LoRA（含权重/触发词）和提示词粘贴为一个功能槽";
        top.appendChild(pasteB);

        const addB = mkButton("+ 添加", true, () => {
            const c = getCount(node);
            if (c >= MAX_FUNCS) { flash(node, `最多 ${MAX_FUNCS} 个功能槽。`, true); return; }
            setCount(node, c + 1);
            syncSlots(node);
        });
        addB.style.cssText += ";flex:0 0 auto;padding:3px 10px;border-color:rgba(99,102,241,0.65);background:rgba(99,102,241,0.25);color:#c7d2fe;font-weight:600";
        addB.title = "新增一个功能槽";
        top.appendChild(addB);
        root.appendChild(top);

        // 折叠态摘要：底模简称 · N LoRA · 词
        const slotSummaryText = (idx) => {
            const parts = [];
            const mv = String(findWidget(node, `model_name_${idx}`)?.value || "").trim();
            if (mv && mv !== "None" && mv !== "无") {
                const base = mv.replace(/\\/g, "/").split("/").pop().replace(/\.(safetensors|pt|ckpt|gguf|bin)$/i, "");
                parts.push(base.length > 10 ? base.slice(0, 10) + "…" : base);
            }
            let lc = 0;
            const lCnt = slotLoraCount(node, idx);
            for (let j = 1; j <= lCnt; j++) {
                const lv = String(findWidget(node, `lora_name_${idx}_${j}`)?.value || "").trim();
                const lon = findWidget(node, `enable_lora_${idx}_${j}`)?.value !== false;
                if (lon && lv && lv !== "None" && lv !== "无") lc++;
            }
            if (lc > 0) parts.push(`${lc}L`);
            const pv = String(findWidget(node, `func_prompt_${idx}`)?.value || "").trim();
            if (pv) parts.push("词");
            return parts.length ? parts.join(" · ") : "未配置";
        };

        // ===== ② 功能槽列表(直接接在那一行下面;V18 起原来那行标题已删)=====

        for (let i = 1; i <= n; i++) {
            const on = isOn(node, i);
            const opened = openSet.has(i);
            const card = document.createElement("div");
            const modelMissing = isSlotMissing(node, "model_name", i);
            let borderColor, bg, leftBar;
            if (modelMissing && on) {
                borderColor = "#ff4040"; bg = "rgba(255,64,64,0.12)"; leftBar = "3px solid #ff4040";
            } else if (modelMissing && !on) {
                borderColor = "#e0a000"; bg = "rgba(224,160,0,0.10)"; leftBar = "3px solid #e0a000";
            } else if (on) {
                borderColor = "rgba(99,102,241,0.42)";
                bg = "linear-gradient(90deg, rgba(99,102,241,0.16) 0%, rgba(28,30,39,0.92) 42%)";
                leftBar = "3px solid #6366f1";
            } else if (opened) {
                borderColor = "rgba(99,102,241,0.32)"; bg = "rgba(28,30,39,0.9)"; leftBar = "3px solid rgba(99,102,241,0.5)";
            } else {
                borderColor = "rgba(255,255,255,0.05)"; bg = "rgba(26,28,36,0.78)"; leftBar = "3px solid transparent";
            }
            card.style.cssText = [
                "border:1px solid " + borderColor,
                "border-left:" + leftBar,
                "border-radius:9px", "margin-bottom:5px",
                "background:" + bg,
                "opacity:" + (on || opened || modelMissing ? "1" : "0.65"),
                "transition:opacity .12s,border-color .12s",
            ].join(";");

            // --- 折叠行:一体化[序号(点击开关) | ▲▼] + 功能名下拉 + 摘要徽标 + ▾ + × ---
            const toggleOpen = () => {
                if (openSet.has(i)) {
                    flushAutoSaveSlot(node, i);
                    openSet.delete(i);
                } else {
                    getSlotKey(node, i);
                    openSet.add(i);
                }
                renderPanel(node);
                updateHeight(node);
            };
            const row = document.createElement("div");
            row.style.cssText = "display:flex;align-items:center;gap:6px;padding:5px 7px;cursor:pointer";
            row.addEventListener("click", (e) => {
                if (e.target.closest("button,select,input")) return;
                toggleOpen();
            });

            // 一体化胶囊：左半边序号点击切换启用，右半边上 ▸ 展开/收起、下 ▾ 选数字排序（对齐 H3SmartLoRALoader）
            const ordPill = document.createElement("div");
            ordPill.style.cssText = [
                "display:inline-flex", "align-items:stretch", "flex:0 0 auto",
                "height:26px", "border-radius:13px", "overflow:hidden", "user-select:none",
                on
                    ? "border:1px solid #818cf8;background:rgba(99,102,241,0.18);box-shadow:0 0 8px rgba(99,102,241,0.4)"
                    : "border:1px solid rgba(148,163,184,0.24);background:rgba(255,255,255,0.04)",
            ].join(";");

            const ordNum = document.createElement("button");
            ordNum.textContent = String(i);
            ordNum.title = on ? "已启用（点击其他槽的序号可切换）" : "点击启用此功能槽";
            ordNum.style.cssText = [
                "cursor:pointer", "border:none", "min-width:28px", "padding:0 6px",
                "font-size:13px", "font-weight:800", "font-family:inherit",
                "display:flex", "align-items:center", "justify-content:center",
                "border-right:1px solid " + (on ? "rgba(129,140,248,0.45)" : "rgba(148,163,184,0.2)"),
                on
                    ? "background:#6366f1;color:#fff"
                    : "background:transparent;color:#94a3b8",
            ].join(";");
            ordNum.addEventListener("click", (e) => { e.stopPropagation(); enableOnly(node, i); });
            ordPill.appendChild(ordNum);

            const ordBtns = document.createElement("div");
            ordBtns.style.cssText = "display:flex;flex-direction:column;justify-content:center;width:22px;line-height:1";

            // 上边：右箭头 ▸（点击展开/收起详情）
            const expArrow = document.createElement("button");
            expArrow.textContent = opened ? "▾" : "▸";
            expArrow.title = opened ? "收起配置" : "展开配置";
            expArrow.style.cssText = "cursor:pointer;flex:1 1 50%;height:50%;border:none;border-bottom:1px solid " + (on ? "rgba(129,140,248,0.3)" : "rgba(148,163,184,0.18)") + ";background:transparent;color:" + (opened ? "#a5b4fc" : (on ? "#e0e7ff" : "#cbd5e1")) + ";font-size:13px;line-height:1;padding:0;width:100%;font-family:inherit;display:flex;align-items:center;justify-content:center";
            expArrow.addEventListener("click", (e) => { e.stopPropagation(); toggleOpen(); });
            ordBtns.appendChild(expArrow);

            // 下边：下箭头 ▾（点击下拉选数字调整排序）
            const sortWrap = document.createElement("div");
            sortWrap.title = n > 1 ? "调整顺序：选几，这一行就搬到第几位" : "仅 1 个功能槽";
            sortWrap.style.cssText = "position:relative;flex:1 1 50%;height:50%;display:flex;align-items:center;justify-content:center;width:100%";
            const sortIcon = document.createElement("span");
            sortIcon.textContent = "▾";
            sortIcon.style.cssText = "font-size:13px;line-height:1;pointer-events:none;color:" + (n <= 1 ? "rgba(148,163,184,0.28)" : (on ? "#e0e7ff" : "#cbd5e1"));
            sortWrap.appendChild(sortIcon);
            if (n > 1) {
                const sortSel = document.createElement("select");
                sortSel.title = "调整顺序：选几，这一行就搬到第几位";
                sortSel.style.cssText = "position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%;margin:0;padding:0";
                for (let k = 1; k <= n; k++) {
                    const op = document.createElement("option");
                    op.value = String(k);
                    op.textContent = String(k);
                    op.style.cssText = "color:#000;background:#fff";
                    if (k === i) op.selected = true;
                    sortSel.appendChild(op);
                }
                sortSel.addEventListener("click", (e) => e.stopPropagation());
                sortSel.addEventListener("change", (e) => {
                    e.stopPropagation();
                    const target = parseInt(sortSel.value, 10);
                    if (target && target !== i) reorderSlots(node, i, target);
                });
                sortWrap.appendChild(sortSel);
            }
            ordBtns.appendChild(sortWrap);

            ordPill.appendChild(ordBtns);
            row.appendChild(ordPill);

            // 功能名选择按钮（缩窄至约 38%，点击弹出大字深色下拉并支持直接删除模板）
            const cur = String(findWidget(node, `func_name_${i}`)?.value || "");
            const selBtn = document.createElement("button");
            selBtn.type = "button";
            selBtn.style.cssText = INP_CSS + ";flex:0 1 38%;min-width:105px;max-width:190px;height:24px;display:flex;align-items:center;justify-content:space-between;gap:4px;cursor:pointer;text-align:left;padding:0 7px";
            selBtn.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0">${cur || "(未命名)"}</span><span style="flex:0 0 auto;font-size:11px;opacity:.75">▾</span>`;
            selBtn.title = cur || "选择功能模板";
            selBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const opts = ["(未命名)"].concat(tpls).concat(cur && cur !== "(未命名)" && tpls.indexOf(cur) === -1 ? [cur] : []);
                const items = opts.map((o) => ({ value: o, label: o, deletable: o !== "(未命名)" && tpls.indexOf(o) !== -1 }));
                openDarkMenu(selBtn, items, cur || "(未命名)", {
                    onSelect: (v) => {
                        setVal(node, `func_name_${i}`, v);
                        if (tpls.indexOf(v) !== -1) applyTemplate(node, i, v);
                        else { renderPanel(node); updateHeight(node); }
                    },
                    onDelete: async (v) => { await deleteTemplate(node, v); },
                });
            });
            row.appendChild(selBtn);

            // 折叠态备注输入框（位于功能名右侧，直接读写 model_notes_${i}）
            const noteInp = document.createElement("input");
            noteInp.type = "text";
            noteInp.value = String(findWidget(node, `model_notes_${i}`)?.value || "");
            noteInp.placeholder = "(无备注，可直接输入)";
            noteInp.title = noteInp.value || "点击直接输入备注";
            noteInp.style.cssText = INP_CSS + ";flex:1 1 0;min-width:80px;height:24px;font-size:11px;color:#cbd5e1;background:rgba(15,17,24,0.55);border-color:rgba(148,163,184,0.18)";
            noteInp.addEventListener("click", (e) => e.stopPropagation());
            noteInp.addEventListener("input", () => {
                setVal(node, `model_notes_${i}`, noteInp.value);
                noteInp.title = noteInp.value || "点击直接输入备注";
                autoSaveSlot(node, i);
            });
            row.appendChild(noteInp);

            const sumText = slotSummaryText(i);
            const hasCfg = sumText !== "未配置";
            if (hasCfg) {
                const cfgTxt = document.createElement("span");
                cfgTxt.style.cssText = "flex:0 1 auto;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;padding:1px 6px;border-radius:4px;user-select:none;"
                    + "background:rgba(99,102,241,0.16);border:1px solid rgba(129,140,248,0.32);color:#c7d2fe";
                cfgTxt.textContent = sumText;
                cfgTxt.title = `已配置：${sumText}（点击展开/收起）`;
                row.appendChild(cfgTxt);
            }

            // 每槽独立删除按钮 ×（参考模型/LoRA 加载节点，点击直接删本槽，其余顺移）
            const rmSlotBtn = document.createElement("button");
            rmSlotBtn.textContent = "×";
            rmSlotBtn.title = "删除此功能槽";
            rmSlotBtn.style.cssText = "cursor:pointer;flex:0 0 auto;width:22px;height:20px;font-size:14px;padding:0;line-height:1;border-radius:4px;border:1px solid rgba(248,113,113,0.32);background:transparent;color:#94a3b8;font-family:inherit;transition:all .12s";
            rmSlotBtn.onmouseenter = () => { rmSlotBtn.style.background = "rgba(239,68,68,0.22)"; rmSlotBtn.style.color = "#fca5a5"; rmSlotBtn.style.borderColor = "#f87171"; };
            rmSlotBtn.onmouseleave = () => { rmSlotBtn.style.background = "transparent"; rmSlotBtn.style.color = "#94a3b8"; rmSlotBtn.style.borderColor = "rgba(248,113,113,0.32)"; };
            rmSlotBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                const curCnt = getCount(node);
                if (curCnt <= 1) { flash(node, "至少要保留 1 个功能槽。", true); return; }
                const wasOn = isOn(node, i);
                cancelAutoSaveSlot(node, i);
                for (let k = i; k < curCnt; k++) {
                    writeSlot(node, k, readSlot(node, k + 1));
                }
                openSet.delete(i);
                if (wasOn) enableOnly(node, Math.min(i, curCnt - 1));
                setCount(node, curCnt - 1);
                syncSlots(node);
            });
            row.appendChild(rmSlotBtn);
            if (modelMissing) {
                const badge = document.createElement("div");
                badge.textContent = on
                    ? "⚠ 模型文件已删除（此功能槽已启用，运行将报错 —— 请重选模型 / 改 None / 关闭此槽）"
                    : "⚠ 模型文件已删除（未启用，不影响当前运行）";
                badge.style.cssText = "font-size:10px;font-weight:600;padding:2px 6px;line-height:1.4;" +
                    (on ? "color:#ff6b6b;background:rgba(255,64,64,0.14)" : "color:#e0a000;background:rgba(224,160,0,0.12)");
                card.appendChild(badge);
            }
            card.appendChild(row);

            // --- 展开:配置框 ---
            if (opened) {
                const pad = document.createElement("div");
                pad.style.cssText = "padding:2px 6px 6px 6px;border-top:1px solid rgba(160,160,190,0.25)";

                // 功能名
                pad.appendChild(mkLabelRow("功能名", mkInput(
                    node,
                    String(findWidget(node, `func_name_${i}`)?.value || ""),
                    (v) => setVal(node, `func_name_${i}`, v),
                    () => {
                        renderPanel(node);
                        updateHeight(node);
                        // 用户手动改完功能名后,按新名字自动保存/覆盖
                        autoSaveSlot(node, i);
                    }
                )));

                // 功能提示词(V6:紧跟在功能名下面 —— 出图时 LoRA 触发词会自动
                // 拼在它的**前面**,所以这里只写功能本身要的画面描述)
                pad.appendChild(mkLabelRow("功能提示词", mkTextarea(
                    node, String(findWidget(node, `func_prompt_${i}`)?.value || ""), 3,
                    (v) => setVal(node, `func_prompt_${i}`, v),
                    () => autoSaveSlot(node, i)
                )));

                // 模型(先选分类,再选文件)
                pad.appendChild(mkLabelRow("模型", mkPicker(node, "model", `model_name_${i}`, (v) => {
                    setVal(node, `model_name_${i}`, v);
                    renderPanel(node);
                    autofillModelNote(node, i);
                    updateHeight(node);
                    autoSaveSlot(node, i);
                })));
                // 【V31】说明单独一行(不挤一行、不要滑块),可直接输入
                pad.appendChild(mkLabelRow("说明", mkInput(node,
                    String(findWidget(node, `model_notes_${i}`)?.value || ""),
                    (v) => { setVal(node, `model_notes_${i}`, v); autoSaveSlot(node, i); })));

                // 【V30】「模型备注」编辑框已删:直接在名字框旁边的说明框里改(外边那个),不重复。

                // LoRA 数量
                const lc = slotLoraCount(node, i);
                const cntRow = document.createElement("div");
                cntRow.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:4px";
                const cntLb = document.createElement("div");
                cntLb.textContent = "LoRA 数量";
                cntLb.style.cssText = "flex:0 0 52px;font-size:10px;opacity:.75;user-select:none";
                cntRow.appendChild(cntLb);
                for (let c = 0; c <= MAX_LORA; c++) {
                    const b = mkButton(String(c), c === lc, () => {
                        for (let j = c + 1; j <= MAX_LORA; j++) clearLoraSlot(node, i, j);  // 【V19】减掉的子槽一并清空
                        setLoraCount(node, i, c);
                        renderPanel(node);
                        updateHeight(node);
                        autoSaveSlot(node, i);
                    });
                    b.style.flex = "0 0 auto";
                    b.style.minWidth = "26px";
                    b.style.padding = "2px 0";
                    cntRow.appendChild(b);
                }
                pad.appendChild(cntRow);

                // LoRA 明细
                for (let j = 1; j <= lc; j++) {
                    const loraOn = !!findWidget(node, `enable_lora_${i}_${j}`)?.value;
                    const loraMissing = isSlotMissing(node, "lora_name", i, j);
                    const box = document.createElement("div");
                    let boxBorder, boxBg;
                    if (loraMissing && loraOn) { boxBorder = "1px dashed #ff4040"; boxBg = "rgba(255,64,64,0.10)"; }
                    else if (loraMissing && !loraOn) { boxBorder = "1px dashed #e0a000"; boxBg = "rgba(224,160,0,0.08)"; }
                    else { boxBorder = "1px dashed rgba(160,160,190,0.4)"; boxBg = "transparent"; }
                    box.style.cssText = "border:" + boxBorder + ";border-radius:5px;padding:4px 6px;margin-bottom:5px;background:" + boxBg;
                    const h = document.createElement("div");
                    h.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:10px;font-weight:700;opacity:.8;margin-bottom:3px;user-select:none";
                    const ht = document.createElement("span");
                    ht.textContent = `LoRA ${j}`;
                    h.appendChild(ht);
                    // LoRA 子项顺序:上移 / 下移(≥2 个 LoRA 时才显示)
                    if (lc >= 2) {
                        const ordBar = document.createElement("div");
                        ordBar.style.cssText = "display:flex;gap:3px";
                        if (j > 1) {
                            const up = mkButton("↑", false, () => reorderLoras(node, i, j, j - 1));
                            up.title = "把这个 LoRA 往前移一位";
                            up.style.cssText = "padding:0 4px;font-size:10px;line-height:16px;min-width:18px;height:18px";
                            ordBar.appendChild(up);
                        }
                        if (j < lc) {
                            const down = mkButton("↓", false, () => reorderLoras(node, i, j, j + 1));
                            down.title = "把这个 LoRA 往后移一位";
                            down.style.cssText = "padding:0 4px;font-size:10px;line-height:16px;min-width:18px;height:18px";
                            ordBar.appendChild(down);
                        }
                        h.appendChild(ordBar);
                    }
                    box.appendChild(h);
                    if (loraMissing) {
                        const lbl = document.createElement("div");
                        lbl.textContent = loraOn
                            ? "⚠ LoRA 文件已删除（此 LoRA 已启用，运行将报错 —— 请重选 / 关闭此 LoRA 开关）"
                            : "⚠ LoRA 文件已删除（未启用，不影响当前运行）";
                        lbl.style.cssText = "font-size:10px;font-weight:600;margin-bottom:3px;line-height:1.4;" +
                            (loraOn ? "color:#ff6b6b" : "color:#e0a000");
                        box.appendChild(lbl);
                    }

                    box.appendChild(mkLabelRow("名称", mkPicker(node, "lora", `lora_name_${i}_${j}`, (v) => {
                        setVal(node, `lora_name_${i}_${j}`, v);
                        renderPanel(node);
                        autofillLoraNote(node, i, j);
                        updateHeight(node);
                        autoSaveSlot(node, i);
                    })));
                    // 【V31】说明单独一行,可直接输入
                    box.appendChild(mkLabelRow("说明", mkInput(node,
                        String(findWidget(node, `manual_notes_${i}_${j}`)?.value || ""),
                        (v) => { setVal(node, `manual_notes_${i}_${j}`, v); autoSaveSlot(node, i); })));

                    // 权重 + 启用
                    const wr = document.createElement("div");
                    wr.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:4px";
                    const wl = document.createElement("div");
                    wl.textContent = "权重";
                    wl.style.cssText = "flex:0 0 52px;font-size:10px;opacity:.75;user-select:none";
                    wr.appendChild(wl);
                    const wInp = mkNumber(node, findWidget(node, `strength_model_${i}_${j}`)?.value ?? 1, "0.01",
                        (v) => {
                            const f = parseFloat(v);
                            setVal(node, `strength_model_${i}_${j}`, Number.isFinite(f) ? f : 1);
                        },
                        () => autoSaveSlot(node, i));
                    wInp.style.flex = "1 1 auto";
                    wr.appendChild(wInp);
                    const en = document.createElement("label");
                    en.style.cssText = "flex:0 0 auto;display:flex;align-items:center;gap:3px;font-size:10px;user-select:none";
                    const cb = document.createElement("input");
                    cb.type = "checkbox";
                    cb.checked = !!findWidget(node, `enable_lora_${i}_${j}`)?.value;
                    cb.addEventListener("change", () => {
                        setVal(node, `enable_lora_${i}_${j}`, cb.checked);
                        autoSaveSlot(node, i);
                    });
                    en.appendChild(cb);
                    en.appendChild(document.createTextNode("启用"));
                    stopKeys(cb);
                    wr.appendChild(en);
                    box.appendChild(wr);

                    box.appendChild(mkLabelRow("触发词", mkInput(
                        node, String(findWidget(node, `manual_trigger_${i}_${j}`)?.value || ""),
                        (v) => setVal(node, `manual_trigger_${i}_${j}`, v),
                        () => autoSaveSlot(node, i)
                    )));
                    // 【V30】「说明」编辑框已删:直接在名称框旁边的说明框里改(外边那个),不重复。
                    pad.appendChild(box);
                }

                // 模板区:复制并创建 / 存入工作流模板库
                // 【V13】落点从"本机全局库"改成"这份工作流里",所以按钮名也跟着改。
                // 【V17】原来这里还有第三行「要删的模板 ▾ + 删除模板」,已挪到**面板顶部**
                //        (「＋增加功能槽 / 删除末槽」下面)。删除是**整份工作流**级别的动作,
                //        每个槽都塞一份下拉纯属重复,而且 10 个槽就是 10 行,吵得很。
                const tplBar = document.createElement("div");
                tplBar.style.cssText = "display:flex;gap:6px;margin-top:2px;flex-wrap:wrap";
                // ① 复制并创建模板(排在最前,用户 2026-10-04 指定):
                //    把当前这个功能槽整个复制一份,追加成新槽,功能名改成「新建功能」。
                const cb = mkButton("复制并创建模板", true, () => duplicateSlotAsTemplate(node, i));
                cb.style.flex = "1 1 auto";
                cb.title = "把这个功能槽完整复制一份(模型/备注/功能提示词/每个 LoRA 全部照抄),\n"
                    + "追加成一个新功能槽,功能名改为「新建功能」,新槽默认不启用。\n"
                    + "用途:照着一个现成功能快速做变体,不用一格格手抄。";
                // ② 存入工作流模板库
                const sb = mkButton("存入工作流模板库", false, () => saveSlotAsTemplate(node, i));
                sb.style.flex = "1 1 auto";
                sb.title = "按「功能名」把这个功能槽的配置存进**这份工作流**的模板库。\n"
                    + "存完立刻能在上面的「功能名」下拉里选到;保存工作流后模板就跟着文件走。";
                tplBar.appendChild(cb); tplBar.appendChild(sb);
                pad.appendChild(tplBar);

                card.appendChild(pad);
            }
            root.appendChild(card);
        }

        // ===== ④ 功能模板的导入导出(只有路由节点要这一块)=====
        // 版式(V21):**一行五个按钮,分左右两半,中间留间隔**
        //   左:导入功能列表(本地文件 → 工作流) / 导出功能列表(工作流 → function_templates.json)
        //   右:功能列表 / 模型列表 / Lora列表(三个都是打开文件查看/编辑)
        ensureBundleSection(node, root);

        // ===== ⑤ 最底部:署名水印(和两个加载节点一致)=====
        root.appendChild(mkWatermark(node));
    }

    // 幂等挂载「导出 / 功能列表 / 模型列表 / Lora列表」那一行
    // (按钮本体在 h3_bundle.js 里,共用时只写一份;这里只有路由节点用)
    function ensureBundleSection(node, root) {
        if (!window.H3Bundle?.buildSection) return false;
        if (root.querySelector(".h3-bundle-sec")) return true;
        root.appendChild(window.H3Bundle.buildSection(node, {
            notify: (t, bad) => flash(node, t, bad),
            onChanged: () => { try { renderPanel(node); updateHeight(node); } catch (e) { /* 忽略 */ } },
            getSelectedTemplate: () => node.__h3SelectedTpl || "",
            onDeleteTemplate: () => {
                const nm = node.__h3SelectedTpl || "";
                if (!nm || nm.indexOf("暂无模板") !== -1) {
                    flash(node, "这份工作流里还没有模板可以删。", true);
                    return;
                }
                deleteTemplate(node, 0, nm);
            },
        }));
        return true;
    }

    // ---------- 初始化 ----------
    // ---------- 清理旧节点残留的输入口 ----------
    // V7 起路由节点**没有任何输入口**(不接 model、不接 clip)。
    // 但从旧工作流(带 model/clip 输入的老版本)里加载出来的老节点实例,
    // ComfyUI 会把存档中的输入槽原样恢复,界面上就仍显示 model/clip。
    // 这里主动摘掉,老节点也能自动变成新版样子(不用删掉节点重建)。
    function pruneStaleInputs(node) {
        try {
            if (!node || !Array.isArray(node.inputs) || !node.inputs.length) return;
            const stale = ["model", "clip"];
            for (let i = node.inputs.length - 1; i >= 0; i--) {
                const inp = node.inputs[i];
                const nm = String((inp && inp.name) || "").toLowerCase();
                if (stale.indexOf(nm) === -1) continue;
                if (typeof node.removeInput === "function") {
                    try { node.removeInput(i); continue; } catch (e) { /* 落到下面 */ }
                }
                node.inputs.splice(i, 1);
            }
        } catch (e) { /* 忽略 */ }
    }

    // 服务端当前定义的输出数量(新版本 = 3:模型控制 / LoRA控制 / 提示词)。
    // 老节点可能还多挂着已废弃的第 4 个输出「任务信息」,它会让连线指向
    // 不存在的槽位 —— 这正是下游节点校验时报 "tuple index out of range" 的原因。
    // 这里把多余输出(连同其连线)裁掉,老节点自动对齐新版本。
    let EXPECT_OUT = 0;
    function pruneStaleOutputs(node) {
        try {
            if (!node || !Array.isArray(node.outputs) || EXPECT_OUT <= 0) return;
            let guard = 0;
            while (node.outputs.length > EXPECT_OUT && guard++ < 16) {
                const last = node.outputs.length - 1;
                if (typeof node.removeOutput === "function") {
                    try { node.removeOutput(last); continue; } catch (e) { /* 落到下面 */ }
                }
                node.outputs.splice(last, 1);
            }
        } catch (e) { /* 忽略 */ }
    }

    function ensureReady(node) {
        if (node.__h3Ready) return;
        node.__h3Ready = true;
        registerNode(node);
        bindTemplateSync(node);
        if (!node.color) {
            node.color = "#3b4371";
            node.bgcolor = undefined;
        }
        try {
            buildPanel(node);
            syncSlots(node);
            setTimeout(() => updateHeight(node), 60);
        } catch (e) {
            console.warn("[H3 路由] 初始化失败", e);
        }
        // 初始化时:这份工作流还没配置包的话,自动把本机的模板库导一份进去。
        // (只写 graph.extra 不碰本机文件;导完所有路由节点的下拉一起更新)
        autoFillBundle(node);
        // 拉一次后端水印(拿到后自动重绘面板底部)
        try { fetchWatermark(node); } catch (e) { /* 忽略 */ }
    }

    // 模板库变了(存入/删除/导入/导出/自动补灌)→ **所有**路由节点重绘。
    // 【V13 的关键】下拉现在直接读工作流,所以只要重绘一次就自动是最新的,
    // 不需要任何"刷新模板列表"按钮,也不会出现删了还残留 / 新增了选不到。
    function bindTemplateSync(node) {
        if (node.__h3TplSyncBound) return;
        node.__h3TplSyncBound = true;
        const onEvt = () => {
            try { renderPanel(node); updateHeight(node); } catch (e) { /* 忽略 */ }
        };
        window.addEventListener("h3-templates-changed", onEvt);
        // 工作流被换掉/载入 → 也要跟着刷新
        window.addEventListener("h3-bundle-changed", onEvt);
    }

    // 节点登记表(不依赖单一 graph 实例)
    const REGISTRY = new WeakSet();
    const extraRegistry = [];
    function registerNode(node) {
        try {
            REGISTRY.add(node);
            if (extraRegistry.indexOf(node) === -1) extraRegistry.push(node);
        } catch (e) { /* 忽略 */ }
    }
    function graphNodes() {
        const list = [];
        const push = (a) => { if (Array.isArray(a)) for (const n of a) if (n && !list.includes(n)) list.push(n); };
        for (const n of extraRegistry) push([n]);
        for (const g of [app?.graph, app?.canvas?.graph]) { push(g?.nodes); push(g?._nodes); }
        return list;
    }
    function tick() {
        try {
            for (const n of graphNodes()) if (n?.type === NODE_TYPE || REGISTRY.has(n)) {
                if (n.__h3Ready) { try { pruneStaleInputs(n); pruneStaleOutputs(n); syncPanel(n); } catch (e) { /* 忽略 */ } }
                // 【V19】脏槽自愈:槽数没变过就跳过,几乎零开销。
                // 已经坏掉的老工作流,打开就自动把超出的槽清干净,提交不再报 value not in list。
                if (n.__h3Ready) {
                    try {
                        const c = getCount(n);
                        if (n.__h3SanCnt !== c) {
                            n.__h3SanCnt = c;
                            for (let i = c + 1; i <= MAX_FUNCS; i++) clearSlotData(n, i);
                        }
                    } catch (e) { /* 忽略 */ }
                }
                // h3_bundle.js 可能比本文件晚加载 → 这里补挂一次。
                // 本地库那行按钮是 renderPanel 每次新建的,所以补挂时不能只挂空壳,
                // 直接重画整个面板最稳(renderPanel 里会重新建好本地库按钮再一起挂上去)。
                if (n.__h3Ready && n.__h3PanelRoot && !n.__h3PanelRoot.querySelector(".h3-bundle-sec")) {
                    if (window.H3Bundle?.buildSection) {
                        try { renderPanel(n); updateHeight(n); } catch (e) { /* 忽略 */ }
                    }
                }
            }
        } catch (e) { /* 忽略 */ }
    }
    try { setInterval(tick, 500); } catch (e) { /* 忽略 */ }

    // ---------- 旧工作流迁移 ----------
    // 老档的控件值是**按位置**存进 widgets_values 的,所以每一版「每槽几个 LoRA」
    // 都对应一套不同的位置布局。改了 MAX_FUNCS / MAX_LORA 之后,老档按位置灌进来
    // 的值会整体错位 —— 必须按**控件名**重新映射一次,再把手动加出来的新位置复位。
    //
    // 关键:下面这些历史版式里的槽数 / LoRA 数一律**写死成当年的值**,
    // 绝不能用当前的 MAX_FUNCS / MAX_LORA 去拼 —— 否则一改上限,长度就再也对不上老档。

    const TPL_NAMES = ["func_tpl_name", "func_tpl_model", "func_tpl_notes",
                       "func_tpl_prompt", "func_tpl_loras", TPL_STORE];

    // V4 起的槽内布局:5 个基础控件 + N 个 LoRA × 5 个字段 + func_prompt
    function slotLayoutV4(nFuncs, nLoras) {
        const a = [];
        for (let i = 1; i <= nFuncs; i++) {
            a.push(`func_on_${i}`, `func_name_${i}`, `model_name_${i}`, `model_notes_${i}`, `func_lora_count_${i}`);
            for (let j = 1; j <= nLoras; j++) {
                a.push(`lora_name_${i}_${j}`, `strength_model_${i}_${j}`, `enable_lora_${i}_${j}`,
                       `manual_trigger_${i}_${j}`, `manual_notes_${i}_${j}`);
            }
            a.push(`func_prompt_${i}`);
        }
        return a.concat(TPL_NAMES);
    }

    // V3 的槽内布局:func_prompt 在 func_lora_count **之前**;总量里还多 3 个全局控件
    function slotLayoutV3(nFuncs, nLoras) {
        const a = ["task", "new_task_name", "func_count"];
        for (let i = 1; i <= nFuncs; i++) {
            a.push(`func_on_${i}`, `func_name_${i}`, `model_name_${i}`, `model_notes_${i}`,
                   `func_prompt_${i}`, `func_lora_count_${i}`);
            for (let j = 1; j <= nLoras; j++) {
                a.push(`lora_name_${i}_${j}`, `strength_model_${i}_${j}`, `enable_lora_${i}_${j}`,
                       `manual_trigger_${i}_${j}`, `manual_notes_${i}_${j}`);
            }
        }
        return a.concat(TPL_NAMES);
    }

    // 长度 → 版式。每一版「每槽几个 LoRA」都对应一套位置布局,
    // 不做按名映射的话,老档按位置灌进新版式会整体错位。
    const LEGACY_LEN = {
        // 当前版式(316)也登记在表里:onConfigure 一律按控件名强写一遍,
        // 比"原生按位置灌值"更稳(combo 候选瘦身后尤其需要这道保底)。
        316: { names: slotLayoutV4(10, 5), nFuncs: 10, nLoras: 5 },   // V32,**当前版式**
        // V26/V27 的 626(20 槽 × 5 LoRA)已退役,但手里还有这种工作流:
        // 按控件名搬进前 10 个功能槽,每槽 5 个 LoRA 现在能全部保留。
        626: { names: slotLayoutV4(20, 5), nFuncs: 20, nLoras: 5 },   // V26/V27,已退役
        426: { names: slotLayoutV4(20, 3), nFuncs: 20, nLoras: 3 },   // V22~V24,已退役
        246: { names: slotLayoutV4(10, 3), nFuncs: 10, nLoras: 3 },   // V5/V6(尾巴 30 个 CLIP 忽略)
        216: { names: slotLayoutV4(10, 3), nFuncs: 10, nLoras: 3 },   // V7~V31,上一版版式
        219: { names: slotLayoutV3(10, 3), nFuncs: 10, nLoras: 3, v3: true },  // V3
    };
    const V1_LEN = 66;                // V1:5 + 6×10 + 1(每个 LoRA 6 个字段),由 migrateV1 逐字段搬

    // 按控件名把老档的值灌回去,再把**新版本多出来的位置**复位 ——
    // 否则那些位置会沾到原生按位置灌值时串进来的别槽脏数据。
    function applyLegacyLayout(node, vals, lay) {
        const names = lay.names;
        for (let k = 0; k < names.length && k < vals.length; k++) {
            setVal(node, names[k], vals[k]);
        }
        // 老档里没有、当前版式多出来的 LoRA 位置 → 复位成默认
        // (例如 216 版式只有 3 个,现在多出第 4/5 个,不复位会沾到串位的脏数据)
        for (let i = 1; i <= MAX_FUNCS; i++) {
            for (let j = lay.nLoras + 1; j <= MAX_LORA; j++) {
                setVal(node, `lora_name_${i}_${j}`, "None");
                setVal(node, `strength_model_${i}_${j}`, 1);
                setVal(node, `enable_lora_${i}_${j}`, true);
                setVal(node, `manual_trigger_${i}_${j}`, "");
                setVal(node, `manual_notes_${i}_${j}`, "");
            }
        }
        // 老档的 func_lora_count 可能比当前上限大 → 必须夹紧,
        // 否则面板会以为槽里还有不存在的 LoRA 而画出空行。
        for (let i = 1; i <= MAX_FUNCS; i++) {
            const w = findWidget(node, `func_lora_count_${i}`);
            if (w && Number(w.value) > MAX_LORA) w.value = MAX_LORA;
        }
        // 老档没有的槽(10 槽 → 20 槽)→ 复位成默认
        for (let i = lay.nFuncs + 1; i <= MAX_FUNCS; i++) resetSlot(node, i);
        // V3 的槽数存在 func_count 控件里(V4 起改存 properties),要显式搬过来
        if (lay.v3) {
            const fc = parseInt(vals[2], 10);
            setCount(node, Number.isFinite(fc) ? Math.max(1, Math.min(MAX_FUNCS, fc)) : 1);
        }
        syncCount(node);
        syncSlots(node);
        return true;
    }

    // V1: [task,new_task_name,model_name,model_notes,lora_count,(order,name,strength,enable,trigger,notes)*10,task_prompt]
    function migrateV1(node, vals) {
        if (!Array.isArray(vals) || vals.length < 6) return false;
        const cnt = Math.max(1, Math.min(10, parseInt(vals[4], 10) || 1));
        setCount(node, 1);
        setVal(node, "func_on_1", true);
        setVal(node, "func_name_1", "默认功能");
        setVal(node, "model_name_1", vals[2] === "None" ? "None" : vals[2]);
        setVal(node, "model_notes_1", vals[3] || "");
        setVal(node, "func_prompt_1", vals[65] || "");   // V1 的 task_prompt 在固定末位
        const lcnt = Math.min(MAX_LORA, cnt);
        setLoraCount(node, 1, lcnt);
        for (let j = 1; j <= MAX_LORA; j++) {
            if (j <= lcnt) {
                const off = 5 + 6 * (j - 1);
                setVal(node, `lora_name_1_${j}`, vals[off + 1] === "None" ? "None" : vals[off + 1]);
                setVal(node, `strength_model_1_${j}`, parseFloat(vals[off + 2]) || 1);
                setVal(node, `enable_lora_1_${j}`, vals[off + 3] !== false);
                setVal(node, `manual_trigger_1_${j}`, vals[off + 4] || "");
                setVal(node, `manual_notes_1_${j}`, vals[off + 5] || "");
            } else {
                // 五个字段全都显式写一遍 —— 只写三个的话,strength/enable 会留下
                // 原生按位置灌值时串进来的脏数据。改 MAX_LORA 后这段更要紧。
                setVal(node, `lora_name_1_${j}`, "None");
                setVal(node, `strength_model_1_${j}`, 1);
                setVal(node, `enable_lora_1_${j}`, true);
                setVal(node, `manual_trigger_1_${j}`, "");
                setVal(node, `manual_notes_1_${j}`, "");
            }
        }
        // 旧数组比当前版式短,原生按位置灌值时 2~N 号槽会被塞进脏数据,这里清回默认
        for (let i = 2; i <= MAX_FUNCS; i++) resetSlot(node, i);
        resetTemplates(node);
        return true;
    }
    function resetSlot(node, i) {
        setVal(node, `func_on_${i}`, false);
        setVal(node, `func_name_${i}`, `功能${i}`);
        setVal(node, `model_name_${i}`, "None");
        setVal(node, `model_notes_${i}`, "");
        setVal(node, `func_prompt_${i}`, "");
        setLoraCount(node, i, 0);
        for (let j = 1; j <= MAX_LORA; j++) {
            setVal(node, `lora_name_${i}_${j}`, "None");
            setVal(node, `strength_model_${i}_${j}`, 1);
            setVal(node, `enable_lora_${i}_${j}`, true);
            setVal(node, `manual_trigger_${i}_${j}`, "");
            setVal(node, `manual_notes_${i}_${j}`, "");
        }
    }

    function resetTemplates(node) {
        setVal(node, "func_tpl_name", "");
        setVal(node, "func_tpl_model", "None");
        setVal(node, "func_tpl_notes", "");
        setVal(node, "func_tpl_prompt", "");
        setVal(node, "func_tpl_loras", "");
        setVal(node, TPL_STORE, "");
    }

    // (V3 的映射已并入 applyLegacyLayout —— 版式表 LEGACY_LEN 里的 219 那一项)

    // ---------- 注册 ----------
    app.registerExtension({
        name: "h3-smart-router",
        async beforeRegisterNodeDef(nodeType, nodeData) {
            if (nodeData?.name !== NODE_TYPE) return;

            // 记下服务端当前定义的输出数量(新版本 = 3),用来裁掉老节点多余的第 4 个输出
            EXPECT_OUT = Array.isArray(nodeData?.output) ? nodeData.output.length : 0;

            chain(nodeType.prototype, "onNodeCreated", function () {
                pruneStaleInputs(this);
                pruneStaleOutputs(this);
                ensureReady(this);
            });

            // 水印:只有这个节点被选中时才显示,点节点以外任何地方就消失
            chain(nodeType.prototype, "onSelected", function () { showWatermark(this, true); });
            chain(nodeType.prototype, "onDeselected", function () { showWatermark(this, false); });

            // 节点被删除时收掉选择器:弹层/遮罩挂在 document.body 上,
            // 不收的话会残留一层透明遮罩,挡住整个界面点不动。
            chain(nodeType.prototype, "onRemoved", function () {
                try { closePicker(this); } catch (e) { /* 忽略 */ }
            });

            // 原生控件的值被外部改时也刷新一下面板(比如脚本/其它扩展改值)
            const origOWC = nodeType.prototype.onWidgetChanged;
            nodeType.prototype.onWidgetChanged = function () {
                let r;
                if (typeof origOWC === "function") {
                    try { r = origOWC.apply(this, arguments); } catch (e) { /* 忽略 */ }
                }
                const node = this;
                const a0 = arguments[0];
                const wname = (typeof a0 === "string") ? a0 : (a0 && a0.name) ? a0.name : null;
                if (wname) {
                    let m = /^func_on_(\d+)$/.exec(wname);
                    if (m) { enableOnly(node, parseInt(m[1], 10)); return r; }
                    m = /^model_name_(\d+)$/.exec(wname);
                    if (m) { renderPanel(node); updateHeight(node); return r; }
                }
                return r;
            };

            // 工作流恢复:先让原生逻辑灌值,再按控件名做旧格式迁移(覆盖脏值)
            const origOC = nodeType.prototype.onConfigure;
            nodeType.prototype.onConfigure = function (data) {
                const node = this;
                const vals = Array.isArray(data?.widgets_values) ? data.widgets_values.slice() : null;
                let r;
                if (typeof origOC === "function") {
                    try { r = origOC.call(this, data); } catch (e) { console.warn("[H3 路由] onConfigure 异常", e); }
                }
                try {
                    ensureReady(node);
                    node.__h3Open = node.__h3Open || new Set();
                    node.__h3SlotKey = node.__h3SlotKey || {};   // 【V33】槽 ↔ 模板绑定
                    // 老档按**长度**认版式,再按控件名重新映射(见上面的 LEGACY_LEN)。
                    // 【V32】当前版式 316(10 槽 × 31 + 6)也登记在 LEGACY_LEN 里,
                    // 所以新存的工作流同样走 applyLegacyLayout —— 它按控件名逐个强写,
                    // 比"原生按位置灌值"更稳(combo 候选瘦身后尤其需要这一道保底)。
                    // 只有长度完全不认识的存档才落到 else,走原生那套。
                    if (vals && vals.length === V1_LEN) {
                        migrateV1(node, vals);
                    } else if (vals && LEGACY_LEN[vals.length]) {
                        applyLegacyLayout(node, vals, LEGACY_LEN[vals.length]);
                    } else {
                        syncCount(node);
                        syncSlots(node);
                    }
                } catch (e) { console.warn("[H3 路由] 恢复失败", e); }
                setTimeout(() => updateHeight(node), 80);
                // 老工作流里的路由节点可能带着已废弃的 model/clip 输入槽和多出的第 4 个输出,加载后摘掉
                pruneStaleInputs(node);
                pruneStaleOutputs(node);
                setTimeout(() => { pruneStaleInputs(node); pruneStaleOutputs(node); }, 150);
                return r;
            };
        },
    });

    console.log("[H3 智能模板节点] 路由面板前端已加载(V34 · 改名=旧配置从工作流库/本机功能列表/老档三处彻底清除,只留新的一条 · 收起配置框即提交 · 不新增功能槽 · 每槽 LoRA 上限 5(0~5 共 6 档) · 控件 316 · 老档 216/426/246/626 按控件名迁移不丢配置 · 名字/说明分两行(无滑块) · 点名字框直接选文件 · 说明可直接输入 · V28 候选瘦身)");
})();
