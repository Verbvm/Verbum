// Verbum «de bolso»: o que roda no próprio aparelho, sem computador e sem internet.
// OCR (Tesseract.js) de fotos, imagens e PDF; leitura de EPUB, TXT e MD; limpeza e estrutura;
// lacunas com proposta e confiança; revisão (regras de estilo e tipografia); tradução opcional
// por um Ollama da rede; exportação em TXT, MD e EPUB; envio do caderno ao Verbum do computador.
// Os cadernos ficam guardados no aparelho (IndexedDB).
"use strict";

const BASE_URL = new URL(".", location.href).href;
const abs = p => new URL(p, BASE_URL).href;

// ------------------------------------------------------------------ armazenamento (IndexedDB)
const Guarda = {
  _db: null,
  abrir() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((ok, erro) => {
      const r = indexedDB.open("verbum-bolso", 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("cadernos", {keyPath: "id"});
        r.result.createObjectStore("imagens");
      };
      r.onsuccess = () => { this._db = r.result; ok(r.result); };
      r.onerror = () => erro(r.error);
    });
  },
  async op(loja, modo, f) {
    const db = await this.abrir();
    return new Promise((ok, erro) => {
      const t = db.transaction(loja, modo), s = t.objectStore(loja);
      const r = f(s);
      t.oncomplete = () => ok(r && "result" in r ? r.result : undefined);
      t.onerror = () => erro(t.error);
    });
  },
  todos() { return this.op("cadernos", "readonly", s => s.getAll()); },
  ler(id) { return this.op("cadernos", "readonly", s => s.get(id)); },
  gravar(c) { c.mudado = Date.now(); return this.op("cadernos", "readwrite", s => s.put(c)); },
  apagar(id) { return this.op("cadernos", "readwrite", s => s.delete(id)); },
  gravarImagem(chave, blob) { return this.op("imagens", "readwrite", s => s.put(blob, chave)); },
  lerImagem(chave) { return this.op("imagens", "readonly", s => s.get(chave)); },
};

// ------------------------------------------------------------------ dados linguísticos (os mesmos do computador)
const Dados = {
  _c: null,
  async carregar() {
    if (this._c) return this._c;
    const ler = async n => (await fetch(abs("dados/" + n))).json();
    const [regras, idiomas, falsos] = await Promise.all([ler("regras_revisao.json"), ler("idiomatismos.json"), ler("falsos_amigos.json")]);
    return (this._c = {regras, idiomas, falsos});
  },
};
const TESS = {pt: "por", fr: "fra", en: "eng", de: "deu", la: "lat", es: "por", it: "lat"};

// ------------------------------------------------------------------ imagem e OCR
async function imagemParaCanvas(fonte, maxLado = 2600) {
  // fotos de celular: respeita a orientação EXIF e reduz o tamanho
  const bmp = fonte instanceof HTMLCanvasElement ? fonte : await createImageBitmap(fonte, {imageOrientation: "from-image"});
  const k = Math.min(1, maxLado / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d", {willReadFrequently: true});
  g.drawImage(bmp, 0, 0, c.width, c.height);
  // cinza; se a página estiver desbotada ou amarelada, clareia o fundo e escurece a tinta
  // (sem cortar os tons intermediários, que o OCR usa para separar as letras)
  const im = g.getImageData(0, 0, c.width, c.height), d = im.data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = d[i + 1] = d[i + 2] = v; hist[v]++; }
  const n = d.length / 4, perc = q => { let s = 0; for (let v = 0; v < 256; v++) { s += hist[v]; if (s >= n * q) return v; } return 255; };
  const escuro = perc(0.003), fundo = perc(0.90);
  if (fundo - escuro < 170) {
    const k = 255 / Math.max(1, fundo - escuro);
    for (let i = 0; i < d.length; i += 4) { const v = Math.max(0, Math.min(255, (d[i] - escuro) * k)); d[i] = d[i + 1] = d[i + 2] = v; }
  }
  g.putImageData(im, 0, 0);
  return c;
}

const OCR = {
  _w: null, _langs: "",
  async trabalhador(langs) {
    if (this._w && this._langs === langs) return this._w;
    if (this._w) await this._w.terminate();
    this._w = await Tesseract.createWorker(langs.split("+"), 1, {
      workerPath: abs("vendor/tesseract/worker.min.js"), corePath: abs("vendor/tesseract/core/"),
      langPath: abs("vendor/tesseract/lang"), gzip: true, workerBlobURL: false,
    });
    this._langs = langs;
    return this._w;
  },
  async ler(canvas, langs) {
    const w = await this.trabalhador(langs);
    const {data} = await w.recognize(canvas, {}, {blocks: true, text: true});
    const linhas = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
      const ws = l.words.filter(x => x.text.trim());
      if (!ws.length) continue;
      const hs = ws.filter(x => /\p{L}/u.test(x.text)).map(x => x.bbox.y1 - x.bbox.y0).sort((a, b) => a - b);
      linhas.push({t: ws.map(x => x.text).join(" "), x: l.bbox.x0, y: l.bbox.y0, w: l.bbox.x1 - l.bbox.x0,
                   h: hs.length ? hs[hs.length >> 1] : l.bbox.y1 - l.bbox.y0,
                   baixa: ws.filter(x => x.confidence < 60).map(x => [x.text, Math.round(x.confidence)])});
    }
    return {linhas, confianca: Math.round(data.confidence || 0)};
  },
  // o Tesseract costuma ignorar o fólio isolado: lê só as faixas do alto e do pé
  async folio(canvas, langs) {
    const w = await this.trabalhador(langs);
    for (const [pos, y0, y1] of [["pe", 0.9, 1], ["alto", 0, 0.09]]) {
      const c = document.createElement("canvas"); c.width = canvas.width; c.height = Math.round(canvas.height * (y1 - y0));
      c.getContext("2d").drawImage(canvas, 0, -Math.round(canvas.height * y0));
      const {data} = await w.recognize(c);
      const t = data.text.trim().split(/\s+/).filter(Boolean);
      const cand = t.filter(x => /^(\d{1,4}|[ivxlcIVXLC]{1,6})$/.test(x));
      if (cand.length === 1 && t.length <= 3) return [pos, cand[0]];
    }
    return null;
  },
};

