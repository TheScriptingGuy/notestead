const esc = s => s.replace(/[\u0080-￿]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const asciiJson = v => esc(JSON.stringify(v));
let n = 0, bad = 0;
for (let cp = 0; cp <= 0x10ffff; cp++) {
  if (cp >= 0xd800 && cp <= 0xdfff) continue;
  const s = `a${String.fromCodePoint(cp)}b`;
  const j = asciiJson({ body: s });
  if (!/^[\x00-\x7f]*$/.test(j) || JSON.parse(j).body !== s) bad++;
  n++;
}
console.log('all scalar values:', n, 'bad:', bad);
const lone = 'x\ud800y';
console.log('lone surrogate via escaped JSON survives as lone:', JSON.parse(asciiJson({ b: lone })).b === lone,
  '| via UTF-8 transport becomes U+FFFD:', Buffer.from(JSON.stringify({ b: lone })).toString('utf8').includes('�'),
  '| toWellFormed first matches UTF-8 transport:', JSON.parse(asciiJson({ b: lone.toWellFormed() })).b === JSON.parse(Buffer.from(JSON.stringify({ b: lone })).toString()).b);
// lexical transform on an already-decoded JSON text (gateway form): same value as parsing the original
const text = JSON.stringify({ title: 'Δ 😀', body: 'é "\\' , n: 1e21, z: -0 });
console.log('lexical escape of a JSON text parses equal:', JSON.stringify(JSON.parse(esc(text))) === JSON.stringify(JSON.parse(text)), '| non-ASCII outside a string stays invalid:', (() => { try { JSON.parse(esc('{"a":1}é')); return 'parsed'; } catch { return 'SyntaxError'; } })());
