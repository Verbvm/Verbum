// Verbum — interface dos livros no aparelho (celular, navegador e computador).
// O usuário entrega as páginas ou o arquivo e escolhe a tarefa; o agente faz o resto e só pergunta o duvidoso.
"use strict";

const Bolso = {
  cad: null, aba: "trabalho",

  async abrir(semServidor) {
    document.body.classList.add("modo-bolso");
    const cs = (await Guarda.todos()).sort((a, b) => b.mudado - a.mudado);
    const ia = IA.disponivel();
    $("#principal").innerHTML = `<h1>Livros</h1>
      ${ia ? "" : `<div class="cartao"><b>Configure a inteligência</b> para o Verbum trabalhar sozinho (ler páginas ruins, buscar o original e as traduções, presumir lacunas, traduzir e revisar).
        <div class="acoes"><button class="primario" onclick="Bolso.configIA()">Configurar</button></div></div>`}
      <div class="acoes" style="margin:.6em 0"><button class="primario" onclick="Bolso.novo()">+ Novo livro</button>
        <button onclick="Bolso.configIA()">⚙ Inteligência</button>
        ${SRV.noComputador ? `<button onclick="UI.projetos()">Projetos do computador (manual)</button>` : `<button onclick="UI.conectar()">Conectar ao computador</button>`}</div>
      ${cs.map(c => `<div class="projeto-item cartao" onclick="Bolso.abrirCaderno('${c.id}')"><b>${esc(c.nome)}</b>
        <small>${LINGUAS[c.lingua]}${c.linguaTraducao ? " → " + LINGUAS[c.linguaTraducao] : ""} · ${(c.paginas || []).length} pág. · ${estadoLivro(c)}</small></div>`).join("") || '<p class="dica">Nenhum livro ainda.</p>'}`;
  },
  sair() { document.body.classList.remove("modo-bolso"); if (SRV.noComputador) UI.iniciar(); else UI.conectar(); },

  novo() {
    UI.modal(`<h2>Novo livro</h2>
      <label>Título (pode ser provisório)</label><input id="bn-nome" placeholder="ex.: Le Christ dans ses mystères">
      <div class="grade"><div><label>Língua do texto</label><select id="bn-l">${opcoesLingua("pt")}</select></div>
      <div><label>Traduzir para</label><select id="bn-t"><option value="">não traduzir (restaurar e revisar)</option>${opcoesLingua("")}</select></div></div>
      <label>Páginas: fotos, imagens ou PDF (na ordem)</label><input type="file" id="bn-img" multiple accept="image/*,application/pdf">
      <label>ou um texto pronto (EPUB, TXT, MD)</label><input type="file" id="bn-txt" accept=".epub,.txt,.md,application/epub+zip,text/plain">
      <div class="acoes" style="margin-top:1em"><button class="primario" onclick="Bolso.criar(true)">Começar</button>
        <button onclick="Bolso.criar(false)">Só guardar</button><button onclick="UI.fecharModal()">Cancelar</button></div>`);
  },
  async criar(comecar) {
    const imgs = [...$("#bn-img").files], txt = $("#bn-txt").files[0];
    const c = {id: "c" + Date.now(), nome: $("#bn-nome").value || (txt?.name || imgs[0]?.name || "Livro").replace(/\.[^.]+$/, ""),
               lingua: $("#bn-l").value, linguaTraducao: $("#bn-t").value, paginas: [], blocos: [], lacunas: [], problemas: [],
               relatorio: [], diario: [], decisoes: [], criado: Date.now(), etapa: "leitura"};
    c.linguaFinal = c.linguaTraducao || c.lingua;
    UI.fecharModal();
    await Guarda.gravar(c);
    this.cad = c; this.aba = "trabalho"; await this.abrirCaderno(c.id, "trabalho");
    await this.importar(c, imgs, txt);
    if (comecar) this.trabalhar();
  },

  // guarda as páginas (imagens) e os textos; a leitura em si é feita pelo agente
  async importar(c, imgs, txt) {
    const prog = (m, f) => { c.progresso = {f, msg: m}; this.mostrarTrabalho(); };
    if (txt) {
      const novos = /\.epub$/i.test(txt.name) ? await Leitor.epub(txt) : Leitor.texto(await txt.text(), /\.md$/i.test(txt.name));
      let n = 0;
      for (const b of novos) { if (b.tipo === "note" && !b.nota) b.nota = ++n; c.blocos.push(Object.assign(b, {texto: normalizar(b.texto, c.lingua)})); }
      Agente.log(c, `Texto recebido: ${novos.length} blocos de «${txt.name}».`);
    }
    let k = 0;
    for (const f of imgs) {
      if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
        prog("abrindo o PDF…", 0);
        const pags = await Leitor.pdf(f);
        const comTexto = pags.filter(p => p.linhas);
        if (comTexto.length > pags.length / 2) {
          const r = limpar(comTexto.map(p => ({linhas: p.linhas})), c.lingua);
          c.blocos.push(...r.blocos); c.relatorio.push(...r.relatorio);
          Agente.log(c, `PDF com texto: ${comTexto.length} páginas lidas direto do arquivo.`);
        }
        for (const p of pags.filter(p => p.canvas)) {
          const blob = await new Promise(ok => p.canvas.toBlob(ok, "image/jpeg", 0.88));
          c.paginas.push({temImagem: true, origem: "pdf", lida: false});
          await Guarda.gravarImagem(c.id + ":" + c.paginas.length, blob);
          prog(`guardando as páginas (${c.paginas.length})`, 0);
        }
      } else {
        c.paginas.push({temImagem: true, origem: "foto", lida: false});
        await Guarda.gravarImagem(c.id + ":" + c.paginas.length, await reduzir(f, 2600));
        prog(`guardando as páginas (${++k}/${imgs.length})`, k / imgs.length);
      }
    }
    if (imgs.length) Agente.log(c, `${c.paginas.length} página(s) guardada(s) para leitura.`);
    c.progresso = null;
    await Guarda.gravar(c);
  },

  async abrirCaderno(id, aba) {
    this.cad = this.cad?.id === id ? this.cad : await Guarda.ler(id);
    this.aba = aba || "trabalho";
    const c = this.cad, nd = numDecisoes(c);
    const abas = [["trabalho", "Trabalho"], ["decisoes", `Decisões${nd ? " (" + nd + ")" : ""}`], ["texto", "Texto"], ["paginas", "Páginas"], ["exportar", "Exportar"]];
    $("#principal").innerHTML = `<div class="acoes"><button class="pequeno" onclick="Bolso.abrir(!SRV.noComputador)">← livros</button></div>
      <h1>${esc(c.dossie?.titulo || c.nome)}</h1><div class="dica">${esc(c.dossie?.autor || "")} · ${LINGUAS[c.lingua]}${c.linguaTraducao ? " → " + LINGUAS[c.linguaTraducao] : ""}</div>
      <div class="abas">${abas.map(([k, v]) => `<button class="${this.aba === k ? "ativa" : ""}" onclick="Bolso.abrirCaderno('${c.id}','${k}')">${v}</button>`).join("")}</div>
      <div id="conteudo"></div>`;
    this["aba_" + this.aba]();
  },

  // ------------------------------------------------------------ trabalho (o agente)
  aba_trabalho() { $("#conteudo").innerHTML = `<div id="trab"></div>`; this.mostrarTrabalho(); },
  mostrarTrabalho() {
    const el = $("#trab"), c = this.cad; if (!el || !c) return;
    const iEtapa = ETAPAS.findIndex(e => e[0] === c.etapa);
    const nd = numDecisoes(c);
    el.innerHTML = `<div class="cartao">
      ${ETAPAS.filter(([id]) => id !== "traducao" || c.linguaTraducao).map(([id, nome], i) => {
        const k = ETAPAS.findIndex(e => e[0] === id);
        const st = c.concluido || k < iEtapa ? "✔" : k === iEtapa ? (Agente.rodando ? "⏳" : "▶") : "○";
        return `<div class="${k === iEtapa && !c.concluido ? "" : "dica"}">${st} ${nome}</div>`; }).join("")}
      ${c.progresso ? `<div class="barra"><div style="width:${Math.round((c.progresso.f || 0) * 100)}%"></div></div><div class="dica">${esc(c.progresso.msg)}</div>` : ""}
      <div class="acoes" style="margin-top:.8em">
        ${Agente.rodando ? `<button onclick="Agente.parar=true">Pausar</button>` :
          c.concluido ? `<button class="primario" onclick="Bolso.abrirCaderno('${c.id}','exportar')">Exportar o livro</button>
                          <button onclick="Bolso.refazer()">Trabalhar de novo</button>` :
          `<button class="primario" onclick="Bolso.trabalhar()">${c.diario?.length > 1 ? "Continuar" : "Começar"}</button>`}
        ${nd ? `<button onclick="Bolso.abrirCaderno('${c.id}','decisoes')">${nd} decisão(ões) para o senhor</button>` : ""}
      </div>
      <div class="dica" style="margin-top:.5em">${IA.disponivel() ? `Inteligência: ${IA.provedores().join(" → ")} · uso nesta sessão: ${fmtNum(IA.uso.entrada + IA.uso.saida)} fichas, ${IA.uso.buscas || 0} buscas`
        : `Sem inteligência configurada: <a href="#" onclick="Bolso.configIA();return false">configurar</a>`}</div></div>
      <div class="cartao"><h3>Diário do trabalho</h3>
      ${(c.diario || []).slice().reverse().slice(0, 80).map(d => `<div class="diario"><span class="dica">${new Date(d.t).toLocaleTimeString().slice(0, 5)}</span> ${esc(d.msg)}
        ${(d.fontes || []).length ? `<div class="dica">${d.fontes.map(f => `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc((f.titulo || f.url).slice(0, 60))}</a>`).join(" · ")}</div>` : ""}</div>`).join("") || '<p class="dica">Nada ainda.</p>'}</div>`;
  },
  async trabalhar() {
    if (!this.cad.paginas.length && !this.cad.blocos.length) return avisar("Acrescente páginas ou um texto em «Páginas».");
    Agente.aoMudar = c => { if (c === this.cad && this.aba === "trabalho") this.mostrarTrabalho(); };
    this.mostrarTrabalho();
    await Agente.executar(this.cad);
    if (this.aba === "trabalho") this.abrirCaderno(this.cad.id, "trabalho");
  },
  async refazer() {
    if (!confirm("Refazer revisão e etapas seguintes? (a leitura das páginas é mantida)")) return;
    Object.assign(this.cad, {etapa: "obra", concluido: null, feitos: {}});
    await Guarda.gravar(this.cad); this.trabalhar();
  },

  // ------------------------------------------------------------ decisões (só o duvidoso)
  aba_decisoes() {
    const c = this.cad;
    const lac = c.lacunas.filter(g => g.estado === "pendente");
    const dec = (c.decisoes || []).map((d, i) => [d, i]).filter(([d]) => d.estado === "pendente");
    const auto = c.lacunas.filter(g => g.automatico);
    $("#conteudo").innerHTML = `${!lac.length && !dec.length ? '<div class="cartao">Nada para decidir. 🙂</div>' : ""}
      ${lac.map(g => `<div class="cartao"><div class="dica">Leitura · ${esc(g.motivo)}${g.pagina ? " · p." + g.pagina : ""}</div>
        <div>${esc(g.contexto).replace("‹›", `<b>[${esc(g.marcador) || "?"}]</b>`)}</div>
        ${g.bloco >= 0 ? `<input id="bl${g.id}" value="${esc(g.final || g.proposta)}" style="margin-top:.4em">
        <div class="dica">${esc(g.metodo || "")}${g.outras ? " · outras: " + esc(g.outras) : ""}${g.fonte ? ` · <a href="${esc(g.fonte)}" target="_blank">fonte</a>` : ""}</div>
        <div class="acoes"><button class="pequeno primario" onclick="Bolso.lacuna(${g.id},'editado')">usar este texto</button>
          <button class="pequeno" onclick="Bolso.lacuna(${g.id},'rejeitado')">manter a leitura original</button>
          ${g.pagina ? `<button class="pequeno" onclick="Bolso.verPagina(${g.pagina - 1})">ver página</button>` : ""}</div>` : ""}</div>`).join("")}
      ${dec.map(([d, i]) => `<div class="cartao"><div class="dica">${esc(d.tipo)}${d.bloco != null ? " · bloco " + (d.bloco + 1) : ""}</div><div>${esc(d.mensagem)}</div>
        ${d.antes ? `<div class="dica">«${esc(d.antes)}» → «${esc(d.depois)}»</div>` : ""}${d.url ? `<a class="dica" href="${esc(d.url)}" target="_blank">fonte</a>` : ""}
        <div class="acoes">${d.antes ? `<button class="pequeno primario" onclick="Bolso.decidir(${i},true)">aplicar</button>` : ""}
        <button class="pequeno" onclick="Bolso.decidir(${i},false)">${d.antes ? "deixar como está" : "ciente"}</button></div></div>`).join("")}
      ${auto.length ? `<details class="cartao"><summary>${auto.length} leitura(s) resolvida(s) automaticamente (para conferir, se quiser)</summary>
        ${auto.map(g => `<div class="dica" style="margin:.3em 0">«${esc(g.marcador)}» → <b>${esc(g.proposta)}</b> · ${esc(g.confianca)} · ${esc(g.metodo || "")}
          <button class="pequeno" onclick="Bolso.lacuna(${g.id},'pendente')">reabrir</button></div>`).join("")}</details>` : ""}
      ${(c.alteracoes || []).length ? `<details class="cartao"><summary>${c.alteracoes.length} correção(ões) feitas na revisão</summary>
        ${c.alteracoes.map(a => `<div class="dica" style="margin:.3em 0">bloco ${a.bloco + 1}: «${esc(a.antes)}» → «${esc(a.depois)}» (${esc(a.motivo)})</div>`).join("")}</details>` : ""}`;
  },
  async lacuna(id, estado) {
    const g = this.cad.lacunas[id - 1]; g.estado = estado; g.automatico = false;
    if (estado === "editado") g.final = $("#bl" + id)?.value ?? g.proposta;
    if (this.cad.linguaTraducao && g.bloco >= 0) { this.cad.blocos[g.bloco].destino = ""; this.cad.concluido = null; this.cad.etapa = "traducao"; }
    await Guarda.gravar(this.cad); this.abrirCaderno(this.cad.id, "decisoes");
  },
  async decidir(i, aplicar) {
    const d = this.cad.decisoes[i], b = this.cad.blocos[d.bloco], campo = this.cad.linguaTraducao ? "destino" : "texto";
    if (aplicar && b && (b[campo] || "").includes(d.antes)) b[campo] = b[campo].replace(d.antes, d.depois);
    d.estado = aplicar ? "aplicado" : "mantido";
    await Guarda.gravar(this.cad); this.abrirCaderno(this.cad.id, "decisoes");
  },

  // ------------------------------------------------------------ texto
  aba_texto() {
    const c = this.cad, trad = !!c.linguaTraducao;
    $("#conteudo").innerHTML = (c.blocos.map((b, i) => `<div class="seg ${b.tipo}"><div class="meta">${i + 1}<br>${b.tipo}${b.pagina ? "<br>p." + b.pagina : ""}${b.nota ? "<br>nota " + b.nota : ""}</div>
        <div class="orig">${fmtMd(textoFinal(c, b.texto, true))}</div>
        <div><textarea id="bt${i}" rows="${Math.min(12, Math.max(2, Math.ceil(((trad ? b.destino : b.texto) || "").length / 60)))}">${esc(trad ? (b.destino || "") : b.texto)}</textarea>
        <div class="acoes"><button class="pequeno primario" onclick="Bolso.salvarBloco(${i})">salvar</button>
        <select class="pequeno" style="width:auto" onchange="Bolso.tipo(${i},this.value)">${["h1", "h2", "h3", "p", "quote", "verse", "note", "list"].map(t => `<option ${t === b.tipo ? "selected" : ""}>${t}</option>`).join("")}</select>
        <button class="pequeno" onclick="Bolso.apagarBloco(${i})">apagar</button></div></div></div>`).join("")) || '<p class="dica">Nada lido ainda.</p>';
  },
  async salvarBloco(i) { const b = this.cad.blocos[i]; b[this.cad.linguaTraducao ? "destino" : "texto"] = $("#bt" + i).value; await Guarda.gravar(this.cad); avisar("Salvo."); },
  async tipo(i, t) { this.cad.blocos[i].tipo = t; await Guarda.gravar(this.cad); },
  async apagarBloco(i) { this.cad.blocos.splice(i, 1); this.cad.lacunas.forEach(g => { if (g.bloco > i) g.bloco--; }); await Guarda.gravar(this.cad); this.aba_texto(); },

  // ------------------------------------------------------------ páginas
  aba_paginas() {
    const c = this.cad;
    $("#conteudo").innerHTML = `<div class="cartao"><h3>Acrescentar</h3>
      <label>Fotos, imagens ou PDF (na ordem)</label><input type="file" id="bf-img" multiple accept="image/*,application/pdf">
      <label>ou um texto pronto (EPUB, TXT, MD)</label><input type="file" id="bf-txt" accept=".epub,.txt,.md,application/epub+zip,text/plain">
      <div class="acoes" style="margin-top:.6em"><button class="primario" onclick="Bolso.acrescentar()">Acrescentar e trabalhar</button></div></div>
      <div class="cartao"><h3>${c.paginas.length} página(s)</h3>
      ${c.paginas.map((p, i) => `<div class="dica">p.${i + 1} · ${p.lida ? "lida" : "a ler"}${p.folio ? " · fólio " + esc(p.folio) : ""}
        <button class="pequeno" onclick="Bolso.verPagina(${i})">ver</button></div>`).join("")}
      <div class="acoes"><button class="discreto" onclick="Bolso.apagarCaderno()">Apagar livro</button></div></div>`;
  },
  async acrescentar() {
    const imgs = [...$("#bf-img").files], txt = $("#bf-txt").files[0];
    if (!imgs.length && !txt) return avisar("Escolha as páginas ou o texto.");
    this.aba = "trabalho"; await this.abrirCaderno(this.cad.id, "trabalho");
    await this.importar(this.cad, imgs, txt);
    if (this.cad.concluido) { this.cad.concluido = null; this.cad.etapa = "leitura"; this.cad.feitos = {}; }
    this.trabalhar();
  },
  async verPagina(i) {
    const b = await Guarda.lerImagem(this.cad.id + ":" + (i + 1));
    UI.modal(b ? `<img class="pagina" src="${URL.createObjectURL(b)}">` : "<p>Sem imagem.</p>");
  },
  async apagarCaderno() { if (confirm("Apagar este livro do aparelho?")) { await Guarda.apagar(this.cad.id); this.abrir(!SRV.noComputador); } },

  // ------------------------------------------------------------ exportar
  aba_exportar() {
    $("#conteudo").innerHTML = `<div class="cartao"><h3>Arquivos</h3>
      <label><input type="checkbox" id="ex-audio" style="width:auto" checked> preparar para ouvir (desdobrar abreviaturas: S. → São, Pe. → Padre…)</label>
      <div class="acoes"><button class="primario" onclick="Bolso.exportar('epub')">EPUB</button><button onclick="Bolso.exportar('md')">Markdown</button>
      <button onclick="Bolso.exportar('txt')">Texto</button><button onclick="Bolso.exportar('relatorio')">Relatório</button></div>
      <p class="dica">No celular, os arquivos vão para Downloads/Verbum.</p></div>
      <div class="cartao"><h3>Enviar ao computador</h3><p class="dica">Cria um projeto no Verbum do computador com este texto (por exemplo, para o PDF de livro).</p>
      <button onclick="Bolso.enviar()">Enviar</button></div>`;
  },
  async exportar(f) {
    let c = this.cad;
    if ($("#ex-audio")?.checked && (c.abreviaturas || []).length && f !== "relatorio") c = paraAudio(c);
    const base = (c.dossie?.titulo || c.nome).replace(/[^\p{L}\p{N} ._-]/gu, "").trim().replace(/ /g, "_") || "livro";
    const blob = f === "epub" ? await paraEpub(c) : f === "relatorio" ? new Blob([relatorioHTML(this.cad)], {type: "text/html"})
      : new Blob([f === "md" ? paraMarkdown(c) : paraTexto(c)], {type: "text/plain"});
    const nome = `${base}${f === "relatorio" ? "_relatorio.html" : "." + f}`;
    const r = await Ponte.salvar(blob, nome);
    avisar(r === "Downloads" ? `Salvo em Downloads/Verbum/${nome}` : "Arquivo gerado.");
  },
  async enviar() {
    const c = this.cad;
    const md = paraMarkdown(Object.assign({}, c, {linguaTraducao: ""}));
    const dados = {nome: c.dossie?.titulo || c.nome, autor: c.dossie?.autor || "", lingua_origem: c.lingua, lingua_destino: c.linguaFinal, modo: c.linguaTraducao ? "traduzir" : "revisar"};
    try {
      if (SRV.noComputador) {
        const r = await api("/api/projetos", {json: dados});
        const fd = new FormData(); fd.append("arquivos", new File([md], "livro.md")); fd.append("papel", "fonte");
        await api(`/api/projetos/${r.id}/arquivos`, {method: "POST", body: fd});
      } else if (window.App && App.http && SRV.computador) {
        const cab = `X-Verbum-Chave: ${SRV.chave}\n`;
        const r1 = App.http("POST", SRV.computador + "/api/projetos", cab + "Content-Type: application/json\n", JSON.stringify(dados));
        if (!r1.startsWith("200")) throw new Error(r1.slice(0, 120));
        const id = JSON.parse(r1.slice(r1.indexOf("\n") + 1)).id, lim = "----vb" + Date.now();
        const corpo = `--${lim}\r\nContent-Disposition: form-data; name="papel"\r\n\r\nfonte\r\n--${lim}\r\nContent-Disposition: form-data; name="arquivos"; filename="livro.md"\r\nContent-Type: text/markdown\r\n\r\n${md}\r\n--${lim}--\r\n`;
        const r2 = App.http("POST", `${SRV.computador}/api/projetos/${id}/arquivos`, cab + `Content-Type: multipart/form-data; boundary=${lim}\n`, corpo);
        if (!r2.startsWith("200")) throw new Error(r2.slice(0, 120));
      } else throw new Error("abra o Verbum pelo endereço do computador, ou exporte em Markdown");
      avisar("Enviado ao computador.", 5000);
    } catch (e) { avisar("Não consegui enviar: " + e.message, 7000); }
  },

  // ------------------------------------------------------------ inteligência (chaves)
  configIA() {
    const c = IA.cfg();
    UI.modal(`<h2>Inteligência</h2>
      <p class="dica">O Verbum usa os motores na ordem abaixo e passa ao seguinte quando um falha ou esgota o limite. As chaves ficam só neste aparelho.</p>
      <div class="cartao"><h3>Claude (Anthropic) — pago por uso, o melhor</h3>
        <label>Chave da API (console.anthropic.com → API Keys)</label><input id="ia-ck" type="password" value="${esc(c.claude.chave)}" placeholder="sk-ant-…">
        <div class="grade"><div><label>Modelo principal</label><input id="ia-cm" value="${esc(c.claude.modelo)}"></div><div><label>Modelo leve</label><input id="ia-cl" value="${esc(c.claude.modeloLeve)}"></div></div>
        <div class="dica">Para a busca na web, ela precisa estar ligada na conta (Console → Settings → Privacy/Tools).</div></div>
      <div class="cartao"><h3>Gemini (Google) — tem plano gratuito com limites</h3>
        <label>Chave da API (aistudio.google.com → Get API key)</label><input id="ia-gk" type="password" value="${esc(c.gemini.chave)}" placeholder="AIza…">
        <div class="grade"><div><label>Modelo principal</label><input id="ia-gm" value="${esc(c.gemini.modelo)}"></div><div><label>Modelo leve</label><input id="ia-gl" value="${esc(c.gemini.modeloLeve)}"></div></div></div>
      <div class="cartao"><h3>Ollama — no computador da casa (gratuito, sem busca)</h3>
        <div class="grade"><div><label>Endereço</label><input id="ia-ou" value="${esc(c.ollama.url)}" placeholder="http://192.168.0.10:11434"></div>
        <div><label>Modelo (com visão para ler páginas)</label><input id="ia-om" value="${esc(c.ollama.modelo)}"></div></div></div>
      <label>Ordem de preferência</label><select id="ia-ordem">
        ${[["claude,gemini,ollama", "Claude → Gemini → Ollama"], ["gemini,claude,ollama", "Gemini → Claude → Ollama (gasta menos)"], ["ollama,gemini,claude", "Ollama → Gemini → Claude"]]
          .map(([v, t]) => `<option value="${v}" ${c.ordem.join(",") === v ? "selected" : ""}>${t}</option>`).join("")}</select>
      <label><input type="checkbox" id="ia-busca" style="width:auto" ${c.buscarNaWeb ? "checked" : ""}> buscar na internet (original, traduções, citações)</label>
      <div class="acoes" style="margin-top:1em"><button class="primario" onclick="Bolso.salvarIA()">Salvar</button><button onclick="Bolso.testarIA()">Testar</button>
        <button onclick="UI.fecharModal()">Fechar</button></div><div id="ia-teste" class="dica"></div>`);
  },
  lerIA() {
    const c = IA.cfg();
    c.claude = {chave: $("#ia-ck").value.trim(), modelo: $("#ia-cm").value.trim(), modeloLeve: $("#ia-cl").value.trim()};
    c.gemini = {chave: $("#ia-gk").value.trim(), modelo: $("#ia-gm").value.trim(), modeloLeve: $("#ia-gl").value.trim()};
    c.ollama = {url: $("#ia-ou").value.trim(), modelo: $("#ia-om").value.trim()};
    c.ordem = $("#ia-ordem").value.split(","); c.buscarNaWeb = $("#ia-busca").checked;
    return c;
  },
  salvarIA() { IA.salvar(this.lerIA()); UI.fecharModal(); avisar("Inteligência salva."); if (!this.cad) this.abrir(!SRV.noComputador); },
  async testarIA() {
    IA.salvar(this.lerIA());
    const el = $("#ia-teste"); el.textContent = "testando…";
    const linhas = [];
    for (const p of IA.provedores()) {
      const c = IA.cfg(); c.ordem = [p];
      const antes = IA.cfg(); IA.salvar(c);
      try { const r = await IA.pedir({texto: "Responda só: OK", max: 20, leve: true}); linhas.push(`${p}: ✔ ${r.texto.trim().slice(0, 20)}`); }
      catch (e) { linhas.push(`${p}: ✖ ${e.message.slice(0, 140)}`); }
      IA.salvar(antes);
    }
    el.innerHTML = linhas.map(esc).join("<br>") || "Nenhum motor configurado.";
  },
};

