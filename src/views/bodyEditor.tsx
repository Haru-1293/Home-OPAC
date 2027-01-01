/** メール本文の入力欄。public/mailedit.js が Toast UI Editor(日本語)に置き換える。読み込めないときはこのまま入力できる */
export const BodyEditor = ({ value = '', mode = 'editor', format = '', rows = 8 }: { value?: string; mode?: 'editor' | 'html'; format?: string; rows?: number }) => (
  <div class="mailbody" data-mode={mode}>
    <div class="modebar" role="group" aria-label="入力方法" hidden><button type="button" data-m="editor">エディター(Markdown対応)</button><button type="button" data-m="html">HTML</button></div>
    <textarea name="body" rows={rows} aria-label="本文">{value}</textarea>
    <div class="editorhost"></div>
    <input type="hidden" name="format" value={format} />
  </div>
);
export const PreviewArea = () => (
  <div class="mailpreview"><div class="hrow"><button type="button" class="secondary small" data-preview hidden>プレビュー</button></div><iframe title="メールのプレビュー" sandbox="" hidden></iframe></div>
);
