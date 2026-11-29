import { readFile } from 'node:fs/promises';

export async function readFileIfPresent(path, encoding = 'utf8') {
  try {
    return await readFile(path, encoding);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}
