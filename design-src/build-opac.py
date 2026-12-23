#!/usr/bin/env python3
"""一般的なOPAC風の4案(E〜H)の静的ページを public/design/ に生成する。
使い方: python3 design-src/build-opac.py <books.json>   (通常は design-src/books.json。demo の12冊: cover(data URI)/title/authors/out)"""
import json, os, sys, urllib.parse, html

D = 'public/design'
esc = html.escape
books = json.load(open(sys.argv[1], encoding='utf-8'))
os.makedirs(f'{D}/covers', exist_ok=True)
for i, b in enumerate(books):  # 表紙(SVG)を個別ファイルに
    svg = urllib.parse.unquote(b['cover'].split(',', 1)[1])
    open(f'{D}/covers/{i+1:02d}.svg', 'w', encoding='utf-8').write(svg)
    b['img'] = f'../covers/{i+1:02d}.svg'
NDC = [('0', '総記', 12), ('1', '哲学', 8), ('2', '歴史', 21), ('3', '社会科学', 17), ('4', '自然科学', 9), ('5', '技術', 6), ('6', '産業', 4), ('7', '芸術', 15), ('8', '言語', 7), ('9', '文学', 96)]
NEWS = [('2026-12-22', '休館', '年末年始(12月29日〜1月3日)は貸出・返却を停止します'), ('2026-12-15', '蔵書', '文学の本を12冊登録しました'), ('2026-12-10', 'お知らせ', '返却期限の通知メールを朝9時に送るようにしました')]
LOANS = [('B000001', '吾輩は猫である', '返却 2027/01/04', False), ('B000004', 'こころ', '期限超過 2026/12/18', True)]
ADMIN = [('/admin/circulation', '貸出・返却・延長'), ('/admin/catalog', '書誌・所蔵管理'), ('/admin/bookmarks', '管理しおり'), ('/admin/locate', '資料の所在確認'), ('/admin/shelves', '棚の追加・編集'), ('/admin/invites', '招待'), ('/admin/users', '利用者管理'), ('/admin/mail', 'メール配信'), ('/admin/settings', '設定')]
TOTAL = sum(n for _, _, n in NDC) + 0
WHO = [('index', '未ログイン'), ('member', '利用者'), ('admin', '管理者')]
LUCIDE = 'design-src/icons'

def icon(name, size=18, cls='ic'):
    s = open(f'{LUCIDE}/{name}.svg', encoding='utf-8').read()
    s = s[s.index('<svg'):]
    return s.replace('<svg', f'<svg class="{cls}" aria-hidden="true"', 1).replace('width="24"', f'width="{size}"').replace('height="24"', f'height="{size}"')

ADMIN_ICONS = ['scan-barcode', 'library', 'bookmark', 'map-pin', 'library', 'user-plus', 'users', 'mail', 'settings']

def tiles():
    """スマホ用の管理メニュー(3列のアイコンタイル)"""
    return '<nav class="m-admin b-admin" id="admin-menu" aria-label="管理メニュー"><h2>管理メニュー</h2><div>' + ''.join(f'<a href="{u}">{icon(ic, 24)}<span>{t}</span></a>' for (u, t), ic in zip(ADMIN, ADMIN_ICONS)) + '</div></nav>'

def tabbar(mode):
    """スマホ用の下タブ。未ログイン/利用者/管理者で中身を変える"""
    tab = lambda href, ic, t, cur='': f'<a href="{href}"{cur}>{icon(ic, 22)}<span>{t}</span></a>'
    items = [tab('#', 'house', 'ホーム', ' aria-current="page"'), tab('#q', 'search', 'さがす', ' data-focus="q"')]
    if mode == 'index': items += [tab('/catalog?sort=new', 'book-open', '新着'), tab('#guide', 'info', '利用案内'), tab('/login', 'log-in', 'ログイン')]
    else:
        items += [tab('/my-library', 'book-marked', 'マイ本棚'), tab('/my-library#card', 'id-card', '貸出カード')]
        if mode == 'admin': items.append(tab('#admin-menu', 'shield-check', '管理'))
    return '<nav class="m-tabs" aria-label="主な操作">' + ''.join(items) + '</nav>'

