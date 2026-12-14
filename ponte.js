/* ponte.js — use na página do app. Funciona no APK (ponte Java), no navegador (Web Share) e cai para download.
   Troque PONTE pelo nome escolhido em criar_app.py --ponte (padrão "App"). */
const PONTE = "App";
const Ponte = (() => {
  const A = () => window[PONTE];
  const MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', mp4: 'video/mp4', epub: 'application/epub+zip',
    pdf: 'application/pdf', zip: 'application/zip', json: 'application/json', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain', html: 'text/html' };
  /* tipo exato pelo nome: o Android troca a extensão se o tipo não combinar (ex.: .epub virando .mp3) */
  const mimeOf = (name, blob) => MIME[(name.split('.').pop() || '').toLowerCase()] || (blob && blob.type) || 'application/octet-stream';
  const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = no; r.readAsDataURL(blob); });
  /* grava em Downloads/<pasta do app>; pedaços de ~2,25 MB (3 MB em base64) por chamada */
  async function salvar(blob, name, prog) {
    const a = A();
    if (a && a.saveBegin) {
      const tok = a.saveBegin(name, mimeOf(name, blob)); if (tok < 0) throw new Error('Não consegui gravar o arquivo.');
      const CH = 2359296;
      for (let o = 0; o < blob.size; o += CH) { if (!a.saveChunk(tok, await b64(blob.slice(o, o + CH)))) throw new Error('Falha ao gravar.'); prog && prog(Math.min(1, (o + CH) / blob.size)); }
      if (!a.saveEnd(tok)) throw new Error('Falha ao concluir.');
      return 'Downloads';
    }
    const u = URL.createObjectURL(blob), l = document.createElement('a'); l.href = u; l.download = name; document.body.appendChild(l); l.click(); l.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000); return true;
  }
  /* um arquivo: abre a lista do Android/sistema (WhatsApp, Telegram…) */
  async function compartilhar(blob, name, titulo) {
    const a = A();
    if (a && a.shareLast) { await salvar(blob, name); a.shareLast(titulo || name); return true; }
    const f = new File([blob], name, { type: mimeOf(name, blob) });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f], title: titulo }); } catch (e) { } return true; }
    return salvar(blob, name);
  }
  /* vários arquivos: grava todos; depois enviarUm(i) manda um por vez (ordem garantida) ou enviarTodos() de uma vez */
  async function prepararVarios(files, prog) {
    const a = A();
    if (a && a.shareReset) { a.shareReset(); for (let i = 0; i < files.length; i++) { prog && prog(i, files.length); await salvar(files[i].blob, files[i].name); } }
    const fs = files.map(x => new File([x.blob], x.name, { type: mimeOf(x.name, x.blob) }));
    return {
      enviarUm: async i => { if (a && a.shareAt) a.shareAt(i, files[i].name); else try { await navigator.share({ files: [fs[i]] }); } catch (e) { } },
      enviarTodos: async titulo => { if (a && a.shareMany) a.shareMany(titulo || ''); else try { await navigator.share({ files: fs, title: titulo }); } catch (e) { } }
    };
  }
  const telaAcesa = on => { try { A() && A().keepScreen(!!on); } catch (e) { } };
  const noApp = () => !!A();
  return { salvar, compartilhar, prepararVarios, telaAcesa, noApp, mimeOf };
})();
/* Voltar do Android: devolva true quando a página fechou algo (menu, janela); false deixa o app voltar/fechar */
window.__back = window.__back || (() => false);
