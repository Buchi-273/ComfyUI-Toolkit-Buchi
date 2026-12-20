// missing_nodes.js —— 当前工作流：缺失节点检测与本地可替代节点匹配/一键替换
import { el, div, btn, toast } from "../ui-kit.js?v=20261212";

function tokenize(str) {
  if (!str) return [];
  return String(str)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-\/\\().:]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !["node", "comfy", "comfyui", "custom", "the", "and", "for"].includes(t));
}

function normType(t) {
  if (!t) return "*";
  if (Array.isArray(t)) return "COMBO";
  return String(t).toUpperCase().trim() || "*";
}

function typeCompat(need, have, allowWildcard = true) {
  const n = normType(need);
  const h = normType(have);
  if (n === "*" || h === "*") return allowWildcard;
  if (n === h) return true;
  if ((n === "INT" || n === "FLOAT") && (h === "INT" || h === "FLOAT" || h === "NUMBER")) return true;
  return false;
}

function guessNodeFuncZh(typeName, category = "", desc = "") {
  if (desc && String(desc).trim()) {
    const clean = String(desc).replace(/\s+/g, " ").trim();
    return clean.length > 68 ? clean.slice(0, 68) + "…" : clean;
  }
  const s = `${typeName} ${category}`.toLowerCase();
  if (/inpaint|anypaint|paint/.test(s)) {
    if (/encode/.test(s)) return "重绘/局部编辑条件编码（文本+图像+遮罩 → Conditioning/Latent）";
    if (/patch|model/.test(s)) return "重绘/编辑模型补丁（修改模型推理行为）";
    if (/prepare|prep/.test(s)) return "重绘/局部编辑预处理（准备图像与遮罩）";
    return "图像重绘/局部编辑相关节点";
  }
  if (/encode|clip/.test(s)) return "提示词/图像条件编码（输出 Conditioning）";
  if (/ksampler|sampler/.test(s)) return "采样器（潜空间去噪生成）";
  if (/lora/.test(s)) return "LoRA 加载/权重应用";
  if (/vae.*decode|decode/.test(s)) return "VAE 解码（Latent → 图像）";
  if (/vae.*encode/.test(s)) return "VAE 编码（图像 → Latent）";
  if (/mask|crop/.test(s)) return "遮罩处理 / 区域裁剪";
  if (/upscale|resize|scale/.test(s)) return "图像缩放 / 超分放大";
  if (/patch|model/.test(s)) return "模型补丁 / 权重调整";
  if (/video|frame/.test(s)) return "视频帧处理 / 视频生成";
  if (/loop/.test(s)) return "工作流循环控制节点";
  return category ? `分类：${category}` : "自定义功能节点";
}

export class MissingNodesView {
  constructor(panel) {
    this.panel = panel;
    this.el = div("buchi-bf-view");
    this.el.style.cssText = "padding:10px 12px;";
    this._objectInfo = null;
    this._missing = [];
    this._scanning = false;
    this._searchOverrides = {}; // nodeId -> 手动搜索关键词
    this._pluginOrigins = {};   // nodeType -> { plugin, repo }
    this._undoGraphJson = null; // 最近一次替换前的完整画布快照（用于一键撤销）
    this._render();
  }

  onEnter() {
    this.scan();
  }

  _getGraph() {
    return this.panel?.app?.graph || window.app?.graph || null;
  }

  _getApp() {
    return this.panel?.app || window.app || null;
  }

  async _ensureObjectInfo(force = false) {
    if (this._objectInfo && !force) return this._objectInfo;
    const res = await fetch("/object_info");
    if (!res.ok) throw new Error("获取本地节点列表失败: HTTP " + res.status);
    this._objectInfo = await res.json();
    return this._objectInfo;
  }

