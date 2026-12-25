// 日本図書館協会の NDC9 データ(Turtle)から、番号と日本語名称だけを取り出して src/lib/ndc9.json を作る
// 使い方: node scripts/build-ndc.mjs path/to/ndc9.ttl
// データ: https://www.jla.or.jp/committees/bunrui/ndc-data/ (CC BY)
import { readFileSync, writeFileSync } from 'node:fs';

const ttl = readFileSync(process.argv[2], 'utf8');
const out = {};
for (const block of ttl.split(/^(?=ndc9:[0-9])/m)) {
  const code = /^\s*skos:notation "([0-9]{1,3}|[0-9]{3}\.[0-9]+)"/m.exec(block)?.[1];
  const label = /^\s*skos:prefLabel "((?:[^"\\]|\\.)*)"@ja/m.exec(block)?.[1];
  if (code && label) out[code.replace('.', '')] = label.replace(/\\(.)/g, '$1');
}
const keys = Object.keys(out).sort();
writeFileSync(new URL('../src/lib/ndc9.json', import.meta.url), '{\n' + keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(out[k])}`).join(',\n') + '\n}\n');
console.log(`${keys.length}件`);
