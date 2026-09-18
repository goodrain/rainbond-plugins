import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

async function ensureParentDir(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
}

export function resolveStoreFile(dataDir: string, name: string): string {
  return join(dataDir, `${name}.json`);
}

export async function readJsonArray<T>(filePath: string): Promise<T[]> {
  try {
    const content = await readFile(filePath, "utf-8");
    const parsed = JSON.parse(content);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch (error: any) {
    if (error?.code === "ENOENT") {
      return [];
    }

    if (error instanceof SyntaxError) {
      throw new Error(`Failed to parse JSON store ${filePath}: ${error.message}`);
    }

    throw error;
  }
}

// Per-file mutex chain. The file store reads/modifies/writes whole JSON
// arrays; without serialization, concurrent writers race on the shared
// .tmp file and produce corrupt output (truncated / overlapping bytes).
// Each store operation appends to the chain so reads and writes for the
// same path execute strictly in order within this process.
const fileLocks = new Map<string, Promise<unknown>>();
let tempCounter = 0;

export function withFileLock<T>(
  filePath: string,
  task: () => Promise<T>
): Promise<T> {
  const previous = fileLocks.get(filePath) ?? Promise.resolve();
  const next = previous.then(task, task);
  fileLocks.set(
    filePath,
    next.catch(() => undefined)
  );
  return next;
}

export async function writeJsonArray<T>(
  filePath: string,
  records: T[]
): Promise<void> {
  await ensureParentDir(filePath);
  tempCounter += 1;
  const tempFilePath = `${filePath}.${process.pid}.${tempCounter}.tmp`;
  const payload = JSON.stringify(records, null, 2);
  await writeFile(tempFilePath, payload, "utf-8");
  await rename(tempFilePath, filePath);
}
