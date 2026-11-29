// 「另存为」并写盘：优先用浏览器自带的文件保存对话框，退回到后端原生对话框。
//
// 为什么不用后端的 GetSaveFileNameW 做主路径：
// 后端 HTTP 服务跑在工作线程上，那里调 comdlg32 的对话框拿不到正常的模态环境，
// 实测直接返回 null（57 ms 就回来了），用户看不到任何窗口。
// 浏览器自带的选择器在 http://127.0.0.1 这种安全上下文里是可用的，
// 既有真正的「选位置」体验，也不会受线程影响。

/**
 * 弹出保存对话框，返回写入目标。
 * @returns {Promise<{handle?: FileSystemFileHandle, path?: string, cancelled?: boolean}>}
 */
export async function pickSaveTarget(suggested, kind = 'png') {
  const types =
    kind === 'zip'
      ? [{ description: 'Zip 压缩包', accept: { 'application/zip': ['.zip'] } }]
      : [{ description: 'PNG 图片', accept: { 'image/png': ['.png'] } }];

  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: suggested, types });
      return { handle };
    } catch (e) {
      if (e && e.name === 'AbortError') return { cancelled: true };
      // 其他情况（例如浏览器策略限制）退回到后端对话框
      console.warn('showSaveFilePicker 失败，改用后端对话框:', e);
    }
  }

  const res = await fetch('/api/picksave', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ suggested, kind }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || String(res.status));
  if (!data.path) return { cancelled: true };
  return { path: data.path };
}

/**
 * 把 Blob 写到 pickSaveTarget 给出的目标。
 * @returns {Promise<string>} 最终写入位置（能给用户看的字符串）
 */
export async function writeBlobTo(target, blob) {
  if (target.handle) {
    const writable = await target.handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return target.handle.name || '已保存';
  }
  const res = await fetch(`/api/save-as?path=${encodeURIComponent(target.path)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || String(res.status));
  return data.path || target.path;
}

/** dataURL -> Uint8Array */
export function dataUrlBytes(dataUrl) {
  const b64 = String(dataUrl).split('base64,')[1] || '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
