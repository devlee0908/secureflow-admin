import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const MAX_UPLOAD_FILES = 2000;
export const MAX_UPLOAD_FILE_BYTES = 512 * 1024;
export const MAX_UPLOAD_BODY_BYTES = 25 * 1024 * 1024;

/**
 * Validate a client-supplied relative path and resolve it strictly inside root.
 * Rejects absolute paths, drive letters, NUL bytes and any `..` traversal.
 */
export function safeJoin(root, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.length > 512 || relPath.includes('\0')) return null;
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '')) return null;
  const resolvedRoot = path.resolve(root);
  const full = path.resolve(resolvedRoot, ...segments);
  return full.startsWith(resolvedRoot + path.sep) ? full : null;
}

/**
 * Write uploaded text files into a fresh temp directory. Files are only ever read by
 * the scanners, never executed. Returns { dir, written, skipped, cleanup }.
 */
export function stageUploadedFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw Object.assign(new Error('업로드된 파일이 없습니다.'), { statusCode: 400 });
  }
  if (files.length > MAX_UPLOAD_FILES) {
    throw Object.assign(new Error(`파일 수가 최대 허용치(${MAX_UPLOAD_FILES}개)를 초과했습니다.`), { statusCode: 413 });
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secureflow-upload-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  let written = 0;
  const skipped = [];
  try {
    for (const file of files) {
      const target = safeJoin(dir, file?.path);
      if (!target || typeof file.content !== 'string') {
        skipped.push({ path: String(file?.path ?? '').slice(0, 200), reason: '허용되지 않는 경로' });
        continue;
      }
      if (Buffer.byteLength(file.content, 'utf8') > MAX_UPLOAD_FILE_BYTES) {
        skipped.push({ path: file.path, reason: '파일 크기 초과' });
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.writeFileSync(target, file.content, { encoding: 'utf8', flag: 'wx' });
        written += 1;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        skipped.push({ path: file.path, reason: '중복 경로' });
      }
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  return { dir, written, skipped, cleanup };
}

/**
 * Per-run summary for the history list: severity counts plus a diff against the
 * previous run of the same project. Finding ids are deterministic (project+path+line+rule),
 * so id equality means "same finding".
 */
export function summarizeUploadScan(findings, previousFindings = null, filesScanned = 0) {
  const counts = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  const summary = { total: findings.length, counts, filesScanned };
  if (previousFindings) {
    const prev = new Set(previousFindings.map((f) => f.id));
    const cur = new Set(findings.map((f) => f.id));
    summary.diff = {
      added: findings.filter((f) => !prev.has(f.id)).length,
      resolved: previousFindings.filter((f) => !cur.has(f.id)).length,
      persisting: findings.filter((f) => prev.has(f.id)).length,
    };
  }
  return summary;
}
