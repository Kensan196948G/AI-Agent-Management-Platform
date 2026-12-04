/**
 * seed.ts（デモ）と bootstrap-prod.ts（本番初期化）で共有する利用者・マスタの定義。
 * このファイルは import しても何も実行しない。
 */

export const U = {
  admin: '0a000000-0000-4000-8000-000000000001',
  developer: '0a000000-0000-4000-8000-000000000002',
  security: '0a000000-0000-4000-8000-000000000003',
  approver: '0a000000-0000-4000-8000-000000000004',
  user: '0a000000-0000-4000-8000-000000000005',
  auditor: '0a000000-0000-4000-8000-000000000006',
} as const;

export const USERS = [
  { id: U.admin, login: 'admin', name: '佐藤 基盤', role: 'admin', department: '情報システム' },
  { id: U.developer, login: 'developer', name: '田中 開発', role: 'developer', department: '情報システム' },
  { id: U.security, login: 'security', name: '高橋 守', role: 'security', department: '情報システム' },
  { id: U.approver, login: 'approver', name: '鈴木 承認', role: 'approver', department: '管理本部' },
  { id: U.user, login: 'user', name: '山田 太郎', role: 'user', department: '土木本部' },
  { id: U.auditor, login: 'auditor', name: '伊藤 監査', role: 'auditor', department: '経営企画部' },
] as const;

export const TOOLS: Array<[string, string, string, number, string]> = [
  ['doc-search', '規程文書検索', '読取', 0, '社内規程・手順書を全文検索する'],
  ['shared-folder', '部署共有フォルダ（読取）', '読取', 1, '責任部署の共有フォルダを読み取る'],
  ['daily-report-db', '日報データベース（読取）', '読取', 2, '過去の工事日報を読み取る'],
  ['summarize', '文書要約', '処理', 1, '長文を要約する'],
  ['knowledge-search', 'ナレッジ検索', '読取', 1, '社内ナレッジを検索する'],
  ['ticket-read', 'チケット参照', '読取', 1, 'ヘルプデスクのチケットを参照する'],
  ['ticket-create', 'チケット起票', '書込', 2, 'ヘルプデスクにチケットを起票する'],
  ['drawing-folder', '図面フォルダ（読取）', '読取', 2, '図面フォルダを読み取る'],
  ['teams-notify', 'Teams通知', '送信', 1, 'Teamsへ通知する'],
  ['mail-send', 'メール送信', '送信', 3, '社外へメールを送信する'],
  ['prod-db-write', '業務DB（本番）書き込み', '書込', 4, '本番の業務DBを更新する'],
  ['device-config-read', '機器設定の読み取り', '読取', 2, 'サーバ・ネットワーク機器の設定を読む'],
  ['vuln-feed', '脆弱性情報フィード', '読取', 0, 'JVN・NVD・KEVの公開情報を取得する'],
  ['repo-read', 'リポジトリ読み取り', '読取', 2, '社内リポジトリを読み取る'],
  ['asset-ledger', '資産台帳の読み取り', '読取', 2, '資産台帳を読み取る'],
  ['package-update-test', 'パッケージ更新（検証環境）', '書込', 3, '検証環境のパッケージを更新する'],
  ['package-update-prod', 'パッケージ更新（本番）', '書込', 4, '本番のパッケージを更新する'],
  ['report-create', '報告書作成', '処理', 1, '定型の報告書を作成する'],
];

export const KNOWLEDGE: Array<[string, string, number, boolean]> = [
  ['work-rules', '就業規則・社内規程', 0, false],
  ['safety-manual', '安全衛生マニュアル', 1, false],
  ['construction-spec', '工事標準仕様書', 1, false],
  ['it-helpdesk-faq', 'ITヘルプデスクFAQ', 1, false],
  ['past-daily-reports', '過去の工事日報', 2, false],
  ['partner-ledger', '協力会社台帳（担当者連絡先を含む）', 2, true],
];

export const MODELS: Array<[string, string]> = [
  ['std', '会社承認モデル（標準）'],
  ['long', '会社承認モデル（高精度・長文向け）'],
  ['light', '会社承認モデル（軽量・高速）'],
];

/** ツール・ナレッジ・モデルのマスタを投入する（承認済み）。 */
export async function insertMasters(client: {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}): Promise<void> {
  for (const [key, name, operation, level, description] of TOOLS) {
    await client.query(
      `insert into tools (key, name, operation, level, approved, description) values ($1,$2,$3,$4,true,$5)`,
      [key, name, operation, level, description],
    );
  }
  for (const [key, name, level, pii] of KNOWLEDGE) {
    await client.query(`insert into knowledge_sources (key, name, level, pii, approved) values ($1,$2,$3,$4,true)`, [
      key,
      name,
      level,
      pii,
    ]);
  }
  for (const [key, name] of MODELS) {
    await client.query(`insert into ai_models (key, name, approved) values ($1,$2,true)`, [key, name]);
  }
}
