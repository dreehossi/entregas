(function () {
  const COMISSAO = 0.10;
  const $ = id => document.getElementById(id);
  const kz = n => Number(n).toLocaleString("pt-PT") + " Kz";
  const ids = () => { try { return JSON.parse(localStorage.meus || "[]"); } catch { return []; } };
  let pedido = null, metodo = "express";

  const st = document.createElement("style");
  st.textContent = `
#pgOverlay{position:fixed;inset:0;background:rgba(0,0,0,.45);display:none;align-items:flex-end;z-index:2000}
#pgOverlay.aberto{display:flex}
#pgOverlay .pg-sheet{background:#fff;width:100%;border-radius:20px 20px 0 0;padding:12px 16px 20px;max-height:90vh;overflow:auto}
#pgOverlay .pg-puxador{width:44px;height:5px;background:#cbd5d1;border-radius:99px;margin:0 auto 12px}
#pgOverlay .pg-topo{display:flex;justify-content:space-between;align-items:center}
#pgOverlay h2{font-size:17px;margin:0}
#pgOverlay .pg-teste{background:#fef3c7;color:#92400e;font-size:13px;padding:8px 10px;border-radius:8px;margin:10px 0}
#pgOverlay .pg-resumo{border:1px solid #dde5e3;border-radius:12px;padding:6px 12px;margin-bottom:12px}
#pgOverlay .pg-linha{display:flex;justify-content:space-between;gap:12px;padding:6px 0;font-size:14px}
#pgOverlay .pg-linha:nth-child(3){font-weight:600;border-top:1px solid #dde5e3;margin-top:4px;padding-top:10px}
#pgOverlay .pg-linha:nth-child(n+4){color:#5b6b68;font-size:13px}
#pgOverlay .pg-metodos{display:grid;grid-template-columns:1fr;gap:8px;margin-bottom:10px}
#pgOverlay .pg-metodos button{width:100%;margin:0;padding:12px;background:#fff;color:#14211f;border:1px solid #dde5e3;font-weight:500;text-align:left}
#pgOverlay .pg-metodos button.on{border:2px solid #0f766e;background:#f0fdfa}
#pgOverlay .pg-x,#pgOverlay .pg-depois{width:auto;margin:0;padding:6px 12px;background:#fff;color:#0f766e;border:1px solid #0f766e}
#pgOverlay .pg-depois{width:100%;margin-top:8px;padding:12px}
#pgOverlay .pg-msg{font-size:13px;min-height:18px;margin:8px 0 0}
#pgOverlay .pg-msg.erro{color:#b91c1c}
#pgOverlay .pg-msg.ok{color:#166534}
`;
  document.head.appendChild(st);

  const modal = document.createElement("div");
  modal.id = "pgOverlay";
  modal.innerHTML = `
  <div class="pg-sheet">
    <div class="pg-puxador"></div>
    <div class="pg-topo"><h2>Pagar entrega</h2><button id="pgFechar" class="pg-x">Fechar</button></div>
    <p class="pg-teste">Modo de teste: nenhum valor é cobrado.</p>
    <div id="pgResumo" class="pg-resumo"></div>
    <div id="pgMetodos" class="pg-metodos">
      <button data-m="express" class="on">Multicaixa Express</button>
      <button data-m="unitel">Unitel Money</button>
      <button data-m="ref">Referência Multicaixa</button>
    </div>
    <div id="pgTelBox"><label>Telemóvel</label><input id="pgTel" type="tel" inputmode="numeric" maxlength="9" placeholder="9XXXXXXXX"></div>
    <p id="pgMsg" class="pg-msg"></p>
    <button id="pgPagar">Pagar</button>
    <button id="pgDepois" class="pg-depois">Pagar mais tarde</button>
  </div>`;
  document.body.appendChild(modal);

  function msg(t, tipo) { const m = $("pgMsg"); m.textContent = t; m.className = "pg-msg " + (tipo || ""); }

  function resumo(o) {
    const c = Math.round(o.preco * COMISSAO);
    const el = $("pgResumo");
    el.replaceChildren();
    [["Encomenda", o.descricao], ["Rota", o.origem + " → " + o.destino], ["Total a pagar", kz(o.preco)],
     ["O entregador recebe", kz(o.preco - c)], ["Comissão da plataforma", kz(c)]].forEach(([a, b]) => {
      const r = document.createElement("div"); r.className = "pg-linha";
      const s1 = document.createElement("span"); s1.textContent = a;
      const s2 = document.createElement("span"); s2.textContent = b;
      r.append(s1, s2); el.appendChild(r);
    });
  }

  function fechar() { modal.classList.remove("aberto"); }

  async function abrir(id) {
    let todos = [];
    try { todos = await (await fetch("/api/orders")).json(); } catch {}
    pedido = todos.find(o => o.id === id);
    if (!pedido) return;
    resumo(pedido);
    msg("");
    $("pgTel").value = "";
    modal.classList.add("aberto");
  }
  window.abrirPagamento = abrir;

  // PONTO DE INTEGRAÇÃO: trocar este simulador pela chamada ao teu servidor,
  // que fala com o gateway (AppyPay, IZI Pay, EMIS GPO). As chaves ficam só no servidor.
  async function iniciarPagamento({ pedidoId, valor, metodo, telefone }) {
    await new Promise(r => setTimeout(r, 1500));
    return { ok: true, referencia: "TESTE-" + String(Date.now()).slice(-6) };
  }

  $("pgMetodos").addEventListener("click", e => {
    const m = e.target.dataset.m;
    if (!m) return;
    metodo = m;
    document.querySelectorAll("#pgMetodos button").forEach(b => b.classList.toggle("on", b.dataset.m === m));
    $("pgTelBox").style.display = m === "ref" ? "none" : "block";
  });

  $("pgFechar").onclick = fechar;
  $("pgDepois").onclick = fechar;
  modal.addEventListener("click", e => { if (e.target === modal) fechar(); });

  $("pgPagar").onclick = async () => {
    const tel = $("pgTel").value.trim();
    if (metodo !== "ref" && !/^9\d{8}$/.test(tel)) { msg("Escreve um número com 9 dígitos, a começar por 9.", "erro"); return; }
    const btn = $("pgPagar");
    btn.disabled = true; btn.textContent = "A processar...";
    try {
      const r = await iniciarPagamento({ pedidoId: pedido.id, valor: pedido.preco, metodo, telefone: tel });
      if (!r.ok) throw new Error("falhou");
      let pagos = []; try { pagos = JSON.parse(localStorage.pagos || "[]"); } catch {}
      localStorage.pagos = JSON.stringify([...pagos, pedido.id]);
      msg(metodo === "ref" ? "Referência de teste: " + r.referencia : "Pagamento de teste confirmado.", "ok");
      setTimeout(fechar, 2200);
    } catch {
      msg("Não foi possível pagar. Tenta outra vez.", "erro");
    } finally {
      btn.disabled = false; btn.textContent = "Pagar";
    }
  };

  const original = window.criar;
  if (typeof original === "function") {
    window.criar = async function () {
      const antes = ids().length;
      await original.apply(this, arguments);
      const depois = ids();
      if (depois.length > antes) abrir(depois[depois.length - 1]);
    };
  }
})();
