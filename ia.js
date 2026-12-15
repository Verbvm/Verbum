// Verbum — motor de IA.
// Provedores, na ordem escolhida pelo usuário, com troca automática quando um falha ou esgota o limite:
//   • Claude (Anthropic) — pago por uso; visão, busca na web (web_search), melhor qualidade;
//   • Gemini (Google) — tem plano gratuito com limites; visão; busca no Google quando o plano permite;
//   • Ollama — modelo aberto no computador da casa (gratuito, sem busca na web).
// As chaves ficam só neste aparelho (localStorage). Nada passa por servidor do Verbum.
"use strict";

const IA = {
  PADRAO: {
    ordem: ["claude", "gemini", "ollama"],
    claude: {chave: "", modelo: "claude-sonnet-5-5", modeloLeve: "claude-haiku-5-5"},
    gemini: {chave: "", modelo: "gemini-2.5-flash", modeloLeve: "gemini-2.5-flash-lite"},
    ollama: {url: "", modelo: "qwen2.5vl:7b"},
    buscarNaWeb: true,
  },
  cfg() {
    try { return Object.assign(structuredClone(this.PADRAO), JSON.parse(localStorage.getItem("verbum_ia") || "{}")); }
    catch (e) { return structuredClone(this.PADRAO); }
  },
  salvar(c) { localStorage.setItem("verbum_ia", JSON.stringify(c)); },
  provedores() {
    const c = this.cfg();
    return c.ordem.filter(p => (p === "ollama" ? c.ollama.url : c[p]?.chave));
  },
  disponivel() { return this.provedores().length > 0; },
  temBusca() { return this.provedores().some(p => p !== "ollama"); },

  // uso acumulado (para o usuário acompanhar o gasto)
  uso: {entrada: 0, saida: 0, buscas: 0, chamadas: 0},
  _contar(u) { for (const k in u) this.uso[k] = (this.uso[k] || 0) + (u[k] || 0); },

  /**
   * pedido: {sistema, texto, imagens:[{mime,b64}], json:bool, buscar:bool, leve:bool, max:int, buscasMax:int}
   * devolve: {texto, dados (se json), fontes:[{titulo,url}], provedor}
   */
  async pedir(p) {
    const c = this.cfg(), erros = [];
    for (const nome of this.provedores()) {
      if (p.imagens?.length && nome === "ollama" && !/vl|vision|llava|gemma3|minicpm/i.test(c.ollama.modelo)) continue;
      for (let tentativa = 0; tentativa < 3; tentativa++) {
        try {
          const r = await this["_" + nome](p, c);
          r.provedor = nome; this.uso.chamadas++;
          if (p.json) r.dados = extrairJSON(r.texto);
          return r;
        } catch (e) {
          const passageiro = e.status === 429 || e.status === 529 || e.status >= 500 || e.name === "TypeError";
          erros.push(`${nome}: ${e.message}`);
          if (passageiro && tentativa < 2 && e.status !== 429) { await espera(2000 * (tentativa + 1)); continue; }
          break;   // limite esgotado ou erro de configuração: tenta o próximo provedor
        }
      }
    }
    const e = new Error(erros.length ? "Nenhum motor de IA respondeu — " + erros.join(" | ") : "Nenhum motor de IA configurado.");
    e.semIA = !erros.length; throw e;
  },

  async _claude(p, c) {
    const conteudo = [...(p.imagens || []).map(i => ({type: "image", source: {type: "base64", media_type: i.mime, data: i.b64}})),
                      {type: "text", text: p.texto + (p.json ? "\n\nResponda somente com o JSON pedido, sem comentários." : "")}];
    const corpo = {model: p.leve ? c.claude.modeloLeve : c.claude.modelo, max_tokens: p.max || 8000,
                   system: p.sistema || undefined, messages: [{role: "user", content: conteudo}]};
    if (p.buscar && c.buscarNaWeb) corpo.tools = [{type: "web_search_20250305", name: "web_search", max_uses: p.buscasMax || 4}];
    const r = await fetch("https://api.anthropic.com/v1/messages", {method: "POST", headers: {
      "content-type": "application/json", "x-api-key": c.claude.chave, "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"}, body: JSON.stringify(corpo)});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error?.message || r.statusText), {status: r.status});
    const fontes = [];
    let texto = "";
    for (const b of d.content || []) {
      if (b.type === "text") {
        texto += b.text;
        for (const ci of b.citations || []) if (ci.url) fontes.push({titulo: ci.title || ci.url, url: ci.url});
      } else if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
        for (const x of b.content) if (x.url) fontes.push({titulo: x.title || x.url, url: x.url});
      }
    }
    const u = d.usage || {};
    this._contar({entrada: u.input_tokens || 0, saida: u.output_tokens || 0, buscas: u.server_tool_use?.web_search_requests || 0});
    return {texto, fontes: unicas(fontes)};
  },

  async _gemini(p, c) {
    const partes = [...(p.imagens || []).map(i => ({inline_data: {mime_type: i.mime, data: i.b64}})),
                    {text: p.texto + (p.json && p.buscar ? "\n\nResponda somente com o JSON pedido." : "")}];
    const corpo = {contents: [{role: "user", parts: partes}], generationConfig: {maxOutputTokens: p.max || 8000, temperature: 0.2}};
    if (p.sistema) corpo.systemInstruction = {parts: [{text: p.sistema}]};
    if (p.buscar && c.buscarNaWeb) corpo.tools = [{google_search: {}}];
    else if (p.json) corpo.generationConfig.responseMimeType = "application/json";
    const modelo = p.leve ? c.gemini.modeloLeve : c.gemini.modelo;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${encodeURIComponent(c.gemini.chave)}`;
    let r = await fetch(url, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(corpo)});
    let d = await r.json().catch(() => ({}));
    if (!r.ok && corpo.tools && (r.status === 429 || r.status === 400)) {
      // plano gratuito sem busca no Google: refaz sem a busca (as fontes livres do Verbum continuam valendo)
      delete corpo.tools; if (p.json) corpo.generationConfig.responseMimeType = "application/json";
      r = await fetch(url, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(corpo)});
      d = await r.json().catch(() => ({}));
    }
    if (!r.ok) throw Object.assign(new Error(d.error?.message || r.statusText), {status: r.status});
    const cand = d.candidates?.[0] || {};
    const texto = (cand.content?.parts || []).map(x => x.text || "").join("");
    const fontes = (cand.groundingMetadata?.groundingChunks || []).map(g => g.web).filter(Boolean).map(w => ({titulo: w.title, url: w.uri}));
    const u = d.usageMetadata || {};
    this._contar({entrada: u.promptTokenCount || 0, saida: u.candidatesTokenCount || 0, buscas: (cand.groundingMetadata?.webSearchQueries || []).length});
    return {texto, fontes: unicas(fontes)};
  },

  async _ollama(p, c) {
    const msg = {role: "user", content: p.texto, images: (p.imagens || []).map(i => i.b64)};
    const msgs = p.sistema ? [{role: "system", content: p.sistema}, msg] : [msg];
    const r = await fetch(c.ollama.url.replace(/\/+$/, "") + "/api/chat", {method: "POST", headers: {"content-type": "application/json"},
      body: JSON.stringify({model: c.ollama.modelo, messages: msgs, stream: false, format: p.json ? "json" : undefined,
                            options: {temperature: 0.2, num_ctx: 16384}})});
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || r.statusText), {status: r.status});
    this._contar({entrada: d.prompt_eval_count || 0, saida: d.eval_count || 0});
    return {texto: d.message?.content || "", fontes: []};
  },
};

function espera(ms) { return new Promise(r => setTimeout(r, ms)); }
function unicas(fs) { const v = new Set(); return fs.filter(f => f.url && !v.has(f.url) && v.add(f.url)); }

// Extrai o primeiro objeto/lista JSON de uma resposta (os modelos às vezes cercam com texto ou ```).
function extrairJSON(t) {
  if (!t) return null;
  const limpo = t.replace(/```(?:json)?/gi, "").trim();
  try { return JSON.parse(limpo); } catch (e) { /* procurar o trecho */ }
  for (const [a, f] of [["{", "}"], ["[", "]"]]) {
    const i = limpo.indexOf(a);
    if (i < 0) continue;
    let prof = 0, dentro = false, esc = false;
    for (let j = i; j < limpo.length; j++) {
      const ch = limpo[j];
      if (dentro) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') dentro = false; continue; }
      if (ch === '"') dentro = true;
      else if (ch === a) prof++;
      else if (ch === f && --prof === 0) { try { return JSON.parse(limpo.slice(i, j + 1)); } catch (e) { break; } }
    }
  }
  return null;
}

// ------------------------------------------------------------------ rede: fontes livres na internet
// Busca uma URL contornando o bloqueio entre sites (CORS): direto; pela ponte do APK; ou pelo Verbum do computador.
async function rede(url, {json = false, timeout = 25000} = {}) {
  const tentar = async () => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
    try { const r = await fetch(url, {signal: ctl.signal}); if (!r.ok) throw new Error(r.status); return await r.text(); }
    finally { clearTimeout(t); }
  };
  let txt = null;
  try { txt = await tentar(); } catch (e) {
    if (window.App && App.http) {
      const r = App.http("GET", url, "User-Agent: Verbum/2.0\n", "");
      if (r.startsWith("200")) txt = r.slice(r.indexOf("\n") + 1);
    } else if (typeof SRV !== "undefined" && SRV.noComputador) {
      const r = await fetch("api/web?url=" + encodeURIComponent(url), {headers: SRV.chave ? {"X-Verbum-Chave": SRV.chave} : {}});
      if (r.ok) txt = await r.text();
    }
  }
  if (txt == null) return null;
  if (!json) return txt;
  try { return JSON.parse(txt); } catch (e) { return null; }
}

const Fontes = {
  // Frase exata em livros (Google Books): confirma citações e completa trechos
  async livrosComFrase(frase, lingua) {
    const d = await rede(`https://www.googleapis.com/books/v1/volumes?maxResults=8&q=${encodeURIComponent('"' + frase + '"')}${lingua ? "&langRestrict=" + lingua : ""}`, {json: true});
    return (d?.items || []).map(v => ({titulo: v.volumeInfo?.title, autor: (v.volumeInfo?.authors || []).join(", "), ano: v.volumeInfo?.publishedDate,
      trecho: (v.searchInfo?.textSnippet || "").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
      url: v.volumeInfo?.infoLink}));
  },
  async wikisource(frase, lingua) {
    const d = await rede(`https://${lingua}.wikisource.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=5&srwhat=text&srsearch=${encodeURIComponent('"' + frase + '"')}`, {json: true});
    return (d?.query?.search || []).map(s => ({titulo: s.title, trecho: s.snippet.replace(/<[^>]+>/g, ""), url: `https://${lingua}.wikisource.org/wiki/${encodeURIComponent(s.title.replace(/ /g, "_"))}`}));
  },
  async wikisourceTexto(titulo, lingua) {
    const d = await rede(`https://${lingua}.wikisource.org/w/api.php?action=parse&format=json&origin=*&prop=text&page=${encodeURIComponent(titulo)}`, {json: true});
    const h = d?.parse?.text?.["*"]; if (!h) return "";
    const doc = new DOMParser().parseFromString(h, "text/html");
    doc.querySelectorAll("style,script,table,sup.reference").forEach(e => e.remove());
    return doc.body.textContent.replace(/\n{3,}/g, "\n\n");
  },
  async gutenberg(consulta) {
    const d = await rede(`https://gutendex.com/books/?search=${encodeURIComponent(consulta)}`, {json: true});
    return (d?.results || []).slice(0, 8).map(b => ({titulo: b.title, autor: (b.authors || []).map(a => a.name).join(", "), lingua: (b.languages || []).join(","),
      url: `https://www.gutenberg.org/ebooks/${b.id}`, texto_url: Object.entries(b.formats || {}).find(([k]) => k.startsWith("text/plain"))?.[1]}));
  },
  async archive(consulta) {
    const d = await rede(`https://archive.org/advancedsearch.php?output=json&rows=10&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=language&fl[]=year&q=${encodeURIComponent(`(${consulta}) AND mediatype:texts`)}`, {json: true});
    return (d?.response?.docs || []).map(x => ({titulo: x.title, autor: [].concat(x.creator || []).join(", "), lingua: [].concat(x.language || []).join(","), ano: x.year,
      url: `https://archive.org/details/${x.identifier}`, texto_url: `https://archive.org/download/${x.identifier}/${x.identifier}_djvu.txt`}));
  },
  async openlibrary(titulo, autor) {
    const d = await rede(`https://openlibrary.org/search.json?limit=8&fields=title,author_name,language,first_publish_year,edition_count&title=${encodeURIComponent(titulo)}${autor ? "&author=" + encodeURIComponent(autor) : ""}`, {json: true});
    return (d?.docs || []).map(x => ({titulo: x.title, autor: (x.author_name || []).join(", "), lingua: (x.language || []).slice(0, 10).join(","), ano: x.first_publish_year, edicoes: x.edition_count}));
  },
  async wikipedia(termo, lingua) {
    const b = await rede(`https://${lingua}.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=1&srsearch=${encodeURIComponent(termo)}`, {json: true});
    const t = b?.query?.search?.[0]?.title; if (!t) return null;
    const r = await rede(`https://${lingua}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t.replace(/ /g, "_"))}`, {json: true});
    return r ? {titulo: r.title, resumo: r.extract, url: r.content_urls?.desktop?.page} : null;
  },
};