  _isNodeMissing(node, objInfo) {
    if (!node) return false;
    const lg = window.LiteGraph;
    const reg = lg?.registered_node_types || {};
    const t = node.type;
    if (!t) return false;
    // 跳过 ComfyUI 内置前端纯虚拟节点（Note / Reroute / PrimitiveNode / MarkdownNote 等）
    if (["Note", "MarkdownNote", "Reroute", "PrimitiveNode"].includes(t)) return false;
    if (node.flags?.missing || node.isMissing) return true;
    if (t === "MissingNodeType" || node.constructor?.name === "MissingNode") return true;
    if (!reg[t] && (!objInfo || !objInfo[t])) return true;
    return false;
  }

  _extractConnectedPorts(node, graph) {
    const links = graph.links || {};
    const inPorts = [];
    for (let i = 0; i < (node.inputs || []).length; i++) {
      const inp = node.inputs[i];
      if (!inp || inp.link == null) continue;
      let t = normType(inp.type);
      const lk = links[inp.link];
      if (t === "*" && lk) {
        const src = graph.getNodeById(lk.origin_id);
        const srcOut = src?.outputs?.[lk.origin_slot];
        if (srcOut?.type) t = normType(srcOut.type);
      }
      inPorts.push({ slot: i, name: inp.name || `in_${i}`, type: t, linkId: inp.link });
    }

    const outPorts = [];
    for (let i = 0; i < (node.outputs || []).length; i++) {
      const out = node.outputs[i];
      if (!out || !Array.isArray(out.links) || !out.links.length) continue;
      let t = normType(out.type);
      if (t === "*") {
        const lk = links[out.links[0]];
        if (lk) {
          const dst = graph.getNodeById(lk.target_id);
          const dstIn = dst?.inputs?.[lk.target_slot];
          if (dstIn?.type) t = normType(dstIn.type);
        }
      }
      outPorts.push({ slot: i, name: out.name || `out_${i}`, type: t, linkIds: [...out.links] });
    }
    return { inPorts, outPorts };
  }

  _parseCandidateInfo(typeName, def) {
    const inTypes = [];
    const req = def?.input?.required || {};
    const opt = def?.input?.optional || {};
    for (const [k, v] of [...Object.entries(req), ...Object.entries(opt)]) {
      const raw = Array.isArray(v) ? v[0] : v;
      inTypes.push({ name: k, type: normType(raw) });
    }
    const outArr = Array.isArray(def?.output) ? def.output : [];
    const outNames = Array.isArray(def?.output_name) ? def.output_name : [];
    const outTypes = outArr.map((t, idx) => ({ name: outNames[idx] || String(t), type: normType(t) }));
    return {
      type: typeName,
      displayName: def?.display_name || typeName,
      category: def?.category || "",
      description: def?.description || "",
      plugin: def?.python_module ? String(def.python_module).replace(/^custom_nodes\./, "").split(".")[0] : "",
      inTypes,
      outTypes,
    };
  }