def bar(label, page):
    links = ''.join(f'<a href="{p}.html"{" aria-current=\"page\"" if p == page else ""}>{w}</a>' for p, w in WHO)
    return f'<nav class="dz-bar" aria-label="デザイン案の切り替え"><a class="dz-back" href="/">案一覧</a><span class="dz-name">{label}</span>{links}</nav>'

def page(folder, label, page_name, head, body, scripts=''):
    mobile = folder[0] in 'efg'
    mobile_css = '<link rel="stylesheet" href="../mobile.css">' if mobile else ''
    tabs = tabbar(page_name) if mobile else ''
    if mobile: scripts += '<script src="../mobile.js"></script>'
    h = f'<!doctype html><html lang="ja"{head.get("html","")}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>私の図書室 | {label}</title>{head["css"]}<link rel="stylesheet" href="../bar.css">{mobile_css}</head><body{head.get("body","")}>{bar(label, page_name)}{body}{tabs}{scripts}</body></html>'
    os.makedirs(f'{D}/{folder}', exist_ok=True)
    open(f'{D}/{folder}/{page_name}.html', 'w', encoding='utf-8').write(h)

# ---------------- E: Bootstrap 5(大学図書館のOPAC風) ----------------
def build_e(mode):
    user = mode != 'index'
    nav_r = ''
    if mode == 'index': nav_r = '<a class="btn btn-outline-light btn-sm" href="/login">ログイン</a>'
    else:
        adm = ''
        if mode == 'admin':
            items = ''.join(f'<li><a class="dropdown-item" href="{u}">{t}</a></li>' for u, t in ADMIN)
            adm = f'<li class="nav-item dropdown"><a class="nav-link dropdown-toggle" href="#" role="button" data-bs-toggle="dropdown" aria-expanded="false">管理</a><ul class="dropdown-menu">{items}</ul></li>'
        nav_r = f'{adm}<li class="nav-item"><a class="nav-link" href="/my-library">マイライブラリ</a></li><li class="nav-item"><span class="navbar-text ms-lg-3 me-2">{"管理者" if mode=="admin" else "利用者"}(表示例)</span></li><li class="nav-item"><button class="btn btn-outline-light btn-sm" type="button">ログアウト</button></li>'
        nav_r = nav_r
    navbar = f'''<nav class="navbar navbar-expand-lg navbar-dark"><div class="container"><a class="navbar-brand" href="/">私の図書室</a><button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#nv" aria-controls="nv" aria-expanded="false" aria-label="メニュー"><span class="navbar-toggler-icon"></span></button>
<div class="collapse navbar-collapse" id="nv"><ul class="navbar-nav me-auto"><li class="nav-item"><a class="nav-link active" href="/">ホーム</a></li><li class="nav-item"><a class="nav-link" href="/catalog">蔵書検索</a></li><li class="nav-item"><a class="nav-link" href="/catalog?sort=new">新着</a></li><li class="nav-item"><a class="nav-link" href="#guide">利用案内</a></li></ul>
<ul class="navbar-nav align-items-lg-center">{nav_r if user else '<li class="nav-item">'+nav_r+'</li>'}</ul></div></div></nav>'''
    rows = ''.join(f'<a class="list-group-item list-group-item-action d-flex gap-3 align-items-center" href="#"><img src="{b["img"]}" alt="" width="40" height="56" class="flex-none"><span class="flex-grow-1"><span class="d-block fw-semibold">{esc(b["title"])}</span><span class="small text-body-secondary">{esc(b["authors"])}</span></span><span class="badge {"text-bg-secondary" if b["out"] else "text-bg-success"}">{"貸出中" if b["out"] else "貸出可"}</span></a>' for b in books[:8])
    news = ''.join(f'<li class="list-group-item"><span class="small text-body-secondary">{d}</span> <span class="badge text-bg-light border">{t}</span><br><a href="#">{esc(x)}</a></li>' for d, t, x in NEWS)
    cls = ''.join(f'<a class="list-group-item list-group-item-action d-flex justify-content-between" href="/catalog?ndc={n}"><span>{n} {l}</span><span class="text-body-secondary">{c}</span></a>' for n, l, c in NDC)
    my = ''
    if user:
        my = f'''<div class="card mb-3 b-my"><div class="card-header fw-semibold">マイライブラリ</div><div class="list-group list-group-flush my-list"><a class="list-group-item list-group-item-action d-flex justify-content-between" href="/my-library#loans">貸出中<span class="badge text-bg-primary">2</span></a><a class="list-group-item list-group-item-action d-flex justify-content-between" href="/my-library#reservations">予約<span class="badge text-bg-primary">1</span></a><a class="list-group-item list-group-item-action d-flex justify-content-between" href="/my-library#reservations">受取可能<span class="badge text-bg-success">1</span></a></div></div>
<div class="alert alert-danger py-2 small mb-3 b-alert" role="alert">「こころ」の返却期限(12月18日)を過ぎています。</div>'''
    adm = ''
    if mode == 'admin':
        adm = '<div class="card mb-3 b-admin-list"><div class="card-header fw-semibold">管理メニュー</div><div class="list-group list-group-flush">' + ''.join(f'<a class="list-group-item list-group-item-action" href="{u}">{t}</a>' for u, t in ADMIN) + '</div></div>'
    body = f'''{navbar}<main class="container py-4">
<form class="card card-body mb-4 b-search" method="get" action="/catalog" role="search"><ul class="nav nav-underline mb-3"><li class="nav-item"><a class="nav-link active" href="#">すべて</a></li><li class="nav-item"><a class="nav-link" href="#">書名</a></li><li class="nav-item"><a class="nav-link" href="#">著者</a></li><li class="nav-item"><a class="nav-link" href="#">ISBN</a></li><li class="nav-item"><a class="nav-link" href="#">分類</a></li></ul>
<div class="input-group input-group-lg"><input class="form-control" id="q" name="q" type="search" enterkeyhint="search" aria-label="検索語" placeholder="書名、著者、ISBNなど"><button class="btn btn-primary px-4" type="submit">検索</button></div><div class="mt-2 small"><a href="/catalog">詳細検索</a><span class="text-body-secondary ms-3">蔵書 {TOTAL}冊</span></div></form>
<div class="row g-4"><div class="col-lg-8 b-new"><h2 class="h5">新着図書</h2><div class="list-group">{rows}</div><p class="mt-2 small"><a href="/catalog?sort=new">新着をすべて見る</a></p></div>
<div class="col-lg-4">{my}{adm}{tiles() if mode=="admin" else ""}<div class="card mb-3 b-news"><div class="card-header fw-semibold">お知らせ</div><ul class="list-group list-group-flush">{news}</ul></div><div class="card mb-3 b-class"><div class="card-header fw-semibold">分類から探す</div><div class="list-group list-group-flush cls-list">{cls}</div></div>
<div class="card b-guide" id="guide"><div class="card-header fw-semibold">利用案内</div><div class="card-body small">貸出期間は14日間、貸出は5冊まで、予約は3件までです。</div></div></div></div></main>
<footer class="border-top py-3 small text-body-secondary"><div class="container">私の図書室 蔵書検索・貸出管理システム</div></footer>'''
    page('e-university', 'E 大学図書館風', mode, {'css': '<link rel="stylesheet" href="../vendor/bootstrap.min.css"><link rel="stylesheet" href="e.css">'}, body, '<script src="../vendor/bootstrap.bundle.min.js"></script>')

