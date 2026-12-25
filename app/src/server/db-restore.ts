import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

if (process.env.RESTORE_CONFIRM !== 'RESTORE') {
  throw new Error('恢复会替换目标数据库。请先停止服务，并设置 RESTORE_CONFIRM=RESTORE 再执行。');
}
const sourceArg = process.argv[2];
if (!sourceArg) throw new Error('用法：db-restore <备份文件> [目标数据库]');
const source = resolve(sourceArg);
const target = resolve(process.argv[3] ?? resolve(process.env.DATA_DIR ?? './data', 'soup-players.sqlite'));
if (!existsSync(source)) throw new Error(`备份文件不存在：${source}`);
mkdirSync(dirname(target), { recursive: true });

function validate(path: string): void {
  const database = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const integrity = database.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`SQLite 完整性检查失败：${String(integrity)}`);
    const version = Number(database.pragma('user_version', { simple: true }));
    if (version !== 1) throw new Error(`不支持的备份版本：${version}`);
  } finally {
    database.close();
  }
}

validate(source);
if (existsSync(target)) {
  const safety = resolve(dirname(target), `soup-players-before-restore-${Date.now()}.sqlite`);
  const current = new Database(target, { fileMustExist: true });
  try {
    await current.backup(safety);
  } finally {
    current.close();
  }
  console.log(JSON.stringify({ level: 'info', message: 'current database backed up before restore', destination: safety }));
}
const temporary = `${target}.restore-${Date.now()}.tmp`;
copyFileSync(source, temporary);
try {
  validate(temporary);
  rmSync(`${target}-wal`, { force: true });
  rmSync(`${target}-shm`, { force: true });
  renameSync(temporary, target);
  console.log(JSON.stringify({ level: 'info', message: 'database restore completed', target }));
} catch (error) {
  rmSync(temporary, { force: true });
  throw error;
}