// ------------------------------------------------------------------ leitura de arquivos
const Leitor = {
  async pdf(arquivo) {
    const pdfjs = await import(abs("vendor/pdfjs/pdf.min.mjs"));
    pdfjs.GlobalWorkerOptions.workerSrc = abs("vendor/pdfjs/pdf.worker.min.mjs");
    const doc = await pdfjs.getDocument({data: await arquivo.arrayBuffer()}).promise;
    const paginas = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const tc = await pg.getTextContent();
      const texto = tc.items.map(x => x.str).join(" ");
      const bons = (texto.match(/\p{L}{2,}/gu) || []).length, toks = (texto.match(/\S+/g) || []).length;
      if (texto.trim().length > 40 && bons / Math.max(1, toks) > 0.8) {
        // camada de texto boa: linhas pela posição
        const vp = pg.getViewport({scale: 1}), grupos = new Map();
        for (const it of tc.items) {
          if (!it.str.trim()) continue;
          const y = Math.round((vp.height - it.transform[5]) / 3);
          if (!grupos.has(y)) grupos.set(y, []);
          grupos.get(y).push(it);
        }
        const linhas = [...grupos.entries()].sort((a, b) => a[0] - b[0]).map(([y, its]) => {
          its.sort((a, b) => a.transform[4] - b.transform[4]);
          const x0 = its[0].transform[4], ult = its[its.length - 1];
          return {t: its.map(x => x.str).join("").replace(/\s+/g, " ").trim(), x: x0, y: y * 3,
                  w: ult.transform[4] + ult.width - x0, h: Math.abs(its[0].transform[3]) || 10, baixa: []};
        }).filter(l => l.t);
        paginas.push({linhas, origem: "pdf"});
      } else {
        const vp = pg.getViewport({scale: 2.2});
        const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
        await pg.render({canvasContext: c.getContext("2d"), viewport: vp}).promise;
        paginas.push({canvas: c, origem: "ocr"});
      }
    }
    return paginas;
  },
  async epub(arquivo) {
    const z = await JSZip.loadAsync(arquivo);
    const cont = await z.file("META-INF/container.xml").async("string");
    const opfPath = cont.match(/full-path="([^"]+)"/)[1], base = opfPath.includes("/") ? opfPath.replace(/[^/]+$/, "") : "";
    const opf = new DOMParser().parseFromString(await z.file(opfPath).async("string"), "application/xml");
    const man = {};
    opf.querySelectorAll("manifest > item").forEach(i => man[i.getAttribute("id")] = [i.getAttribute("href"), i.getAttribute("properties") || ""]);
    let html = "";
    for (const r of opf.querySelectorAll("spine > itemref")) {
      const [href, props] = man[r.getAttribute("idref")] || [];
      if (!href || props.includes("nav")) continue;
      const f = z.file(base + decodeURIComponent(href));
      if (f) html += (await f.async("string")).replace(/^[\s\S]*?<body[^>]*>|<\/body>[\s\S]*$/gi, "");
    }
    return htmlParaBlocos(html);
  },
  texto(t, md) {
    t = t.replace(/^---\n[\s\S]*?\n---\n/, "");
    const notas = {};
    t = t.replace(/^\[\^([^\]]+)\]:\s*(.+)$/gm, (m, k, v) => { notas[k] = v; return ""; });
    const blocos = [];
    for (let par of t.split(/\n\s*\n/)) {
      par = par.trim(); if (!par) continue;
      const m = md && par.match(/^(#{1,6})\s+(.*)$/);
      if (m) blocos.push({tipo: m[1].length === 1 ? "h1" : m[1].length === 2 ? "h2" : "h3", texto: m[2]});
      else if (md && par.startsWith(">")) blocos.push({tipo: "quote", texto: par.replace(/^>\s?/gm, "")});
      else blocos.push({tipo: "p", texto: par.replace(/\s*\n\s*/g, " ")});
      for (const [, k] of blocos[blocos.length - 1].texto.matchAll(/\[\^([^\]]+)\]/g))
        if (notas[k]) { blocos.push({tipo: "note", texto: notas[k]}); delete notas[k]; }
    }
    return blocos;
  },
};

function htmlParaBlocos(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const inline = el => {
    let s = "";
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += n.textContent;
      else if (/^(I|EM|CITE)$/.test(n.nodeName)) s += `*${inline(n).trim()}*`;
      else if (/^(B|STRONG)$/.test(n.nodeName)) s += `**${inline(n).trim()}**`;
      else if (n.nodeName === "SUP" && /^\s*\d{1,3}\s*$/.test(n.textContent)) s += `[^${n.textContent.trim()}]`;
      else if (n.nodeName === "BR") s += "\n";
      else s += inline(n);
    }
    return s.replace(/[ \t]+/g, " ");
  };
  const blocos = [];
  doc.querySelectorAll("h1,h2,h3,h4,p,blockquote,li,div.nota,aside").forEach(el => {
    if (el.closest("blockquote,li,aside,div.nota") !== el && el.closest("blockquote,li,aside,div.nota")) return;
    const t = inline(el).trim().replace(/^\**(Nota|Note|Anmerkung)\s*:\**\s*/, "");
    if (!t) return;
    const n = el.nodeName, nota = n === "ASIDE" || el.classList.contains("nota");
    blocos.push({tipo: nota ? "note" : n === "H1" ? "h1" : n === "H2" ? "h2" : /^H/.test(n) ? "h3" : n === "BLOCKQUOTE" ? "quote" : n === "LI" ? "list" : "p", texto: t});
  });
  return blocos;
}

