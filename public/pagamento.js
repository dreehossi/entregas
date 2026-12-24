// Folha de pagamento do cliente. MODO DE TESTE: nenhum valor é cobrado.
// Quando escolheres o gateway (EMIS GPO, AppyPay, IZI Pay...), a chamada real entra no servidor
// (rota /api/orders/:id/pay), nunca neste ficheiro: as chaves do gateway não podem ir para o telemóvel.
(function () {
  var E = window.E;
  var METODOS = [
    { id: "express", nome: "Multicaixa Express", pedeTel: true },
    { id: "unitel", nome: "Unitel Money", pedeTel: true },
    { id: "referencia", nome: "Referência Multicaixa", pedeTel: false }
  ];

  // pedido: vista do cliente. token: segredo do pedido. depois(): chamado após pagar.
  E.pagar = function (pedido, token, depois) {
    var metodo = "express";
    var com = E.comissaoDe(pedido.preco);
    var corpo = document.createElement("div");
    var h = '<div class="caixa aviso">Modo de teste: nenhum valor é cobrado.</div>';
    h += '<p class="dica" style="margin-top:10px">O pedido só é enviado aos entregadores depois de pago. Se não pagares em 30 minutos, é cancelado.</p>';
    h += '<div style="margin-top:12px">';
    h += '<div class="linha-res"><span>Encomenda</span><span>' + E.esc(pedido.descricao) + "</span></div>";
    h += '<div class="linha-res total"><span>Total a pagar</span><span>' + E.kz(pedido.preco) + "</span></div>";
    h += '<div class="linha-res suave"><span>O entregador recebe</span><span>' + E.kz(pedido.preco - com) + "</span></div>";
    h += '<div class="linha-res suave"><span>Comissão da plataforma (' + Math.round(E.COMISSAO * 100) + "%)</span><span>" + E.kz(com) + "</span></div></div>";
    h += '<div class="metodos">';
    METODOS.forEach(function (m, i) { h += '<button type="button" data-m="' + m.id + '"' + (i === 0 ? ' class="on"' : "") + ">" + m.nome + "</button>"; });
    h += '</div><div class="tel-caixa"><label>Telemóvel</label><input class="tel" type="tel" inputmode="numeric" maxlength="9" placeholder="9XXXXXXXX"></div>';
    h += '<p class="erro"></p><button type="button" class="btn pagar">Pagar ' + E.kz(pedido.preco) + '</button>';
    h += '<button type="button" class="btn sec depois">Pagar daqui a pouco</button>';
    corpo.innerHTML = h;
    var tel = corpo.querySelector(".tel"), erro = corpo.querySelector(".erro"), btn = corpo.querySelector(".pagar");
    var caixaTel = corpo.querySelector(".tel-caixa");
    var sh = E.sheet({ titulo: "Pagar entrega", corpo: corpo });

    corpo.querySelector(".metodos").addEventListener("click", function (e) {
      var id = e.target.getAttribute("data-m");
      if (!id) return;
      metodo = id;
      var bs = corpo.querySelectorAll(".metodos button");
      for (var i = 0; i < bs.length; i++) bs[i].className = bs[i].getAttribute("data-m") === id ? "on" : "";
      var m = METODOS.filter(function (x) { return x.id === id; })[0];
      caixaTel.style.display = m.pedeTel ? "block" : "none";
      btn.textContent = "Pagar " + E.kz(pedido.preco);
      erro.textContent = "";
    });
    corpo.querySelector(".depois").addEventListener("click", sh.fechar);

    btn.addEventListener("click", function () {
      var m = METODOS.filter(function (x) { return x.id === metodo; })[0];
      if (m.pedeTel && !/^9\d{8}$/.test(tel.value.trim())) { erro.textContent = "Escreve um número com 9 dígitos, a começar por 9."; return; }
      erro.textContent = "";
      btn.setAttribute("disabled", "disabled");
      btn.textContent = "A processar...";
      E.api("/api/orders/" + pedido.id + "/pay", { method: "POST", body: { token: token, metodo: metodo } }).then(function (r) {
        if (!r.ok) {
          erro.textContent = r.data.erro || "Não foi possível pagar. Tenta outra vez.";
          btn.removeAttribute("disabled");
          btn.textContent = "Pagar " + E.kz(pedido.preco);
          return;
        }
        E.toast(metodo === "referencia" ? "Referência de teste: " + r.data.referencia : "Pagamento de teste confirmado. O pedido já está visível aos entregadores.", "ok");
        sh.fechar();
        if (depois) depois();
      });
    });
  };
})();
