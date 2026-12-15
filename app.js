// Verbum — interface (JavaScript simples, sem bibliotecas externas: funciona offline)
const $ = s => document.querySelector(s);
const esc = s => (s ?? "").toString().replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const LINGUAS = {pt:"Português", fr:"Francês", en:"Inglês", de:"Alemão", la:"Latim", es:"Espanhol", it:"Italiano"};
const opcoesLingua = sel => Object.entries(LINGUAS).map(([k,v]) => `<option value="${k}" ${k===sel?"selected":""}>${v}</option>`).join("");
const fmtMd = t => esc(t).replace(/\*\*(.+?)\*\*/g,"<b>$1</b>").replace(/(^|[^\w*])\*(?!\s)(.+?)\*(?!\w)/g,"$1<i>$2</i>")
  .replace(/\[\^(\d+)\]/g,"<sup>$1</sup>").replace(/⟨([^⟩]*)⟩/g,'<span class="rec" title="reconstruído — conferir">$1</span>');

// Servidor: vazio = o mesmo endereço desta página (o Verbum do computador);
// no celular (APK ou versão web), o endereço e a chave mostrados nas Configurações do computador.
// O Verbum do computador é sempre aberto no próprio endereço dele (http://IP:8765), por navegação:
// assim não há bloqueio de «conteúdo misto» entre a página do aparelho (https) e o computador (http).
// Esta página fala com o servidor que a serviu; a chave (acesso pela rede) vem no endereço (?chave=) e fica guardada.
(() => {
  const q = new URLSearchParams(location.search);
  if (q.get("chave")) { localStorage.setItem("scr_chave", q.get("chave").toUpperCase()); history.replaceState(null, "", location.pathname + location.hash); }
})();
const SRV = {
  base: "",
  get chave() { return localStorage.getItem("scr_chave") || ""; },
  url(p) { const c = this.chave; return p + (c ? (p.includes("?") ? "&" : "?") + "chave=" + encodeURIComponent(c) : ""); },
  get computador() { return localStorage.getItem("scr_servidor") || ""; },
  noComputador: false,
};
const APP_LOCAL = "https://verbum.local/index.html";   // a página embutida no APK
async function api(url, opt = {}) {
  opt.headers = Object.assign({}, opt.headers || {});
  if (opt.json !== undefined) { opt.method = opt.method || "POST"; opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(opt.json); }
  if (SRV.chave) opt.headers["X-Verbum-Chave"] = SRV.chave;
  const r = await fetch(url.replace(/^\//, ""), opt);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.erro || r.statusText);
  return d;
}
function avisar(msg, ms = 3500) { const a = $("#aviso"); a.textContent = msg; a.classList.remove("escondido"); clearTimeout(a._t); a._t = setTimeout(() => a.classList.add("escondido"), ms); }

const UI = {
  pid: null, proj: null, aba: "geral", pag: 0, filtro: "", busca: "", job: null,

  async iniciar() {
    // esta página foi servida por um Verbum (computador)? senão, é o aplicativo do aparelho (APK ou versão web)
    let alcancavel = false;
    try {
      const ctl = new AbortController(); setTimeout(() => ctl.abort(), 3500);
      const r = await fetch("api/ping", {signal: ctl.signal});
      alcancavel = r.ok && (await r.json()).app === "Verbum";
    } catch (e) { alcancavel = false; }
    SRV.noComputador = alcancavel;
    document.body.classList.toggle("sem-servidor", !alcancavel);
    if (!alcancavel) {
      $("#sinais").innerHTML = '<span class="nao">no aparelho</span>';
      // no APK: se o computador guardado responder, abre-o direto (salvo quando se pediu o modo de bolso)
      if (SRV.computador && window.App && App.ping && location.hash !== "#bolso" && App.ping(SRV.computador)) return this.irAoComputador();
      return Bolso.abrir(true);
    }
    try { await this.sinais(); await this.listar(); }
    catch (e) { avisar("O computador recusou o acesso: confira a chave."); return this.conectar(); }
    // a tela principal é a dos livros (o agente); os projetos do computador ficam a um toque
    // (no APK, os livros moram na página embutida; aqui, aberto o computador, mostram-se os projetos dele)
    if (!this._jaAbriu && location.hash !== "#projetos") {
      this._jaAbriu = true;
      if (window.App && location.hostname !== "verbum.local") this.projetos(); else Bolso.abrir(false);
    }
  },

  conectar() {
    this.modal(`<h2>Conectar ao Verbum do computador</h2>
      <p class="dica">No computador, abra Configurações, ligue «Acesso pela rede» e reinicie o programa: lá aparecem o endereço e a chave.
      O aparelho e o computador precisam estar na mesma rede Wi-Fi.</p>
      <label>Endereço (ex.: http://192.168.0.10:8765)</label><input id="cx-srv" value="${esc(SRV.computador)}" placeholder="http://192.168.0.10:8765" inputmode="url">
      <label>Chave de acesso</label><input id="cx-chave" value="${esc(SRV.chave)}" autocapitalize="characters">
      <div class="acoes" style="margin-top:1em"><button class="primario" onclick="UI.salvarConexao()">Conectar</button>
      <button onclick="UI.fecharModal()">Cancelar</button></div>`);
  },
  salvarConexao() {
    let srv = $("#cx-srv").value.trim().replace(/\/+$/, "");
    if (srv && !/^https?:\/\//.test(srv)) srv = "http://" + srv;
    if (srv && !/:\d+$/.test(srv)) srv += ":8765";
    localStorage.setItem("scr_servidor", srv);
    localStorage.setItem("scr_chave", $("#cx-chave").value.trim().toUpperCase());
    this.fecharModal();
    if (window.App && App.ping && !App.ping(srv)) return avisar("O computador não respondeu. Ele está ligado, com o Verbum aberto e o acesso pela rede ligado?", 7000);
    this.irAoComputador();
  },
  irAoComputador() { location.href = SRV.computador + "/?chave=" + encodeURIComponent(SRV.chave); },
  projetos() { document.body.classList.remove("modo-bolso"); this._jaAbriu = true; this.listar(); $("#principal").innerHTML = '<section class="boasvindas"><h1>Projetos do computador</h1><p class="dica">Modo manual, com OCR e IA locais do computador. Escolha um projeto à esquerda ou crie um novo.</p></section>'; },
  deBolso() {
    // no APK, os cadernos de bolso moram na página embutida (outra origem): volta para ela
    if (window.App && location.hostname !== "verbum.local") location.href = APP_LOCAL + "#bolso";
    else Bolso.abrir(!SRV.noComputador);
  },
  async baixar(caminho, nome) {
    // no APK, links de download não funcionam: busca o arquivo e grava em Downloads pela ponte
    const r = await fetch(caminho.replace(/^\//, ""), {headers: SRV.chave ? {"X-Verbum-Chave": SRV.chave} : {}});
    if (!r.ok) return avisar("Não consegui baixar o arquivo.");
    const onde = await Ponte.salvar(await r.blob(), nome);
    avisar(onde === "Downloads" ? `Salvo em Downloads/Verbum/${nome}` : "Arquivo baixado.");
  },

  async sinais() {
    try {
      const e = await api("/api/estado");
      this.estado = e;
      $("#versao").textContent = "v" + e.versao;
      const s = (n, v, t) => `<span class="${v ? "sim" : "nao"}" title="${esc(t)}">${n}</span>`;
      $("#sinais").innerHTML = s(e.online ? "online" : "offline", e.online, e.online ? "Consultas de referência ativas" : "Trabalhando só com recursos locais")
        + s("OCR", !!e.tesseract, e.tesseract || "Tesseract não encontrado")
        + s("Ollama", e.motores.ollama, "Modelo de linguagem local (tradução e revisão por IA)")
        + s("Argos", e.motores.argos, "Tradução neural offline");
    } catch (err) { $("#sinais").textContent = "servidor indisponível"; }
  },

  async listar() {
    const ps = await api("/api/projetos");
    $("#lista-projetos").innerHTML = ps.map(p => `<div class="projeto-item ${p.id === this.pid ? "ativo" : ""}" onclick="UI.abrir(${p.id})">
      ${esc(p.nome)}<small>${p.lingua_origem} → ${p.lingua_destino} · ${p.modo} · ${p.traduzidos}/${p.segmentos}</small></div>`).join("")
      || '<p class="dica">Nenhum projeto ainda.</p>';
  },

  novoProjeto() {
    this.modal(`<h2>Novo projeto</h2>
      <label>Nome (título de trabalho)</label><input id="np-nome" placeholder="Ex.: Le Christ dans ses mystères">
      <label>Autor</label><input id="np-autor">
      <label>Título original (para buscar edições e traduções)</label><input id="np-tit">
      <div class="grade"><div><label>Tarefa</label><select id="np-modo">
        <option value="traduzir">Traduzir</option><option value="revisar">Revisar / editar (mesma língua)</option>
        <option value="restaurar">Restaurar digitalização (limpar, OCR, lacunas)</option></select></div>
      <div><label>Língua do original</label><select id="np-lo">${opcoesLingua("fr")}</select></div>
      <div><label>Língua final</label><select id="np-ld">${opcoesLingua("pt")}</select></div></div>
      <div class="acoes" style="margin-top:1em"><button class="primario" onclick="UI.criar()">Criar</button><button onclick="UI.fecharModal()">Cancelar</button></div>`);
  },
  async criar() {
    const modo = $("#np-modo").value;
    const d = {nome: $("#np-nome").value, autor: $("#np-autor").value, titulo_original: $("#np-tit").value, modo,
               lingua_origem: $("#np-lo").value, lingua_destino: modo === "traduzir" ? $("#np-ld").value : $("#np-lo").value};
    const r = await api("/api/projetos", {json: d});
    this.fecharModal(); await this.listar(); this.abrir(r.id);
  },

  async abrir(pid, aba) {
    this.pid = pid; this.aba = aba || this.aba || "geral"; this.pag = 0;
    this.proj = await api(`/api/projetos/${pid}`);
    this.listar(); this.render();
    this.vigiarJobs();
  },

  render() {
    const p = this.proj, c = p.contagem;
    const abas = [["geral","Visão geral"],["texto","Texto"],["lacunas",`Lacunas (${c.lacunas_pendentes})`],["revisao",`Revisão (${c.problemas})`],
                  ["glossario","Glossário e estilo"],["referencias","Referências"],["exportar","Exportar"]];
    $("#principal").innerHTML = `<h1>${esc(p.nome)}</h1><div class="dica">${esc(p.autor || "")} · ${LINGUAS[p.lingua_origem]} → ${LINGUAS[p.lingua_destino]} · ${p.modo}</div>
      <div class="abas">${abas.map(([k,v]) => `<button class="${this.aba===k?"ativa":""}" onclick="UI.trocarAba('${k}')">${v}</button>`).join("")}</div>
      <div id="conteudo"></div>`;
    this["aba_" + this.aba]();
  },
  trocarAba(a) { this.aba = a; this.pag = 0; this.abrir(this.pid, a); },

  // ------------------------------------------------------------ visão geral
  aba_geral() {
    const p = this.proj, c = p.contagem, a = p.ajustes || {};
    const docs = p.documentos.map(d => `<tr><td>${esc(d.nome)}</td><td>${d.papel === "fonte" ? "livro" : "referência"}</td><td>${d.lingua || "—"}</td>
      <td>${d.paginas || ""}</td><td><button class="pequeno" onclick="UI.apagarDoc(${d.id})">remover</button></td></tr>
      ${d.avisos.length ? `<tr><td colspan="5"><details><summary class="dica">${d.avisos.length} avisos da limpeza</summary><div class="dica">${d.avisos.map(esc).join("<br>")}</div></details></td></tr>` : ""}`).join("");
    $("#conteudo").innerHTML = `
    <div class="grade">
      <div class="cartao"><div class="num">${c.segmentos}</div><div class="rotulo">segmentos (títulos, parágrafos, notas)</div></div>
      <div class="cartao"><div class="num">${c.traduzidos}</div><div class="rotulo">${p.modo === "traduzir" ? "traduzidos" : "com texto de trabalho"}</div></div>
      <div class="cartao"><div class="num">${c.lacunas}</div><div class="rotulo">lacunas (${c.lacunas_pendentes} a conferir)</div></div>
      <div class="cartao"><div class="num">${c.problemas}</div><div class="rotulo">problemas de revisão em aberto</div></div>
    </div>
    <div class="cartao"><h3>1. Arquivos</h3>
      <table><tr><th>arquivo</th><th>papel</th><th>língua</th><th>páginas</th><th></th></tr>${docs || '<tr><td colspan="5" class="dica">Nenhum arquivo.</td></tr>'}</table>
      <div class="grade" style="margin-top:.8em">
        <div><label>Enviar o livro (PDF, EPUB, DOCX, HTML, TXT, MD, imagens)</label><input type="file" id="arq-fonte" multiple>
          <button onclick="UI.enviar('fonte')" style="margin-top:.4em">Enviar livro</button></div>
        <div><label>Enviar outra edição ou tradução (para comparar e reparar)</label><input type="file" id="arq-ref" multiple>
          <select id="ref-lingua"><option value="">mesma língua do livro</option>${opcoesLingua("")}</select>
          <button onclick="UI.enviar('referencia')" style="margin-top:.4em">Enviar referência</button></div>
      </div></div>
    <div class="cartao"><h3>2. Etapas</h3>
      <div class="grade">
        <div><label>OCR</label><select id="op-ocr"><option value="auto">automático (só onde não há texto bom)</option><option value="sempre">refazer OCR em todas as páginas</option><option value="nunca">nunca (usar o texto do arquivo)</option></select></div>
        <div><label><input type="checkbox" id="op-latim" style="width:auto"> o livro tem muito latim</label>
             <label><input type="checkbox" id="op-moderno" style="width:auto"> atualizar grafia antiga (português)</label>
             <label><input type="checkbox" id="op-ia" style="width:auto" checked> usar IA local (Ollama) em lacunas e revisão</label></div>
        <div><label>Passadas de revisão</label>${[1,2,3,4].map(n => `<label style="display:inline"><input type="checkbox" class="op-pass" value="${n}" checked style="width:auto"> ${n}</label>`).join(" ")}
             <div class="dica">1 fidelidade · 2 idiomaticidade · 3 consistência · 4 edição</div></div>
      </div>
      <div class="etapas" style="margin-top:.8em">
        <button onclick="UI.exec('ingerir')">Ler e limpar</button><span class="seta">→</span>
        <button onclick="UI.exec('lacunas')">Lacunas</button><span class="seta">→</span>
        ${p.modo === "traduzir" ? `<button onclick="UI.exec('traduzir')">Traduzir</button><span class="seta">→</span>` : ""}
        <button onclick="UI.exec('revisar')">Revisar</button><span class="seta">→</span>
        <button onclick="UI.exec('exportar')">Exportar</button>
        <button class="primario" onclick="UI.exec('tudo')" style="margin-left:1em">Fazer tudo</button>
        <button onclick="UI.exec('ingerir',{refazer:true})" class="discreto" title="Apaga o texto extraído e lê de novo">Reler do zero</button>
      </div>
      <div id="job"></div></div>
    <div class="cartao"><h3>Dados do projeto</h3><div class="grade">
      <div><label>Nome</label><input id="pj-nome" value="${esc(p.nome)}"></div>
      <div><label>Autor</label><input id="pj-autor" value="${esc(p.autor)}"></div>
      <div><label>Título original</label><input id="pj-tit" value="${esc(p.titulo_original)}"></div>
      <div><label>Título da edição final</label><input id="pj-titulo" value="${esc(a.titulo || "")}" placeholder="(igual ao nome)"></div>
      <div><label>Sumário do EPUB (o que vira capítulo no ElevenReader)</label><select id="pj-sum">
        <option value="1" ${a.nivel_sumario==1?"selected":""}>só partes (nível 1)</option><option value="2" ${(a.nivel_sumario??2)==2?"selected":""}>partes e capítulos (níveis 1–2)</option>
        <option value="3" ${a.nivel_sumario==3?"selected":""}>tudo, com subtítulos (1–3)</option></select></div>
      <div><label>Notas no EPUB</label><select id="pj-notas"><option value="apos" ${(a.notas??"apos")=="apos"?"selected":""}>depois do parágrafo (para áudio)</option>
        <option value="fim" ${a.notas=="fim"?"selected":""}>no fim do capítulo, com links</option></select></div>
      <div><label>Formato da página (mm)</label><input id="pj-pag" value="${(a.pagina_mm||[137,210]).join(" × ")}"></div>
      <div><label>Descrição (metadados)</label><input id="pj-desc" value="${esc(a.descricao||"")}"></div>
      <div><label>Capa (JPG/PNG; sem capa, uma tipográfica é gerada)</label><input type="file" id="pj-capa" accept="image/*"></div>
      <div><label><input type="checkbox" id="pj-marcar" style="width:auto" ${a.marcar_reconstrucoes?"checked":""}> destacar no EPUB o texto reconstruído não conferido</label></div>
    </div><div class="acoes"><button class="primario" onclick="UI.salvarProjeto()">Salvar</button>
      <button class="discreto" onclick="UI.apagarProjeto()">Apagar projeto</button></div></div>`;
    this.mostrarJob();
  },

  async enviar(papel) {
    const inp = papel === "fonte" ? $("#arq-fonte") : $("#arq-ref");
    if (!inp.files.length) return avisar("Escolha um arquivo.");
    const fd = new FormData(); [...inp.files].forEach(f => fd.append("arquivos", f)); fd.append("papel", papel);
    if (papel === "referencia") fd.append("lingua", $("#ref-lingua").value);
    avisar("Enviando…");
    await api(`/api/projetos/${this.pid}/arquivos`, {method: "POST", body: fd});
    avisar("Arquivo recebido. Agora clique em «Ler e limpar».");
    this.abrir(this.pid);
  },
  async apagarDoc(id) { if (confirm("Remover este arquivo do projeto?")) { await api(`/api/documentos/${id}`, {method: "DELETE"}); this.abrir(this.pid); } },
  async salvarProjeto() {
    const pag = $("#pj-pag").value.split(/[^\d.]+/).filter(Boolean).map(Number);
    const aj = Object.assign({}, this.proj.ajustes, {titulo: $("#pj-titulo").value, nivel_sumario: +$("#pj-sum").value, notas: $("#pj-notas").value,
      pagina_mm: pag.length === 2 ? pag : [137, 210], descricao: $("#pj-desc").value, marcar_reconstrucoes: $("#pj-marcar").checked});
    await api(`/api/projetos/${this.pid}`, {method: "PUT", json: {nome: $("#pj-nome").value, autor: $("#pj-autor").value, titulo_original: $("#pj-tit").value, ajustes: aj}});
    const capa = $("#pj-capa").files[0];
    if (capa) { const fd = new FormData(); fd.append("capa", capa); await api(`/api/projetos/${this.pid}/capa`, {method: "POST", body: fd}); }
    avisar("Salvo."); this.abrir(this.pid);
  },
  async apagarProjeto() {
    if (!confirm("Apagar o projeto inteiro? A memória de tradução aprendida é mantida.")) return;
    await api(`/api/projetos/${this.pid}`, {method: "DELETE"}); this.pid = null; this.listar(); $("#principal").innerHTML = "";
  },

  opcoes() {
    const v = id => $(id) ? $(id).checked : undefined;
    return {ocr: $("#op-ocr")?.value || "auto", latim: v("#op-latim"), modernizar: v("#op-moderno"), ia: v("#op-ia") ?? true,
            passadas: [...document.querySelectorAll(".op-pass:checked")].map(x => +x.value)};
  },
  async exec(etapa, extra = {}) {
    try {
      const r = await api(`/api/projetos/${this.pid}/executar`, {json: {etapa, opcoes: Object.assign(this.opcoes(), extra)}});
      this.job = r.job; this.mostrarJob();
    } catch (e) { avisar(e.message); }
  },
  async vigiarJobs() {
    const js = await api(`/api/projetos/${this.pid}/jobs`);
    if (js.length) { this.job = js[0].id; this.mostrarJob(); }
  },
  async mostrarJob() {
    if (!this.job || !$("#job")) return;
    const j = await api(`/api/jobs/${this.job}`);
    let log = "";
    try { log = j.log ? JSON.stringify(JSON.parse(j.log), null, 1) : ""; } catch { log = j.log; }
    $("#job").innerHTML = `<div style="margin-top:1em"><b>${esc(j.tipo)}</b> — <span class="${j.estado === "erro" ? "erro" : j.estado === "concluido" ? "ok" : ""}">${esc(j.estado)}</span>
      <div class="barra"><div style="width:${(j.progresso * 100).toFixed(0)}%"></div></div><div class="dica">${esc(j.mensagem)}</div>
      ${j.estado === "rodando" ? `<button class="pequeno" onclick="api('/api/projetos/${this.pid}/parar',{method:'POST'})">parar</button>` : ""}
      ${log ? `<details><summary class="dica">resultado</summary><pre class="dica" style="white-space:pre-wrap">${esc(log)}</pre></details>` : ""}</div>`;
    if (j.estado === "rodando") setTimeout(() => this.mostrarJob(), 1500);
    else if (this._ultimo !== j.id + j.estado) { this._ultimo = j.id + j.estado; if (j.fim && Date.now() / 1000 - j.fim < 5) this.abrir(this.pid); }
  },

  // ------------------------------------------------------------ texto
  async aba_texto() {
    const lim = 40;
    const d = await api(`/api/projetos/${this.pid}/segmentos?offset=${this.pag * lim}&limit=${lim}&filtro=${this.filtro}&q=${encodeURIComponent(this.busca)}`);
    const trad = this.proj.modo === "traduzir";
    $("#conteudo").innerHTML = `<div class="etapas"><select style="max-width:200px" onchange="UI.filtro=this.value;UI.pag=0;UI.aba_texto()">
        <option value="">todos</option><option value="sem_traducao" ${this.filtro==="sem_traducao"?"selected":""}>sem tradução</option>
        <option value="com_lacuna" ${this.filtro==="com_lacuna"?"selected":""}>com lacuna</option><option value="com_problema" ${this.filtro==="com_problema"?"selected":""}>com problema</option></select>
        <input placeholder="procurar no texto…" value="${esc(this.busca)}" style="max-width:260px" onkeydown="if(event.key==='Enter'){UI.busca=this.value;UI.pag=0;UI.aba_texto()}">
        <span class="dica">${d.total} segmentos · amarelo = reconstruído, a conferir</span></div>
      ${d.segmentos.map(s => `<div class="seg ${s.tipo}" id="seg${s.id}">
        <div class="meta">${s.ordem}<br>${s.tipo}${s.pagina ? "<br>p." + s.pagina : ""}${s.nota_num ? "<br>nota " + s.nota_num : ""}<br>${esc(s.estado)}</div>
        <div class="orig">${fmtMd(s.origem_final)}</div>
        <div>${trad || s.destino ? "" : ""}<textarea rows="${Math.min(14, Math.max(2, Math.ceil((s.destino || s.origem).length / 70)))}" id="t${s.id}">${esc(trad ? s.destino : (s.destino || s.origem))}</textarea>
          ${s.problemas.map(i => `<div class="problema ${i.gravidade}"><b>${i.passada}·${esc(i.regra)}</b> ${esc(i.mensagem)} ${i.trecho ? `«${esc(i.trecho)}»` : ""} ${i.sugestao ? `→ <i>${esc(i.sugestao)}</i>` : ""}
             ${i.sugestao && i.trecho && !i.sugestao.startsWith("(") ? `<button class="pequeno" onclick="UI.problema(${i.id},'aplicar',true)">aplicar</button>` : ""}<button class="pequeno" onclick="UI.problema(${i.id},'ignorar',true)">ignorar</button></div>`).join("")}
          <div class="acoes"><button class="pequeno primario" onclick="UI.salvarSeg(${s.id})">salvar</button>
            <button class="pequeno" onclick="UI.salvarSeg(${s.id},true)">aprovar</button>
            ${trad ? `<button class="pequeno" onclick="UI.retraduzir(${s.id})">retraduzir</button>` : ""}
            <button class="pequeno" onclick="UI.historico(${s.id})">histórico</button>
            ${s.pagina ? `<button class="pequeno" onclick="UI.verPagina(${s.id})">ver página</button>` : ""}
            <button class="pequeno" onclick="UI.editarOrigem(${s.id})">corrigir original</button></div></div></div>`).join("")}
      <div class="paginacao"><button ${this.pag ? "" : "disabled"} onclick="UI.pag--;UI.aba_texto()">← anterior</button>
        <span>página ${this.pag + 1} de ${Math.max(1, Math.ceil(d.total / lim))}</span>
        <button ${(this.pag + 1) * lim < d.total ? "" : "disabled"} onclick="UI.pag++;UI.aba_texto()">próxima →</button></div>`;
  },
  async salvarSeg(id, aprovar = false) {
    await api(`/api/segmentos/${id}`, {method: "PUT", json: {destino: $("#t" + id).value, aprovar}});
    avisar(aprovar ? "Aprovado e guardado na memória de tradução." : "Salvo.");
  },
  async retraduzir(id) { avisar("Traduzindo…"); await api(`/api/segmentos/${id}/traduzir`, {method: "POST"}); this.aba_texto(); },
  async historico(id) {
    const h = await api(`/api/segmentos/${id}/historico`);
    this.modal(`<h2>Histórico do segmento</h2>${h.map(v => `<div class="cartao"><div class="dica">${new Date(v.criado * 1000).toLocaleString()} · ${esc(v.autor)} · ${v.campo}</div>
      <div><b>antes:</b> ${esc(v.antes)}</div><div><b>depois:</b> ${esc(v.depois)}</div></div>`).join("") || "<p>Sem alterações.</p>"}`);
  },
  verPagina(id) { this.modal(`<h2>Página digitalizada</h2><img class="pagina" src="${SRV.url(`/api/segmentos/${id}/imagem`)}" onerror="this.outerHTML='<p>Sem imagem (texto veio do arquivo).</p>'">`); },
  async editarOrigem(id) {
    const s = (await api(`/api/projetos/${this.pid}/segmentos?q=&limit=500&offset=0`)).segmentos.find(x => x.id === id);
    this.modal(`<h2>Corrigir o texto original</h2><p class="dica">Os marcadores ⟦LACUNA:n⟧ indicam lacunas registradas; mantenha-os ou apague-os.</p>
      <textarea id="orig-ed" rows="10">${esc(s ? s.origem : "")}</textarea><div class="acoes"><button class="primario" onclick="UI.salvarOrigem(${id})">Salvar</button></div>`);
  },
  async salvarOrigem(id) { await api(`/api/segmentos/${id}`, {method: "PUT", json: {origem: $("#orig-ed").value}}); this.fecharModal(); this.aba_texto(); },

  // ------------------------------------------------------------ lacunas
  async aba_lacunas() {
    const gs = await api(`/api/projetos/${this.pid}/lacunas`);
    $("#conteudo").innerHTML = `<div class="cartao dica">Cada reconstrução traz o grau de confiança, o método e a fonte. <b>Aceitar</b> mantém a proposta,
      <b>editar</b> grava o seu texto, <b>rejeitar</b> volta à leitura original. Nada vai para a edição final sem estar aqui registrado.
      <div class="acoes"><button class="pequeno" onclick="UI.aceitarTodas('alta')">aceitar todas de confiança alta</button></div></div>
      <table><tr><th>#</th><th>pág.</th><th>contexto</th><th>leitura</th><th>proposta</th><th>confiança</th><th>método / fonte</th><th></th></tr>
      ${gs.map(g => `<tr><td>${g.id}</td><td>${g.pagina || ""}</td><td class="dica">${esc(g.contexto).replace("‹›", "<b>[ ? ]</b>")}</td>
        <td>${esc(g.marcador)}</td><td><input id="g${g.id}" value="${esc(g.texto_final || g.proposta)}"></td>
        <td class="conf ${g.confianca}">${g.confianca}</td><td class="dica">${esc(g.metodo)}${g.fonte ? `<br>${esc(g.fonte)}` : ""}</td>
        <td>${g.estado === "pendente" ? `<button class="pequeno" onclick="UI.lacuna(${g.id},'aceito')">aceitar</button>
          <button class="pequeno" onclick="UI.lacuna(${g.id},'editado')">gravar edição</button>
          <button class="pequeno" onclick="UI.lacuna(${g.id},'rejeitado')">rejeitar</button>` : `<span class="dica">${g.estado}</span>
          <button class="pequeno" onclick="UI.lacuna(${g.id},'pendente')">reabrir</button>`}</td></tr>`).join("")}</table>`;
  },
  async lacuna(id, estado) { await api(`/api/lacunas/${id}`, {method: "PUT", json: {estado, texto_final: $("#g" + id).value}}); this.abrir(this.pid, "lacunas"); },
  async aceitarTodas(conf) { await api(`/api/projetos/${this.pid}/lacunas/aceitar`, {json: {confianca: conf}}); this.abrir(this.pid, "lacunas"); },

  // ------------------------------------------------------------ revisão
  async aba_revisao() {
    const ps = await api(`/api/projetos/${this.pid}/problemas${this.passada ? "?passada=" + this.passada : ""}`);
    $("#conteudo").innerHTML = `<div class="etapas">${[["","todas"],[1,"1 fidelidade"],[2,"2 idiomaticidade"],[3,"3 consistência"],[4,"4 edição"]].map(([v,t]) =>
        `<button class="${(this.passada||"")==v?"primario":""}" onclick="UI.passada='${v}';UI.aba_revisao()">${t}</button>`).join("")}
        <button onclick="UI.exec('revisar')" style="margin-left:1em">Rodar a revisão de novo</button></div>
      <div id="job"></div>
      ${ps.map(i => `<div class="problema ${i.gravidade}"><b>${i.passada} · ${esc(i.regra)}</b> <span class="tag ${i.gravidade}">${i.gravidade}</span>
        ${esc(i.mensagem)} ${i.trecho ? `«${esc(i.trecho)}»` : ""} ${i.sugestao ? `→ <i>${esc(i.sugestao)}</i>` : ""}
        ${i.ordem != null ? `<div class="dica">segm. ${i.ordem}: ${esc((i.destino || "").slice(0, 220))}</div>` : ""}
        <div class="acoes">${i.sugestao && i.trecho ? `<button class="pequeno" onclick="UI.problema(${i.id},'aplicar')">aplicar</button>` : ""}
        <button class="pequeno" onclick="UI.problema(${i.id},'ignorar')">ignorar</button>
        ${i.segment_id ? `<button class="pequeno" onclick="UI.irPara(${i.ordem})">abrir no texto</button>` : ""}</div></div>`).join("") || "<p>Nenhum problema em aberto.</p>"}`;
  },
  async problema(id, acao, noTexto) {
    const r = await api(`/api/problemas/${id}/${acao}`, {method: "POST"});
    if (acao === "aplicar" && !r.aplicado) avisar("Não foi possível aplicar automaticamente: corrija no texto.");
    noTexto ? this.aba_texto() : this.aba_revisao();
  },
  irPara(ordem) { this.aba = "texto"; this.pag = Math.floor((ordem - 1) / 40); this.filtro = ""; this.busca = ""; this.render(); },

  // ------------------------------------------------------------ glossário e decisões
  async aba_glossario() {
    const p = this.proj;
    const [gl, de] = await Promise.all([api(`/api/glossario?pid=${this.pid}`), api(`/api/decisoes?pid=${this.pid}`)]);
    $("#conteudo").innerHTML = `<div class="grade"><div class="cartao"><h3>Glossário (${gl.length})</h3>
      <p class="dica">Termos obrigatórios: o tradutor recebe-os e a 3.ª passada confere. Itens «global» valem para todos os projetos.</p>
      <div class="grade"><input id="gl-t" placeholder="termo no original"><input id="gl-d" placeholder="tradução"></div>
      <input id="gl-n" placeholder="nota (opcional)" style="margin-top:.3em">
      <label><input type="checkbox" id="gl-g" style="width:auto"> global</label>
      <button onclick="UI.addGlossario()">Acrescentar</button>
      <label>Importar CSV/TSV (termo; tradução; nota)</label><input type="file" id="gl-arq"><button class="pequeno" onclick="UI.importarGlossario()">importar</button>
      <table>${gl.map(g => `<tr><td>${esc(g.termo)}</td><td>${esc(g.traducao)}</td><td class="dica">${esc(g.nota)} ${g.project_id ? "" : "· global"} · ${g.lo}→${g.ld}</td>
        <td><button class="pequeno" onclick="UI.del('glossario',${g.id})">×</button></td></tr>`).join("")}</table></div>
      <div class="cartao"><h3>Decisões de estilo (${de.length})</h3>
      <p class="dica">Regras que o tradutor e o revisor devem seguir (ex.: «Escritura: citar pela Bíblia do Pe. Matos Soares», «Society of St. Pius X → Fraternidade Sacerdotal São Pio X», «aspas: « »»).</p>
      <input id="de-c" placeholder="assunto"><textarea id="de-v" rows="2" placeholder="decisão" style="margin-top:.3em"></textarea>
      <label><input type="checkbox" id="de-g" style="width:auto"> global</label><button onclick="UI.addDecisao()">Acrescentar</button>
      <table>${de.map(d => `<tr><td><b>${esc(d.chave)}</b></td><td>${esc(d.valor)}</td><td class="dica">${d.project_id ? "" : "global"}</td>
        <td><button class="pequeno" onclick="UI.del('decisoes',${d.id})">×</button></td></tr>`).join("")}</table></div></div>`;
  },
  async addGlossario() {
    const p = this.proj;
    await api("/api/glossario", {json: {project_id: $("#gl-g").checked ? null : this.pid, lo: p.lingua_origem, ld: p.lingua_destino,
      termo: $("#gl-t").value, traducao: $("#gl-d").value, nota: $("#gl-n").value}});
    this.aba_glossario();
  },
  async importarGlossario() {
    const f = $("#gl-arq").files[0]; if (!f) return;
    const fd = new FormData(); fd.append("arquivo", f); fd.append("lo", this.proj.lingua_origem); fd.append("ld", this.proj.lingua_destino); fd.append("project_id", this.pid);
    const r = await api("/api/glossario/importar", {method: "POST", body: fd}); avisar(r.importados + " termos importados."); this.aba_glossario();
  },
  async addDecisao() { await api("/api/decisoes", {json: {project_id: $("#de-g").checked ? null : this.pid, chave: $("#de-c").value, valor: $("#de-v").value}}); this.aba_glossario(); },
  async del(tipo, id) { await api(`/api/${tipo}/${id}`, {method: "DELETE"}); this.aba_glossario(); },

  // ------------------------------------------------------------ referências (online)
  aba_referencias() {
    const p = this.proj;
    $("#conteudo").innerHTML = `<div class="cartao"><h3>Edições originais e traduções publicadas</h3>
      <p class="dica">Com internet, procura a obra em Open Library, Projeto Gutenberg e Internet Archive, em várias línguas. O texto baixado entra como
      <b>referência</b>: serve para reparar lacunas (mesma língua) e para comparar soluções de tradução. Sem internet, envie você mesmo outra edição na Visão geral.</p>
      <div class="grade"><input id="rf-t" value="${esc(p.titulo_original || p.nome)}" placeholder="título"><input id="rf-a" value="${esc(p.autor)}" placeholder="autor"></div>
      <button onclick="UI.buscarRefs()" style="margin-top:.4em">Buscar</button><div id="rf-res"></div></div>
      <div class="cartao"><h3>Consultar um nome, data ou citação</h3>
      <div class="grade"><input id="cs-t" placeholder="ex.: Pio XI Aparecida 1930"><select id="cs-l">${opcoesLingua(p.lingua_destino)}</select></div>
      <button onclick="UI.consultar()" style="margin-top:.4em">Consultar (Wikipedia / Wikisource)</button><div id="cs-res"></div></div>`;
  },
  async buscarRefs() {
    $("#rf-res").innerHTML = '<p class="dica">Buscando…</p>';
    const r = await api(`/api/projetos/${this.pid}/referencias/buscar?titulo=${encodeURIComponent($("#rf-t").value)}&autor=${encodeURIComponent($("#rf-a").value)}`);
    if (!r.online) return $("#rf-res").innerHTML = '<p class="erro">Sem internet: trabalhando só com recursos locais.</p>';
    $("#rf-res").innerHTML = `<table><tr><th>fonte</th><th>título</th><th>autor</th><th>línguas</th><th>ano</th><th></th></tr>${r.resultados.map((x, i) => `<tr>
      <td>${x.fonte}</td><td><a href="${x.url}" target="_blank">${esc(x.titulo)}</a></td><td>${esc(x.autor)}</td><td>${esc(x.lingua)}</td><td>${x.ano || ""}</td>
      <td>${x.texto_url ? `<button class="pequeno" onclick='UI.baixarRef(${JSON.stringify({url: x.texto_url, titulo: x.titulo, lingua: (x.lingua || "").slice(0, 2)})})'>usar como referência</button>` : ""}</td></tr>`).join("")}</table>`;
  },
  async baixarRef(d) {
    try { const r = await api(`/api/projetos/${this.pid}/referencias/baixar`, {json: d}); avisar(`Referência baixada (${r.caracteres} caracteres). Rode «Ler e limpar».`); }
    catch (e) { avisar(e.message); }
  },
  async consultar() {
    const r = await api(`/api/consulta?termo=${encodeURIComponent($("#cs-t").value)}&lingua=${$("#cs-l").value}`);
    $("#cs-res").innerHTML = !r.online ? '<p class="erro">Sem internet.</p>' :
      (r.wikipedia ? `<div class="cartao"><b><a href="${r.wikipedia.url}" target="_blank">${esc(r.wikipedia.titulo)}</a></b><p>${esc(r.wikipedia.resumo)}</p></div>` : "<p>Nada na Wikipedia.</p>")
      + r.wikisource.map(w => `<div class="dica"><a href="${w.url}" target="_blank">${esc(w.titulo)}</a>: …${esc(w.trecho)}…</div>`).join("");
  },

  // ------------------------------------------------------------ exportar
  async aba_exportar() {
    const fs = await api(`/api/projetos/${this.pid}/exportacoes`);
    $("#conteudo").innerHTML = `<div class="cartao"><h3>Gerar arquivos</h3>
      ${["epub","pdf","docx","md","txt","relatorio"].map(f => `<label style="display:inline-block;margin-right:1em"><input type="checkbox" class="fmt" value="${f}" ${["epub","pdf","docx","relatorio"].includes(f)?"checked":""} style="width:auto"> ${f === "relatorio" ? "relatório" : f.toUpperCase()}</label>`).join("")}
      <div><button class="primario" onclick="UI.exportar()" style="margin-top:.6em">Exportar</button></div><div id="job"></div></div>
      <div class="cartao"><h3>Arquivos prontos</h3><table>${fs.map(f => `<tr><td>${esc(f.nome)}</td><td class="dica">${(f.tamanho / 1024).toFixed(0)} KB · ${new Date(f.data * 1000).toLocaleString()}</td>
        <td><a href="#" onclick="UI.baixar('/api/projetos/${this.pid}/exportacoes/${encodeURIComponent(f.nome)}','${esc(f.nome)}');return false">baixar</a>
        ${/\.(html|pdf)$/.test(f.nome) && !Ponte.noApp() ? ` · <a target="_blank" href="${SRV.url(`/api/projetos/${this.pid}/exportacoes/${encodeURIComponent(f.nome)}?ver=1`)}">abrir</a>` : ""}</td></tr>`).join("") || '<tr><td class="dica">Nada exportado ainda.</td></tr>'}</table>
      <p class="dica">Os arquivos também ficam em: ${esc(this.estado?.pasta_dados || "")}/projetos/${this.pid}/exportacoes</p></div>`;
    this.mostrarJob();
  },
  exportar() { this.exec("exportar", {formatos: [...document.querySelectorAll(".fmt:checked")].map(x => x.value)}); },

  // ------------------------------------------------------------ configurações e memória
  async abrirConfig() {
    const e = await api("/api/estado"), c = e.config;
    this.modal(`<h2>Configurações</h2>
      <div class="grade"><div><label>Internet</label><select id="cf-on"><option value="auto" ${c.online==="auto"?"selected":""}>automático (usa se houver)</option><option value="nunca" ${c.online==="nunca"?"selected":""}>nunca (totalmente offline)</option></select></div>
      <div><label>Motor de tradução</label><select id="cf-mt">${["auto","ollama","argos","memoria"].map(m => `<option ${c.motor_traducao===m?"selected":""}>${m}</option>`).join("")}</select></div>
      <div><label>Endereço do Ollama</label><input id="cf-ou" value="${esc(c.ollama_url)}"></div>
      <div><label>Modelo do Ollama</label><input id="cf-om" value="${esc(c.ollama_modelo)}"><div class="dica">ex.: qwen2.5:7b, llama3.1:8b, gemma2:9b, mistral-nemo</div></div>
      <div><label>LibreTranslate local (opcional)</label><input id="cf-lt" value="${esc(c.libretranslate_url)}" placeholder="http://localhost:5000"></div>
      <div><label>Caminho do Tesseract (se não for achado)</label><input id="cf-ts" value="${esc(c.tesseract_cmd)}" placeholder="${esc(e.tesseract || "C:\\Program Files\\Tesseract-OCR\\tesseract.exe")}"></div>
      <div><label>Resolução do OCR (dpi)</label><input id="cf-dpi" type="number" value="${c.ocr_dpi}"></div>
      <div><label>Páginas em paralelo</label><input id="cf-par" type="number" value="${c.ocr_paralelo}"></div></div>
      <div class="cartao" style="margin-top:1em"><h3>Usar no celular</h3>
        ${e.rede.chave ? `<label><input type="checkbox" id="cf-rede" style="width:auto" ${e.rede.ligado ? "checked" : ""}> Acesso pela rede (celular e outros aparelhos da mesma rede Wi-Fi)</label>
        ${e.rede.ligado ? `<p>No aplicativo do celular, informe:<br><b>Endereço:</b> ${e.rede.enderecos.map(esc).join(" ou ") || "(sem rede)"}<br><b>Chave:</b> <span style="font-size:1.3em;letter-spacing:.1em">${esc(e.rede.chave)}</span></p>`
          : '<p class="dica">Depois de ligar, feche e abra o Verbum de novo para valer.</p>'}`
        : `<p>Conectado a <b>${esc(location.origin)}</b>.</p><button onclick="UI.conectar()">Trocar computador</button>`}</div>
      <p class="dica">Tesseract: ${esc(e.tesseract || "não encontrado")} · Dicionários: ${e.dicionarios.join(", ")} · Dados: ${esc(e.pasta_dados)}</p>
      <div class="acoes"><button class="primario" onclick="UI.salvarConfig()">Salvar</button><button onclick="UI.fecharModal()">Fechar</button></div>`);
  },
  async salvarConfig() {
    if (!this.estado?.rede?.chave) { this.fecharModal(); return avisar("As configurações só se mudam no próprio computador."); }
    const r = await api("/api/config", {json: {acesso_rede: $("#cf-rede").checked, online: $("#cf-on").value, motor_traducao: $("#cf-mt").value, ollama_url: $("#cf-ou").value, ollama_modelo: $("#cf-om").value,
      libretranslate_url: $("#cf-lt").value, tesseract_cmd: $("#cf-ts").value, ocr_dpi: +$("#cf-dpi").value, ocr_paralelo: +$("#cf-par").value}});
    this.fecharModal(); this.sinais(); avisar(r.reiniciar ? "Salvo. Feche e abra o Verbum para ligar/desligar o acesso pela rede." : "Configurações salvas.");
  },
  async abrirMemoria(q = "") {
    const tm = await api(`/api/memoria?q=${encodeURIComponent(q)}`);
    this.modal(`<h2>Memória de tradução</h2><p class="dica">Tudo o que foi traduzido e aprovado, em todos os projetos (qualidade: 1 máquina, 2 revisto, 3 aprovado).
      <a href="#" onclick="UI.baixar('/api/memoria.tmx','memoria_verbum.tmx');return false">Exportar TMX</a></p>
      <input placeholder="procurar…" value="${esc(q)}" onkeydown="if(event.key==='Enter')UI.abrirMemoria(this.value)">
      <table>${tm.map(t => `<tr><td>${esc(t.origem)}</td><td>${esc(t.destino)}</td><td class="dica">${t.lo}→${t.ld} · q${t.qualidade}</td></tr>`).join("")}</table>`);
  },

  modal(h) { $("#modal-caixa").innerHTML = h; $("#modal").classList.remove("escondido"); },
  fecharModal() { $("#modal").classList.add("escondido"); },
};
// Voltar do Android: fecha a janela aberta antes de sair do app
window.__back = () => { if (!$("#modal").classList.contains("escondido")) { UI.fecharModal(); return true; } return false; };
if ("serviceWorker" in navigator && !window.App && (location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost"))
  navigator.serviceWorker.register("sw.js").catch(() => {});
UI.iniciar();