// ------------------------------------------------------------------ limpeza (mesma lógica do computador, em versão compacta)
const TITULO = /^(cap[íi]tulo|chapitre|chapter|kapitel|parte|partie|part|teil|livro|livre|book|pr[óo]logo|prologue|pref[áa]cio|pr[ée]face|vorwort|introdu[çc][ãa]o|introduction|einleitung|conclus[ãa]o|conclusion|ep[íi]logo|ap[êe]ndice|appendix|confer[êe]ncia|conf[ée]rence|[ivxlc]+\.?$|\d+\.?$)/i;
const PARTE = /^(parte|partie|part|teil|livro|livre|book|buch)\b/i;
const FOLIO = /^\s*[-–—[(]?\s*(\d{1,4}|[ivxlcdmIVXLCDM]{1,7})\s*[-–—\])]?\s*$/;
const FIM = /[.!?:;»”"…)\]]\s*(\[\^\d+\])?\s*$/;
const ENCL = new Set("o a os as lo la los las no na nos nas se me te lhe lhes vos ei ás á emos eis ão ia iam".split(" "));
const mediana = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
const chaveLinha = l => l.trim().toLowerCase().replace(/\d+|\b[ivxlcdm]+\b/g, "#");

function limpar(paginas, lingua) {
  const rel = [], folios = {};
  const cont = new Map();
  paginas.forEach(p => { const ls = p.linhas; [...ls.slice(0, 2), ...ls.slice(-2)].forEach(l => cont.set(chaveLinha(l.t), (cont.get(chaveLinha(l.t)) || 0) + 1)); });
  const lim = Math.max(3, paginas.length * 0.15);
  paginas.forEach((p, ip) => {
    const ls = p.linhas, borda = new Set([0, 1, ls.length - 2, ls.length - 1]);
    p.linhas = ls.filter((l, i) => {
      if (!borda.has(i)) return true;
      const m = l.t.match(FOLIO);
      if (m) { folios[ip + 1] = m[1]; return false; }
      const k = chaveLinha(l.t);
      if ((cont.get(k) || 0) >= lim && k.length < 60 && (ls.length > 6 || l.t === l.t.toUpperCase())) { rel.push(`p.${ip + 1}: cabeço removido: ${l.t}`); return false; }
      return true;
    });
  });
  const nums = Object.entries(folios).filter(([, f]) => /^\d+$/.test(f)).map(([p, f]) => [+p, +f]).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < nums.length; i++) {
    const esperado = nums[i - 1][1] + (nums[i][0] - nums[i - 1][0]);
    if (nums[i][1] > esperado) rel.push(`PÁGINA FALTANTE: depois da foto ${nums[i - 1][0]} (fólio ${nums[i - 1][1]}) faltam ${nums[i][1] - esperado} página(s)`);
  }
  const todas = paginas.flatMap(p => p.linhas);
  const hMed = mediana(todas.map(l => l.h).filter(Boolean)) || 10;
  const vocab = new Map(), hif = new Map();
  for (const l of todas) {
    for (const w of l.t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) vocab.set(w, (vocab.get(w) || 0) + 1);
    for (const w of l.t.toLowerCase().match(/[\p{L}]+-[\p{L}]+/gu) || []) hif.set(w, (hif.get(w) || 0) + 1);
  }
  const juntar = (a, b) => {
    a = a.trimEnd(); b = b.trim();
    if (/[\p{L}]-$/u.test(a) && /^-[\p{L}]/u.test(b)) return a + b.slice(1);
    const m1 = a.match(/([\p{L}]+)-$/u), m2 = b.match(/^([\p{L}]+)([\s\S]*)$/u);
    if (m1 && m2) {
      const x = m1[1], y = m2[1], junto = (x + y).toLowerCase(), h = `${x}-${y}`.toLowerCase();
      let pal = x + y;
      if ((hif.get(h) || 0) > 0 && (hif.get(h) || 0) >= (vocab.get(junto) || 0)) pal = `${x}-${y}`;
      else if (!vocab.get(junto) && ENCL.has(y.toLowerCase()) && /[áéêíóôâ]$|[aei]r$/.test(x.toLowerCase())) pal = `${x}-${y}`;
      return a.slice(0, a.length - x.length - 1) + pal + m2[2];
    }
    return a + " " + b;
  };
  const blocos = [];
  paginas.forEach((p, ip) => {
    const ls = p.linhas; if (!ls.length) return;
    const xs = ls.map(l => l.x).sort((a, b) => a - b), margem = xs[Math.max(0, Math.floor(xs.length * 0.06) - 1)];
    const larg = ls.map(l => l.w).sort((a, b) => a - b), largMed = larg[Math.floor(larg.length * 0.7)] || 1;
    const charW = largMed / Math.max(1, mediana(ls.map(l => l.t.length)));
    let corte = ls.length;
    for (let i = ls.length - 1; i >= Math.max(0, ls.length - 25); i--) { if (ls[i].h && ls[i].h < hMed * 0.85) corte = i; else break; }
    const corpo = ls.slice(0, corte), notas = [];
    for (const l of ls.slice(corte)) {
      const m = l.t.match(/^\s*(\d{1,3}|\*+)[\s.)]+(.*)$/);
      if (m) notas.push([m[1], m[2]]); else if (notas.length) notas[notas.length - 1][1] = juntar(notas[notas.length - 1][1], l.t);
    }
    let atual = null;
    corpo.forEach((l, i) => {
      const t = l.t.trim(), ant = corpo[i - 1];
      const recuo = (l.x - margem) / Math.max(charW, 1), grande = l.h > hMed * 1.25;
      const espaco = ant && (l.y - ant.y) > Math.max(l.h, ant.h) * 2.2;
      const cand = grande || (t === t.toUpperCase() && /[A-ZÀ-Ú]{3}/.test(t) && t.length < 70) || (TITULO.test(t) && t.length < 60 && (espaco || i === 0) && l.w < largMed * 0.75);
      if (cand && t.length < 120 && (grande || !FIM.test(t.replace(/\*+$/, "")))) {
        if (atual && /^h/.test(atual.tipo) && atual.pagina === ip + 1 && !FIM.test(atual.texto)) { atual.texto += (TITULO.test(atual.texto) ? " — " : " ") + t; return; }
        atual = {tipo: PARTE.test(t) ? "h1" : (grande || TITULO.test(t)) ? "h2" : "h3", texto: t, pagina: ip + 1};
        blocos.push(atual); return;
      }
      const curtaAnt = ant && ant.w < largMed * 0.8;
      const novo = !atual || /^h/.test(atual.tipo) || recuo >= 1.5 || espaco || (curtaAnt && FIM.test(ant.t) && /^[«“"—–A-ZÀ-Ú0-9]/.test(t));
      if (novo) { atual = {tipo: recuo >= 3 && l.w < largMed * 0.9 ? "quote" : "p", texto: t, pagina: ip + 1, recuo, linhas: []}; blocos.push(atual); }
      else atual.texto = juntar(atual.texto, t);
      atual.linhas && atual.linhas.push(l.w / largMed);
    });
    notas.forEach(([num, txt]) => blocos.push({tipo: "note", texto: txt.trim(), pagina: ip + 1, numLocal: num}));
    const ult = [...blocos].reverse().find(b => b.tipo === "p" || b.tipo === "quote");
    if (ult) ult.aberto = !FIM.test(ult.texto);
  });
  // continuação entre páginas, versos, notas
  const out = []; let pend = null;
  for (const b of blocos) {
    if ((b.tipo === "p" || b.tipo === "quote") && pend && b.pagina !== pend.pagina && (b.recuo || 0) < 1.5 && /^[a-zà-ú(«“"—0-9]/.test(b.texto)) {
      pend.texto = juntar(pend.texto, b.texto); pend.aberto = b.aberto; pend.paginaFim = b.pagina; continue;
    }
    out.push(b);
    if (b.tipo === "p" || b.tipo === "quote") pend = b.aberto ? b : null; else if (/^h/.test(b.tipo)) pend = null;
  }
  for (const b of out) if ((b.tipo === "p" || b.tipo === "quote") && (b.linhas || []).length >= 3 && Math.max(...b.linhas) < 0.65) b.tipo = "verse";
  const final = []; let n = 0;
  const porPag = {}; out.filter(b => b.tipo === "note").forEach(b => (porPag[b.pagina] = porPag[b.pagina] || []).push(b));
  const usadas = new Set();
  for (const b of out) {
    if (b.tipo === "note") continue;
    const aqui = [];
    const disp = {}; [b.pagina, b.paginaFim].forEach(pg => (porPag[pg] || []).forEach(nb => disp[nb.numLocal] = disp[nb.numLocal] || nb));
    b.texto = b.texto.replace(/(?<=[\p{L}])(\d{1,2})(?=[\s.,;:!?»”)]|$)|([¹²³⁴⁵⁶⁷⁸⁹⁰]+)/gu, (m, d, s) => {
      const num = d || s.replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰]/g, c => "1234567890"["¹²³⁴⁵⁶⁷⁸⁹⁰".indexOf(c)]);
      const nb = disp[num]; if (!nb || usadas.has(nb)) return m;
      usadas.add(nb); n++; aqui.push({tipo: "note", texto: nb.texto, pagina: nb.pagina, nota: n}); return `[^${n}]`;
    });
    final.push(b, ...aqui);
  }
  for (const [pg, lst] of Object.entries(porPag)) for (const nb of lst) if (!usadas.has(nb)) {
    let i = final.map(x => x.pagina == pg && x.tipo !== "note" && !/^h/.test(x.tipo)).lastIndexOf(true);
    if (i < 0) i = final.length - 1;
    n++; final[i].texto = final[i].texto.replace(/\s*$/, `[^${n}]`);
    let j = i + 1; while (j < final.length && final[j].tipo === "note") j++;
    final.splice(j, 0, {tipo: "note", texto: nb.texto, pagina: nb.pagina, nota: n});
    rel.push(`p.${pg}: chamada da nota ${nb.numLocal} não lida; presumida no fim do parágrafo (conferir)`);
  }
  return {blocos: final.map(b => ({tipo: b.tipo, texto: normalizar(b.texto, lingua), pagina: b.pagina, nota: b.nota || ""})), relatorio: rel};
}

