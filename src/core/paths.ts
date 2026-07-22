import os from 'node:os';
import path from 'node:path';

/** Cache root: $CORELORE_CACHE_DIR or ~/.cache/corelore. NEVER inside the user's folder. */
export function cacheRoot(): string {
  return process.env['CORELORE_CACHE_DIR'] ?? path.join(os.homedir(), '.cache', 'corelore');
}

/** All ONNX models (embedding + reranker) live in one place. */
export function defaultModelDir(): string {
  return path.join(cacheRoot(), 'models');
}
