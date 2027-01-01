/** 自動で送るメールの件名と本文。管理画面で直した分は settings に入る */
import { getSetting } from './db';
import { cleanHtml, escHtml, htmlToText } from './mailHtml';

export type TemplateKind = 'reservation_ready' | 'due_soon' | 'overdue' | 'request_arrived' | 'purchase_request';
export interface Template { subject: string; body: string; mode: 'editor' | 'html' }
export const VAR_LABELS: Record<string, string> = { name: '利用者名', title: '書名', number: '管理番号', date: '返却期限', requester: 'リクエストした人', authors: '著者', isbn: 'ISBN/JAN', memo: 'ひとこと', app: '図書室の名前' };

interface Def { label: string; when: string; vars: string[]; subject: string; body: string }
export const TEMPLATES: Record<TemplateKind, Def> = {
  reservation_ready: { label: '予約の順番が回ってきた案内', when: '順番が回ったとき', vars: ['name', 'title', 'app'], subject: '【予約資料の受取可能】{{title}}',
    body: '<p>{{name}} 様</p><p>ご予約の順番が回ってきました。「<strong>{{title}}</strong>」をお受け取りいただけます。</p>' },
  due_soon: { label: '返却期限の3日前', when: '毎朝9時', vars: ['name', 'title', 'number', 'date', 'app'], subject: '【返却期限のお知らせ】{{title}}({{date}})',
    body: '<p>{{name}} 様</p><p>「<strong>{{title}}</strong>」({{number}})の返却期限は <strong>{{date}}</strong> です。ご確認ください。</p>' },
  overdue: { label: '返却期限の超過', when: '毎朝9時', vars: ['name', 'title', 'number', 'date', 'app'], subject: '【返却期限超過】{{title}}({{date}})',
    body: '<p>{{name}} 様</p><p>「<strong>{{title}}</strong>」({{number}})の返却期限は <strong>{{date}}</strong> です(超過しています)。早めにご返却ください。</p>' },
  request_arrived: { label: 'リクエストした本の入荷', when: '蔵書に登録したとき', vars: ['name', 'title', 'app'], subject: '【リクエストの本が入りました】{{title}}',
    body: '<p>{{name}} 様</p><p>リクエストいただいた「<strong>{{title}}</strong>」が蔵書に入りました。</p>' },
  purchase_request: { label: '新しい購入リクエスト(管理者あて)', when: 'リクエストを受け付けたとき', vars: ['requester', 'title', 'authors', 'isbn', 'memo', 'app'], subject: '【購入リクエスト】{{title}}',
    body: '<p>{{requester}} さんから購入リクエストがありました。</p><ul><li>書名: {{title}}</li><li>著者: {{authors}}</li><li>ISBN/JAN: {{isbn}}</li><li>ひとこと: {{memo}}</li></ul><p>管理画面の「購入リクエスト」で確認してください。</p>' },
};
export const isTemplateKind = (v: string): v is TemplateKind => Object.hasOwn(TEMPLATES, v);
export const templateKey = (k: TemplateKind) => 'mailtpl:' + k;

export async function loadTemplate(db: D1Database, kind: TemplateKind): Promise<Template & { custom: boolean }> {
  const d = TEMPLATES[kind], raw = await getSetting(db, templateKey(kind));
  try {
    const t = raw ? JSON.parse(raw) as Partial<Template> : null;
    if (t?.subject && t.body) return { subject: t.subject, body: t.body, mode: t.mode === 'html' ? 'html' : 'editor', custom: true };
  } catch { /* 壊れていたら初期の内容を使う */ }
  return { subject: d.subject, body: d.body, mode: 'editor', custom: false };
}

const VAR = /\{\{\s*(\w+)\s*\}\}/g;
export interface Rendered { subject: string; html: string; text: string }
/** {{name}} などを差し込む。本文では値をHTMLとして扱わない */
export function fillMail(subject: string, body: string, vars: Record<string, string>, baseUrl = ''): Rendered {
  const html = cleanHtml(body.replace(VAR, (_, k) => escHtml(vars[k] ?? '')), baseUrl);
  return { subject: subject.replace(VAR, (_, k) => vars[k] ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200), html, text: htmlToText(html) };
}
/** サイトの通知には宛名を入れない */
export const noticeText = (text: string) => text.replace(/^[^\n]{0,80}様\n+/, '');
