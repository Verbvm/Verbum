// Verbum — o agente que trabalha sozinho.
// Etapas (cada uma retomável; o progresso fica gravado no aparelho):
//   1 leitura      — lê cada página com visão (IA) ou OCR local; estrutura títulos, notas, versos
//   2 obra         — identifica a obra, o autor e a edição; acha o original e traduções publicadas;
//                    baixa textos livres (Gutenberg, Internet Archive, Wikisource) como referência
//   3 lacunas      — completa o ilegível pela referência, por frase exata em livros publicados e,
//                    por fim, por presunção da IA com grau de confiança; só o duvidoso fica para o usuário
//   4 citações     — reconhece citações (Escritura, Magistério, Padres, autores), confere a referência,
//                    abreviaturas, nomes e termos; monta o glossário do livro
//   5 tradução     — por trechos, com o dossiê da obra, o glossário, as citações e o parágrafo anterior
//   6 revisão      — fidelidade, língua, consistência e tipografia; aplica o seguro, guarda o duvidoso
//   7 pronto       — EPUB gerado e relatório do que foi feito, com as fontes consultadas
"use strict";

const ETAPAS = [["leitura", "Leitura das páginas"], ["obra", "Identificação da obra e das fontes"], ["lacunas", "Lacunas"],
  ["citacoes", "Citações, abreviaturas e termos"], ["traducao", "Tradução"], ["revisao", "Revisão"], ["pronto", "Livro pronto"]];
const NOMES_L = {pt: "português", fr: "francês", en: "inglês", de: "alemão", la: "latim", es: "espanhol", it: "italiano"};