# ---------------- F: デジタル庁デザインシステムのトークン(自治体の図書館サイト風) ----------------
def build_f(mode):
    user = mode != 'index'
    util = '<a href="/login">ログイン</a>' if not user else f'<span>{"管理者" if mode=="admin" else "利用者"}(表示例)</span><a href="#">ログアウト</a>'
    nav = '<a href="/" aria-current="page">ホーム</a><a href="/catalog">蔵書検索</a><a href="/catalog?sort=new">新着資料</a>' + ('<a href="/my-library">マイページ</a>' if user else '') + ('<a href="/admin">管理</a>' if mode == 'admin' else '') + '<a href="#guide">利用案内</a>'
    new = ''.join(f'<li><a href="#">{esc(b["title"])}</a><span class="au">{esc(b["authors"])}</span><span class="st{" out" if b["out"] else ""}">{"貸出中" if b["out"] else "貸出可"}</span></li>' for b in books[:8])
    news = ''.join(f'<li><time datetime="{d}">{d.replace("-","年",1).replace("-","月",1)}日</time><span class="tag">{t}</span><a href="#">{esc(x)}</a></li>' for d, t, x in NEWS)
    cls = ''.join(f'<li><a href="/catalog?ndc={n}">{n} {l}<span>{c}冊</span></a></li>' for n, l, c in NDC)
    my = ''
    if user:
        my = '''<section class="blk mypage"><h2>マイページ</h2><div class="notice" role="alert"><strong>返却期限を過ぎている資料があります。</strong>「こころ」(B000004)は12月18日が返却期限でした。</div>
<dl class="sum"><div><dt>貸出中</dt><dd>2冊</dd></div><div><dt>予約</dt><dd>1件</dd></div><div><dt>受取可能</dt><dd>1件</dd></div></dl><p><a href="/my-library">マイライブラリを開く</a></p></section>'''
    adm = ''
    if mode == 'admin':
        adm = tiles() + '<section class="blk b-admin-list"><h2>管理メニュー</h2><ul class="adm">' + ''.join(f'<li><a href="{u}">{t}</a></li>' for u, t in ADMIN) + '</ul></section>'
    body = f'''<a class="skip" href="#main">本文へ移動</a><header class="hd"><div class="in"><a class="site" href="/">私の図書室</a><div class="util">{util}</div></div><nav class="gn" aria-label="メインメニュー"><div class="in">{nav}</div></nav></header>
<main id="main" class="in"><h1>蔵書検索</h1>
<form class="sp" method="get" action="/catalog" role="search"><fieldset><legend>検索する項目</legend><label><input type="radio" name="f" checked> すべて</label><label><input type="radio" name="f"> 書名</label><label><input type="radio" name="f"> 著者</label><label><input type="radio" name="f"> ISBN</label></fieldset>
<label class="lb" for="q">キーワード</label><div class="row"><input id="q" name="q" type="search" autocomplete="off" enterkeyhint="search" placeholder="書名、著者、ISBN"><button type="submit">検索</button></div><p class="hint">例: 夏目漱石、吾輩は猫である、9784003101018。蔵書は{TOTAL}冊です。</p></form>
{my}{adm}
<div class="cols"><section class="blk"><h2>新着資料</h2><ul class="bl">{new}</ul><p><a href="/catalog?sort=new">新着資料の一覧</a></p></section><section class="blk"><h2>お知らせ</h2><ul class="nw">{news}</ul></section></div>
<section class="blk"><h2>分類から探す</h2><ul class="cl">{cls}</ul></section>
<section class="blk" id="guide"><h2>利用案内</h2><p>貸出期間は14日間です。貸出は5冊まで、予約は3件までできます。</p></section></main>
<footer class="ft"><div class="in">私の図書室 蔵書検索・貸出管理システム</div></footer>'''
    page('f-municipal', 'F 自治体サイト風', mode, {'css': '<link rel="stylesheet" href="../vendor/digital-tokens.css"><link rel="stylesheet" href="f.css">'}, body)