  _matchCandidates(missingItem, objInfo, manualQuery = "") {
    const { type, title, inPorts, outPorts } = missingItem;
    const missTokens = new Set([...tokenize(type), ...tokenize(title)]);
    const missLower = String(type || "").toLowerCase();
    const qLower = manualQuery.trim().toLowerCase();
    const results = [];

    for (const [candType, def] of Object.entries(objInfo)) {
      if (!def || candType === type) continue;
      const cand = this._parseCandidateInfo(candType, def);

      if (qLower) {
        const hay = `${cand.type} ${cand.displayName} ${cand.category}`.toLowerCase();
        if (!hay.includes(qLower)) continue;
      }

      // 1. 输入端口覆盖匹配（自动推荐时禁止用通配符 * 蒙混过关）
      const allowWild = !!qLower;
      const usedIn = new Set();
      let inMatched = 0;
      for (const p of inPorts) {
        let idx = cand.inTypes.findIndex((c, i) => !usedIn.has(i) && c.name.toLowerCase() === p.name.toLowerCase() && typeCompat(p.type, c.type, allowWild));
        if (idx < 0) idx = cand.inTypes.findIndex((c, i) => !usedIn.has(i) && typeCompat(p.type, c.type, allowWild));
        if (idx >= 0) {
          usedIn.add(idx);
          inMatched++;
        }
      }

      // 2. 输出端口覆盖匹配
      const usedOut = new Set();
      let outMatched = 0;
      for (const p of outPorts) {
        let idx = cand.outTypes.findIndex((c, i) => !usedOut.has(i) && c.name.toLowerCase() === p.name.toLowerCase() && typeCompat(p.type, c.type, allowWild));
        if (idx < 0) idx = cand.outTypes.findIndex((c, i) => !usedOut.has(i) && typeCompat(p.type, c.type, allowWild));
        if (idx >= 0) {
          usedOut.add(idx);
          outMatched++;
        }
      }

      const totalPorts = inPorts.length + outPorts.length;
      const matchedPorts = inMatched + outMatched;
      const fullCompat = totalPorts > 0 ? matchedPorts === totalPorts : false;
      const portRatio = totalPorts > 0 ? matchedPorts / totalPorts : 0;

      // 3. 名称/分类语义相似度
      const candTokens = new Set([...tokenize(cand.type), ...tokenize(cand.displayName), ...tokenize(cand.category)]);
      let tokenHits = 0;
      for (const tk of missTokens) {
        if (candTokens.has(tk)) tokenHits++;
      }
      const nameRatio = missTokens.size > 0 ? tokenHits / missTokens.size : 0;
      const subBonus =
        cand.type.toLowerCase().includes(missLower) ||
        missLower.includes(cand.type.toLowerCase()) ||
        (cand.displayName.toLowerCase().includes(missLower) && missLower.length >= 4)
          ? 0.35
          : 0;

      // 无手动搜索时：必须有语义相似（禁止仅因端口碰巧一致就乱推 While Loop 等无关节点）
      if (!qLower) {
        if (tokenHits === 0 && subBonus === 0) continue;
        if (totalPorts > 0 && portRatio < 0.5) continue;
        if (/loop/i.test(cand.category || cand.type) && !/loop/i.test(type)) continue;
      }

      const safeAuto = fullCompat && (nameRatio >= 0.34 || subBonus > 0);
      const score = (safeAuto ? 120 : 0) + nameRatio * 60 + subBonus * 45 + portRatio * 40;
      results.push({
        ...cand,
        inMatched,
        inTotal: inPorts.length,
        outMatched,
        outTotal: outPorts.length,
        fullCompat,
        safeAuto,
        score,
      });
    }

    results.sort((a, b) => b.score - a.score || a.type.localeCompare(b.type));
    return results.slice(0, qLower ? 15 : 5);
  }