function normalizar(t, lingua) {
  t = t.replace(/\u00ad/g, "").replace(/ﬁ/g, "fi").replace(/ﬂ/g, "fl").replace(/[ \t\u00a0]+/g, " ")
       .replace(/\.\s?\.\s?\./g, "…").replace(/\s+--?\s+|\s+–\s+/g, " — ").replace(/^[-–]\s*/, "— ")
       .replace(/(?<=\p{L})'(?=\p{L})/gu, "’");
  if (lingua !== "fr") t = t.replace(/\s+([,.;:!?…»”)])/g, "$1").replace(/([«“(])\s+/g, "$1");
  const [ab, fe] = ["pt", "fr", "es", "it"].includes(lingua) ? ["«", "»"] : lingua === "en" ? ["“", "”"] : ["„", "“"];
  let aberto = false;
  t = t.replace(/"/g, (m, i, s) => { const ant = i ? s[i - 1] : " "; const abre = (/\s|[([—–-]/.test(ant)) && !aberto; aberto = abre; return abre ? ab : fe; });
  return t.trim();
}

// ------------------------------------------------------------------ lacunas
const CONFUSOES = [["rn", "m"], ["m", "rn"], ["cl", "d"], ["d", "cl"], ["li", "h"], ["h", "li"], ["1", "l"], ["l", "1"], ["0", "o"],
  ["c", "ç"], ["a", "ã"], ["a", "á"], ["e", "é"], ["e", "ê"], ["o", "ó"], ["o", "ô"], ["o", "õ"], ["i", "í"], ["u", "ú"], ["ï", "i"],
  ["î", "i"], ["n", "u"], ["u", "n"], ["e", "c"], ["c", "e"], ["f", "s"], ["t", "f"], ["i", "l"], ["l", "i"]];
function distancia(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 9;
  let ant = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(ant[j] + 1, cur[j - 1] + 1, ant[j - 1] + (a[i - 1] !== b[j - 1])));
    ant = cur;
  }
  return ant[b.length];
}
const chaveP = t => (t.split(/[’']/).pop() || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function detectarLacunas(cad) {
  const vocab = new Map(), bigr = new Map();
  const toksDe = t => t.split(/\s+/).filter(Boolean);
  for (const b of cad.blocos) {
    const ks = toksDe(b.texto.replace(/⟦\d+⟧/g, " ")).map(chaveP);
    ks.forEach((k, i) => { vocab.set(k, (vocab.get(k) || 0) + 1); if (i) bigr.set(ks[i - 1] + " " + k, (bigr.get(ks[i - 1] + " " + k) || 0) + 1); });
  }
  const baixas = new Map();
  (cad.paginas || []).forEach((p, i) => (p.baixas || []).forEach(([w, c]) => baixas.set((i + 1) + ":" + chaveP(w), c)));
  cad.lacunas = cad.lacunas || [];
  for (const b of cad.blocos) {
    const toks = toksDe(b.texto);
    let mudou = false;
    toks.forEach((tok, i) => {
      if (/⟦\d+⟧/.test(tok)) return;
      const nucleo = tok.replace(/\[\^\d+\]/g, "").replace(/^[«»“”"'’(\[.,;:!?…—–*]+|[«»“”"'’)\].,;:!?…—–*]+$/g, "");
      if (!nucleo || !/\p{L}/u.test(nucleo)) return;
      let motivo = null;
      if (/[_�■□▯◻]/.test(nucleo)) motivo = "caracteres ilegíveis";
      else if (/[^\p{L}\p{N}\-’']/u.test(nucleo)) motivo = "palavra corrompida";
      else {
        const c = baixas.get(b.pagina + ":" + chaveP(nucleo));
        if (c !== undefined && c < 55 && (vocab.get(chaveP(nucleo)) || 0) <= 1 && nucleo.length > 2) motivo = `leitura duvidosa (OCR ${c}%)`;
      }
      if (!motivo) return;
      const id = cad.lacunas.length + 1;
      const esq = toks.slice(Math.max(0, i - 6), i).join(" "), dir = toks.slice(i + 1, i + 7).join(" ");
      const prop = proporPalavra(nucleo, chaveP(toks[i - 1] || ""), chaveP(toks[i + 1] || ""), vocab, bigr);
      cad.lacunas.push({id, bloco: cad.blocos.indexOf(b), marcador: nucleo, contexto: `${esq} ‹›${dir}`, motivo,
                        proposta: prop ? prop[0] : "", confianca: prop ? prop[1] : "baixa", outras: prop ? prop[2] : "", estado: "pendente"});
      toks[i] = tok.replace(nucleo, `⟦${id}⟧`);
      mudou = true;
    });
    if (mudou) b.texto = toks.join(" ");
  }
  for (const r of cad.relatorio || []) if (r.startsWith("PÁGINA FALTANTE"))
    cad.lacunas.push({id: cad.lacunas.length + 1, bloco: -1, marcador: "", contexto: r, motivo: "página faltante", proposta: "", confianca: "baixa", estado: "pendente"});
}

function proporPalavra(w, e, d, vocab, bigr) {
  const limpo = (w.split(/[’']/).pop() || w).toLowerCase();
  const cur = /[_�■□▯◻]/.test(limpo), cand = new Map();
  if (cur) {
    const pat = new RegExp("^" + limpo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[_�■□▯◻]+/g, m => `.{1,${m.length + 2}}`) + "$", "u");
    for (const v of vocab.keys()) if (v.length >= 3 && /^\p{L}+$/u.test(v) && pat.test(v)) cand.set(v, 1);
  } else {
    for (const [a, b] of CONFUSOES) { let i = limpo.indexOf(a); while (i >= 0) { const v = limpo.slice(0, i) + b + limpo.slice(i + a.length); if (vocab.get(v)) cand.set(v, 1); i = limpo.indexOf(a, i + 1); } }
    for (const [v, f] of vocab) if (f >= 2 && Math.abs(v.length - limpo.length) <= 2 && /^\p{L}+$/u.test(v)) { const dd = distancia(limpo, v); if (dd <= 2 && dd > 0) cand.set(v, Math.min(cand.get(v) || 9, dd)); }
  }
  if (!cand.size) return null;
  const nota = v => ((bigr.get(e + " " + v) || 0) + (bigr.get(v + " " + d) || 0)) * 3 + Math.min(vocab.get(v) || 0, 20) / 4 - cand.get(v) * 2;
  const ord = [...cand.keys()].sort((a, b) => nota(b) - nota(a));
  const s1 = nota(ord[0]), s2 = ord.length > 1 ? nota(ord[1]) : -99;
  const ctx = (bigr.get(e + " " + ord[0]) || 0) + (bigr.get(ord[0] + " " + d) || 0) > 0;
  // palavra curta com duas trocas: quase qualquer coisa serve → confiança baixa
  const curta = limpo.length <= 4 && cand.get(ord[0]) >= 2;
  const conf = curta ? "baixa" : cand.get(ord[0]) <= 1 && s1 - s2 >= 2 && ((vocab.get(ord[0]) || 0) >= 3 || ctx) ? "alta" : s1 > s2 ? "média" : "baixa";
  let v = ord[0]; if (/^\p{Lu}/u.test(w)) v = v[0].toUpperCase() + v.slice(1);
  return [v, conf, ord.slice(1, 4).join(", ")];
}

function textoFinal(cad, t, marcar) {
  return (t || "").replace(/⟦(\d+)⟧/g, (m, id) => {
    const g = cad.lacunas[+id - 1]; if (!g) return "";
    if (g.estado === "rejeitado") return g.marcador;
    const v = g.estado === "editado" ? g.final : (g.proposta || g.marcador);
    return marcar && g.estado === "pendente" ? `⟨${v}⟩` : v;
  });
}

// ------------------------------------------------------------------ revisão
function tipografia(t, lingua) {
  let s = t.replace(/(?<=\S) {2,}/g, " ").replace(/(?<!\.)\.\.\.(?!\.)/g, "…").replace(/ -- | – (?=\S)/g, " — ").replace(/,,+/g, ",");
  if (lingua !== "fr") s = s.replace(/ +([,.;:!?…»”)])/g, "$1").replace(/([«“(]) +/g, "$1");
  return s;
}
async function revisar(cad) {
  const dados = await Dados.carregar(), regras = dados.regras[cad.linguaFinal] || [];
  const problemas = [];
  cad.blocos.forEach((b, i) => {
    const campo = cad.linguaTraducao ? "destino" : "texto";
    if (!b[campo]) return;
    const novo = tipografia(b[campo], cad.linguaFinal);
    if (novo !== b[campo]) { b[campo] = novo; problemas.push({bloco: i, passada: 4, regra: "tipografia", gravidade: "baixa", mensagem: "Correção tipográfica aplicada.", estado: "aplicado"}); }
    const t = textoFinal(cad, b[campo]);
    for (const [pat, msg, sug, grav] of regras) {
      let re; try { re = new RegExp(pat, "gmu"); } catch (e) { continue; }
      for (const m of t.matchAll(re)) problemas.push({bloco: i, passada: 2, regra: "estilo", gravidade: grav, mensagem: msg, trecho: m[0], sugestao: sug, estado: "aberto"});
    }
    if (cad.linguaTraducao) {
      for (const [pat, sentido, literal] of dados.idiomas[cad.lingua] || [])
        if (new RegExp(pat, "iu").test(textoFinal(cad, b.texto)) && literal && t.toLowerCase().includes(literal.toLowerCase()))
          problemas.push({bloco: i, passada: 2, regra: "locução literal", gravidade: "alta", mensagem: `Locução traduzida ao pé da letra; sentido: «${sentido}».`, trecho: literal, sugestao: sentido, estado: "aberto"});
      const no = new Set((textoFinal(cad, b.texto).match(/\d[\d.,]*/g) || []).map(x => x.replace(/[.,]/g, ""))), nd = new Set((t.match(/\d[\d.,]*/g) || []).map(x => x.replace(/[.,]/g, "")));
      if ([...no].some(x => !nd.has(x)) || [...nd].some(x => !no.has(x))) problemas.push({bloco: i, passada: 1, regra: "números", gravidade: "alta", mensagem: "Números diferentes do original.", estado: "aberto"});
    }
    if ((t.match(/\(/g) || []).length !== (t.match(/\)/g) || []).length) problemas.push({bloco: i, passada: 4, regra: "parênteses", gravidade: "media", mensagem: "Parênteses desemparelhados.", estado: "aberto"});
    if (b.tipo === "p" && t.length > 40 && !/[.!?…:»”)\]—*]\s*(\[\^\d+\])?\s*$/.test(t)) problemas.push({bloco: i, passada: 4, regra: "pontuação final", gravidade: "media", mensagem: "Parágrafo sem pontuação final (truncado?).", estado: "aberto"});
    if (/⟦\d+⟧/.test(b[campo] || b.texto) && cad.lacunas.some(g => g.bloco === i && g.estado === "pendente")) problemas.push({bloco: i, passada: 1, regra: "lacuna", gravidade: "media", mensagem: "Há leitura reconstruída a conferir.", estado: "aberto"});
  });
  cad.problemas = problemas;
}

// ------------------------------------------------------------------ tradução opcional (Ollama da rede)
async function traduzirCaderno(cad, prog) {
  const url = (localStorage.getItem("scr_ollama") || "").replace(/\/+$/, ""), modelo = localStorage.getItem("scr_ollama_modelo") || "qwen2.5:7b";
  if (!url) throw new Error("Informe o endereço do Ollama nas configurações do caderno.");
  const NOMES = {pt: "português", fr: "francês", en: "inglês", de: "alemão", la: "latim", es: "espanhol", it: "italiano"};
  const dados = await Dados.carregar();
  let anterior = "";
  for (let i = 0; i < cad.blocos.length; i++) {
    const b = cad.blocos[i]; if (b.destino) continue;
    const orig = textoFinal(cad, b.texto);
    const avisos = (dados.idiomas[cad.lingua] || []).filter(([p]) => new RegExp(p, "iu").test(orig)).map(([p, s]) => `- «${p}»: locução, sentido «${s}»`);
    const prompt = (avisos.length ? "Atenção:\n" + avisos.join("\n") + "\n\n" : "") + (anterior ? `Parágrafo anterior (contexto):\n${anterior}\n\n` : "") + `Texto a traduzir:\n${orig}`;
    const r = await fetch(url + "/api/generate", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({
      model: modelo, stream: false, options: {temperature: 0.2}, prompt,
      system: `Traduza do ${NOMES[cad.lingua]} para o ${NOMES[cad.linguaTraducao]} com total fidelidade, sem omitir nem acrescentar, conservando o estilo do autor, como um bom autor nativo escreveria. Mantenha *itálico*, **negrito** e [^N]. Responda só com a tradução.`})});
    if (!r.ok) throw new Error("O Ollama não respondeu (confira o endereço e se ele aceita conexões da rede).");
    b.destino = (await r.json()).response.trim();
    anterior = orig;
    prog && prog(i + 1, cad.blocos.length);
    if (i % 5 === 4) await Guarda.gravar(cad);
  }
}

// ------------------------------------------------------------------ exportação
const ROT = {pt: "Nota:", fr: "Note :", en: "Note:", de: "Anmerkung:", es: "Nota:", it: "Nota:", la: "Nota:"};
const textoSaida = (cad, b) => textoFinal(cad, cad.linguaTraducao ? (b.destino || b.texto) : b.texto);
function paraMarkdown(cad) {
  let s = `---\ntitle: "${cad.nome}"\nlang: ${cad.linguaFinal}\n---\n\n`;
  for (const b of cad.blocos) {
    const t = textoSaida(cad, b);
    s += (b.tipo === "h1" ? "# " : b.tipo === "h2" ? "## " : b.tipo === "h3" ? "### " : b.tipo === "quote" ? "> " : b.tipo === "list" ? "- " : "")
       + (b.tipo === "note" ? `[^${b.nota || "?"}]: ` : "") + t + "\n\n";
  }
  return s;
}
function paraTexto(cad) {
  return cad.blocos.map(b => { const t = textoSaida(cad, b).replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*(.+?)\*/g, "$1").replace(/\[\^\d+\]/g, "");
    return b.tipo === "note" ? (ROT[cad.linguaFinal] || "Nota:") + " " + t : /^h[12]$/.test(b.tipo) ? t.toUpperCase() : t; }).join("\n\n") + "\n";
}
async function paraEpub(cad) {
  const e = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inl = s => e(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\*(.+?)\*/g, "<em>$1</em>").replace(/\[\^(\d+)\]/g, "<sup>$1</sup>");
  const L = cad.linguaFinal, caps = []; let atual = null;
  for (const b of cad.blocos) {
    const t = textoSaida(cad, b);
    if (/^h[12]$/.test(b.tipo) || !atual) { atual = {titulo: /^h/.test(b.tipo) ? t.replace(/\*/g, "") : cad.nome, html: []}; caps.push(atual); }
    atual.html.push(/^h/.test(b.tipo) ? `<${b.tipo}>${inl(t)}</${b.tipo}>` : b.tipo === "note" ? `<div class="nota"><p><strong>${ROT[L] || "Nota:"}</strong> ${inl(t)}</p></div>`
      : b.tipo === "quote" ? `<blockquote><p>${inl(t)}</p></blockquote>` : b.tipo === "verse" ? `<p class="verso">${inl(t).replace(/\n/g, "<br/>")}</p>` : `<p>${inl(t)}</p>`);
  }
  const x = (tit, corpo) => `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${L}" xml:lang="${L}"><head><meta charset="utf-8"/><title>${e(tit)}</title><link rel="stylesheet" href="estilo.css"/></head><body>${corpo}</body></html>`;
  const z = new JSZip();
  z.file("mimetype", "application/epub+zip", {compression: "STORE"});
  z.file("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  z.file("OEBPS/estilo.css", "body{font-family:serif;line-height:1.45}p{text-indent:1.3em;margin:0;text-align:justify}h1,h2{text-align:center}.nota{font-size:.88em;margin:.4em 0 .6em 1.3em}.nota p{text-indent:0}blockquote{margin:.8em 1.5em}.verso{text-indent:0;margin:.8em 2em}");
  const itens = [], spine = [], nav = [];
  caps.forEach((c, i) => { const n = `cap${String(i + 1).padStart(3, "0")}.xhtml`; z.file("OEBPS/" + n, x(c.titulo, c.html.join("\n")));
    itens.push(`<item id="c${i}" href="${n}" media-type="application/xhtml+xml"/>`); spine.push(`<itemref idref="c${i}"/>`); nav.push(`<li><a href="${n}">${e(c.titulo)}</a></li>`); });
  z.file("OEBPS/nav.xhtml", x("Sumário", `<nav epub:type="toc"><h1>Sumário</h1><ol>${nav.join("")}</ol></nav>`));
  const uid = "urn:uuid:" + (crypto.randomUUID ? crypto.randomUUID() : Date.now());
  z.file("OEBPS/content.opf", `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">${uid}</dc:identifier><dc:title>${e(cad.nome)}</dc:title><dc:language>${L}</dc:language><meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="estilo.css" media-type="text/css"/>${itens.join("")}</manifest><spine>${spine.join("")}</spine></package>`);
  return z.generateAsync({type: "blob", mimeType: "application/epub+zip"});
}

// ------------------------------------------------------------------ interface
const Bolso = {
  cad: null, aba: "paginas",
  async abrir(semServidor) {
    document.body.classList.add("modo-bolso");
    const cs = (await Guarda.todos()).sort((a, b) => b.mudado - a.mudado);
    $("#principal").innerHTML = `<h1>De bolso <small class="dica">— no próprio aparelho, sem internet</small></h1>
      ${semServidor ? `<div class="cartao dica">O Verbum do computador não está ao alcance. Aqui você fotografa ou abre páginas, faz o OCR, limpa,
        confere lacunas, revisa e exporta. Depois pode enviar o caderno ao computador para o trabalho pesado (tradução com IA, PDF de livro).
        <div class="acoes"><button onclick="UI.conectar()">Conectar ao computador</button>${SRV.computador ? `<button onclick="UI.irAoComputador()">Abrir ${esc(SRV.computador.replace(/^https?:\/\//, ""))}</button>` : ""}</div></div>` :
        `<div class="acoes"><button onclick="Bolso.sair()">← Voltar aos projetos do computador</button></div>`}
      <div class="acoes" style="margin:.8em 0"><button class="primario" onclick="Bolso.novo()">+ Novo caderno</button></div>
      ${cs.map(c => `<div class="projeto-item cartao" onclick="Bolso.abrirCaderno('${c.id}')"><b>${esc(c.nome)}</b>
        <small>${(c.paginas || []).length} páginas · ${(c.blocos || []).length} blocos · ${LINGUAS[c.lingua]}${c.linguaTraducao ? " → " + LINGUAS[c.linguaTraducao] : ""}</small></div>`).join("") || '<p class="dica">Nenhum caderno ainda.</p>'}`;
  },
  sair() { document.body.classList.remove("modo-bolso"); if (SRV.noComputador) UI.iniciar(); else UI.conectar(); },
  novo() {
    UI.modal(`<h2>Novo caderno</h2><label>Nome</label><input id="bn-nome" placeholder="ex.: Sermões — fotos da biblioteca">
      <div class="grade"><div><label>Língua do texto</label><select id="bn-l">${opcoesLingua("pt")}</select></div>
      <div><label>Traduzir para (opcional)</label><select id="bn-t"><option value="">não traduzir</option>${opcoesLingua("")}</select></div></div>
      <div class="acoes" style="margin-top:1em"><button class="primario" onclick="Bolso.criar()">Criar</button><button onclick="UI.fecharModal()">Cancelar</button></div>`);
  },
  async criar() {
    const c = {id: "c" + Date.now(), nome: $("#bn-nome").value || "Caderno", lingua: $("#bn-l").value, linguaTraducao: $("#bn-t").value,
               paginas: [], blocos: [], lacunas: [], problemas: [], relatorio: [], criado: Date.now()};
    c.linguaFinal = c.linguaTraducao || c.lingua;
    await Guarda.gravar(c); UI.fecharModal(); this.abrirCaderno(c.id);
  },
  async abrirCaderno(id, aba) {
    this.cad = await Guarda.ler(id); this.aba = aba || "paginas";
    const c = this.cad, pend = (c.lacunas || []).filter(g => g.estado === "pendente").length, prob = (c.problemas || []).filter(p => p.estado === "aberto").length;
    const abas = [["paginas", "Páginas"], ["texto", "Texto"], ["lacunas", `Lacunas (${pend})`], ["revisao", `Revisão (${prob})`], ["exportar", "Exportar"]];
    $("#principal").innerHTML = `<div class="acoes"><button class="pequeno" onclick="Bolso.abrir(!SRV.noComputador)">← cadernos</button></div>
      <h1>${esc(c.nome)}</h1><div class="dica">${LINGUAS[c.lingua]}${c.linguaTraducao ? " → " + LINGUAS[c.linguaTraducao] : ""} · no aparelho</div>
      <div class="abas">${abas.map(([k, v]) => `<button class="${this.aba === k ? "ativa" : ""}" onclick="Bolso.abrirCaderno('${c.id}','${k}')">${v}</button>`).join("")}</div>
      <div id="conteudo"></div>`;
    this["aba_" + this.aba]();
  },
  progresso(msg, f) { const el = $("#bprog"); if (el) el.innerHTML = `<div class="dica">${esc(msg)}</div><div class="barra"><div style="width:${Math.round((f || 0) * 100)}%"></div></div>`; },

  aba_paginas() {
    const c = this.cad;
    $("#conteudo").innerHTML = `<div class="cartao"><h3>Acrescentar</h3>
      <label>Fotos das páginas, imagens ou PDF (na ordem)</label><input type="file" id="bf-img" multiple accept="image/*,application/pdf">
      <label>Ou um texto pronto (EPUB, TXT, MD)</label><input type="file" id="bf-txt" accept=".epub,.txt,.md,application/epub+zip,text/plain">
      <label><input type="checkbox" id="bf-lat" style="width:auto"> o texto tem muito latim</label>
      <div class="acoes" style="margin-top:.6em"><button class="primario" onclick="Bolso.acrescentar()">Ler e limpar</button></div>
      <div id="bprog"></div></div>
      <div class="cartao"><h3>${(c.paginas || []).length} páginas lidas</h3>
      ${(c.paginas || []).map((p, i) => `<div class="dica">p.${i + 1}: ${p.origem}${p.confianca ? ` · confiança ${p.confianca}%` : ""}${p.folio ? ` · fólio ${p.folio}` : ""}
        ${p.temImagem ? `<button class="pequeno" onclick="Bolso.verPagina(${i})">ver</button>` : ""}</div>`).join("")}
      ${(c.relatorio || []).length ? `<details><summary class="dica">${c.relatorio.length} avisos da limpeza</summary><div class="dica">${c.relatorio.map(esc).join("<br>")}</div></details>` : ""}
      <div class="acoes"><button class="discreto" onclick="Bolso.apagarCaderno()">Apagar caderno</button></div></div>`;
  },
  async acrescentar() {
    const c = this.cad, imgs = [...$("#bf-img").files], txt = $("#bf-txt").files[0];
    const langs = TESS[c.lingua] + ($("#bf-lat").checked && c.lingua !== "la" ? "+lat" : "");
    try {
      if (txt) {
        const novos = /\.epub$/i.test(txt.name) ? await Leitor.epub(txt) : Leitor.texto(await txt.text(), /\.md$/i.test(txt.name));
        c.blocos.push(...novos.map(b => ({...b, texto: normalizar(b.texto, c.lingua)})));
      }
      if (imgs.length) {
        const paginas = [];
        let k = 0;
        const itens = [];
        for (const f of imgs) {
          if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) { this.progresso("abrindo o PDF…", 0); itens.push(...await Leitor.pdf(f)); }
          else itens.push({arquivo: f, origem: "ocr"});
        }
        for (const it of itens) {
          k++;
          const num = (c.paginas || []).length + paginas.length + 1;
          if (it.linhas) { paginas.push({linhas: it.linhas, origem: "pdf"}); continue; }
          this.progresso(`preparando a imagem ${k}/${itens.length}…`, (k - 1) / itens.length);
          const canvas = await imagemParaCanvas(it.canvas || it.arquivo);
          this.progresso(`OCR da página ${k}/${itens.length} (a primeira demora mais: carrega o modelo)…`, (k - 0.6) / itens.length);
          const r = await OCR.ler(canvas, langs);
          const ls = r.linhas;
          if (!ls.slice(0, 2).concat(ls.slice(-2)).some(l => FOLIO.test(l.t))) {
            const f = await OCR.folio(canvas, langs);
            if (f) f[0] === "alto" ? ls.unshift({t: f[1], x: 0, y: 0, w: 10, h: 0, baixa: []}) : ls.push({t: f[1], x: 0, y: 1e6, w: 10, h: 0, baixa: []});
          }
          const blob = await new Promise(ok => canvas.toBlob(ok, "image/jpeg", 0.7));
          await Guarda.gravarImagem(c.id + ":" + num, blob);
          paginas.push({linhas: ls, origem: "ocr", confianca: r.confianca, temImagem: true});
        }
        this.progresso("limpando e reconstruindo a estrutura…", 0.98);
        const offset = (c.paginas || []).length;
        const r = limpar(paginas.map(p => ({linhas: p.linhas.map(l => ({...l}))})), c.lingua);
        r.blocos.forEach(b => b.pagina += offset);
        c.relatorio = (c.relatorio || []).concat(r.relatorio);
        paginas.forEach(p => { p.baixas = p.linhas.flatMap(l => l.baixa || []); delete p.linhas; });
        c.paginas = (c.paginas || []).concat(paginas);
        c.blocos.push(...r.blocos);
      }
      detectarLacunas(c);
      await Guarda.gravar(c);
      avisar("Pronto. Confira o texto e as lacunas.");
      this.abrirCaderno(c.id, "texto");
    } catch (e) { console.error(e); this.progresso("Erro: " + e.message, 0); }
  },
  async verPagina(i) {
    const b = await Guarda.lerImagem(this.cad.id + ":" + (i + 1));
    UI.modal(b ? `<img class="pagina" src="${URL.createObjectURL(b)}">` : "<p>Sem imagem.</p>");
  },
  async apagarCaderno() { if (confirm("Apagar este caderno do aparelho?")) { await Guarda.apagar(this.cad.id); this.abrir(!SRV.noComputador); } },

  aba_texto() {
    const c = this.cad, trad = !!c.linguaTraducao;
    $("#conteudo").innerHTML = `${trad ? `<div class="cartao"><div class="grade"><div><label>Ollama na rede (opcional, para traduzir)</label>
        <input id="bo-url" value="${esc(localStorage.getItem("scr_ollama") || "")}" placeholder="http://192.168.0.10:11434"></div>
        <div><label>Modelo</label><input id="bo-mod" value="${esc(localStorage.getItem("scr_ollama_modelo") || "qwen2.5:7b")}"></div></div>
        <div class="acoes"><button onclick="Bolso.traduzir()">Traduzir o que falta</button></div><div id="bprog"></div></div>` : ""}
      ${c.blocos.map((b, i) => `<div class="seg ${b.tipo}"><div class="meta">${i + 1}<br>${b.tipo}${b.pagina ? "<br>p." + b.pagina : ""}${b.nota ? "<br>nota " + b.nota : ""}</div>
        <div class="orig">${fmtMd(textoFinal(c, b.texto, true))}</div>
        <div><textarea id="bt${i}" rows="${Math.min(12, Math.max(2, Math.ceil(((trad ? b.destino : b.texto) || "").length / 60)))}">${esc(trad ? (b.destino || "") : b.texto)}</textarea>
        <div class="acoes"><button class="pequeno primario" onclick="Bolso.salvarBloco(${i})">salvar</button>
        <select class="pequeno" style="width:auto" onchange="Bolso.tipo(${i},this.value)">${["h1", "h2", "h3", "p", "quote", "verse", "note", "list"].map(t => `<option ${t === b.tipo ? "selected" : ""}>${t}</option>`).join("")}</select>
        <button class="pequeno" onclick="Bolso.apagarBloco(${i})">apagar</button></div></div></div>`).join("") || '<p class="dica">Nada lido ainda.</p>'}`;
  },
  async salvarBloco(i) { const b = this.cad.blocos[i]; b[this.cad.linguaTraducao ? "destino" : "texto"] = $("#bt" + i).value; await Guarda.gravar(this.cad); avisar("Salvo."); },
  async tipo(i, t) { this.cad.blocos[i].tipo = t; await Guarda.gravar(this.cad); },
  async apagarBloco(i) { this.cad.blocos.splice(i, 1); this.cad.lacunas.forEach(g => { if (g.bloco > i) g.bloco--; }); await Guarda.gravar(this.cad); this.aba_texto(); },
  async traduzir() {
    localStorage.setItem("scr_ollama", $("#bo-url").value.trim()); localStorage.setItem("scr_ollama_modelo", $("#bo-mod").value.trim());
    try { await traduzirCaderno(this.cad, (k, n) => this.progresso(`traduzindo ${k}/${n}`, k / n)); await Guarda.gravar(this.cad); this.aba_texto(); }
    catch (e) { this.progresso(e.message, 0); }
  },

  aba_lacunas() {
    const c = this.cad;
    $("#conteudo").innerHTML = `<div class="cartao dica">Cada leitura duvidosa traz uma proposta e a confiança. Aceitar mantém a proposta; gravar guarda o seu texto; rejeitar volta à leitura do OCR.
      <div class="acoes"><button class="pequeno" onclick="Bolso.aceitarAltas()">aceitar todas de confiança alta</button></div></div>
      ${(c.lacunas || []).map(g => `<div class="cartao"><div class="dica">#${g.id} · ${esc(g.motivo)} ${g.bloco >= 0 ? "· bloco " + (g.bloco + 1) : ""}</div>
        <div>${esc(g.contexto).replace("‹›", `<b>[${esc(g.marcador) || "?"}]</b>`)}</div>
        ${g.bloco >= 0 ? `<div class="grade" style="margin-top:.4em"><input id="bl${g.id}" value="${esc(g.final || g.proposta)}">
        <div><span class="conf ${g.confianca}">${g.confianca}</span>${g.outras ? ` <span class="dica">outras: ${esc(g.outras)}</span>` : ""}</div></div>
        <div class="acoes">${g.estado === "pendente" ? `<button class="pequeno" onclick="Bolso.lacuna(${g.id},'aceito')">aceitar</button>
          <button class="pequeno" onclick="Bolso.lacuna(${g.id},'editado')">gravar</button><button class="pequeno" onclick="Bolso.lacuna(${g.id},'rejeitado')">rejeitar</button>
          ${c.paginas[ (c.blocos[g.bloco] || {}).pagina - 1]?.temImagem ? `<button class="pequeno" onclick="Bolso.verPagina(${(c.blocos[g.bloco] || {}).pagina - 1})">ver página</button>` : ""}`
          : `<span class="dica">${g.estado}</span> <button class="pequeno" onclick="Bolso.lacuna(${g.id},'pendente')">reabrir</button>`}</div>` : ""}</div>`).join("") || "<p>Nenhuma lacuna.</p>"}`;
  },
  async lacuna(id, estado) { const g = this.cad.lacunas[id - 1]; g.estado = estado; if (estado === "editado") g.final = $("#bl" + id).value; await Guarda.gravar(this.cad); this.abrirCaderno(this.cad.id, "lacunas"); },
  async aceitarAltas() { this.cad.lacunas.forEach(g => { if (g.estado === "pendente" && g.confianca === "alta" && g.proposta) g.estado = "aceito"; }); await Guarda.gravar(this.cad); this.abrirCaderno(this.cad.id, "lacunas"); },

  async aba_revisao() {
    const c = this.cad;
    $("#conteudo").innerHTML = `<div class="acoes"><button class="primario" onclick="Bolso.revisar()">Revisar agora</button></div>
      ${(c.problemas || []).filter(p => p.estado === "aberto").map((p, k) => `<div class="problema ${p.gravidade}"><b>${p.passada} · ${esc(p.regra)}</b> ${esc(p.mensagem)}
        ${p.trecho ? `«${esc(p.trecho)}»` : ""} ${p.sugestao ? `→ <i>${esc(p.sugestao)}</i>` : ""}<div class="dica">bloco ${p.bloco + 1}: ${esc(textoSaida(c, c.blocos[p.bloco]).slice(0, 160))}</div>
        <div class="acoes">${p.trecho && p.sugestao && !p.sugestao.startsWith("(") ? `<button class="pequeno" onclick="Bolso.aplicar(${c.problemas.indexOf(p)})">aplicar</button>` : ""}
        <button class="pequeno" onclick="Bolso.ignorar(${c.problemas.indexOf(p)})">ignorar</button></div></div>`).join("") || "<p class='dica'>Nenhum problema em aberto (rode a revisão).</p>"}`;
  },
  async revisar() { await revisar(this.cad); await Guarda.gravar(this.cad); this.abrirCaderno(this.cad.id, "revisao"); },
  async aplicar(k) {
    const c = this.cad, p = c.problemas[k], b = c.blocos[p.bloco], campo = c.linguaTraducao ? "destino" : "texto";
    if ((b[campo] || "").includes(p.trecho)) { b[campo] = b[campo].replace(p.trecho, p.sugestao.split(",")[0].trim()); p.estado = "aplicado"; }
    else avisar("Corrija no texto.");
    await Guarda.gravar(c); this.aba_revisao();
  },
  async ignorar(k) { this.cad.problemas[k].estado = "ignorado"; await Guarda.gravar(this.cad); this.aba_revisao(); },

  aba_exportar() {
    $("#conteudo").innerHTML = `<div class="cartao"><h3>Arquivos</h3><div class="acoes">
      <button onclick="Bolso.exportar('epub')">EPUB</button><button onclick="Bolso.exportar('md')">Markdown</button><button onclick="Bolso.exportar('txt')">Texto</button></div>
      <p class="dica">No celular, os arquivos vão para Downloads/Verbum. As lacunas pendentes saem com a proposta.</p></div>
      <div class="cartao"><h3>Enviar ao computador</h3><p class="dica">Cria um projeto no Verbum do computador com este texto (para traduzir com IA, fazer o PDF de livro etc.).</p>
      <button onclick="Bolso.enviar()">Enviar</button></div>`;
  },
  async exportar(f) {
    const c = this.cad, base = c.nome.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().replace(/ /g, "_") || "caderno";
    const blob = f === "epub" ? await paraEpub(c) : new Blob([f === "md" ? paraMarkdown(c) : paraTexto(c)], {type: "text/plain"});
    const r = await Ponte.salvar(blob, `${base}.${f}`);
    avisar(r === "Downloads" ? `Salvo em Downloads/Verbum/${base}.${f}` : "Arquivo gerado.");
  },
  async enviar() {
    const c = this.cad;
    const md = paraMarkdown(Object.assign({}, c, {linguaTraducao: ""}));
    const dados = {nome: c.nome, lingua_origem: c.lingua, lingua_destino: c.linguaFinal, modo: c.linguaTraducao ? "traduzir" : "revisar"};
    try {
      if (SRV.noComputador) {                       // página servida pelo próprio computador
        const r = await api("/api/projetos", {json: dados});
        const fd = new FormData(); fd.append("arquivos", new File([md], "caderno.md")); fd.append("papel", "fonte");
        await api(`/api/projetos/${r.id}/arquivos`, {method: "POST", body: fd});
      } else if (window.App && App.http && SRV.computador) {   // APK: a ponte Java faz o pedido (sem bloqueio de conteúdo misto)
        const cab = `X-Verbum-Chave: ${SRV.chave}\n`;
        const r1 = App.http("POST", SRV.computador + "/api/projetos", cab + "Content-Type: application/json\n", JSON.stringify(dados));
        if (!r1.startsWith("200")) throw new Error(r1.slice(0, 120));
        const id = JSON.parse(r1.slice(r1.indexOf("\n") + 1)).id, lim = "----scr" + Date.now();
        const corpo = `--${lim}\r\nContent-Disposition: form-data; name="papel"\r\n\r\nfonte\r\n--${lim}\r\nContent-Disposition: form-data; name="arquivos"; filename="caderno.md"\r\nContent-Type: text/markdown\r\n\r\n${md}\r\n--${lim}--\r\n`;
        const r2 = App.http("POST", `${SRV.computador}/api/projetos/${id}/arquivos`, cab + `Content-Type: multipart/form-data; boundary=${lim}\n`, corpo);
        if (!r2.startsWith("200")) throw new Error(r2.slice(0, 120));
      } else {
        throw new Error("abra esta página pelo endereço do computador, ou exporte em Markdown e envie o arquivo no computador");
      }
      avisar("Enviado. No computador, abra o projeto e clique em «Ler e limpar».", 6000);
    } catch (e) { avisar("Não consegui enviar: " + e.message, 7000); if (!SRV.computador) UI.conectar(); }
  },
};