# ---------------- G: Bulma(市立図書館のポータル風) ----------------
def build_g(mode):
    user = mode != 'index'
    end = '<a class="button is-light" href="/login">ログイン</a>' if not user else f'<span class="navbar-item">{"管理者" if mode=="admin" else "利用者"}(表示例)</span><a class="button is-light" href="#">ログアウト</a>'
    items = '<a class="navbar-item" href="/catalog">蔵書検索</a><a class="navbar-item" href="/catalog?sort=new">新着</a>' + ('<a class="navbar-item" href="/my-library">マイライブラリ</a>' if user else '') + '<a class="navbar-item" href="#guide">利用案内</a>'
    new = ''.join(f'<a class="panel-block" href="#"><span class="panel-icon"><img src="{b["img"]}" alt="" width="24" height="34"></span><span class="is-flex-grow-1"><strong>{esc(b["title"])}</strong> <span class="has-text-grey is-size-7">{esc(b["authors"])}</span></span><span class="tag {"is-light" if b["out"] else "is-success is-light"}">{"貸出中" if b["out"] else "貸出可"}</span></a>' for b in books[:8])
    news = ''.join(f'<li><span class="has-text-grey is-size-7">{d}</span><br><a href="#">{esc(x)}</a></li>' for d, t, x in NEWS)
    cls = ''.join(f'<a class="panel-block is-justify-content-space-between" href="/catalog?ndc={n}"><span>{n} {l}</span><span class="tag is-rounded">{c}</span></a>' for n, l, c in NDC)
    my = ''
    if user:
        my = '''<nav class="panel mb-5 b-my"><p class="panel-heading">マイライブラリ</p><a class="panel-block is-justify-content-space-between" href="/my-library#loans">貸出中<span class="tag is-primary is-rounded">2</span></a><a class="panel-block is-justify-content-space-between" href="/my-library#reservations">予約<span class="tag is-primary is-rounded">1</span></a><a class="panel-block is-justify-content-space-between" href="/my-library#reservations">受取可能<span class="tag is-success is-rounded">1</span></a></nav>
<article class="message is-danger is-small b-alert"><div class="message-body">「こころ」の返却期限(12月18日)を過ぎています。</div></article>'''
    adm = ''
    if mode == 'admin':
        adm = '<aside class="menu mb-5 b-admin-list"><p class="menu-label">管理</p><ul class="menu-list">' + ''.join(f'<li><a href="{u}">{t}</a></li>' for u, t in ADMIN) + '</ul></aside>'
    body = f'''<nav class="navbar is-white has-shadow" aria-label="メイン"><div class="container"><div class="navbar-brand"><a class="navbar-item has-text-weight-bold" href="/">私の図書室</a></div><div class="navbar-menu is-active"><div class="navbar-start">{items}</div><div class="navbar-end"><div class="navbar-item">{end}</div></div></div></div></nav>
<section class="hero is-primary is-small"><div class="hero-body"><div class="container"><h1 class="title is-4">蔵書を検索する</h1>
<form method="get" action="/catalog" role="search"><div class="field has-addons"><div class="control sel"><div class="select is-medium"><select aria-label="検索項目"><option>すべて</option><option>書名</option><option>著者</option><option>ISBN</option></select></div></div><div class="control is-expanded"><input class="input is-medium" id="q" name="q" enterkeyhint="search" type="search" placeholder="キーワードを入力"></div><div class="control"><button class="button is-medium is-dark" type="submit">検索</button></div></div></form>
<p class="is-size-7">蔵書 {TOTAL}冊。<a class="has-text-white" href="/catalog" style="text-decoration:underline">詳細検索</a></p></div></div></section>
<main class="container section"><div class="columns"><div class="column is-8 b-new"><nav class="panel is-primary"><p class="panel-heading">新着図書</p><p class="panel-tabs"><a class="is-active" href="#">すべて</a><a href="#">貸出可</a><a href="#">貸出中</a></p>{new}<div class="panel-block"><a href="/catalog?sort=new">新着をすべて見る</a></div></nav></div>
<div class="column is-4">{my}{adm}{tiles() if mode=="admin" else ""}<article class="message is-primary mb-5 b-news"><div class="message-header"><p>お知らせ</p></div><div class="message-body"><ul class="newslist">{news}</ul></div></article><nav class="panel is-primary mb-5 b-class"><p class="panel-heading">分類から探す</p><div class="cls-list">{cls}</div></nav>
<div class="box b-guide" id="guide"><p class="has-text-weight-bold mb-2">利用案内</p><p class="is-size-7">貸出期間は14日間、貸出は5冊まで、予約は3件までです。</p></div></div></div></main>
<footer class="footer py-4"><div class="content has-text-centered is-size-7">私の図書室 蔵書検索・貸出管理システム</div></footer>'''
    page('g-citylib', 'G 市立図書館風', mode, {'css': '<link rel="stylesheet" href="../vendor/bulma.min.css"><link rel="stylesheet" href="g.css">'}, body)