  async scan(forceObjInfo = false) {
    if (this._scanning) return;
    this._scanning = true;
    this._render();
    try {
      const graph = this._getGraph();
      if (!graph) {
        this._missing = [];
        return;
      }
      const objInfo = await this._ensureObjectInfo(forceObjInfo);
      const nodes = graph._nodes || graph.nodes || [];
      const found = [];
      for (const n of nodes) {
        if (!this._isNodeMissing(n, objInfo)) continue;
        const { inPorts, outPorts } = this._extractConnectedPorts(n, graph);
        const item = {
          nodeId: n.id,
          type: n.type || "Unknown",
          title: n.title || n.type || "未命名节点",
          inPorts,
          outPorts,
          candidates: [],
        };
        item.candidates = this._matchCandidates(item, objInfo, this._searchOverrides[n.id] || "");
        found.push(item);
      }
      this._missing = found;
      // 静默反查缺失节点原属插件（利用本地 ComfyUI-Manager 缓存）
      const missingTypes = [...new Set(found.map((x) => x.type).filter(Boolean))];
      if (missingTypes.length) {
        try {
          const lr = await fetch("/buchi_mgr/plugins/lookup_nodes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ nodes: missingTypes }),
          });
          if (lr.ok) {
            const ld = await lr.json();
            if (ld && ld.ok && ld.found) this._pluginOrigins = { ...this._pluginOrigins, ...ld.found };
          }
        } catch (_) {}
      }
    } catch (err) {
      toast("检测缺失节点失败：" + err.message, "error");
    } finally {
      this._scanning = false;
      this._render();
    }
  }

  _focusNode(nodeId) {
    const app = this._getApp();
    const graph = this._getGraph();
    if (!app || !graph) return;
    const node = graph.getNodeById(nodeId);
    if (!node) return toast("画布中已找不到该节点", "error");
    if (app.canvas?.centerOnNode) app.canvas.centerOnNode(node);
    if (app.canvas?.selectNode) app.canvas.selectNode(node, false);
    graph.setDirtyCanvas(true, true);
  }

  _saveUndoSnapshot(graph) {
    try {
      if (graph && typeof graph.serialize === "function") {
        this._undoGraphJson = JSON.stringify(graph.serialize());
      }
    } catch (_) {}
  }

  _undoLastReplace() {
    const graph = this._getGraph();
    if (!graph || !this._undoGraphJson) return;
    try {
      const data = JSON.parse(this._undoGraphJson);
      graph.configure(data);
      graph.setDirtyCanvas(true, true);
      this._undoGraphJson = null;
      toast("已撤销上次替换，恢复原节点与连线");
      this.scan(false);
    } catch (err) {
      toast("撤销失败：" + err.message, "error");
    }
  }

  _replaceAllCompatible() {
    const graph = this._getGraph();
    if (!graph) return;
    const targets = this._missing.filter((it) => it.candidates?.[0]?.safeAuto);
    if (!targets.length) return toast("当前没有「功能相近且端口兼容」的可一键替代节点", "error");
    this._saveUndoSnapshot(graph);
    let okCount = 0;
    for (const it of targets) {
      if (this._replaceNodeCore(graph, it, it.candidates[0].type)) okCount++;
    }
    graph.setDirtyCanvas(true, true);
    toast(`已批量替换 ${okCount}/${targets.length} 个缺失节点（可点「撤销」回退）`);
    this.scan(false);
  }

  _replaceNode(item, candType) {
    const graph = this._getGraph();
    if (!graph) return toast("画布未就绪", "error");
    this._saveUndoSnapshot(graph);
    const res = this._replaceNodeCore(graph, item, candType);
    if (!res) return;
    graph.setDirtyCanvas(true, true);
    toast(`已替换为 ${candType}（自动重连 ${res.okLinks}/${res.totalLinks} 条连线）`);
    this.scan(false);
  }

  _replaceNodeCore(graph, item, candType) {
    const lg = window.LiteGraph;
    if (!graph || !lg) return null;
    const oldNode = graph.getNodeById(item.nodeId);
    if (!oldNode) return null;

    const newNode = lg.createNode(candType);
    if (!newNode) {
      toast(`无法创建替代节点：${candType}`, "error");
      return null;
    }

    // 放到原位置
    newNode.pos = [oldNode.pos[0], oldNode.pos[1]];
    graph.add(newNode);

    const links = graph.links || {};
    let totalLinks = 0;
    let okLinks = 0;

    // 1. 迁移输入连线
    const usedNewIn = new Set();
    for (const p of item.inPorts) {
      totalLinks++;
      const lk = links[p.linkId];
      if (!lk) continue;
      const srcNode = graph.getNodeById(lk.origin_id);
      if (!srcNode) continue;
      const newInputs = newNode.inputs || [];
      let targetIdx = newInputs.findIndex((ni, i) => !usedNewIn.has(i) && (ni.name || "").toLowerCase() === p.name.toLowerCase() && typeCompat(p.type, ni.type));
      if (targetIdx < 0) targetIdx = newInputs.findIndex((ni, i) => !usedNewIn.has(i) && typeCompat(p.type, ni.type));
      if (targetIdx >= 0) {
        usedNewIn.add(targetIdx);
        srcNode.connect(lk.origin_slot, newNode, targetIdx);
        okLinks++;
      }
    }

    // 2. 迁移输出连线
    const usedNewOut = new Set();
    for (const p of item.outPorts) {
      const newOutputs = newNode.outputs || [];
      let targetIdx = newOutputs.findIndex((no, i) => !usedNewOut.has(i) && (no.name || "").toLowerCase() === p.name.toLowerCase() && typeCompat(p.type, no.type));
      if (targetIdx < 0) targetIdx = newOutputs.findIndex((no, i) => !usedNewOut.has(i) && typeCompat(p.type, no.type));
      for (const lid of p.linkIds) {
        totalLinks++;
        const lk = links[lid];
        if (!lk || targetIdx < 0) continue;
        const dstNode = graph.getNodeById(lk.target_id);
        if (!dstNode) continue;
        newNode.connect(targetIdx, dstNode, lk.target_slot);
        okLinks++;
      }
      if (targetIdx >= 0) usedNewOut.add(targetIdx);
    }

    // 3. 尽量迁移同名 Widget 参数
    if (Array.isArray(oldNode.widgets) && Array.isArray(newNode.widgets)) {
      const oldMap = new Map(oldNode.widgets.map((w) => [String(w.name || "").toLowerCase(), w.value]));
      for (const nw of newNode.widgets) {
        const k = String(nw.name || "").toLowerCase();
        if (oldMap.has(k) && oldMap.get(k) !== undefined) {
          nw.value = oldMap.get(k);
        }
      }
    }

    // 4. 移除旧缺失节点
    graph.remove(oldNode);
    return { okLinks, totalLinks };
  }

  _render() {
    this.el.innerHTML = "";

    // 顶部工具栏
    const bar = div("");
    bar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding:8px 10px;background:var(--bf-bg-2);border:1px solid var(--bf-border);border-radius:8px;";
    const summary = div("");
    summary.style.cssText = "font-size:13px;color:#cbd5e1;";
    if (this._scanning) {
      summary.textContent = "正在扫描当前画布的缺失节点并匹配本地替代...";
    } else if (this._missing.length === 0) {
      summary.innerHTML = `<span style="color:#34d399;font-weight:700;">✓ 当前工作流无缺失节点</span>`;
    } else {
      summary.innerHTML = `发现 <b style="color:#f87171;">${this._missing.length}</b> 个缺失节点，以下为本地可替代推荐：`;
    }

    const rightBtns = div("");
    rightBtns.style.cssText = "display:flex;align-items:center;gap:6px;flex-shrink:0;";

    const compatCount = this._missing.filter((it) => it.candidates?.[0]?.safeAuto).length;
    if (!this._scanning && compatCount > 0) {
      const batchBtn = btn("buchi-bf-btn sm primary", `一键全部替换 (${compatCount})`);
      batchBtn.title = "仅批量替换有「端口完全兼容」首选推荐的缺失节点";
      batchBtn.onclick = () => this._replaceAllCompatible();
      rightBtns.appendChild(batchBtn);
    }
    if (this._undoGraphJson) {
      const undoBtn = btn("buchi-bf-btn sm", "↶ 撤销上次替换");
      undoBtn.style.cssText = "color:#fbbf24;border-color:rgba(251,191,36,0.4);";
      undoBtn.onclick = () => this._undoLastReplace();
      rightBtns.appendChild(undoBtn);
    }

    const rescanBtn = btn("buchi-bf-btn sm", this._scanning ? "检测中..." : "↻ 重新检测");
    rescanBtn.disabled = this._scanning;
    rescanBtn.onclick = () => this.scan(true);
    rightBtns.appendChild(rescanBtn);
    bar.append(summary, rightBtns);
    this.el.appendChild(bar);

    if (this._scanning) return;

    if (!this._missing.length) {
      const empty = div("");
      empty.style.cssText = "padding:36px 16px;text-align:center;color:#94a3b8;font-size:13px;background:var(--bf-bg-2);border:1px solid var(--bf-border);border-radius:8px;";
      empty.textContent = "当前画布中的所有节点均已正确加载，无需替代。";
      this.el.appendChild(empty);
      return;
    }

    // 缺失节点卡片列表
    const listWrap = div("");
    listWrap.style.cssText = "display:flex;flex-direction:column;gap:10px;";

    for (const item of this._missing) {
      const card = div("");
      card.style.cssText = "background:var(--bf-bg-2);border:1px solid rgba(248,113,113,0.38);border-radius:8px;padding:10px 12px;";

      // 卡片头部：缺失节点名 + 端口概况 + 定位按钮
      const head = div("");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;";
      const leftInfo = div("");
      leftInfo.style.cssText = "min-width:0;";
      const titleRow = div("");
      titleRow.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
      const nameEl = el("span", "", item.type);
      nameEl.style.cssText = "font-size:14px;font-weight:700;color:#fca5a5;";
      const idTag = el("span", "", `节点 #${item.nodeId}`);
      idTag.style.cssText = "font-size:12px;font-weight:700;color:#fde047;background:rgba(250,204,21,0.16);border:1px solid rgba(250,204,21,0.35);padding:1px 7px;border-radius:4px;";
      titleRow.append(idTag, nameEl);
      const graphNode = this._getGraph()?.getNodeById?.(item.nodeId);
      const propOrigin = graphNode?.properties?.cnr_id || graphNode?.properties?.aux_id || "";
      const origin = this._pluginOrigins[item.type] || (propOrigin ? { plugin: String(propOrigin), repo: "" } : null);
      if (origin && origin.plugin) {
        const repoUrl = (origin.repo && /^https?:\/\//i.test(origin.repo))
          ? origin.repo
          : `https://github.com/search?q=${encodeURIComponent(origin.plugin)}`;
        const origTag = document.createElement("a");
        origTag.href = repoUrl;
        origTag.target = "_blank";
        origTag.rel = "noopener noreferrer";
        origTag.textContent = `原属: ${origin.plugin} ↗`;
        origTag.title = `点击打开仓库/搜索：${repoUrl}`;
        origTag.style.cssText = "font-size:11.5px;color:#93c5fd;background:rgba(59,130,246,0.16);padding:1px 7px;border-radius:4px;text-decoration:none;cursor:pointer;";
        const copyOrigBtn = document.createElement("button");
        copyOrigBtn.type = "button";
        copyOrigBtn.textContent = "复制";
        copyOrigBtn.title = `复制插件名：${origin.plugin}`;
        copyOrigBtn.style.cssText = "font-size:11px;color:#cbd5e1;background:rgba(148,163,184,0.14);border:1px solid rgba(148,163,184,0.25);border-radius:4px;padding:1px 6px;cursor:pointer;";
        copyOrigBtn.onclick = (e) => {
          e.stopPropagation();
          try {
            navigator.clipboard?.writeText(origin.plugin);
            toast(`已复制插件名：${origin.plugin}`, "success");
          } catch (_) {
            toast(`插件名：${origin.plugin}`, "info");
          }
        };
        titleRow.append(origTag, copyOrigBtn);
      }

      const funcDesc = div("");
      funcDesc.style.cssText = "font-size:12px;color:#cbd5e1;margin-top:4px;";
      funcDesc.textContent = `用途推测：${guessNodeFuncZh(item.type, item.title || "")}`;

      const portDesc = div("");
      portDesc.style.cssText = "font-size:11.5px;color:#94a3b8;margin-top:2px;";
      const inTxt = item.inPorts.length ? item.inPorts.map((p) => p.type).join(", ") : "无连线";
      const outTxt = item.outPorts.length ? item.outPorts.map((p) => p.type).join(", ") : "无连线";
      portDesc.textContent = `已连线输入: [${inTxt}]  →  已连线输出: [${outTxt}]`;
      leftInfo.append(titleRow, funcDesc, portDesc);

      const locBtn = btn("buchi-bf-btn sm", "定位");
      locBtn.title = "在画布中居中定位该缺失节点";
      locBtn.onclick = () => this._focusNode(item.nodeId);
      head.append(leftInfo, locBtn);
      card.appendChild(head);

      // 手动搜索替代节点输入框
      const searchRow = div("");
      searchRow.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:8px;";
      const searchIn = document.createElement("input");
      searchIn.type = "text";
      searchIn.className = "buchi-bf-input";
      searchIn.placeholder = "也可手动搜本地节点名替代...";
      searchIn.value = this._searchOverrides[item.nodeId] || "";
      searchIn.style.cssText = "flex:1;height:28px;padding:0 8px;font-size:12.5px;";
      searchIn.oninput = () => {
        this._searchOverrides[item.nodeId] = searchIn.value;
        if (this._objectInfo) {
          item.candidates = this._matchCandidates(item, this._objectInfo, searchIn.value);
          this._renderCandidates(candBox, item);
        }
      };
      searchRow.appendChild(searchIn);
      card.appendChild(searchRow);

      // 候选替代节点区
      const candBox = div("");
      candBox.style.cssText = "display:flex;flex-direction:column;gap:6px;";
      this._renderCandidates(candBox, item);
      card.appendChild(candBox);

      listWrap.appendChild(card);
    }

    this.el.appendChild(listWrap);
  }

  _renderCandidates(box, item) {
    box.innerHTML = "";
    if (!item.candidates.length) {
      const tip = div("");
      tip.style.cssText = "font-size:12px;color:#64748b;padding:6px 4px;";
      tip.textContent = "未自动匹配到高相似度本地节点，可在上方输入框手动搜索指定替代节点。";
      box.appendChild(tip);
      return;
    }

    for (const c of item.candidates) {
      const row = div("");
      row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;background:rgba(15,23,42,0.55);border:1px solid rgba(255,255,255,0.06);border-radius:6px;";

      const info = div("");
      info.style.cssText = "min-width:0;flex:1;";
      const top = div("");
      top.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";
      const cname = el("span", "", c.displayName || c.type);
      cname.style.cssText = "font-size:13px;font-weight:600;color:#e2e8f0;";
      const compatTag = el("span", "", c.fullCompat ? "端口完全兼容" : `端口 ${c.inMatched}/${c.inTotal}入 · ${c.outMatched}/${c.outTotal}出`);
      compatTag.style.cssText = `font-size:11px;padding:1px 6px;border-radius:4px;font-weight:600;${
        c.fullCompat
          ? "background:rgba(16,185,129,0.18);color:#34d399;"
          : "background:rgba(251,191,36,0.16);color:#fbbf24;"
      }`;
      top.append(cname, compatTag);

      const sub = div("");
      sub.style.cssText = "font-size:11.5px;color:#94a3b8;margin-top:2px;white-space:normal;line-height:1.4;";
      const pluginTxt = c.plugin ? `插件: ${c.plugin}` : (c.category ? `分类: ${c.category}` : "内置节点");
      const roleTxt = guessNodeFuncZh(c.type, c.category, c.description);
      sub.textContent = `${pluginTxt} · ${roleTxt}`;
      info.append(top, sub);

      const repBtn = btn("buchi-bf-btn sm primary", "一键替换");
      repBtn.style.cssText = "flex-shrink:0;font-size:12px;padding:4px 10px;";
      repBtn.onclick = () => this._replaceNode(item, c.type);

      row.append(info, repBtn);
      box.appendChild(row);
    }
  }
}