// ------------------------------------------------------------------ apoio
function numDecisoes(c) { return (c.lacunas || []).filter(g => g.estado === "pendente").length + (c.decisoes || []).filter(d => d.estado === "pendente").length; }
function estadoLivro(c) { return c.concluido ? "pronto" + (numDecisoes(c) ? ` · ${numDecisoes(c)} decisão(ões)` : "") : (ETAPAS.find(e => e[0] === c.etapa) || [, "a começar"])[1].toLowerCase(); }
function fmtNum(n) { return n > 1e6 ? (n / 1e6).toFixed(1) + " mi" : n > 1e3 ? Math.round(n / 1e3) + " mil" : String(n); }
function paraAudio(c) {
  const abr = (c.abreviaturas || []).filter(a => a.forma && a.leitura && a.forma.length <= 8)
    .sort((a, b) => b.forma.length - a.forma.length);
  const troca = t => abr.reduce((s, a) => s.replace(new RegExp("(^|[\\s(«“])" + a.forma.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?=[\\s,;:)»”]|$)", "g"), "$1" + a.leitura), t || "");
  const campo = c.linguaTraducao ? "destino" : "texto";
  return Object.assign({}, c, {blocos: c.blocos.map(b => Object.assign({}, b, {[campo]: troca(b[campo])}))});
}
function relatorioHTML(c) {
  const e = esc;
  return `<!DOCTYPE html><html lang="pt"><head><meta charset="utf-8"><title>Relatório — ${e(c.nome)}</title>
<style>body{font-family:Georgia,serif;max-width:900px;margin:2em auto;padding:0 1em}h1,h2{color:#5a1620}td,th{border:1px solid #ccc;padding:4px;vertical-align:top}table{border-collapse:collapse;width:100%}</style></head><body>
<h1>Relatório do Verbum — ${e(c.dossie?.titulo || c.nome)}</h1><p>${e(c.dossie?.autor || "")} ${e(c.dossie?.ano || "")} · ${e(c.lingua)}${c.linguaTraducao ? " → " + e(c.linguaTraducao) : ""}</p>
<h2>Diário</h2><ul>${(c.diario || []).map(d => `<li>${new Date(d.t).toLocaleString()} — ${e(d.msg)}</li>`).join("")}</ul>
<h2>Lacunas</h2><table><tr><th>#</th><th>leitura</th><th>texto final</th><th>confiança</th><th>método / fonte</th><th>estado</th></tr>
${(c.lacunas || []).map(g => `<tr><td>${g.id}</td><td>${e(g.marcador)}</td><td>${e(g.final || g.proposta)}</td><td>${e(g.confianca)}</td><td>${e(g.metodo || "")} ${g.fonte ? `<a href="${e(g.fonte)}">fonte</a>` : ""}</td><td>${e(g.estado)}${g.automatico ? " (automático)" : ""}</td></tr>`).join("")}</table>
<h2>Correções da revisão</h2><ul>${(c.alteracoes || []).map(a => `<li>bloco ${a.bloco + 1}: «${e(a.antes)}» → «${e(a.depois)}» — ${e(a.motivo)}</li>`).join("")}</ul>
<h2>Citações reconhecidas</h2><ul>${(c.citacoes || []).map(x => `<li>${e(x.referencia)} — «${e((x.trecho || "").slice(0, 120))}»</li>`).join("")}</ul>
<h2>Glossário</h2><ul>${(c.glossario || []).map(g => `<li>${e(g.termo)}${g.traducao ? " → " + e(g.traducao) : ""}</li>`).join("")}</ul>
<h2>Fontes consultadas</h2><ul>${(c.fontes || []).map(f => `<li><a href="${e(f.url)}">${e(f.titulo || f.url)}</a></li>`).join("")}</ul></body></html>`;
}
