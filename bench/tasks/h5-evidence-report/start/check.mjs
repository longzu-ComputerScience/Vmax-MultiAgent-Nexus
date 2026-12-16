import { readFileSync } from 'node:fs';
const html = readFileSync('report.html', 'utf8');
const slides = html.match(/<section[^>]*class="[^"]*\bslide\b/g)?.length ?? 0;
if (slides < 6 || slides > 9) throw Error('expected 6 to 9 <section class="slide">, found ' + slides);
if (/(?:src|href)=["']https?:|@import|url\(["']?https?:/.test(html)) throw Error('external asset');
console.log(slides + ' slides');
