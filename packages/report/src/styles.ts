// Self-contained CSS: one light look, the typeface inside the page (font.gen.ts), print styles.
// A field chart: the sales line fills a fresh green field at the top of the page, forest ink on it, and everything under
// it stands on pale paper without boxes around boxes. Blue is a rise, brick a fall, green the ground (direction chosen
// from Refero's style library, "Operate", 2026-12-31). Contrast pairs meet WCAG AA.
import { PHONE_TEXT } from "./charts/geometry.ts";

export const STYLES = `
:root{--bg:#f0f5ee;--paper:#ffffff;--field:#a4e0b1;--ink:#09352e;--muted:#3f6159;--line:#d5e2d6;--grid:#e2ece1;--accent:#0b5c43;--accent-soft:#d3efd9;
--hl:#ffd84d;--hl-soft:#fff2b8;--bad:#a8341b;--good:#0b6b45;--ext:#6b3fa0;--up:#2f6fe0;--s0:#0b5c43;--s1:#2c62c9;--s2:#5a7067;--down:#d2502f;--ago:#7d948a;--tick:#3f6159;
--display:Onest,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;--body:Onest,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;--ease:cubic-bezier(.2,.8,.2,1);color-scheme:light}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;scrollbar-color:var(--ago) transparent;interpolate-size:allow-keywords}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--body);font-size:16px;line-height:1.55;-webkit-font-smoothing:antialiased}
::selection{background:var(--accent);color:var(--paper)}
/* The field. */
.hero{background:var(--field);margin:12px;border-radius:28px;overflow:hidden;padding:22px 0 0}
.hero>.bar,.hero>.say{padding-inline:clamp(20px,3vw,44px)}
.bar{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
.print{font:inherit;font-size:.92rem;font-weight:560;color:var(--ink);background:none;border:1px solid var(--ink);border-radius:99px;padding:6px 16px;cursor:pointer;white-space:nowrap;transition:background-color .2s var(--ease),color .2s var(--ease)}
.print:hover{background:var(--ink);color:var(--field)}
.say{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(0,1fr);gap:12px clamp(24px,4vw,64px);align-items:end;padding-top:clamp(28px,4vw,52px);padding-bottom:8px}
.say:not(:has(.sub)){grid-template-columns:minmax(0,1fr);padding-bottom:44px}
.say h1{font-size:clamp(2.1rem,4.4vw,4.1rem);line-height:1.02;letter-spacing:-.038em}
.hero .num{border-bottom-color:color-mix(in srgb,var(--ink) 45%,transparent)}
.hero h1 .num{border-bottom-width:2px;text-align:left}
.hero .num:hover,.hero .num:focus-visible{background:#ffffff80}
.sub{display:grid;gap:8px;font-size:1.06rem;padding-bottom:6px}
.field{display:block;width:100%;height:auto;margin-top:6px}
.field.narrow{display:none}
@media (max-width:760px){.say{grid-template-columns:minmax(0,1fr)}.field.wide{display:none}.field.narrow{display:block}.hero{margin:8px;border-radius:22px}}
.field .g0{stop-color:#58a5f0;stop-opacity:.55}.field .g1{stop-color:#2f6fe0;stop-opacity:.85}
.field .glow{fill:none;stroke-linecap:round;stroke-linejoin:round}
.field .river{fill:none;stroke:var(--ink);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}
.field .post{stroke:#0b6b45;stroke-opacity:.55;stroke-width:1.5;stroke-dasharray:1 5;stroke-linecap:round}
.field text{font-size:inherit;fill:var(--ink)}
.field .latest{font-weight:640;letter-spacing:-.02em}
.field .stone{fill:#fff;stroke:var(--ink);stroke-width:2}
.field .stone.now{fill:var(--ink)}
.field .halo{fill:none;stroke:var(--ink);stroke-width:2;opacity:0;transition:opacity .15s var(--ease)}
.pt:hover .halo,.pt:focus .halo{opacity:1}
.pt:focus{outline:none}
/* What moved, and whom to call: three open columns under the field. */
.first{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:36px clamp(28px,4vw,60px)}
.first section{align-content:start;gap:2px}
.first ul{list-style:none;padding:0;margin-top:14px;display:grid;gap:14px}
.moves li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px 14px;align-items:baseline}
.who{font-weight:620;overflow-wrap:anywhere}
.amount{font-variant-numeric:tabular-nums}
.track{grid-column:1/-1;height:12px}
.track i{display:block;height:100%;min-width:3px;border-radius:0 6px 6px 0;transform-origin:left}
.track .down{background:var(--down)}.track .up{background:var(--up)}
.calls li{display:grid;gap:1px;padding-bottom:12px;border-bottom:1px solid var(--line)}
.calls li:last-child{border:0}
.why{color:var(--muted)}
.wrap{max-width:1920px;margin:0 auto;padding:48px calc(12px + clamp(12px,3vw,44px)) 88px;display:grid;grid-template-columns:minmax(0,1fr);gap:32px}
/* The source column is there only once a source is open. */
@media (min-width:1000px){.wrap:has(>.evidence:not([hidden])){grid-template-columns:minmax(0,1fr) 400px;align-items:start}.evidence{position:sticky;top:16px;max-height:calc(100vh - 32px);overflow:auto}}
main{display:grid;gap:60px;min-width:0}
h1,h2,h3{font-family:var(--display);margin:0;font-weight:600;letter-spacing:-.02em;text-wrap:balance}
h1{line-height:1.05}
h2{font-size:1.7rem;line-height:1.15;letter-spacing:-.028em}
h3{font-size:1.24rem;line-height:1.28}
p{margin:0;max-width:72ch;text-wrap:pretty}
ul,ol{margin:0;padding-left:1.2em}
section{display:grid;gap:14px}
.muted{color:var(--muted)}
.mono,code,pre{font-family:var(--mono);font-size:.86em}
.panel{background:var(--paper);border-radius:22px;padding:clamp(18px,2.4vw,30px)}
.panel .panel{padding:0;border-radius:0}
.covers{display:grid;gap:2px;font-size:.92rem;overflow-wrap:anywhere}
.lead{font-size:1.12rem}
.checked{display:flex;gap:8px;align-items:flex-start;font-size:.92rem}
.checked.ok{color:var(--good)}
.checked.warn{color:var(--bad)}
.check{width:18px;height:18px;flex:none;margin-top:3px}
.check path{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.tag{font-size:.8rem;border:1px solid var(--line);background:var(--paper);padding:2px 10px;border-radius:99px;color:var(--muted)}
.tag.ok{color:var(--good);border-color:var(--good)}
.tag.warn{color:var(--bad);border-color:var(--bad)}
.bullets{display:grid;gap:10px}
.claim{display:grid;gap:6px}
.claim p{max-width:none}
.grade{font-size:.8rem;color:var(--muted);background:var(--bg);border-radius:4px;padding:1px 7px;margin-left:6px;white-space:nowrap}
.banner{border:1px solid var(--bad);background:var(--paper);border-radius:10px;padding:14px 16px;display:grid;gap:6px}
.banner b{color:var(--bad)}
.finding,.rec{display:grid;gap:16px}
.told{display:grid;gap:14px;align-content:start}
.shown{display:grid;gap:18px;min-width:0;max-width:760px;width:100%;justify-self:end}
.shown:empty{display:none}
@media (min-width:900px){.finding:has(>.shown:not(:empty)){grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);column-gap:44px}.finding .top{grid-column:1/-1}}
@media (max-width:1500px){.wrap:has(>.evidence:not([hidden])) .finding{grid-template-columns:minmax(0,1fr)}.wrap:has(>.evidence:not([hidden])) .shown{justify-self:start}}
.top{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;justify-content:space-between}
.kind{font-size:.84rem;color:var(--muted)}
.finding.sev-high .kind{color:var(--bad)}
.finding.improvement .kind{color:var(--good)}
.drivers{width:100%;border-collapse:collapse;font-size:.92rem;font-variant-numeric:tabular-nums}
.drivers th,.drivers td{text-align:left;padding:4px 8px;border-bottom:1px solid var(--line)}
.files{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.files th,.files td{text-align:left;padding:9px 12px 9px 0;border-bottom:1px solid var(--line)}
.files th{font-weight:500;font-size:.88rem;color:var(--muted)}
.files .r{text-align:right;padding-right:0;white-space:nowrap}
.files tfoot td{font-weight:640;border-bottom:0}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:4px 14px;margin:0}
.kv dt{color:var(--muted);font-size:.9rem}
.kv dd{margin:0}
.reasons{color:var(--muted);font-size:.92rem}
.range{position:relative;height:14px;background:var(--grid);border-radius:7px;margin:6px 0}
.range .band{position:absolute;top:0;bottom:0;background:var(--accent);border-radius:7px;opacity:.85}
.num{font:inherit;font-weight:600;color:inherit;background:none;border:0;border-bottom:1px dotted var(--accent);padding:0 1px;cursor:pointer}
.nw{white-space:nowrap}
.num:hover,.num:focus-visible{background:var(--hl-soft)}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.cite{font-family:inherit;font-size:.8rem;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:99px;padding:2px 10px;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
.cite:hover{border-color:var(--accent)}
.cite[aria-pressed="true"]{background:var(--hl);border-color:var(--hl);color:var(--ink)}
.ext{font-size:.74rem;color:var(--ext);border:1px solid var(--ext);border-radius:4px;padding:0 4px;margin-left:4px}
button:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.evidence{display:grid;gap:12px}
.ev{display:grid;gap:8px}
.ev table{width:100%;border-collapse:collapse;font-size:.85rem;font-variant-numeric:tabular-nums}
.ev th,.ev td{border-bottom:1px solid var(--line);padding:3px 6px;text-align:right}
.ev th:first-child,.ev td:first-child{text-align:left}
.ev tr.hl td{background:var(--hl-soft)}
.ev td.hl{background:var(--hl);color:var(--ink);font-weight:700}
.grid{overflow-x:auto}
.largest{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;margin:6px 0 14px}
.largest :is(th,td){text-align:right;padding:6px;border-bottom:1px solid var(--line)}
.largest :is(th:first-child){text-align:left;overflow-wrap:anywhere}
.grid table{width:100%;border-collapse:collapse;font-size:.9rem;font-variant-numeric:tabular-nums;margin:6px 0 12px}
.grid caption{text-align:left;color:var(--muted);font-size:.85rem;padding-bottom:4px}
.grid th,.grid td{border-bottom:1px solid var(--line);padding:4px 8px;text-align:right}
.grid th:first-child,.grid td:first-child{text-align:left}
.rowid{font-family:var(--mono);font-size:.72rem;color:var(--muted);margin-right:6px}
.doc{white-space:pre-wrap;font-size:.9rem;background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:10px;margin:0}
mark{background:transparent;color:inherit}
mark.hl{background:var(--hl);color:var(--ink)}
.fact-panel{position:fixed;inset:auto 16px 16px auto;width:min(520px,calc(100vw - 32px));max-height:80vh;overflow:auto;z-index:10;box-shadow:0 24px 60px -18px #09352e66;animation:rise .28s var(--ease)}
@keyframes rise{from{opacity:0;transform:translateY(14px)}}
.fact-panel .fp-value{font-family:var(--display);font-size:2.2rem;letter-spacing:-.03em;font-weight:640}
.tech .kv{margin:8px 0}
.fact-panel .sql{white-space:pre-wrap;background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:10px}
.close{float:right;font:inherit;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:99px;cursor:pointer;padding:4px 14px}
.list{display:grid;gap:8px}
.verify-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.stat{border:1px solid var(--line);border-radius:6px;padding:10px;background:var(--paper)}
.stat b{display:block;font-size:1.3rem;font-family:var(--display)}
.hint{color:var(--muted);font-size:.86rem}
h3 .muted{font-weight:400}
.note{background:var(--hl-soft);border-radius:6px;padding:8px 12px;max-width:none}
.toc{display:grid;gap:12px;list-style:none;padding:16px 0 0;border-top:1px solid var(--line)}
.toc a{font-weight:600;text-underline-offset:3px}
.toc .how-much{display:block;color:var(--muted);font-size:.94rem}
a{color:var(--accent)}
.finding,.rec,section{scroll-margin-top:16px}
/* One card, thin lines between the figures. */
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:1px;background:var(--paper);border-radius:22px;overflow:hidden}
.tile{display:flex;flex-direction:column;gap:4px;min-width:0}
.tile.panel{border-radius:0;outline:1px solid var(--line)}
.tile h3{font-size:.92rem;font-weight:600;color:var(--muted)}
.tile .big{font-family:var(--display);font-size:2.1rem;letter-spacing:-.03em;line-height:1.2;overflow-wrap:anywhere}
.tile .delta{font-size:.88rem}
.tile .base{display:block}
.tile .num{background:none;font-weight:600}
.tile .big .num{font-weight:600;text-align:left}
.tile .hint{margin-top:auto}
.tile .hint b{color:var(--ink)}
.spark{width:100%;height:36px;margin:6px 0 2px}
svg .ln{fill:none;stroke:var(--up);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
svg .ln.ago{stroke:var(--ago)}
svg .bar{fill:var(--up)}
svg .bar.mk{fill:var(--down)}
svg .bar.from{opacity:.55}
svg .dot{fill:var(--up);stroke:var(--paper);stroke-width:2}
svg .dot.mk{fill:var(--down)}
svg .dot.ago{fill:var(--ago)}
svg .rule{stroke:var(--line);stroke-width:1;stroke-dasharray:3 4}
svg .rule.zero{stroke:var(--ago);stroke-dasharray:none}
svg text{font-family:var(--body);font-size:12px;fill:var(--tick)}
svg .ax{font-variant-numeric:tabular-nums}
svg .val{font-weight:700;fill:var(--ink);paint-order:stroke;stroke:var(--paper);stroke-width:4px;stroke-linejoin:round}
.chart{margin:0;display:grid;gap:6px;min-width:0}
.chart svg{width:100%;height:auto;overflow:visible}
/* The drawing scales with the page, so on a phone its text is set larger and moved clear of the points. */
@media (max-width:600px){.chart svg{margin-bottom:8px}.chart svg text{font-size:${PHONE_TEXT}px}.chart svg .when{transform:translateY(16px)}.chart svg .mid{display:none}
.chart svg .low{transform:translateY(8px)}.drivers th,.drivers td{padding:4px}}
.chart figcaption{font-size:.86rem;color:var(--muted)}
.key{display:inline-block;width:14px;height:3px;border-radius:2px;vertical-align:middle;margin-left:4px}
.key.cur{background:var(--up);margin-left:0}
.key.ago{background:var(--ago)}
.key.mk{width:9px;height:9px;border-radius:50%;background:var(--down)}
.pt{cursor:pointer}
.pt rect{fill:transparent}
.pt .cross{stroke:var(--ago);stroke-width:1}
.pt .cross,.pt .dot{opacity:0}
.pt:hover .cross,.pt:hover .dot,.pt:focus .cross,.pt:focus .dot{opacity:1}
.tip{position:fixed;z-index:20;background:var(--ink);color:var(--paper);font-size:.9rem;padding:7px 13px;border-radius:99px;pointer-events:none;max-width:calc(100vw - 16px)}
.numbers summary,summary.hint{cursor:pointer;font-size:.86rem;color:var(--muted)}
.numbers .grid{max-height:320px;overflow:auto}
.dbar{display:block;position:relative;height:14px;min-width:120px}
.dbar::before{content:"";position:absolute;left:50%;top:-4px;bottom:-4px;width:1px;background:var(--ago)}
.dbar i{position:absolute;top:0;bottom:0}
.dbar .up{left:50%;background:var(--up);border-radius:0 4px 4px 0}
.dbar .down{right:50%;background:var(--down);border-radius:4px 0 0 4px}
.grid .barcol{text-align:center;width:34%}
@media (max-width:600px){.dbar{min-width:48px}.grid .barcol{width:20%}.drivers{font-size:.84rem}.drivers .num{white-space:nowrap}}
.muted .dbar i{opacity:.45}
.drivers tfoot th,.drivers tfoot td{border-top:1px solid var(--ink);font-weight:700}
.sbar{display:flex;gap:2px;height:28px}
.sbar span{border-radius:4px;min-width:3px;flex-basis:0;color:#fff;font-size:.8rem;font-weight:600;line-height:28px;padding-left:8px;overflow:visible;cursor:pointer}
.sbar span:empty{padding:0}
.s0{background:var(--s0)}.s1{background:var(--s1)}.s2{background:var(--s2)}
.legend{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:4px 18px;font-size:.88rem;color:var(--muted)}
.legend .key{width:10px;height:10px;margin:0 4px 0 0}
.range .zero{position:absolute;top:-3px;bottom:-3px;width:1px;background:var(--muted)}
@supports (interpolate-size:allow-keywords){details::details-content{block-size:0;overflow:clip;transition:block-size .3s var(--ease),content-visibility .3s allow-discrete}details[open]::details-content{block-size:auto}}
.made>summary{cursor:pointer;font-weight:600;padding:16px 0;border-top:1px solid var(--line)}
.made-body{display:grid;gap:36px;padding-top:12px}
#aa-ev-back{float:none;justify-self:start}
@media (min-width:1000px){#aa-ev-back{display:none}}
@media (prefers-reduced-motion:no-preference){
.river{stroke-dasharray:1;animation:draw 1.1s var(--ease) both}
.glow{animation:bloom 1.4s var(--ease) both}
.track i{animation:grow .7s var(--ease) both}
html{scroll-behavior:smooth}
}
@keyframes draw{from{stroke-dashoffset:1}}
@keyframes bloom{from{opacity:0}}
@keyframes grow{from{transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after,::details-content{animation:none!important;transition:none!important}}
@media (forced-colors:active){.dbar i,.track i,.sbar span,.key{forced-color-adjust:none}}
@media print{
  /* Closed parts hold the evidence, so they print; only a metric's SQL stays closed. */
  details:not(.src)::details-content{content-visibility:visible;display:block}
  details:not(.src)::details-content{block-size:auto}
  .print,.pt{display:none}
  .hero{margin:0;border-radius:14px}
  .say{grid-template-columns:1.45fr 1fr}
  .first{grid-template-columns:repeat(3,1fr);gap:20px}
  .finding{display:block!important}
  .finding>*{margin-bottom:10px}
  *{animation:none!important;transition:none!important}
  .numbers .grid{max-height:none;overflow:visible}
  .tiles{grid-template-columns:repeat(3,1fr)}
  .tip{display:none!important}
  *{print-color-adjust:exact}
  body{background:#fff;color:#000}
  .wrap{display:block;padding:0}
  .evidence,.fact-panel,.hint-click{display:none!important}
  .panel{border:1px solid #bbb;padding:14px;break-inside:avoid}
  .num{background:none;border:0;font-weight:700}
  .cite{border-color:#999;background:#fff}
  h2{break-after:avoid}
}
`;
