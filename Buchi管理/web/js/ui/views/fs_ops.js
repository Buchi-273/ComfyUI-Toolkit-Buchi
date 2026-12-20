// views/fs_ops.js —— 本地文件与文件夹增删改移前端辅助（LoRA 库 / 模型库共用）
import { toast } from "../ui-kit.js";

async function _post(url, body) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

export async function fsListDirs(kind) {
  try {
    const resp = await fetch(`/buchi_mgr/fs/dirs?kind=${encodeURIComponent(kind)}`);
    const data = await resp.json();
    return data.ok && Array.isArray(data.dirs) ? data.dirs : [];
  } catch {
    return [];
  }
}

export async function fsMkdir(kind, curDir, onDone) {
  const name = window.prompt(`在「${curDir || "根目录"}」下新建文件夹，请输入名称：`, "");
  if (name === null) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  try {
    await _post("/buchi_mgr/fs/mkdir", { kind, dir: curDir || "", name: trimmed });
    toast(`已新建文件夹：${trimmed}`, "ok");
    if (onDone) await onDone();
  } catch (e) {
    toast(`新建失败：${e.message || e}`, "error");
  }
}

export async function fsOpenDir(kind, curDir) {
  try {
    await _post("/buchi_mgr/fs/open_dir", { kind, dir: curDir || "" });
  } catch (e) {
    toast(`打开目录失败：${e.message || e}`, "error");
  }
}

export async function fsRename(kind, rel, oldName, isDir, onDone) {
  const label = isDir ? "文件夹" : "文件";
  const next = window.prompt(`重命名${label}「${oldName}」：`, oldName);
  if (next === null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === oldName) return;
  try {
    await _post("/buchi_mgr/fs/rename", { kind, rel, newName: trimmed, isDir: !!isDir });
    toast(`已重命名为：${trimmed}`, "ok");
    if (onDone) await onDone();
  } catch (e) {
    toast(`重命名失败：${e.message || e}`, "error");
  }
}

export async function fsDelete(kind, rel, displayName, isDir, onDone) {
  const label = isDir ? "文件夹（含内部全部文件）" : "文件（含同名封面/元数据）";
  let riskMsg = "";
  if (!isDir && (kind === "model" || kind === "models" || kind === "lora" || kind === "loras")) {
    try {
      const rKind = (kind === "lora" || kind === "loras") ? "lora" : "model";
      const r = await fetch("/buchi_mgr/relations/impact_check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: rKind, name: displayName, action: "delete" }),
      });
      const d = await r.json();
      if (d && d.ok && d.has_risk) {
        const sample = (d.affected_workflows || []).slice(0, 5).map(w => "  - " + (w.rel || w.name)).join("\n");
        riskMsg = `\n\n⚠ 风险预警：${d.warning}` + (sample ? `\n受影响工作流：\n${sample}` : "");
      }
    } catch (_) {}
  }
  const ok = window.confirm(`确定将${label}「${displayName}」移入 Windows 回收站吗？${riskMsg}`);
  if (!ok) return;
  try {
    await _post("/buchi_mgr/fs/delete", { kind, rel, isDir: !!isDir });
    toast(`已移入回收站：${displayName}`, "ok");
    if (onDone) await onDone();
  } catch (e) {
    toast(`删除失败：${e.message || e}`, "error");
  }
}

export async function fsMove(kind, rel, displayName, onDone) {
  const dirs = await fsListDirs(kind);
  const curParent = String(rel || "").replace(/\\/g, "/").split("/").slice(0, -1).join("/");

  const mask = document.createElement("div");
  mask.style.cssText = "position:fixed;inset:0;z-index:2500;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:16px;";
  const box = document.createElement("div");
  box.style.cssText = "width:min(420px,92vw);background:#161a24;border:1px solid rgba(255,255,255,.15);border-radius:12px;padding:16px;color:#e5e7eb;box-shadow:0 20px 50px rgba(0,0,0,.7);display:flex;flex-direction:column;gap:12px;";
  box.innerHTML = `
    <div style="font-size:15px;font-weight:650;">移动文件到文件夹</div>
    <div style="font-size:12.5px;color:#9aa3b5;word-break:break-all;">文件：${displayName}</div>
    <select id="buchi-fs-move-sel" style="height:34px;padding:4px 10px;border-radius:8px;background:#0f131b;border:1px solid #2e3647;color:#e5e7eb;font-size:13.5px;width:100%;"></select>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
      <button type="button" id="buchi-fs-move-cancel" class="buchi-bf-btn sm" style="height:30px;padding:0 14px;">取消</button>
      <button type="button" id="buchi-fs-move-ok" class="buchi-bf-btn sm primary" style="height:30px;padding:0 14px;">确认移动</button>
    </div>
  `;
  mask.appendChild(box);
  document.body.appendChild(mask);

  const sel = box.querySelector("#buchi-fs-move-sel");
  const addOpt = (val, text) => {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = text;
    if (val === curParent) o.selected = true;
    sel.appendChild(o);
  };
  if (kind === "model") {
    addOpt("diffusion_models", "📁 diffusion_models");
    dirs.filter(d => d !== "diffusion_models").forEach(d => addOpt(d, `📁 ${d}`));
  } else {
    addOpt("", "📁 根目录");
    dirs.forEach(d => addOpt(d, `📁 ${d}`));
  }

  const close = () => mask.remove();
  mask.onclick = (e) => { if (e.target === mask) close(); };
  box.querySelector("#buchi-fs-move-cancel").onclick = close;
  box.querySelector("#buchi-fs-move-ok").onclick = async () => {
    const targetDir = sel.value;
    if (targetDir === curParent) { close(); return; }
    try {
      await _post("/buchi_mgr/fs/move", { kind, rel, targetDir });
      toast(`已移动到：${targetDir || "根目录"}`, "ok");
      close();
      if (onDone) await onDone();
    } catch (e) {
      toast(`移动失败：${e.message || e}`, "error");
    }
  };
}
