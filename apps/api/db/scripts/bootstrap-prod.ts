/**
 * 本番DBの初期化。マスタと6ロールの本番アカウントだけを作る（デモのエージェント・申請・貸出は入れない）。
 *
 * 使い方: pnpm --filter @agenthub/api db:bootstrap-prod -- --pin-file <path>
 * - 平文PINは --pin-file のファイル（モード0600、新規作成のみ）にだけ書く。標準出力・ログ・監査ログには出さない。
 * - デモ・テスト用DB（agenthub_mvp / agenthub_test）では実行しない。
 * - app_users が1件でもあれば何もしない（冪等）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPool, type DbPool } from '../../src/db';
import { writeAudit } from '../../src/audit';
import { hashPin } from '../../src/security';
import { insertMasters, KNOWLEDGE, MODELS, TOOLS, USERS } from './seed-data';

export const FORBIDDEN_DATABASES: readonly string[] = ['agenthub_mvp', 'agenthub_test'];
/** apps/api/db/scripts からリポジトリのルート。 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const DEMO_PIN = '1234';

export class BootstrapError extends Error {}

export interface BootstrapOptions {
  pool: DbPool;
  pinFile: string | undefined;
  /** テストでのみ上書きする。CLI は常に既定値を使う。 */
  forbiddenDatabases?: readonly string[];
}

export type BootstrapResult =
  | { status: 'created'; database: string; users: number; tools: number; knowledge: number; models: number; pinFile: string }
  | { status: 'skipped'; database: string; existingUsers: number };

/** 4桁の乱数PIN。デモ共通PINと同じ値は使わない。 */
export function generatePin(): string {
  for (;;) {
    const pin = String(randomInt(0, 10_000)).padStart(4, '0');
    if (pin !== DEMO_PIN) return pin;
  }
}

export function parsePinFileArg(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pin-file') {
      const value = argv[i + 1];
      return value && !value.startsWith('--') ? value : undefined;
    }
    if (arg.startsWith('--pin-file=')) return arg.slice('--pin-file='.length) || undefined;
  }
  return undefined;
}

export async function bootstrapProd(options: BootstrapOptions): Promise<BootstrapResult> {
  if (!options.pinFile) {
    throw new BootstrapError('--pin-file <path> を指定してください（平文PINはそのファイルにだけ書き出します）');
  }
  // 平文PINのファイルは、リポジトリ外の絶対パスに限る（誤ってコミットしないように）。
  if (!path.isAbsolute(options.pinFile)) {
    throw new BootstrapError('--pin-file はリポジトリ外の絶対パスで指定してください');
  }
  const pinFile = path.resolve(options.pinFile);
  if (pinFile === REPO_ROOT || pinFile.startsWith(REPO_ROOT + path.sep)) {
    throw new BootstrapError(`--pin-file をリポジトリの中に置かないでください: ${pinFile}`);
  }
  const forbidden = options.forbiddenDatabases ?? FORBIDDEN_DATABASES;

  const client = await options.pool.connect();
  let fd: number | undefined;
  let fileCreated = false;
  try {
    const database = (await client.query<{ current_database: string }>('select current_database()')).rows[0]
      .current_database;
    if (forbidden.includes(database)) {
      throw new BootstrapError(`デモ・テスト用DBでは本番初期化を実行しません: ${database}`);
    }

    await client.query('begin');
    // 同時実行でも二重に作らない。
    await client.query('lock table app_users in exclusive mode');
    const existing = Number(
      (await client.query<{ count: string }>('select count(*)::text as count from app_users')).rows[0].count,
    );
    if (existing > 0) {
      await client.query('rollback');
      return { status: 'skipped', database, existingUsers: existing };
    }

    // 既存ファイルは上書きしない（'wx' は存在すれば失敗する）。
    try {
      fd = fs.openSync(pinFile, 'wx', 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw new BootstrapError(`PINファイルが既に存在するため中止しました: ${pinFile}`);
      throw new BootstrapError(`PINファイルを作成できません（${code ?? 'unknown'}）: ${pinFile}`);
    }
    fileCreated = true;
    fs.fchmodSync(fd, 0o600);

    await insertMasters(client);

    const lines = [
      '# Agent Hub 本番アカウントの初期PIN。本人へ個別に配布し、配布後はこのファイルを安全に削除してください。',
      '# login\trole\tname\tpin',
    ];
    for (const user of USERS) {
      const pin = generatePin();
      const { salt, hash } = await hashPin(pin);
      await client.query(
        `insert into app_users (id, login, name, role, department, password_salt, password_hash, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,false)`,
        [user.id, user.login, user.name, user.role, user.department, salt, hash],
      );
      lines.push(`${user.login}\t${user.role}\t${user.name}\t${pin}`);
    }

    await writeAudit(client, {
      actorId: null,
      actorName: '本番初期化',
      actorRole: 'system',
      action: 'system.bootstrap',
      targetType: 'system',
      targetId: database,
      detail: {
        users: USERS.length,
        roles: USERS.map((u) => u.role),
        tools: TOOLS.length,
        knowledge: KNOWLEDGE.length,
        models: MODELS.length,
        pinDelivery: 'file',
      },
    });

    fs.writeSync(fd, `${lines.join('\n')}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    await client.query('commit');
    return {
      status: 'created',
      database,
      users: USERS.length,
      tools: TOOLS.length,
      knowledge: KNOWLEDGE.length,
      models: MODELS.length,
      pinFile,
    };
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      /* 未開始・既に終了したトランザクション */
    }
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
    // DBに入らなかったPINを残さない（PINの分からないアカウントも残らない）。
    if (fileCreated) fs.rmSync(pinFile, { force: true });
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const pool = createPool('app');
  try {
    const result = await bootstrapProd({ pool, pinFile: parsePinFileArg(process.argv.slice(2)) });
    if (result.status === 'skipped') {
      console.log(`bootstrap skipped: ${result.database} already has ${result.existingUsers} users`);
    } else {
      console.log(
        `bootstrap complete: database=${result.database} users=${result.users} tools=${result.tools} knowledge=${result.knowledge} models=${result.models} pinFile=${result.pinFile}`,
      );
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof BootstrapError ? `bootstrap aborted: ${error.message}` : error);
    process.exit(1);
  });
}
