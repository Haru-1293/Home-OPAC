import type { IconName } from './icons';

/** 管理メニュー(トップ・管理トップ・ナビのプルダウンで共用) */
export const ADMIN_MENU: { href: string; t: string; s: string; icon: IconName }[] = [
  { href: '/admin/circulation', t: '貸出・返却・延長', s: '利用者カードと資料を連続読み取り', icon: 'scan-barcode' },
  { href: '/admin/loans', t: '貸出中の一覧', s: '借りている人・返却期限・超過', icon: 'users' },
  { href: '/admin/register', t: '本の登録', s: 'ISBN・雑誌のバーコードで登録', icon: 'book-open' },
  { href: '/admin/catalog', t: '書籍一覧', s: '所蔵の確認・編集・除籍', icon: 'library' },
  { href: '/admin/requests', t: '購入リクエスト', s: '買ってほしい本の確認と返事', icon: 'book-marked' },
  { href: '/admin/import', t: 'CSV一括登録', s: '管理番号とISBNから一括登録', icon: 'book-marked' },
  { href: '/admin/bookmarks', t: '管理しおり', s: '管理番号の発行・一括印刷', icon: 'bookmark' },
  { href: '/admin/locate', t: '所在と書誌の確認', s: 'バーコードを続けて読み取り', icon: 'map-pin' },
  { href: '/admin/relocate', t: 'まとめて場所を変更', s: '複数の本の棚・段を一度に変更', icon: 'search' },
  { href: '/admin/shelves', t: '棚の追加・編集', s: '棚種・棚番・段数', icon: 'book-marked' },
  { href: '/admin/news', t: 'お知らせ', s: 'トップに表示するお知らせ', icon: 'info' },
  { href: '/admin/invites', t: '招待', s: '利用者招待コード・管理者招待', icon: 'user-plus' },
  { href: '/admin/users', t: '利用者管理', s: '利用者情報と権限の管理', icon: 'users' },
  { href: '/admin/mail', t: 'メール配信', s: 'Gmail・Microsoft・SMTPから送信', icon: 'mail' },
  { href: '/admin/settings', t: '設定', s: '貸出期間・登録方式・代替書影', icon: 'settings' },
  { href: '/admin/backup', t: 'バックアップ', s: '全データの保存と復元', icon: 'shield-check' },
  { href: '/admin/audit', t: '監査ログ', s: '管理操作の履歴', icon: 'shield-check' },
];
