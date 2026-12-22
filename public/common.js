// Funções partilhadas por todas as páginas. Tudo fica no objeto global E.
(function () {
  var E = (window.E = window.E || {});

  E.LUANDA = { latMin: -9.15, latMax: -8.6, lngMin: 13.0, lngMax: 13.7, centro: [-8.839, 13.289] };
  E.PRECO = { base: 800, porKm: 250, minimo: 1000, passo: 100 };
  E.COMISSAO = 0.1;

  E.$ = function (id) { return document.getElementById(id); };
  E.esc = function (s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  E.kz = function (n) { return Number(n || 0).toLocaleString("pt-PT") + " Kz"; };
  E.km = function (n) { return Number(n || 0).toFixed(1).replace(".", ",") + " km"; };
  E.min = function (n) {
    n = Math.round(n || 0);
    return n < 60 ? n + " min" : Math.floor(n / 60) + " h " + (n % 60 ? (n % 60) + " min" : "");
  };
  E.hora = function (t) { return new Date(t).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }); };
  E.dataHora = function (t) {
    return new Date(t).toLocaleDateString("pt-PT", { day: "2-digit", month: "2-digit" }) + " " + E.hora(t);
  };
  E.comissaoDe = function (preco) { return Math.round(preco * E.COMISSAO); };
  E.sugerirPreco = function (km) {
    var p = E.PRECO;
    var v = Math.round((p.base + p.porKm * km) / p.passo) * p.passo;
    return Math.max(p.minimo, v);
  };

  var rad = function (g) { return (g * Math.PI) / 180; };
  E.dist = function (a, b) {
    var dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.pow(Math.sin(dLng / 2), 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };
  E.dentroDeLuanda = function (lat, lng) {
    var L = E.LUANDA;
    return lat >= L.latMin && lat <= L.latMax && lng >= L.lngMin && lng <= L.lngMax;
  };

  E.ls = {
    get: function (k, def) {
      try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; }
    },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    raw: function (k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
    setRaw: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  // Pedido à API. Devolve sempre {ok, status, data}.
  E.api = function (path, o) {
    o = o || {};
    var init = { method: o.method || "GET", headers: {} };
    if (o.body !== undefined) {
      if (typeof FormData !== "undefined" && o.body instanceof FormData) init.body = o.body;
      else { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(o.body); }
    }
    if (o.headers) for (var k in o.headers) init.headers[k] = o.headers[k];
    return fetch(path, init).then(
      function (r) {
        return r.json().then(function (d) { return d; }, function () { return {}; }).then(function (d) {
          return { ok: r.ok, status: r.status, data: d };
        });
      },
      function () { return { ok: false, status: 0, data: { erro: "Sem ligação à internet. Tenta outra vez." } }; }
    );
  };

  // Mensagem curta no fundo do ecrã.
  E.toast = function (msg, tipo) {
    var c = document.querySelector(".toasts");
    if (!c) { c = document.createElement("div"); c.className = "toasts"; document.body.appendChild(c); }
    var t = document.createElement("div");
    t.className = "toast" + (tipo ? " " + tipo : "");
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 3400);
  };

  // Folha que sobe do fundo. opt: {titulo, alta, corpo (nó DOM), aoFechar}
  var abertas = 0;
  E.sheet = function (opt) {
    var fundo = document.createElement("div");
    fundo.className = "sheet-fundo";
    var s = document.createElement("div");
    s.className = "sheet" + (opt.alta ? " alta" : "");
    s.setAttribute("role", "dialog");
    s.setAttribute("aria-modal", "true");
    s.innerHTML = '<div class="puxador"></div><div class="sheet-topo"><h2></h2><button type="button" class="btn mini sec">Fechar</button></div><div class="sheet-corpo"></div>';
    s.querySelector("h2").textContent = opt.titulo || "";
    var corpo = s.querySelector(".sheet-corpo");
    if (opt.corpo) corpo.appendChild(opt.corpo);
    fundo.appendChild(s);
    document.body.appendChild(fundo);
    abertas++;
    document.body.classList.add("sheet-aberto");
    setTimeout(function () { fundo.classList.add("aberto"); }, 20);
    var fechado = false;
    function fechar() {
      if (fechado) return;
      fechado = true;
      document.removeEventListener("keydown", tecla);
      fundo.classList.remove("aberto");
      abertas = Math.max(0, abertas - 1);
      if (!abertas) document.body.classList.remove("sheet-aberto");
      setTimeout(function () { if (fundo.parentNode) fundo.parentNode.removeChild(fundo); }, 300);
      if (opt.aoFechar) opt.aoFechar();
    }
    function tecla(e) { if (e.key === "Escape") fechar(); }
    document.addEventListener("keydown", tecla);
    s.querySelector(".sheet-topo button").addEventListener("click", fechar);
    fundo.addEventListener("click", function (e) { if (e.target === fundo && !opt.naoFecharFora) fechar(); });
    return { el: s, corpo: corpo, fechar: fechar };
  };

  var ESTADOS = {
    aberto: { txt: "À procura de entregador", cls: "e-aberto" },
    aceito: { txt: "Entregador a caminho", cls: "e-aceito" },
    recolhida: { txt: "A caminho do destino", cls: "e-recolhida" },
    entregue: { txt: "Entregue", cls: "e-entregue" },
    cancelado: { txt: "Cancelado", cls: "e-cancelado" }
  };
  E.estado = function (s) { return ESTADOS[s] || { txt: s, cls: "neutro" }; };
  E.chipEstado = function (s) { var e = E.estado(s); return '<span class="estado ' + e.cls + '">' + e.txt + "</span>"; };

  E.passos = function (status) {
    if (status === "cancelado") return "";
    var nomes = ["Pedido", "Aceite", "Recolhido", "Entregue"];
    var idx = { aberto: 0, aceito: 1, recolhida: 2, entregue: 3 }[status] || 0;
    var h = '<ol class="passos">';
    for (var i = 0; i < nomes.length; i++) {
      var c = i < idx || (status === "entregue" && i === idx) ? "feito" : i === idx ? "atual" : "";
      h += '<li class="' + c + '">' + nomes[i] + "</li>";
    }
    return h + "</ol>";
  };

  E.trajeto = function (origem, destino) {
    return '<div class="trajeto">' +
      '<div class="lin"><span class="pin pin-a mini">A</span><div><small>Recolha</small><b>' + E.esc(origem.texto) + "</b></div></div>" +
      '<div class="lin"><span class="pin pin-b mini">B</span><div><small>Entrega</small><b>' + E.esc(destino.texto) + "</b></div></div></div>";
  };

  E.estrelas = function (n) {
    n = Math.round(n || 0);
    var s = "";
    for (var i = 1; i <= 5; i++) s += i <= n ? "★" : "☆";
    return '<span class="estrelas" aria-label="' + n + ' de 5">' + s + "</span>";
  };
  E.nota = function (media, n) {
    if (media === null || media === undefined || !n) return '<span class="suave">Novo</span>';
    return E.estrelas(media) + ' <b>' + String(media).replace(".", ",") + '</b> <small>(' + n + ")</small>";
  };

  // Código curto do pedido, ex: #3F9A1C
  E.idCurto = function (id) { return "#" + String(id || "").replace(/-/g, "").slice(0, 6).toUpperCase(); };

  // Botões de ligar e de mensagem (WhatsApp). Só aceita números angolanos de 9 dígitos.
  E.contactoBtns = function (tel) {
    var t = String(tel || "").replace(/\D/g, "");
    if (!/^9\d{8}$/.test(t)) return "";
    return '<a class="ct ct-lig" href="tel:+244' + t + '" aria-label="Ligar"><svg viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg></a>' +
      '<a class="ct ct-zap" href="https://wa.me/244' + t + '" target="_blank" rel="noopener" aria-label="Mensagem"><svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.8 7L4 20.5l1.5-4.8A8 8 0 1 1 21 12z"/></svg></a>';
  };

  // Dados do cliente (cadastro simples guardado no telemóvel).
  E.cliente = {
    get: function () {
      var c = E.ls.get("cliente_v1", null);
      return c && c.nome && /^9\d{8}$/.test(c.telefone || "") ? c : null;
    },
    set: function (nome, telefone) { E.ls.set("cliente_v1", { nome: String(nome).slice(0, 40), telefone: telefone }); },
    sair: function () { E.ls.del("cliente_v1"); }
  };

  // Formulário de cadastro simples (nome + telemóvel). Devolve {nome, telefone} ou null.
  E.cadastro = function (atual) {
    return new Promise(function (resolve) {
      var feito = false;
      var corpo = document.createElement("div");
      corpo.innerHTML =
        '<label>O teu nome</label><input class="cd-nome" maxlength="40" autocomplete="name" placeholder="Ex: Maria Silva">' +
        '<label>Telemóvel</label><input class="cd-tel" type="tel" inputmode="numeric" maxlength="9" autocomplete="tel" placeholder="9XXXXXXXX">' +
        '<p class="dica">O entregador usa o teu número só para ligar ou escrever durante a entrega.</p>' +
        '<p class="erro"></p><button type="button" class="btn ok-btn">Continuar</button>';
      var n = corpo.querySelector(".cd-nome"), t = corpo.querySelector(".cd-tel"), er = corpo.querySelector(".erro");
      if (atual) { n.value = atual.nome; t.value = atual.telefone; }
      var sh = E.sheet({ titulo: atual ? "Os teus dados" : "Cria o teu perfil", corpo: corpo, aoFechar: function () { if (!feito) { feito = true; resolve(null); } } });
      corpo.querySelector(".ok-btn").addEventListener("click", function () {
        var nome = n.value.trim(), tel = t.value.replace(/\s/g, "");
        if (nome.length < 2) { er.textContent = "Escreve o teu nome."; return; }
        if (!/^9\d{8}$/.test(tel)) { er.textContent = "O telemóvel deve ter 9 dígitos e começar por 9."; return; }
        E.cliente.set(nome, tel);
        feito = true; resolve({ nome: nome, telefone: tel }); sh.fechar();
      });
    });
  };

  // Ligação em tempo real que volta a ligar-se sozinha.
  E.liveSocket = function (aoReceber) {
    var ws = null, vivo = true, subs = [], timer = null, ping = null, espera = 1000;
    function abrir() {
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
      ws.onopen = function () {
        espera = 1000;
        subs.forEach(function (m) { ws.send(JSON.stringify(m)); });
        clearInterval(ping);
        ping = setInterval(function () { if (ws.readyState === 1) ws.send('{"type":"ping"}'); }, 25000);
      };
      ws.onmessage = function (e) { try { aoReceber(JSON.parse(e.data)); } catch (x) {} };
      ws.onclose = function () {
        clearInterval(ping);
        if (vivo) { timer = setTimeout(abrir, espera); espera = Math.min(espera * 2, 15000); }
      };
    }
    abrir();
    return {
      watch: function (m) { subs.push(m); if (ws.readyState === 1) ws.send(JSON.stringify(m)); },
      send: function (m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); },
      fechar: function () { vivo = false; clearTimeout(timer); clearInterval(ping); try { ws.close(); } catch (e) {} }
    };
  };

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () { navigator.serviceWorker.register("/sw.js").catch(function () {}); });
  }
})();