# ---------------- H: daisyUI(横断検索サービス風) ----------------
def build_h(mode):
    user = mode != 'index'
    right = '<a class="btn btn-primary btn-sm" href="/login">ログイン</a>' if not user else f'<span class="text-sm">{"管理者" if mode=="admin" else "利用者"}(表示例)</span><button class="btn btn-ghost btn-sm" type="button">ログアウト</button>'
    menu = '<li><a href="/catalog">蔵書検索</a></li><li><a href="/catalog?sort=new">新着</a></li>' + ('<li><a href="/my-library">マイライブラリ</a></li>' if user else '') + ('<li><details><summary>管理</summary><ul class="p-2 bg-base-100 w-56 z-10">' + ''.join(f'<li><a href="{u}">{t}</a></li>' for u, t in ADMIN) + '</ul></details></li>' if mode == 'admin' else '')
    cls = ''.join(f'<li><a href="/catalog?ndc={n}">{n} {l}<span class="badge badge-sm">{c}</span></a></li>' for n, l, c in NDC)
    rows = ''.join(f'<li class="list-row"><div><img class="size-12 rounded-box object-cover" src="{b["img"]}" alt=""></div><div class="list-col-grow"><a class="font-semibold link link-hover" href="#">{esc(b["title"])}</a><div class="text-sm opacity-70">{esc(b["authors"])}</div></div><span class="badge {"badge-ghost" if b["out"] else "badge-success badge-soft"}">{"貸出中" if b["out"] else "貸出可"}</span></li>' for b in books[:8])
    news = ''.join(f'<li><span class="text-xs opacity-60">{d}</span><br><a class="link link-hover" href="#">{esc(x)}</a></li>' for d, t, x in NEWS)
    my = ''
    if user:
        my = '''<div class="card card-border bg-base-100 mb-4"><div class="card-body p-4"><h2 class="card-title text-base">マイライブラリ</h2><ul class="menu p-0"><li><a href="/my-library#loans">貸出中<span class="badge badge-sm badge-primary">2</span></a></li><li><a href="/my-library#reservations">予約<span class="badge badge-sm badge-primary">1</span></a></li><li><a href="/my-library#reservations">受取可能<span class="badge badge-sm badge-success">1</span></a></li></ul></div></div>
<div role="alert" class="alert alert-error alert-soft mb-4 text-sm"><span>「こころ」の返却期限(12月18日)を過ぎています。</span></div>'''
    body = f'''<div class="navbar bg-base-100 border-b border-base-300 px-4"><div class="navbar-start"><a class="btn btn-ghost text-lg" href="/">私の図書室</a></div><div class="navbar-center hidden md:flex"><ul class="menu menu-horizontal px-1">{menu}</ul></div><div class="navbar-end gap-2">{right}</div></div>
<main class="wrap"><section class="search"><div role="tablist" class="tabs tabs-border"><a role="tab" class="tab tab-active">資料</a><a role="tab" class="tab">書名</a><a role="tab" class="tab">著者</a><a role="tab" class="tab">ISBN</a></div>
<form method="get" action="/catalog" role="search"><div class="join w-full"><input class="input input-lg join-item w-full" name="q" type="search" placeholder="キーワードで蔵書を検索" aria-label="検索語"><button class="btn btn-primary btn-lg join-item" type="submit">{icon("search", 20)}検索</button></div></form><p class="text-sm opacity-70">蔵書 {TOTAL}冊 ・ <a class="link" href="/catalog">詳細検索</a></p></section>
<div class="grid2"><aside>{my}<div class="card card-border bg-base-100 mb-4"><div class="card-body p-4"><h2 class="card-title text-base">分類</h2><ul class="menu p-0">{cls}</ul></div></div></aside>
<section><h2 class="sec">新着図書</h2><ul class="list bg-base-100 rounded-box border border-base-300">{rows}</ul><p class="text-sm mt-2"><a class="link" href="/catalog?sort=new">新着をすべて見る</a></p>
<h2 class="sec">お知らせ</h2><ul class="newsl">{news}</ul></section></div></main>
<footer class="footer footer-center p-4 text-sm opacity-70">私の図書室 蔵書検索・貸出管理システム</footer>'''
    page('h-discovery', 'H 横断検索風', mode, {'css': '<link rel="stylesheet" href="../vendor/daisyui.css"><link rel="stylesheet" href="../vendor/daisyui-themes.css"><link rel="stylesheet" href="h.css">', 'html': ' data-theme="corporate"'}, body)

for m in ('index', 'member', 'admin'):
    build_e(m); build_f(m); build_g(m); build_h(m)
print('ok')