const Agente = {
  rodando: false, parar: false, aoMudar: null,

  log(cad, msg, fontes) {
    cad.diario = cad.diario || [];
    cad.diario.push({t: Date.now(), etapa: cad.etapa, msg, fontes: (fontes || []).slice(0, 8)});
    if (fontes?.length) { cad.fontes = cad.fontes || []; for (const f of fontes) if (!cad.fontes.some(x => x.url === f.url)) cad.fontes.push(f); }
    this.aoMudar && this.aoMudar(cad);
  },
  progresso(cad, f, msg) { cad.progresso = {f, msg}; this.aoMudar && this.aoMudar(cad); },

  async executar(cad) {
    if (this.rodando) return;
    this.rodando = true; this.parar = false;
    let trava = null;
    try { trava = await navigator.wakeLock?.request("screen"); } catch (e) { /* sem trava de tela */ }
    window.App?.keepScreen?.(true);
    try {
      cad.etapa = cad.etapa || "leitura";
      if (!IA.disponivel()) this.log(cad, "Sem motor de IA configurado: trabalhando só com os recursos do aparelho (OCR local e regras). Configure uma chave em «Inteligência» para o trabalho completo.");
      for (const [id, nome] of ETAPAS) {
        if (ETAPAS.findIndex(e => e[0] === id) < ETAPAS.findIndex(e => e[0] === cad.etapa)) continue;
        if (this.parar) break;
        cad.etapa = id; this.log(cad, `▶ ${nome}`);
        await this["etapa_" + id](cad);
        if (this.parar) break;
        const prox = ETAPAS[ETAPAS.findIndex(e => e[0] === id) + 1];
        cad.etapa = prox ? prox[0] : "pronto";
        await Guarda.gravar(cad);
        if (id === "pronto") break;
      }
    } catch (e) {
      console.error(e);
      this.log(cad, "⚠ Parei: " + e.message + (e.semIA ? "" : " — toque em «Continuar» para retomar daqui."));
    } finally {
      cad.progresso = null;
      await Guarda.gravar(cad);
      this.rodando = false;
      try { await trava?.release(); } catch (e) { /* nada */ }
      window.App?.keepScreen?.(false);
      this.aoMudar && this.aoMudar(cad);
    }
  },

  // ------------------------------------------------------------ 1. leitura
  async etapa_leitura(cad) {
    const pend = (cad.paginas || []).map((p, i) => [p, i]).filter(([p]) => p.temImagem && !p.lida);
    if (!pend.length) return;
    const usarIA = IA.disponivel();
    let notaGlobal = Math.max(0, ...cad.blocos.filter(b => b.tipo === "note").map(b => +b.nota || 0));
    for (let k = 0; k < pend.length; k++) {
      if (this.parar) return;
      const [pg, i] = pend[k];
      this.progresso(cad, k / pend.length, `lendo a página ${i + 1} (${k + 1} de ${pend.length})`);
      const blob = await Guarda.lerImagem(cad.id + ":" + (i + 1));
      let blocos = null;
      if (usarIA && blob) {
        try { blocos = await this.lerComIA(cad, blob, i + 1); }
        catch (e) { if (e.semIA === undefined) this.log(cad, `Página ${i + 1}: a IA não leu (${e.message}); uso o OCR local.`); }
      }
      if (!blocos && blob) blocos = await this.lerComOCR(cad, blob, i + 1);
      // notas: numeração contínua no livro
      const mapa = {};
      for (const b of blocos) {
        b.texto = b.texto.replace(/\[\^(\w+)\]/g, (m, n) => { if (!mapa[n]) mapa[n] = ++notaGlobal; return `[^${mapa[n]}]`; });
        if (b.tipo === "note") { const n = String(b.nota || "").replace(/\D/g, ""); b.nota = mapa[n] || (mapa[n] = ++notaGlobal); }
      }
      // parágrafo que continua da página anterior
      const ult = [...cad.blocos].reverse().find(b => b.tipo !== "note");
      const prim = blocos.find(b => b.tipo !== "note");
      if (ult && prim && prim.continua && (ult.tipo === "p" || ult.tipo === "quote") && prim.tipo === ult.tipo) {
        ult.texto = juntarFrases(ult.texto, prim.texto); blocos.splice(blocos.indexOf(prim), 1);
      }
      for (const b of blocos) { delete b.continua; cad.blocos.push(Object.assign({pagina: i + 1}, b)); }
      pg.lida = true;
      await Guarda.gravar(cad);
    }
    const n = cad.lacunas.filter(g => g.estado === "pendente").length;
    this.log(cad, `${pend.length} página(s) lida(s); ${cad.blocos.length} blocos; ${n} leitura(s) incerta(s) para resolver.`);
  },

  async lerComIA(cad, blob, num) {
    const b64 = await blobParaBase64(await reduzir(blob, 2000));
    const r = await IA.pedir({json: true, max: 8000, imagens: [{mime: "image/jpeg", b64}],
      sistema: "Você é um paleógrafo e editor de livros. Transcreve páginas digitalizadas com fidelidade absoluta, sem modernizar nem corrigir o autor.",
      texto: `Transcreva esta página (${NOMES_L[cad.lingua] || cad.lingua}). Regras:
- Fiel ao texto impresso: mesma ortografia, pontuação e palavras. Junte as palavras partidas no fim da linha.
- Omita cabeços repetidos e o número da página (informe-o em "folio").
- Estrutura: "h1" parte, "h2" capítulo, "h3" subtítulo, "p" parágrafo, "quote" citação recuada, "verse" versos (quebras com \\n), "list" item, "note" nota de rodapé.
- Itálico entre *asteriscos*. Chamada de nota no texto como [^N] (N = número impresso); a nota como bloco "note" com "nota": N.
- Palavra ou trecho ilegível, manchado ou duvidoso: escreva ⟦?melhor leitura|alternativa1|alternativa2⟧. Use isso só quando houver dúvida real.
- "continua": true no primeiro bloco se ele começa no meio de uma frase que vem da página anterior.
JSON: {"folio":"","blocos":[{"tipo":"p","texto":"...","nota":null,"continua":false}]}`});
    const d = r.dados;
    if (!d || !Array.isArray(d.blocos)) throw new Error("resposta sem blocos");
    if (d.folio) cad.paginas[num - 1].folio = String(d.folio);
    return d.blocos.filter(b => b && b.texto && String(b.texto).trim()).map(b => {
      const tipo = ["h1", "h2", "h3", "p", "quote", "verse", "note", "list"].includes(b.tipo) ? b.tipo : "p";
      let texto = String(b.texto).trim();
      texto = texto.replace(/⟦\?([^⟧]*)⟧/g, (m, inner) => {
        const [lei, ...alt] = inner.split("|").map(s => s.trim());
        const id = cad.lacunas.length + 1;
        cad.lacunas.push({id, bloco: -1, pagina: num, marcador: lei, proposta: lei, outras: alt.join(", "), contexto: "",
                          motivo: "leitura incerta da página", confianca: "baixa", estado: "pendente", metodo: "leitura (IA)"});
        return `⟦${id}⟧`;
      });
      return {tipo, texto: normalizar(texto, cad.lingua), nota: b.nota ?? "", continua: !!b.continua};
    });
  },

  async lerComOCR(cad, blob, num) {
    const canvas = await imagemParaCanvas(blob);
    const langs = (TESS[cad.lingua] || "por") + (cad.lingua !== "la" ? "+lat" : "");
    const r = await OCR.ler(canvas, langs);
    const lim = limpar([{linhas: r.linhas}], cad.lingua);
    const baixas = new Map(r.linhas.flatMap(l => l.baixa || []).map(([w, c]) => [chaveP(w), c]));
    for (const b of lim.blocos) {
      const toks = b.texto.split(/\s+/);
      b.texto = toks.map(tok => {
        const nuc = tok.replace(/^[«»“”"'’(\[.,;:!?…—–*]+|[«»“”"'’)\].,;:!?…—–*]+$/g, "");
        const c = baixas.get(chaveP(nuc));
        if (!nuc || c === undefined || c >= 50 || !/\p{L}{3,}/u.test(nuc)) return tok;
        const id = cad.lacunas.length + 1;
        cad.lacunas.push({id, bloco: -1, pagina: num, marcador: nuc, proposta: nuc, outras: "", contexto: "",
                          motivo: `leitura duvidosa (OCR ${c}%)`, confianca: "baixa", estado: "pendente", metodo: "OCR local"});
        return tok.replace(nuc, `⟦${id}⟧`);
      }).join(" ");
      b.pagina = num;
    }
    return lim.blocos;
  },

  // ------------------------------------------------------------ 2. a obra e as fontes
  async etapa_obra(cad) {
    if (cad.dossie?.feito) return;
    const amostra = cad.blocos.slice(0, 80).map(b => textoFinal(cad, b.texto)).join("\n").slice(0, 9000);
    let d = {};
    if (IA.disponivel()) {
      this.progresso(cad, 0.1, "identificando a obra e procurando o original e as traduções…");
      const r = await IA.pedir({json: true, buscar: IA.temBusca(), buscasMax: 6, max: 4000,
        sistema: "Você é um bibliógrafo e historiador do livro, rigoroso: só afirma o que encontrou ou o que o texto mostra.",
        texto: `Título dado pelo usuário: «${cad.nome}». Língua do texto: ${cad.lingua}.${cad.linguaTraducao ? " Será traduzido para " + cad.linguaTraducao + "." : ""}
Trecho inicial do livro:
"""${amostra}"""
Identifique a obra (título, autor, data, língua original, edição a que o texto parece pertencer) e procure na internet:
o texto original, traduções publicadas (sobretudo em ${NOMES_L[cad.linguaTraducao || cad.lingua]}), e onde há texto integral de acesso livre (Gutenberg, Internet Archive, Wikisource, sites de editoras ou comunidades).
Descreva também o estilo do autor (vocabulário, registro, modo de citar) e particularidades a respeitar.
JSON: {"titulo":"","autor":"","ano":"","lingua_original":"","titulo_original":"","edicao":"","traducoes":[{"lingua":"","titulo":"","tradutor":"","ano":"","url":""}],
"textos_livres":[{"descricao":"","lingua":"","url":""}],"estilo":"","observacoes":"","dominio_publico":"sim|não|incerto"}`});
      d = r.dados || {};
      this.log(cad, `Obra: ${d.titulo || "?"}${d.autor ? " — " + d.autor : ""}${d.ano ? " (" + d.ano + ")" : ""}. ${d.estilo ? "Estilo: " + d.estilo : ""}`, r.fontes);
    }
    // fontes livres (sem custo): Gutenberg, Internet Archive, Open Library
    const titulo = d.titulo_original || d.titulo || cad.nome, autor = d.autor || "";
    this.progresso(cad, 0.5, "procurando textos integrais livres…");
    const achados = [];
    try { achados.push(...(await Fontes.gutenberg(`${titulo} ${autor}`.trim()))); } catch (e) { /* sem rede */ }
    try { achados.push(...(await Fontes.archive(`title:(${titulo})${autor ? ` AND creator:(${autor.split(" ").pop()})` : ""}`))); } catch (e) { /* sem rede */ }
    for (const t of d.textos_livres || []) if (t.url) achados.push({titulo: t.descricao, lingua: t.lingua, url: t.url, texto_url: /\.txt($|\?)/.test(t.url) ? t.url : null});
    cad.referencias = cad.referencias || [];
    for (const a of achados) {
      if (cad.referencias.length >= 3 || this.parar) break;
      if (!a.texto_url || cad.referencias.some(r => r.url === a.url)) continue;
      const txt = await rede(a.texto_url, {timeout: 60000});
      if (!txt || txt.length < 5000) continue;
      // fica com a referência só se ela tiver de fato trechos do nosso livro
      const parecido = semelhanca(txt, cad.blocos.map(b => textoFinal(cad, b.texto)).join(" "));
      const linguaRef = (a.lingua || "").slice(0, 2) || cad.lingua;
      if (parecido < 0.02 && linguaRef === cad.lingua) continue;
      cad.referencias.push({titulo: a.titulo, url: a.url, lingua: linguaRef, texto: txt.slice(0, 4_000_000), parecido});
      this.log(cad, `Referência baixada: ${a.titulo} (${linguaRef}, ${Math.round(txt.length / 1000)} mil caracteres; ${Math.round(parecido * 100)}% de trechos em comum).`, [{titulo: a.titulo, url: a.url}]);
    }
    cad.dossie = Object.assign({feito: true}, d);
    if (!cad.referencias.length) this.log(cad, "Nenhum texto integral livre desta obra foi achado; seguirei com as buscas pontuais.");
  },

  // ------------------------------------------------------------ 3. lacunas
  async etapa_lacunas(cad) {
    // contexto de cada lacuna (agora que os blocos estão completos)
    cad.blocos.forEach((b, i) => {
      for (const m of b.texto.matchAll(/⟦(\d+)⟧/g)) {
        const g = cad.lacunas[+m[1] - 1]; if (!g) continue;
        g.bloco = i;
        const antes = textoFinal(cad, b.texto.slice(0, m.index)).split(/\s+/).slice(-8).join(" ");
        const depois = textoFinal(cad, b.texto.slice(m.index + m[0].length)).split(/\s+/).slice(0, 8).join(" ");
        g.contexto = `${antes} ‹›${depois}`;
      }
    });
    for (const r of cad.relatorio || []) if (r.startsWith("PÁGINA FALTANTE") && !cad.lacunas.some(g => g.contexto === r))
      cad.lacunas.push({id: cad.lacunas.length + 1, bloco: -1, marcador: "", contexto: r, motivo: "página faltante", proposta: "", confianca: "baixa", estado: "pendente"});
    const pend = cad.lacunas.filter(g => g.estado === "pendente" && !g.resolvida);
    if (!pend.length) return;
    const indices = (cad.referencias || []).filter(r => r.lingua === cad.lingua).map(r => ({r, ind: indice(r.texto)}));
    let viaRef = 0, viaLivros = 0;
    for (let k = 0; k < pend.length; k++) {
      if (this.parar) return;
      const g = pend[k];
      if (!g.contexto.includes("‹›")) continue;
      const [e, d] = g.contexto.split("‹›").map(s => s.trim().split(/\s+/).filter(Boolean));
      for (const {r, ind} of indices) {
        const x = entre(ind, e, d);
        if (x) { Object.assign(g, {proposta: x[0], confianca: x[1], metodo: "outra edição: " + r.titulo, fonte: r.url, resolvida: true}); viaRef++; break; }
      }
      if (!g.resolvida && e.length >= 4 && k < 60) {
        this.progresso(cad, k / pend.length, `procurando o trecho em livros publicados (${k + 1}/${pend.length})`);
        try {
          const frase = e.slice(-5).join(" ").replace(/[«»“”"*]/g, "");
          const hits = await Fontes.livrosComFrase(frase, cad.lingua);
          for (const h of hits) {
            const x = entre(indice(h.trecho), e, d);
            if (x) { Object.assign(g, {proposta: x[0], confianca: x[1], metodo: "livro publicado: " + h.titulo, fonte: h.url, resolvida: true}); viaLivros++; break; }
          }
        } catch (err) { /* sem rede */ }
      }
    }
    this.log(cad, `Lacunas: ${viaRef} completada(s) pela outra edição, ${viaLivros} por livros publicados.`);
    // o resto: presunção pela IA, em lotes, com o dossiê da obra
    const resto = cad.lacunas.filter(g => g.estado === "pendente" && !g.resolvida && g.contexto.includes("‹›"));
    if (resto.length && IA.disponivel()) {
      for (let i = 0; i < resto.length; i += 20) {
        if (this.parar) return;
        const lote = resto.slice(i, i + 20);
        this.progresso(cad, i / resto.length, `presumindo leituras pelo contexto (${i + 1}–${i + lote.length} de ${resto.length})`);
        const r = await IA.pedir({json: true, buscar: IA.temBusca(), buscasMax: 3, max: 4000,
          sistema: "Você é um filólogo que restaura textos danificados. Presume só o que o contexto, o estilo do autor e as fontes sustentam; nunca inventa.",
          texto: `Obra: ${dossieCurto(cad)}
Para cada lacuna, dê a leitura mais provável. «leitura» é o que o OCR ou a leitura viu (pode estar errado).
Confiança: "alta" = o contexto ou uma fonte não admitem outra leitura; "média" = muito provável; "baixa" = palpite.
Se achar o trecho publicado na internet, use-o e dê a URL.
${lote.map(g => `#${g.id}: …${g.contexto.replace("‹›", `[? leitura: «${g.marcador}»${g.outras ? "; alternativas: " + g.outras : ""}]`)}…`).join("\n")}
JSON: {"lacunas":[{"id":0,"texto":"","confianca":"alta|média|baixa","motivo":"","url":""}]}`});
        for (const x of r.dados?.lacunas || []) {
          const g = cad.lacunas[x.id - 1]; if (!g || !x.texto) continue;
          Object.assign(g, {proposta: String(x.texto), confianca: ["alta", "média", "baixa"].includes(x.confianca) ? x.confianca : "baixa",
                            metodo: "presunção pelo contexto (IA)" + (x.motivo ? ": " + x.motivo : ""), fonte: x.url || "", resolvida: true});
        }
        this.log(cad, `Presumidas ${lote.length} leitura(s).`, r.fontes);
        await Guarda.gravar(cad);
      }
    }
    // aceitar sozinho o que é seguro; o resto vai para «Decisões»
    let auto = 0;
    for (const g of cad.lacunas) if (g.estado === "pendente" && g.resolvida && (g.confianca === "alta" || g.confianca === "média")) { g.estado = "aceito"; g.automatico = true; auto++; }
    const dec = cad.lacunas.filter(g => g.estado === "pendente").length;
    this.log(cad, `${auto} lacuna(s) resolvida(s) automaticamente; ${dec} ficaram para o senhor decidir (confiança baixa).`);
  },

  // ------------------------------------------------------------ 4. citações e termos
  async etapa_citacoes(cad) {
    if (!IA.disponivel()) return;
    const trechos = agrupar(cad, 9000);
    cad.glossario = cad.glossario || []; cad.citacoes = cad.citacoes || []; cad.abreviaturas = cad.abreviaturas || [];
    cad.feitos = cad.feitos || {};
    for (let k = 0; k < trechos.length; k++) {
      if (this.parar) return;
      if (cad.feitos["cit" + k]) continue;
      this.progresso(cad, k / trechos.length, `citações e termos (${k + 1}/${trechos.length})`);
      const t = trechos[k];
      const r = await IA.pedir({json: true, buscar: IA.temBusca(), buscasMax: 3, max: 6000, leve: !IA.temBusca(),
        sistema: "Você é um editor erudito de textos católicos e clássicos. Reconhece citações e referências com precisão.",
        texto: `Obra: ${dossieCurto(cad)}
Trecho (blocos numerados):
${t.map(i => `[${i}] ${textoFinal(cad, cad.blocos[i].texto)}`).join("\n")}

1. Citações: Escritura, documentos da Igreja, Padres, Santo Tomás, outros autores. Dê a referência certa (ex.: Jo 14,6; Pio XII, Mediator Dei, 1947) e diga se o autor errou a referência. Confira na internet as duvidosas.
2. Abreviaturas usadas (ex.: S. → São; Pe. → Padre; cf. → confira) e como lê-las em voz alta.
3. Nomes próprios e termos técnicos recorrentes${cad.linguaTraducao ? ` com a tradução consagrada em ${NOMES_L[cad.linguaTraducao]}` : ""}.
JSON: {"citacoes":[{"bloco":0,"trecho":"","referencia":"","tipo":"biblia|magisterio|patristica|autor|outro","referencia_do_autor_errada":false,"observacao":"","url":""}],
"abreviaturas":[{"forma":"","leitura":""}],"termos":[{"termo":"","traducao":"","nota":""}]}`});
      const d = r.dados || {};
      for (const c of d.citacoes || []) cad.citacoes.push(c);
      for (const a of d.abreviaturas || []) if (a.forma && !cad.abreviaturas.some(x => x.forma === a.forma)) cad.abreviaturas.push(a);
      for (const x of d.termos || []) if (x.termo && !cad.glossario.some(g => g.termo.toLowerCase() === x.termo.toLowerCase())) cad.glossario.push(x);
      const erradas = (d.citacoes || []).filter(c => c.referencia_do_autor_errada);
      if (erradas.length) for (const c of erradas) cad.decisoes = (cad.decisoes || []).concat([{tipo: "citação", bloco: c.bloco,
        mensagem: `Referência possivelmente errada no original: «${c.trecho}» → ${c.referencia}. ${c.observacao || ""}`, estado: "pendente", url: c.url}]);
      cad.feitos["cit" + k] = true;
      this.log(cad, `Trecho ${k + 1}: ${(d.citacoes || []).length} citação(ões), ${(d.termos || []).length} termo(s).`, r.fontes);
      await Guarda.gravar(cad);
    }
    this.log(cad, `Glossário do livro: ${cad.glossario.length} termos; ${cad.citacoes.length} citações reconhecidas; ${cad.abreviaturas.length} abreviaturas.`);
  },

  // ------------------------------------------------------------ 5. tradução
  async etapa_traducao(cad) {
    if (!cad.linguaTraducao) return;
    if (!IA.disponivel()) { this.log(cad, "Tradução: é preciso um motor de IA configurado."); return; }
    const trechos = agrupar(cad, 6000, i => !cad.blocos[i].destino);
    let anterior = "";
    const regras = casaRegras(cad.linguaTraducao);
    for (let k = 0; k < trechos.length; k++) {
      if (this.parar) return;
      const t = trechos[k];
      this.progresso(cad, k / trechos.length, `traduzindo (${k + 1}/${trechos.length})`);
      const textoOrig = t.map(i => textoFinal(cad, cad.blocos[i].texto)).join("\n");
      const gl = (cad.glossario || []).filter(g => g.traducao && textoOrig.toLowerCase().includes(g.termo.toLowerCase())).slice(0, 40);
      const cits = (cad.citacoes || []).filter(c => t.includes(c.bloco)).slice(0, 20);
      const dados = await Dados.carregar();
      const avisos = [
        ...(dados.idiomas[cad.lingua] || []).filter(([p]) => new RegExp(p, "iu").test(textoOrig)).map(([p, s]) => `«${p}» é locução: sentido «${s}»`),
        ...(dados.falsos[`${cad.lingua}-${cad.linguaTraducao}`] || []).filter(([w]) => textoOrig.toLowerCase().includes(w.toLowerCase())).map(([w, a, c]) => `«${w}» não é «${a}»: é «${c}»`)];
      const r = await IA.pedir({json: true, max: 12000,
        sistema: `Você é um tradutor literário de primeira ordem, do ${NOMES_L[cad.lingua]} para o ${NOMES_L[cad.linguaTraducao]}. Fidelidade total ao sentido, sem omitir nem acrescentar; voz, registro e ritmo do autor; ${NOMES_L[cad.linguaTraducao]} castiço e natural, sem decalques. ${regras}`,
        texto: `Obra: ${dossieCurto(cad)}
${gl.length ? "Glossário obrigatório:\n" + gl.map(g => `- ${g.termo} → ${g.traducao}`).join("\n") + "\n" : ""}${cits.length ? "Citações neste trecho (use a forma consagrada na língua de chegada):\n" + cits.map(c => `- [${c.bloco}] ${c.referencia} (${c.tipo})`).join("\n") + "\n" : ""}${avisos.length ? "Atenção:\n- " + avisos.join("\n- ") + "\n" : ""}${anterior ? "Parágrafo anterior já traduzido (contexto):\n" + anterior + "\n" : ""}
Traduza cada bloco. Conserve *itálico*, **negrito** e as chamadas [^N]. Títulos como títulos; notas como notas.
${t.map(i => `[${i}|${cad.blocos[i].tipo}] ${textoFinal(cad, cad.blocos[i].texto)}`).join("\n")}
JSON: {"blocos":[{"id":0,"texto":""}]}`});
      const lista = r.dados?.blocos || [];
      for (const x of lista) if (cad.blocos[x.id] && t.includes(x.id) && x.texto) cad.blocos[x.id].destino = String(x.texto);
      const faltam = t.filter(i => !cad.blocos[i].destino);
      if (faltam.length) this.log(cad, `Trecho ${k + 1}: ${faltam.length} bloco(s) sem tradução; tento de novo na próxima vez.`);
      anterior = t.map(i => cad.blocos[i].destino || "").filter(Boolean).slice(-2).join("\n").slice(-1500);
      await Guarda.gravar(cad);
    }
    this.log(cad, `Tradução concluída: ${cad.blocos.filter(b => b.destino).length} de ${cad.blocos.length} blocos.`);
  },

  // ------------------------------------------------------------ 6. revisão
  async etapa_revisao(cad) {
    const campo = cad.linguaTraducao ? "destino" : "texto";
    cad.feitos = cad.feitos || {};
    if (IA.disponivel()) {
      const trechos = agrupar(cad, 7000);
      const regras = casaRegras(cad.linguaFinal);
      let aplicadas = 0, guardadas = 0;
      for (let k = 0; k < trechos.length; k++) {
        if (this.parar) return;
        if (cad.feitos["rev" + k]) continue;
        const t = trechos[k];
        this.progresso(cad, k / trechos.length, `revisando (${k + 1}/${trechos.length})`);
        const r = await IA.pedir({json: true, max: 6000,
          sistema: `Você é o revisor final de uma editora exigente. ${regras}`,
          texto: `Obra: ${dossieCurto(cad)}
Revise ${cad.linguaTraducao ? "a tradução contra o original" : "o texto"} em quatro passadas: 1) fidelidade e sentido (omissões, acréscimos, negações, números, nomes); 2) língua e estilo (decalques, regência, concordância, colocação); 3) consistência com o glossário e com o resto do livro; 4) tipografia (aspas, travessões, espaços).
Não reescreva o que está bom. Não modernize o autor. Proponha só correções reais, com o trecho exato a trocar.
Glossário: ${(cad.glossario || []).filter(g => g.traducao).slice(0, 30).map(g => g.termo + " → " + g.traducao).join("; ") || "—"}
${t.map(i => cad.linguaTraducao ? `[${i}] ORIGINAL: ${textoFinal(cad, cad.blocos[i].texto)}\n[${i}] TRADUÇÃO: ${cad.blocos[i].destino || ""}` : `[${i}] ${cad.blocos[i].texto}`).join("\n")}
JSON: {"correcoes":[{"id":0,"antes":"","depois":"","tipo":"sentido|língua|consistência|tipografia","motivo":"","confianca":"alta|média|baixa"}]}`});
        for (const c of r.dados?.correcoes || []) {
          const b = cad.blocos[c.id]; if (!b || !c.antes || c.antes === c.depois) continue;
          const atual = b[campo] || "";
          if (!atual.includes(c.antes)) continue;
          if (c.confianca === "alta" || (c.confianca === "média" && c.tipo !== "sentido")) {
            b[campo] = atual.replace(c.antes, c.depois); aplicadas++;
            (cad.alteracoes = cad.alteracoes || []).push({bloco: c.id, antes: c.antes, depois: c.depois, motivo: `${c.tipo}: ${c.motivo || ""}`});
          } else {
            (cad.decisoes = cad.decisoes || []).push({tipo: "revisão", bloco: c.id, antes: c.antes, depois: c.depois, mensagem: `${c.tipo}: ${c.motivo || ""}`, estado: "pendente"});
            guardadas++;
          }
        }
        cad.feitos["rev" + k] = true;
        await Guarda.gravar(cad);
      }
      this.log(cad, `Revisão: ${aplicadas} correção(ões) aplicada(s); ${guardadas} sugestão(ões) para o senhor decidir.`);
    }
    await revisar(cad);   // regras da casa e tipografia (sem IA)
    const abertos = (cad.problemas || []).filter(p => p.estado === "aberto" && p.gravidade === "alta").length;
    if (abertos) this.log(cad, `Regras da casa: ${abertos} ponto(s) importante(s) a conferir na aba «Revisão».`);
  },

  // ------------------------------------------------------------ 7. pronto
  async etapa_pronto(cad) {
    const pend = (cad.lacunas || []).filter(g => g.estado === "pendente").length + (cad.decisoes || []).filter(d => d.estado === "pendente").length;
    this.log(cad, `✔ Livro pronto. ${pend ? `${pend} ponto(s) ficaram para o senhor decidir (aba «Decisões»); ` : ""}${(cad.fontes || []).length} fonte(s) consultada(s). Exporte em «Exportar».`);
    cad.concluido = Date.now();
  },
};

// ------------------------------------------------------------------ utilidades
function juntarFrases(a, b) {
  a = a.trimEnd(); b = b.trim();
  const m = a.match(/(\p{L}+)-$/u);
  return m ? a.slice(0, -1) + b : a + " " + b;
}
async function reduzir(blob, lado) {
  const bmp = await createImageBitmap(blob, {imageOrientation: "from-image"});
  const k = Math.min(1, lado / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(ok => c.toBlob(ok, "image/jpeg", 0.85));
}
function blobParaBase64(blob) {
  return new Promise(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.readAsDataURL(blob); });
}
function dossieCurto(cad) {
  const d = cad.dossie || {};
  return [d.titulo || cad.nome, d.autor, d.ano, d.lingua_original && `original em ${d.lingua_original}`, d.estilo && `estilo: ${d.estilo}`].filter(Boolean).join(" · ").slice(0, 900);
}
// grupos de blocos consecutivos até ~n caracteres (índices)
function agrupar(cad, n, filtro) {
  const grupos = []; let atual = [], tam = 0;
  cad.blocos.forEach((b, i) => {
    if (filtro && !filtro(i)) return;
    const t = (b.texto || "").length;
    if (atual.length && tam + t > n) { grupos.push(atual); atual = []; tam = 0; }
    atual.push(i); tam += t;
  });
  if (atual.length) grupos.push(atual);
  return grupos;
}
function casaRegras(lingua) {
  const base = {
    pt: "Português do Brasil, norma culta segundo Napoleão Mendes de Almeida: evitar galicismos e anglicismos de construção («a nível de», «face a», «é por isso que», «enquanto que», «fazer sentido», «através de» por «por meio de»); «ter de» para obrigação; «já não» em vez de «não mais»; regência e crase corretas; colocação pronominal culta; títulos eclesiásticos com maiúscula antes do nome (Dom, Padre); pronomes referentes a Deus com maiúscula; aspas « »; referências bíblicas no formato «Jo 14,6». Citações bíblicas: Bíblia do Pe. Matos Soares, salvo quando o argumento do autor depende da forma em que ele citou.",
    fr: "Français soutenu; typographie française (espaces fines avant ; : ! ?, guillemets « »).",
    en: "Educated English; consistent spelling; curly quotes.",
    de: "Gehobenes Deutsch; neue Rechtschreibung; Anführungszeichen „…“.",
  };
  return base[lingua] || "";
}
function indice(texto) {
  const toks = (texto || "").split(/\s+/).filter(Boolean), chaves = toks.map(chaveP), tri = new Map();
  for (let i = 0; i < chaves.length - 2; i++) { const k = chaves[i] + " " + chaves[i + 1] + " " + chaves[i + 2]; if (!tri.has(k)) tri.set(k, []); tri.get(k).push(i); }
  return {toks, chaves, tri};
}
function entre(ind, esq, dir, max = 40) {
  const e = esq.map(chaveP).filter(Boolean).slice(-3), d = dir.map(chaveP).filter(Boolean).slice(0, 3);
  if (e.length < 3) return null;
  for (const pos of ind.tri.get(e.join(" ")) || []) {
    const ini = pos + 3;
    if (d.length < 3) return [ind.toks.slice(ini, ini + 1).join(" "), "média"];
    for (let j = ini; j < Math.min(ind.chaves.length - 2, ini + max); j++)
      if (ind.chaves[j] === d[0] && ind.chaves[j + 1] === d[1] && ind.chaves[j + 2] === d[2])
        return j > ini ? [ind.toks.slice(ini, j).join(" ").replace(/^[«»“”"(]+|[»”")]+$/g, ""), "alta"] : null;
  }
  return null;
}
// proporção de trigramas do nosso texto que aparecem na referência (ela é mesmo desta obra?)
function semelhanca(ref, nosso) {
  const r = indice(ref), n = nosso.split(/\s+/).map(chaveP).filter(Boolean);
  if (n.length < 50) return 0;
  let tot = 0, ach = 0;
  for (let i = 0; i < n.length - 2; i += 7) { tot++; if (r.tri.has(n[i] + " " + n[i + 1] + " " + n[i + 2])) ach++; }
  return tot ? ach / tot : 0;
}
