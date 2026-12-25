import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { SQLiteRoomRepository } from './sqlite-repository.js';

const source = resolve(process.env.DATA_DIR ?? './data', 'soup-players.sqlite');
if (!existsSync(source)) throw new Error(`数据库不存在：${source}`);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destination = resolve(process.argv[2] ?? `./backups/soup-players-${stamp}.sqlite`);
if (existsSync(destination)) throw new Error(`备份文件已存在：${destination}`);
const repository = new SQLiteRoomRepository(source);
try {
  await repository.backup(destination);
  console.log(JSON.stringify({ level: 'info', message: 'database backup completed', destination }));
} finally {
  repository.close();
}
