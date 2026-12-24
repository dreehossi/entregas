// Mapa: escolher pontos em Luanda, desenhar rotas pelas ruas e seguir o entregador.
// Usa Leaflet + OpenStreetMap (mapas), Nominatim (moradas) e OSRM (rotas). Todos gratuitos.
(function () {
  var E = window.E;
  var NOM = "https://nominatim.openstreetmap.org";
  var VIEW = "13.0,-8.6,13.7,-9.15";
  var SETA = '<svg viewBox="0 0 24 24"><path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"/></svg>';

  E.pinIcon = function (tipo, conteudo, tam) {
    tam = tam || (tipo === "sel" ? 38 : tipo === "moto" ? 40 : tipo === "orig" ? 18 : tipo === "dest" ? 22 : 30);
    return L.divIcon({
      className: "",
      html: '<div class="pin pin-' + tipo + '">' + (conteudo || "") + "</div>",
      iconSize: [tam, tam],
      iconAnchor: [tam / 2, tam / 2]
    });
  };

  // Mapa limitado a Luanda.
  E.criarMapa = function (el) {
    var l = E.LUANDA;
    var limites = L.latLngBounds([l.latMin, l.lngMin], [l.latMax, l.lngMax]).pad(0.15);
    var map = L.map(el, { maxBounds: limites, maxBoundsViscosity: 0.9, minZoom: 10 });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap"
    }).addTo(map);
    return map;
  };

  function comTempo(url, ms) {
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var t = setTimeout(function () { if (ctl) ctl.abort(); }, ms);
    return fetch(url, ctl ? { signal: ctl.signal } : {}).then(function (r) {
      clearTimeout(t);
      if (!r.ok) throw new Error("http " + r.status);
      return r.json();
    }, function (e) { clearTimeout(t); throw e; });
  }

  function compacto(x) {
    var a = x.address || {};
    var rua = a.road || a.pedestrian || a.footway || "";
    var bairro = a.suburb || a.neighbourhood || a.quarter || a.city_district || a.village || a.town || "";
    var partes = [];
    [x.name, rua, bairro].forEach(function (p) { if (p && partes.indexOf(p) === -1) partes.push(p); });
    var t = partes.join(", ");
    if (!t) t = String(x.display_name || "").split(",").slice(0, 3).join(",").trim();
    return t;
  }

  E.pesquisar = function (q) {
    var url = NOM + "/search?format=jsonv2&addressdetails=1&accept-language=pt&countrycodes=ao&limit=6&bounded=1&viewbox=" + VIEW + "&q=" + encodeURIComponent(q);
    return comTempo(url, 9000).then(function (lista) {
      return lista
        .map(function (x) { return { texto: compacto(x), lat: parseFloat(x.lat), lng: parseFloat(x.lon) }; })
        .filter(function (p) { return p.texto && E.dentroDeLuanda(p.lat, p.lng); });
    });
  };

  // Lê coordenadas de um texto colado: link do Google Maps / WhatsApp, "geo:" ou "lat, lng".
  // Devolve {lat, lng}, "curto" (link encurtado que não dá para abrir aqui) ou null.
  E.lerCoordenadas = function (texto) {
    var t = String(texto || "").trim();
    try { t = decodeURIComponent(t); } catch (e) {}
    var N = "(-?\\d{1,3}\\.\\d+)", m;
    var padroes = [
      new RegExp("@" + N + "," + N),
      new RegExp("[?&](?:q|ll|query|center|destination|daddr)=" + N + "[,+ ]+" + N),
      new RegExp("!3d" + N + "!4d" + N),
      new RegExp("geo:" + N + "," + N),
      new RegExp("^" + N + "\\s*[,;]\\s*" + N + "$")
    ];
    for (var i = 0; i < padroes.length; i++) {
      m = t.match(padroes[i]);
      if (m) {
        var lat = parseFloat(m[1]), lng = parseFloat(m[2]);
        if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) return { lat: lat, lng: lng };
      }
    }
    var virg = t.match(/^(-?\d{1,3}),(\d+)\s*[;\s]\s*(-?\d{1,3}),(\d+)$/);   // 8,83 13,23 (vírgula decimal)
    if (virg) return { lat: parseFloat(virg[1] + "." + virg[2]), lng: parseFloat(virg[3] + "." + virg[4]) };
    if (/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs|share\.google)/i.test(t)) return "curto";
    return null;
  };

  var cacheEnd = {};
  E.enderecoDe = function (lat, lng) {
    var chave = lat.toFixed(4) + "," + lng.toFixed(4);
    var vazio = "Ponto no mapa (" + lat.toFixed(4) + ", " + lng.toFixed(4) + ")";
    if (cacheEnd[chave]) return Promise.resolve(cacheEnd[chave]);
    var url = NOM + "/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=pt&lat=" + lat + "&lon=" + lng;
    return comTempo(url, 9000).then(
      function (x) { var t = compacto(x) || vazio; cacheEnd[chave] = t; return t; },
      function () { return vazio; }
    );
  };

  // Rota pelas ruas (OSRM). Se falhar, devolve uma linha reta marcada como aproximada.
  var cacheRotas = {};
  E.rota = function (a, b) {
    var chave = [a.lat, a.lng, b.lat, b.lng].map(function (n) { return n.toFixed(4); }).join(",");
    if (cacheRotas[chave]) return Promise.resolve(cacheRotas[chave]);
    var url = "https://router.project-osrm.org/route/v1/driving/" + a.lng + "," + a.lat + ";" + b.lng + "," + b.lat + "?overview=full&geometries=geojson";
    return comTempo(url, 9000).then(
      function (d) {
        if (!d.routes || !d.routes[0]) throw new Error("sem rota");
        var r = d.routes[0];
        var res = {
          coords: r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; }),
          km: Math.round(r.distance / 100) / 10,
          min: Math.max(1, Math.round(r.duration / 60)),
          aproximada: false
        };
        cacheRotas[chave] = res;
        return res;
      },
      function () {
        var km = Math.round(E.dist(a, b) * 1.3 * 10) / 10;
        return { coords: [[a.lat, a.lng], [b.lat, b.lng]], km: km, min: Math.max(1, Math.round(km * 3)), aproximada: true };
      }
    );
  };

  // ---------- escolher um ponto no mapa ----------
  // opt: {titulo, tipo: "a"|"b", inicial, perto}. Devolve {texto, lat, lng} ou null.
  E.escolherPonto = function (opt) {
    return new Promise(function (resolve) {
      var feito = false, map = null, marker = null, circulo = null, ponto = null, req = 0, timerBusca = null;
      var corpo = document.createElement("div");
      corpo.className = "picker";
      corpo.innerHTML =
        '<div class="busca"><input class="q" type="search" placeholder="Procurar rua, bairro ou colar localização" autocomplete="off">' +
        '<button type="button" class="btn mini sec gps">Estou aqui</button></div>' +
        '<div class="resultados"></div>' +
        '<div class="mapa-caixa"></div>' +
        '<div class="pk-rodape"><div class="pk-end">Toca no mapa ou arrasta o pino.</div>' +
        '<input class="ref" maxlength="40" placeholder="Referência (opcional): prédio, andar, ponto conhecido">' +
        '<button type="button" class="btn ok-btn">Confirmar ponto</button></div>';
      var q = corpo.querySelector(".q"), res = corpo.querySelector(".resultados"), fim = corpo.querySelector(".pk-end");
      var btnGps = corpo.querySelector(".gps"), ref = corpo.querySelector(".ref"), caixa = corpo.querySelector(".mapa-caixa");

      var sh = E.sheet({
        titulo: opt.titulo,
        alta: true,
        corpo: corpo,
        aoFechar: function () {
          if (!feito) { feito = true; resolve(null); }
          clearTimeout(timerBusca);
          if (map) { try { map.remove(); } catch (e) {} map = null; }
        }
      });

      function colocar(lat, lng, texto) {
        if (!E.dentroDeLuanda(lat, lng)) { E.toast("Escolhe um ponto dentro de Luanda.", "erro"); return; }
        ponto = { lat: lat, lng: lng, texto: texto || null };
        if (!marker) {
          marker = L.marker([lat, lng], { draggable: true, icon: E.pinIcon("sel " + (opt.tipo === "b" ? "pin-b" : "pin-a"), opt.tipo === "b" ? "B" : "A", 38) }).addTo(map);
          marker.on("dragend", function () { var p = marker.getLatLng(); colocar(p.lat, p.lng); });
        } else marker.setLatLng([lat, lng]);
        if (texto) { fim.textContent = texto; return; }
        fim.textContent = "A procurar o endereço...";
        var meu = ++req;
        E.enderecoDe(lat, lng).then(function (t) {
          if (meu !== req || !ponto) return;
          ponto.texto = t;
          fim.textContent = t;
        });
      }

      function iniciar() {
        if (feito) return;
        map = E.criarMapa(caixa);
        var inicio = opt.inicial ? [opt.inicial.lat, opt.inicial.lng] : opt.perto ? [opt.perto.lat, opt.perto.lng] : E.LUANDA.centro;
        map.setView(inicio, opt.inicial ? 17 : 13);
        map.on("click", function (e) { colocar(e.latlng.lat, e.latlng.lng); });
        if (opt.inicial) colocar(opt.inicial.lat, opt.inicial.lng, opt.inicial.texto);
        setTimeout(function () { if (map) map.invalidateSize(); }, 100);
      }
      setTimeout(iniciar, 320);

      btnGps.addEventListener("click", function () {
        if (!navigator.geolocation) { E.toast("Este navegador não tem GPS.", "erro"); return; }
        btnGps.textContent = "A localizar...";
        navigator.geolocation.getCurrentPosition(
          function (p) {
            btnGps.textContent = "Estou aqui";
            var lat = p.coords.latitude, lng = p.coords.longitude;
            if (!E.dentroDeLuanda(lat, lng)) { E.toast("Estás fora de Luanda. Procura ou toca num ponto de Luanda.", "erro"); return; }
            if (circulo) map.removeLayer(circulo);
            circulo = L.circle([lat, lng], { radius: p.coords.accuracy || 30, color: "#ff6a13", weight: 1, fillOpacity: 0.12 }).addTo(map);
            map.setView([lat, lng], 17);
            colocar(lat, lng);
          },
          function (err) {
            btnGps.textContent = "Estou aqui";
            E.toast(err.code === 1 ? "Permissão de localização negada. Ativa o GPS e permite o acesso." : err.code === 3 ? "A localização demorou demasiado. Tenta ao ar livre." : "Não foi possível obter a localização.", "erro");
          },
          { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 }
        );
      });

      function pesquisar() {
        var t = q.value.trim();
        if (t.length < 3) { res.innerHTML = ""; return; }
        var col = E.lerCoordenadas(t);
        if (col === "curto") { res.innerHTML = "<p>Este link curto não mostra as coordenadas. Abre-o, toca em partilhar e copia o endereço ou as coordenadas, ou marca o ponto no mapa.</p>"; return; }
        if (col) {
          if (!E.dentroDeLuanda(col.lat, col.lng)) { res.innerHTML = "<p>Essa localização fica fora de Luanda.</p>"; return; }
          res.innerHTML = "";
          q.blur();
          map.setView([col.lat, col.lng], 17);
          colocar(col.lat, col.lng);
          E.toast("Localização colada. Confirma o ponto.", "ok");
          return;
        }
        res.innerHTML = "<p>A procurar...</p>";
        E.pesquisar(t).then(
          function (lista) {
            if (q.value.trim() !== t) return;
            res.innerHTML = "";
            if (!lista.length) { res.innerHTML = "<p>Sem resultados em Luanda. Toca no mapa para marcar o ponto.</p>"; return; }
            lista.forEach(function (p) {
              var b = document.createElement("button");
              b.type = "button";
              b.textContent = p.texto;
              b.addEventListener("click", function () {
                res.innerHTML = "";
                q.blur();
                map.setView([p.lat, p.lng], 17);
                colocar(p.lat, p.lng, p.texto);
              });
              res.appendChild(b);
            });
          },
          function () { res.innerHTML = "<p>Não foi possível pesquisar agora. Toca no mapa para marcar o ponto.</p>"; }
        );
      }
      q.addEventListener("input", function () { clearTimeout(timerBusca); timerBusca = setTimeout(pesquisar, 700); });
      q.addEventListener("keydown", function (e) { if (e.key === "Enter") { clearTimeout(timerBusca); pesquisar(); } });

      corpo.querySelector(".ok-btn").addEventListener("click", function () {
        if (!ponto) { E.toast("Toca no mapa para escolher o ponto.", "erro"); return; }
        var base = ponto.texto || "Ponto no mapa (" + ponto.lat.toFixed(4) + ", " + ponto.lng.toFixed(4) + ")";
        var extra = ref.value.trim();
        feito = true;
        resolve({ texto: (extra ? base + " (" + extra + ")" : base).slice(0, 140), lat: ponto.lat, lng: ponto.lng });
        sh.fechar();
      });
    });
  };

  // ---------- ecrã de mapa de um pedido (ao vivo) ----------
  // opt: {pedido, papel: "cliente"|"entregador"|"previa", token, posAtual(), titulo, buscar()}
  // buscar() devolve (uma Promise de) o pedido atualizado; serve para o painel mostrar dados novos.
  var IC_VOLTAR = '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>';
  var IC_TUDO = '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
  var IC_SEGUIR = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';

  function temCoords(p) { return !!(p && p.lat !== null && p.lat !== undefined); }

  E.mapaPedido = function (opt) {
    var o = opt.pedido, papel = opt.papel || "cliente";
    var A = o.origem, B = o.destino;
    var tem = temCoords(A) && temCoords(B);
    var previa = papel === "previa";

    var tela = document.createElement("div");
    tela.className = "mapa-tela";
    tela.innerHTML =
      '<div class="mt-mapa"></div>' +
      '<div class="mt-topo"><button type="button" class="mt-voltar" aria-label="Voltar">' + IC_VOLTAR + '</button><div class="mt-titulo"></div></div>' +
      '<div class="mt-flut"><button type="button" class="bt-tudo" aria-label="Ver tudo">' + IC_TUDO + '</button>' +
      '<button type="button" class="bt-seguir on" aria-label="Seguir entregador">' + IC_SEGUIR + '</button></div>' +
      '<div class="painel-escuro"></div>';
    tela.querySelector(".mt-titulo").textContent = opt.titulo || "Mapa do pedido";
    var caixa = tela.querySelector(".mt-mapa"), painel = tela.querySelector(".painel-escuro");
    var btTudo = tela.querySelector(".bt-tudo"), btSeguir = tela.querySelector(".bt-seguir");
    if (previa) btSeguir.style.display = "none";
    document.body.appendChild(tela);
    document.body.classList.add("mapa-aberto");
    setTimeout(function () { tela.classList.add("aberto"); }, 20);

    var map = null, mC = null, casAB = null, linhaAB = null, linhaAtiva = null, casAtiva = null, rotaAB = null;
    var status = o.status, pos = null, sock = null, timerPos = null, timerBusca = null, fechado = false, anim = 0;
    var seguir = true, ultimoHtml = "", empurrado = false;
    var eta = { rot: "Duração da rota", val: "A calcular..." };
    var calc = { t: 0, lat: 0, lng: 0, alvo: "", ocupado: false };
    if (o.cLat !== null && o.cLat !== undefined) pos = { lat: o.cLat, lng: o.cLng };

    // ----- painel escuro -----
    function pintarPainel() {
      var st = status, chip = E.estado(st);
      var porPagar = papel === "cliente" && st === "aberto" && !o.pago;
      var cls = st === "entregue" ? " ok" : st === "cancelado" ? " mau" : "";
      var h = '<button type="button" class="pe-puxa" aria-label="Expandir ou recolher"></button>';
      h += '<div class="pe-cab"><div><small>' + (previa ? "Pré-visualização" : "ID da encomenda") + "</small><b>" + (previa ? "Rota" : E.esc(E.idCurto(o.id))) + "</b></div>";
      h += '<span class="pe-chip' + cls + '">' + (previa ? "Rota" : E.esc(papel === "entregador" && st === "aceito" ? "Vai recolher" : papel === "entregador" && st === "recolhida" ? "Vai entregar" : porPagar ? "Aguardando pagamento" : chip.txt)) + "</span></div>";
      if (!previa) h += E.passos(st);
      h += '<div class="pe-extra"><div class="pe-datas"><div><small>Criado</small><b>' + (o.criadoEm ? E.dataHora(o.criadoEm) : "Agora") + "</b></div>";
      h += "<div><small>" + E.esc(eta.rot) + '</small><b class="pe-eta">' + E.esc(eta.val) + "</b></div></div>";
      h += '<div class="pe-rota"><div class="lin"><span class="pt"></span><div><small>De</small><b>' + E.esc(A && A.texto) + "</b></div></div>";
      h += '<div class="lin"><span class="pt d"></span><div><small>Para</small><b>' + E.esc(B && B.texto) + "</b></div></div></div>";
      h += '<div class="pe-grelha">';
      if (!previa) {
        var quem = o.cliente && typeof o.cliente === "object" ? o.cliente.nome : o.cliente;
        if (quem && papel !== "cliente") h += '<div class="pe-cel"><small>Pedido por</small><b>' + E.esc(quem) + "</b></div>";
        if (o.destinatario) h += '<div class="pe-cel"><small>Destinatário</small><b>' + E.esc(o.destinatario.nome) + "</b></div>";
        h += '<div class="pe-cel laranja"><small>Valor da entrega</small><b>' + E.kz(o.preco) + "</b></div>";
      }
      h += '<div class="pe-cel"><small>Distância</small><b>' + E.km(o.distanciaKm || (rotaAB && rotaAB.km)) + "</b></div>";
      if (o.descricao) h += '<div class="pe-cel"><small>Encomenda</small><b>' + E.esc(o.descricao) + "</b></div>";
      if (o.pesoKg) h += '<div class="pe-cel"><small>Peso e tamanho</small><b>' + E.esc(String(o.pesoKg).replace(".", ",")) + " kg · " + E.esc(o.tamanho || "") + "</b></div>";
      if (o.obs) h += '<div class="pe-cel" style="grid-column:1/3"><small>Observações</small><b>' + E.esc(o.obs) + "</b></div>";
      h += "</div></div>";

      var ativo = st === "aceito" || st === "recolhida";
      if (papel === "cliente") {
        if (o.entregador) {
          h += '<div class="pe-ent"><div class="av">' + E.esc(String(o.entregador.nome || "?").charAt(0).toUpperCase()) + '</div><div class="quem"><b>' + E.esc(o.entregador.nome) + "</b>";
          h += "<small>Entregador</small> " + (o.entregador.media ? E.estrelas(o.entregador.media) : "") + "</div>";
          h += ativo ? E.contactoBtns(o.entregador.telefone) : "";
          h += "</div>";
        } else if (porPagar) {
          h += '<div class="pe-procura"><i></i><div><b>Aguardando o teu pagamento</b><br><small style="color:#9aa0aa">Depois de pagar, o pedido segue para os entregadores.</small></div></div>';
        } else if (st === "aberto") {
          h += '<div class="pe-procura"><i></i><div><b>À procura de entregador</b><br><small style="color:#9aa0aa">Vais ser avisado quando alguém aceitar.</small></div></div>';
        }
        if (o.pin && ativo) h += '<div class="pe-pin"><small>Código de confirmação. Só o destinatário o deve dar ao entregador, quando receber a encomenda.</small><b>' + E.esc(o.pin) + "</b></div>";
      } else if (papel === "entregador" && ativo) {
        var linhaC = function (rot, c) {
          return c ? '<div class="pe-ent"><div class="av">' + E.esc(String(c.nome || "?").charAt(0).toUpperCase()) + '</div><div class="quem"><b>' + E.esc(c.nome) + "</b><small>" + rot + "</small></div>" + E.contactoBtns(c.telefone) + "</div>" : "";
        };
        if (st === "aceito") h += linhaC("Contacto na recolha", o.recolha);
        h += linhaC("Destinatário (dá-te o código)", o.destinatario);
        if (o.cliente && typeof o.cliente === "object" && (!o.destinatario || o.cliente.telefone !== o.destinatario.telefone) && (st === "recolhida" || !o.recolha || o.recolha.telefone !== o.cliente.telefone)) h += linhaC("Quem pediu", o.cliente);
      }
      if (h === ultimoHtml) return;
      ultimoHtml = h;
      painel.innerHTML = h;
    }
    painel.addEventListener("click", function (e) {
      if (e.target.closest(".pe-puxa")) { painel.classList.toggle("min"); setTimeout(function () { if (map) map.invalidateSize(); }, 50); }
    });

    function tudo() {
      if (!map) return;
      var pts = [[A.lat, A.lng], [B.lat, B.lng]];
      if (pos && (status === "aceito" || status === "recolhida")) pts.push([pos.lat, pos.lng]);
      var baixo = Math.min(painel.offsetHeight, window.innerHeight * 0.6) + 24;
      map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 90], paddingBottomRight: [40, baixo], maxZoom: 16 });
    }

    function mover(m, d) {
      var de = m.getLatLng(), t0 = performance.now(), id = ++anim;
      (function passo(t) {
        if (id !== anim || fechado) return;
        var k = Math.min(1, (t - t0) / 900);
        m.setLatLng([de.lat + (d.lat - de.lat) * k, de.lng + (d.lng - de.lng) * k]);
        if (k < 1) requestAnimationFrame(passo);
      })(t0);
    }

    function desenharRota(r, ativa) {
      var cas = L.polyline(r.coords, { color: "#ffffff", weight: ativa ? 11 : 9, opacity: 1, lineCap: "round", lineJoin: "round" }).addTo(map);
      var lin = L.polyline(r.coords, { color: "#ff6a13", weight: ativa ? 6 : 5, opacity: 1, lineCap: "round", lineJoin: "round" }).addTo(map);
      return [cas, lin];
    }

    function recalcular() {
      var alvo = status === "aceito" ? A : B;
      var agora = Date.now();
      if (calc.ocupado) return;
      if (calc.t && calc.alvo === status && (agora - calc.t < 15000 || E.dist(calc, pos) < 0.05)) return;
      calc.ocupado = true; calc.t = agora; calc.lat = pos.lat; calc.lng = pos.lng; calc.alvo = status;
      E.rota(pos, alvo).then(function (r) {
        calc.ocupado = false;
        if (fechado || !map) return;
        if (linhaAtiva) { map.removeLayer(linhaAtiva); map.removeLayer(casAtiva); }
        var par = desenharRota(r, true);
        casAtiva = par[0]; linhaAtiva = par[1];
        if (mC) mC.setZIndexOffset(1000);
        eta = { rot: status === "aceito" ? "Chega à recolha em" : "Chega ao destino em", val: "~" + E.min(r.min) + " · " + E.km(r.km) + (r.aproximada ? " (aprox.)" : "") };
        pintarPainel();
      });
    }

    function atualizar() {
      if (!map || fechado) return;
      var ativo = status === "aceito" || status === "recolhida";
      if (ativo && pos) {
        if (!mC) { mC = L.marker([pos.lat, pos.lng], { icon: E.pinIcon("moto", SETA, 40), zIndexOffset: 1000 }).addTo(map); tudo(); }
        else mover(mC, pos);
        if (seguir && !previa && !map.getBounds().pad(-0.2).contains([pos.lat, pos.lng])) map.panTo([pos.lat, pos.lng]);
        recalcular();
      } else if (!ativo) {
        if (mC) { map.removeLayer(mC); mC = null; }
        if (linhaAtiva) { map.removeLayer(linhaAtiva); map.removeLayer(casAtiva); linhaAtiva = null; casAtiva = null; }
        if (status === "entregue" || status === "cancelado") {
          clearInterval(timerPos);
          if (sock) { sock.fechar(); sock = null; }
          eta = { rot: "Estado", val: status === "entregue" ? "Concluída" : "Cancelada" };
        } else if (rotaAB) eta = { rot: "Duração da rota", val: "~" + E.min(rotaAB.min) + " · " + E.km(rotaAB.km) + (rotaAB.aproximada ? " (aprox.)" : "") };
      } else if (ativo && !pos) {
        eta = { rot: "Entregador", val: "A aguardar localização..." };
      }
      if (casAB) {
        var fraca = ativo && pos;
        casAB.setStyle({ opacity: fraca ? 0 : 1 });
        linhaAB.setStyle({ opacity: fraca ? 0.3 : 1 });
      }
      pintarPainel();
    }

    function atualizarPedido() {
      if (!opt.buscar || fechado) return;
      var p = null;
      try { p = opt.buscar(); } catch (e) { return; }
      Promise.resolve(p).then(function (n) {
        if (!n || fechado) return;
        o = n; status = n.status;
        if (papel === "cliente" && n.cLat !== null && n.cLat !== undefined) pos = { lat: n.cLat, lng: n.cLng };
        atualizar();
      });
    }

    // ----- fechar / botão voltar do telemóvel -----
    function aoVoltar() { empurrado = false; fechar(); }
    function tecla(e) { if (e.key === "Escape") fechar(); }
    function fechar() {
      if (fechado) return;
      fechado = true;
      window.removeEventListener("popstate", aoVoltar);
      document.removeEventListener("keydown", tecla);
      clearInterval(timerPos); clearInterval(timerBusca);
      if (sock) { sock.fechar(); sock = null; }
      if (map) { try { map.remove(); } catch (e) {} map = null; }
      document.body.classList.remove("mapa-aberto");
      tela.classList.remove("aberto");
      setTimeout(function () { if (tela.parentNode) tela.parentNode.removeChild(tela); }, 220);
      if (empurrado) { empurrado = false; try { history.back(); } catch (e) {} }
    }
    try { history.pushState({ mapa: 1 }, ""); empurrado = true; } catch (e) {}
    window.addEventListener("popstate", aoVoltar);
    document.addEventListener("keydown", tecla);
    tela.querySelector(".mt-voltar").addEventListener("click", fechar);

    function iniciar() {
      if (fechado) return;
      if (!tem) {
        caixa.innerHTML = '<div style="padding:120px 30px 0;text-align:center;color:#6f7580">As moradas só ficam visíveis depois da verificação.</div>';
        tela.querySelector(".mt-flut").style.display = "none";
        eta = { rot: "Estado", val: "Mapa indisponível" };
        pintarPainel();
        return;
      }
      map = E.criarMapa(caixa);
      map.setView(E.LUANDA.centro, 12);
      L.marker([A.lat, A.lng], { icon: E.pinIcon("orig", "", 18) }).addTo(map).bindTooltip("Recolha: " + E.esc(A.texto));
      L.marker([B.lat, B.lng], { icon: E.pinIcon("dest", "", 22), zIndexOffset: 500 }).addTo(map).bindTooltip("Entrega: " + E.esc(B.texto));
      pintarPainel();
      setTimeout(function () { if (map) { map.invalidateSize(); tudo(); } }, 120);
      btTudo.addEventListener("click", tudo);
      btSeguir.addEventListener("click", function () {
        seguir = !seguir;
        btSeguir.className = "bt-seguir" + (seguir ? " on" : "");
        if (seguir && pos && map) map.panTo([pos.lat, pos.lng]);
        E.toast(seguir ? "A seguir o entregador." : "Seguimento desligado.");
      });
      E.rota(A, B).then(function (r) {
        if (fechado || !map) return;
        rotaAB = r;
        var par = desenharRota(r, false);
        casAB = par[0]; linhaAB = par[1];
        atualizar();
      });
      if (papel === "cliente") {
        sock = E.liveSocket(function (d) {
          if (d.type === "live" && d.id === o.id) {
            var mudou = d.status !== status;
            status = d.status;
            if (d.cLat !== null && d.cLat !== undefined) pos = { lat: d.cLat, lng: d.cLng };
            atualizar();
            if (mudou) atualizarPedido();
          }
        });
        sock.watch({ type: "watch", id: o.id, token: opt.token });
      } else if (papel === "entregador") {
        var ler = function () { var p = opt.posAtual && opt.posAtual(); if (p) { pos = { lat: p.lat, lng: p.lng }; atualizar(); } };
        ler();
        timerPos = setInterval(ler, 4000);
      }
      if (opt.buscar && !previa) timerBusca = setInterval(atualizarPedido, 5000);
      atualizar();
    }
    setTimeout(iniciar, 260);
    return { fechar: fechar };
  };
})();
